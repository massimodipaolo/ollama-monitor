import { describe, expect, it, vi } from 'vitest';
import { command } from '../src/collect/commands.js';
import { inUnit, parseConfig, parseDevice } from '../src/collect/devices.js';
import { numberOf } from '../src/collect/fields.js';
import { parseShow } from '../src/collect/ollama.js';
import { parseService } from '../src/collect/service.js';
import { findAlerts, summarizeToday } from '../src/collect/today.js';
import { sample } from './sample.js';
import { GpuMemory, parseConnections, parseGpu, parseThrottle, summarize } from '../src/collect/host.js';
import { parseProcess, parseStat, ProcessReader } from '../src/collect/processes.js';
import { parseRunner, samplingSettings, SlotRates, toSlot } from '../src/collect/runners.js';

const blob = `sha256-${'9'.repeat(64)}`;
const runner = { pid: 7, port: 38621, blob };

describe('runners', () => {
  it("finds Ollama's llama-server and nobody else's", () => {
    const argv = ['/usr/local/lib/ollama/llama-server', '--model', `/usr/share/ollama/.ollama/models/blobs/${blob}`, '--port', '38621', ''];
    expect(parseRunner(7, argv)).toEqual(runner);
    expect(parseRunner(7, ['/usr/bin/llama-server', '--model', '/home/me/model.gguf', '--port', '8080'])).toBeNull();
    expect(parseRunner(7, [argv[0]!, '--model', argv[2]!])).toBeNull();
    expect(parseRunner(7, ['bash', '-c', argv.join(' ')])).toBeNull();
  });

  it('reads a generating slot and its speed', () => {
    const rates = new SlotRates();
    const raw = (decoded: number) => ({
      id: 1, n_ctx: 131072, is_processing: true, id_task: 38576, n_prompt_tokens: 8592 + decoded, n_prompt_tokens_processed: 6209, n_prompt_tokens_cache: 2383,
      params: { n_predict: 64000 }, next_token: [{ n_decoded: decoded }],
    });
    expect(toSlot(raw(1000), runner, 'm', rates, 0).tps).toBeNull();
    expect(toSlot(raw(1050), runner, 'm', rates, 2000)).toMatchObject({
      state: 'generating', contextUsed: 9642, promptTokens: 8592, promptDone: 8592, reused: 2383, output: 1050, maxOutput: 64000, tps: 25,
    });
  });

  it('measures each slot on its own counter, not as a share of the total', () => {
    const rates = new SlotRates();
    for (const key of ['a', 'b']) rates.add(key, 1, 'generating', 100, 0);
    expect(rates.add('a', 1, 'generating', 140, 2000)).toBe(20);
    expect(rates.add('b', 1, 'generating', 110, 2000)).toBe(5);
  });

  it('starts the speed over when the slot takes another task', () => {
    const rates = new SlotRates();
    rates.add('a', 1, 'generating', 500, 0);
    expect(rates.add('a', 1, 'generating', 600, 1000)).toBe(100);
    expect(rates.add('a', 2, 'generating', 700, 2000)).toBeNull();
  });

  it('reads a slot that is still on its prompt, and an idle one', () => {
    const reading = { id: 0, n_ctx: 4096, is_processing: true, id_task: 3, n_prompt_tokens: 1000, n_prompt_tokens_processed: 400, n_prompt_tokens_cache: 100, params: { n_predict: -1 }, next_token: [{ n_decoded: 0 }] };
    expect(toSlot(reading, runner, null, new SlotRates(), 0)).toMatchObject({ state: 'reading', promptDone: 500, promptTokens: 1000, contextUsed: 500, maxOutput: null });
    expect(toSlot({ ...reading, is_processing: false }, runner, null, new SlotRates(), 0)).toMatchObject({ state: 'idle', task: null, tps: null, contextMax: 4096 });
  });

  it('keeps the thinking level of a prompt, and nothing else of it', () => {
    const raw = { id: 0, is_processing: true, id_task: 3, prompt: '<|im_start|>user\nmy secret<|im_end|>\n<|im_start|>assistant\n<think>\n', generated: 'my secret' };
    const slot = (over: object, thinks?: { preset: string | null }) => toSlot({ ...raw, ...over }, runner, 'm', new SlotRates(), 0, thinks);
    expect(slot({}, { preset: 'off' }).thinking).toEqual({ level: 'on', visible: true, preset: 'off' });
    expect(JSON.stringify(slot({}, { preset: 'off' }))).not.toContain('secret');
    expect(slot({ prompt: 'my secret' }, { preset: 'high' }).thinking).toEqual({ level: null, visible: true, preset: 'high' });
    expect(slot({ prompt: undefined }, { preset: 'high' }).thinking).toEqual({ level: null, visible: false, preset: 'high' });
    // A model that does not think, unless its prompt shows that it does.
    expect(slot({ prompt: undefined }).thinking).toBeNull();
    expect(slot({ prompt: 'my secret' }).thinking).toBeNull();
    expect(slot({}).thinking).toEqual({ level: 'on', visible: true, preset: null });
    expect(JSON.stringify(slot({ is_processing: false }, { preset: 'high' }))).not.toContain('secret');
  });
});

describe('host', () => {
  it('reports what the chip does not have as missing, not zero', () => {
    expect(parseGpu('0, NVIDIA GB10, 92, 69, 57.43, [N/A], 2522, 3003, [N/A], [N/A], [N/A], P0, 580.196.07, 0000000F:01:00.0')).toEqual({
      index: 0, name: 'NVIDIA GB10', util: 92, temp: 69, power: 57.43, powerLimit: null, clock: 2522, clockMax: 3003, memUsed: null, memTotal: null,
      fan: null, pstate: 'P0', driver: '580.196.07', bus: '0000000F:01:00.0',
    });
    expect(parseGpu('NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.')).toBeNull();
  });

  it('sums up several cards, but not a total that one of them does not report', () => {
    const card = (index: number, util: number, power: string) => parseGpu(`${index}, RTX, ${util}, 50, ${power}, 300, 2000, 2500, 1024, 24576, 30, P2, 580, 0:0`)!;
    expect(summarize([])).toBeNull();
    expect(summarize([card(0, 10, '100'), card(1, 90, '[N/A]')])).toMatchObject({ name: 'RTX +1', util: 90, power: null, memUsed: 2 * 1024 ** 3, memTotal: 48 * 1024 ** 3 });
  });

  it('adds a process up over its cards and forgets it once it is no longer listed', () => {
    const memory = new GpuMemory();
    for (const line of ['7, GPU-a, 100', '7, GPU-b, 50', '8, GPU-a, [N/A]']) memory.push(line, 0);
    expect([memory.of(7, 1000), memory.of(8, 1000), memory.of(7, 60_000)]).toEqual([150 * 1024 ** 2, null, null]);
  });

  it('counts established clients of the port, by address', () => {
    const tables = [
      '   0: 0100007F:2CAA 0100007F:BE76 01 0 0',
      '   1: 0100007F:BE76 0100007F:2CAA 01 0 0', // the client end of the same connection
      '   0: 00000000000000000000000000000000:2CAA 00000000000000000000000000000000:0000 0A 0 0',
      '   1: 0000000000000000FFFF00000100007F:2CAA 0000000000000000FFFF00000100007F:C70A 01 0 0',
      '   2: 000080FE00000000FF565002BD69B1FE:2CAA 000080FE00000000FF565002BD69B1FE:C70A 01 0 0',
    ].join('\n');
    expect([...parseConnections(tables, 11434)]).toEqual([['127.0.0.1', 2], ['fe80::250:56ff:feb1:69bd', 1]]);
  });
});

describe('Ollama processes', () => {
  it('knows the server and its runners, and publishes only chosen settings', () => {
    expect(parseProcess(1, ['/usr/local/bin/ollama', 'serve', ''])).toMatchObject({ kind: 'server', settings: null });
    expect(parseProcess(1, ['ollama', 'run', 'm', 'a private prompt'])).toBeNull();
    const argv = ['/usr/lib/ollama/llama-server', '--model', `/m/blobs/${blob}`, '--port', '38621', '--api-key', 'secret', '-c', '524288', '-np', '4', '--cache-type-k', 'q8_0'];
    expect(parseProcess(7, argv)).toEqual({ pid: 7, kind: 'runner', runner, settings: 'ctx 512K, parallel 4, kv q8_0', modelsDir: '/m' });
  });

  it('reads CPU time past a program name with spaces and brackets', () => {
    const rest = 'S 1 2 2 0 -1 4194560 26089 601950 323 3354 1960 2538 35 479 20 0 17 0 1035 2625503232';
    expect(parseStat(`2186 (a) b (c)) ${rest}`)).toEqual({ ticks: 4498, started: 1035 });
    expect(parseStat('')).toBeNull();
  });

  it.runIf(process.platform === 'linux')('measures a live process, with no load on the first round', async () => {
    const reader = new ProcessReader();
    expect((await reader.read([process.pid])).get(process.pid)).toMatchObject({ cpu: null, memory: expect.any(Number), threads: expect.any(Number) });
    expect((await reader.read([process.pid])).get(process.pid)!.cpu).toBeGreaterThanOrEqual(0);
  });
});

describe('devices Ollama detected', () => {
  it('reads the line Ollama logs at its start', () => {
    const line =
      'time=2026-12-30T08:04:33.554+01:00 level=INFO source=types.go:32 msg="inference compute" id=0 filter_id=0 library=CUDA compute=12.1 name=CUDA0 description="NVIDIA GB10" libdirs=ollama,cuda_v13 driver=13.0 pci_id=000f:01:00.0 type=iGPU total="121.7 GiB" available="118.1 GiB"';
    expect(parseDevice(line)).toEqual({ library: 'CUDA', name: 'CUDA0', description: 'NVIDIA GB10', compute: '12.1', driver: '13.0', type: 'iGPU', total: '121.7 GiB' });
    expect(parseDevice('level=INFO msg="inference compute" id=cpu library=cpu compute="" name=cpu')).toMatchObject({ library: 'cpu', compute: null });
    expect(parseDevice('level=INFO msg="something else" library=CUDA')).toBeNull();
  });

  it("tells the unit's server from one in a container", () => {
    expect(inUnit('0::/system.slice/ollama.service\n', 'ollama')).toBe(true);
    expect(inUnit('0::/system.slice/docker-0a1b.scope\n', 'ollama.service')).toBe(false);
  });
});

describe('settings and slowdowns', () => {
  it('shows chosen server settings and never a proxy', () => {
    const line = 'time=x level=INFO msg="server config" env="map[HTTPS_PROXY:http://me:pw@proxy:3128 OLLAMA_HOST:http://0.0.0.0:11434 OLLAMA_KEEP_ALIVE:1h0m0s OLLAMA_KV_CACHE_TYPE: OLLAMA_MODELS:/m OLLAMA_ORIGINS:[* http://localhost] OLLAMA_NUM_PARALLEL:4]"';
    const parsed = parseConfig(line)!;
    expect(parsed).toEqual({ modelsDir: '/m', config: { OLLAMA_HOST: 'http://0.0.0.0:11434', OLLAMA_KEEP_ALIVE: '1h0m0s', OLLAMA_NUM_PARALLEL: '4', OLLAMA_ORIGINS: '* (any website)' } });
    expect(parseConfig('level=INFO msg="other"')).toBeNull();
  });

  it('publishes only known sampling settings, without float noise', () => {
    expect(samplingSettings({ temperature: 0.800000011920929, min_p: 0.004999999888, seed: 4294967295, stream: true, grammar: 'secret text', generation_prompt: 'x' })).toEqual({
      temperature: '0.8', min_p: '0.005', seed: 'random', stream: 'yes',
    });
    expect(samplingSettings(undefined)).toBeNull();
  });

  it('reads why a card is slowed down; being idle is no reason', () => {
    expect(parseThrottle('0, 0x0000000000000001, 593433655, 0, 0')).toEqual({ index: 0, throttle: { reasons: [], powerMs: 593433.655, heatMs: 0 } });
    expect(parseThrottle('1, 0x000000000000004C, 0, 1000, 2000')).toEqual({ index: 1, throttle: { reasons: ['power limit', 'heat'], powerMs: 0, heatMs: 3 } });
    expect(parseThrottle('Field "clocks_event_reasons.active" is not a valid field to query.')).toBeNull();
  });

  it('reads the unit, where an unset limit is not a number', () => {
    expect(parseService('NRestarts=2\nMemoryPeak=1024\n')).toEqual({ restarts: 2, peakMemory: 1024 });
    expect(parseService('NRestarts=0\nMemoryPeak=18446744073709551615\n')).toEqual({ restarts: 0, peakMemory: null });
  });
});

describe('today and alerts', () => {
  it('counts requests since midnight, by model, with the speed weighted by time', () => {
    const request = (at: number, model: string | null, output: number, writingMs: number | null, status: 'done' | 'stopped' = 'done') =>
      ({ ...sample.requests[0]!, at, model, status, prompt: 10, output, writingMs });
    const today = summarizeToday([request(5, 'a', 999, 1), request(10, 'a', 100, 1000), request(11, 'a', 300, 9000, 'stopped'), request(12, null, 50, null)], 10);
    expect(today).toMatchObject({ requests: 3, stopped: 1, prompt: 30, output: 450, tps: 40 });
    expect(today.models.map(({ model, requests, tps }) => [model, requests, tps])).toEqual([['a', 2, 40], [null, 1, null]]);
  });

  it('stays quiet when all is well, and at the power limit', () => {
    const host = structuredClone(sample.host!);
    expect(findAlerts(host, sample.models)).toEqual([]);
    host.gpus![0]!.throttle!.reasons = ['power limit'];
    expect(findAlerts(host, sample.models)).toEqual([]);
  });

  it('names heat, a model partly on the CPU, swap, a full disk and a restart', () => {
    const host = structuredClone(sample.host!);
    host.gpus![0]!.throttle!.reasons = ['heat'];
    host.swap!.used = 3 * 1024 ** 3;
    host.storage!.free = 10 * 1024 ** 3;
    host.service!.restarts = 1;
    host.processes![0]!.uptimeMs = 120_000;
    expect(findAlerts(host, [{ ...sample.models[0]!, size: 100, vram: 62 }])).toEqual([
      'GPU 0 slowed down: heat', 'mistral-5-nano:latest is only 62% on the GPU', 'swap in use: 3.0 GB', 'disk nearly full: 10 GB free', 'Ollama was restarted by systemd 2 min ago',
    ]);
  });
});

describe('model details', () => {
  it('keeps the facts, and only the length of the system prompt', () => {
    const detail = parseShow('m', {
      details: { family: 'llama', format: 'gguf' }, system: 'You are secret.', parameters: 'temperature                    1\nstop    "<|end|>"', requires: '0.40.25', license: '\n# Some License\ntext',
      model_info: { 'general.architecture': 'llama', 'llama.block_count': 41, 'llama.expert_count': 0, 'llama.context_length': 4096 }, thinking: { values: ['low', true], default: 'low' },
    });
    expect(detail).toMatchObject({ layers: 41, experts: null, maxContext: 4096, parameters: ['temperature 1', 'stop "<|end|>"'], thinking: ['low', 'on'], license: '# Some License', systemPrompt: 15 });
    expect(JSON.stringify(detail)).not.toContain('secret');
  });
});

describe('numberOf', () => {
  it('reads what /proc and systemctl print, and only the whole name', () => {
    const text = 'MemTotalOther: 1 kB\nMemTotal:       1000 kB\npgpgin 20\nThreads:\t9\nNRestarts=3\nMemoryPeak=[not set]\n';
    expect(['MemTotal', 'pgpgin', 'Threads', 'NRestarts', 'MemoryPeak', 'Mem'].map((name) => numberOf(text, name))).toEqual([1000, 20, 9, 3, null, null]);
  });
});

describe('command', () => {
  it('gives a full path, whatever the PATH says', () => {
    vi.stubEnv('PATH', '/tmp/elsewhere');
    expect(command('sh')).toMatch(/^\/(usr\/bin|bin|run\/current-system\/sw\/bin)\/sh$/);
    expect(command('no-such-command')).toBe('/usr/bin/no-such-command');
    vi.unstubAllEnvs();
  });
});
