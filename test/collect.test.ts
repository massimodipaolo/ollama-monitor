import { describe, expect, it } from 'vitest';
import { inUnit, parseDevice } from '../src/collect/devices.js';
import { GpuMemory, parseConnections, parseGpu, summarize } from '../src/collect/host.js';
import { parseProcess, parseStat, ProcessReader } from '../src/collect/processes.js';
import { parseRunner, SlotRates, toSlot } from '../src/collect/runners.js';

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
    expect(parseProcess(7, argv)).toEqual({ pid: 7, kind: 'runner', runner, settings: 'ctx 512K, parallel 4, kv q8_0' });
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
