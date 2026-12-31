import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Collector, HISTORY_LENGTH } from '../src/collect/collector.js';
import { DeviceFinder } from '../src/collect/devices.js';
import { HostReader, readConnections } from '../src/collect/host.js';
import { followJournal, JournalParser, type Journal } from '../src/collect/journal.js';
import { AvailableModels, BlobNames, ModelDetails, readOllama } from '../src/collect/ollama.js';
import { findProcesses, ProcessReader } from '../src/collect/processes.js';
import { SlowReader } from '../src/collect/service.js';
import type { Snapshot } from '../src/types.js';
import { BLOB, fakeMachine, RUNNER_PID, SERVER_PID, statLine, type Machine } from './machine.js';

vi.mock('node:fs/promises', async (original) => (await import('./machine.js')).withFakeProc(await original()));
vi.mock('../src/collect/commands.js', async () => (await import('./machine.js')).fakeCommands);

let machine: Machine;
const started: { stop(): void }[] = [];
const stopLater = <T extends { stop(): void }>(own: T) => {
  started.push(own);
  return own;
};
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 20 });

beforeEach(async () => {
  machine = await fakeMachine();
});
afterEach(async () => {
  for (const own of started.splice(0)) own.stop();
  vi.useRealTimers();
  await machine.close();
});

describe('Collector', () => {
  const collect = () => stopLater(new Collector({ ollamaUrl: machine.url, unit: 'ollama', intervalMs: 100 }));
  const shows = (collector: Collector, expected: object) => eventually(() => expect(collector.snapshot).toMatchObject(expected));

  it('puts everything the machine tells into one snapshot', async () => {
    const collector = collect();
    expect(collector.snapshot).toBeNull();
    await collector.start();
    await collector.ready;
    await shows(collector, {
      mode: 'full',
      ollama: { up: true, version: '0.40.26' },
      models: [{ name: 'chat:7b', context: 4096, params: '7B', load: { layersOnGpu: 33, tookMs: 1500 } }],
      available: [{ name: 'chat:7b' }, { name: 'other:3b' }],
      slots: [{ id: 0, model: 'chat:7b', state: 'generating', task: 11, promptTokens: 500, tps: expect.any(Number), elapsedMs: expect.any(Number) }, { id: 1, state: 'idle', elapsedMs: null }],
      connections: { total: 1, clients: [{ address: '192.0.2.21', count: 1 }] },
      requests: [{ task: 10, model: 'chat:7b', status: 'done', prompt: 70, output: 100, tps: 50 }],
      today: { requests: 1, output: 100, models: [{ model: 'chat:7b' }] },
      http: [{ path: '/api/chat', client: '192.0.2.21' }],
      host: {
        gpu: { name: 'Test GPU', util: 90 }, gpus: [{ throttle: { reasons: ['power limit'], powerMs: 5 } }],
        detected: [{ library: 'CUDA', description: 'Test GPU' }], config: { OLLAMA_KEEP_ALIVE: '1h0m0s' },
        service: { restarts: 1, peakMemory: 4096 }, storage: { models: 900, free: expect.any(Number) },
        processes: [{ pid: SERVER_PID, kind: 'server', model: null }, { pid: RUNNER_PID, kind: 'runner', model: 'chat:7b', gpuMemory: 512 * 1024 ** 2, settings: 'ctx 8K, parallel 2' }],
      },
      notes: [],
    });
    const { rates, slots, alerts } = collector.snapshot!;
    expect(slots![0]!.elapsedMs).toBeGreaterThanOrEqual(3000);
    expect(rates.gen).toBe(slots![0]!.tps);
    expect(rates.gen).toBeGreaterThan(0);
    expect(alerts).toEqual(['Ollama was restarted by systemd 10 min ago']);
  });

  it('tells the thinking level once the runner shows its prompts, but never a prompt', async () => {
    const collector = collect();
    await collector.start();
    expect(collector.snapshot!.slots).toMatchObject([{ thinking: { level: null, visible: false, preset: 'high' } }, { state: 'idle' }]);
    // Longer than any other answer may be: the texts of all slots come with each reading.
    machine.slot.prompt = `<s>[SYSTEM_PROMPT]${'my secret '.repeat(900_000)}[/SYSTEM_PROMPT][MODEL_SETTINGS]{"reasoning_effort": "low"}[/MODEL_SETTINGS][INST]my secret[/INST]`;
    await shows(collector, { slots: [{ thinking: { level: 'low', visible: true, preset: 'high' } }, {}], notes: [] });
    expect(JSON.stringify(collector.snapshot)).not.toContain('secret');
  });

  it('asks Ollama sparingly, because each call is a line in its log', async () => {
    const collector = collect();
    let rounds = 0;
    collector.subscribe(() => rounds++);
    await collector.start();
    await eventually(() => expect(rounds).toBeGreaterThan(5));
    expect(machine.asked.filter((path) => path === '/api/ps')).toHaveLength(1);
    expect(machine.asked.filter((path) => path === '/api/tags')).toHaveLength(1);
    expect(machine.asked.filter((path) => path.startsWith('/api/show'))).toHaveLength(1);
  });

  it('tells its listeners of each round until they leave or it stops', async () => {
    const collector = collect();
    const seen: Snapshot[] = [];
    const leave = collector.subscribe((snapshot) => seen.push(snapshot));
    await collector.start();
    expect(seen).toEqual([collector.snapshot]);
    leave();
    const others = vi.fn();
    collector.subscribe(others);
    await eventually(() => expect(others).toHaveBeenCalledTimes(2));
    expect(seen).toHaveLength(1);
    collector.stop();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(others.mock.calls.length).toBeLessThanOrEqual(3); // at most the round that was under way
  });

  it('gives details of the models it knows and asks Ollama nothing about others', async () => {
    const collector = collect();
    expect(await collector.model('chat:7b')).toBeNull(); // no reading yet
    await collector.start();
    expect(await collector.model('chat:7b')).toMatchObject({ name: 'chat:7b', layers: 32 });
    expect(await collector.model('other:3b')).toMatchObject({ name: 'other:3b' });
    expect(await collector.model('../secret')).toBeNull();
    expect(machine.asked).not.toContain('/api/show ../secret');
  });

  it('notices a model that is unloaded, without waiting for the next question to Ollama', async () => {
    const collector = collect();
    await collector.start();
    expect(collector.snapshot!.models).toHaveLength(1);
    machine.remove(`proc/${RUNNER_PID}`);
    machine.api['/api/ps'] = { models: [] };
    await shows(collector, { models: [], slots: null, rates: { gen: null, prompt: null } });
    // The finished request keeps the name of its model.
    await shows(collector, { requests: [{ model: 'chat:7b' }] });
  });

  it('says why something is missing', async () => {
    machine.startRunner(RUNNER_PID, 'http://127.0.0.1:1');
    (machine.api['/api/ps'] as { models: object[] }).models.push({ name: 'elsewhere:1b' });
    const collector = collect();
    await collector.start();
    expect(collector.snapshot!.slots).toBeNull();
    expect(collector.snapshot!.notes).toEqual(['1 model runner(s) did not report slots', 'Some loaded models use a runner that does not report slots']);
  });

  it('goes on without Ollama and without the commands', async () => {
    machine.useCommands(false);
    delete machine.api['/api/version'];
    const collector = collect();
    await collector.start();
    await collector.ready;
    await eventually(() => expect(collector.snapshot!.notes).toHaveLength(3));
    expect(collector.snapshot!.notes).toEqual([
      `Ollama does not answer at ${machine.url}`, expect.stringContaining('Journal of unit "ollama" is not readable'), 'No GPU readings: nvidia-smi is not available',
    ]);
    expect(collector.snapshot).toMatchObject({ ollama: { up: false }, models: [], available: null, today: null, host: { gpu: null, gpus: [], mem: { total: 1000 * 1024 } } });
  });

  it('keeps only the last readings for the charts', async () => {
    const collector = collect();
    await collector.start();
    const { gpu } = collector.snapshot!.history;
    gpu.splice(0, gpu.length, ...Array.from({ length: HISTORY_LENGTH }, (_, i) => -i));
    await eventually(() => expect(gpu[0]).toBeLessThanOrEqual(-2)); // two rounds later
    expect(gpu).toHaveLength(HISTORY_LENGTH);
  });
});

describe('HostReader', () => {
  it('measures load and disk between two rounds', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const host = new HostReader();
    expect(await host.read()).toMatchObject({
      gpu: null, cpu: { load: null }, disk: { read: null, write: null }, mem: { used: 600 * 1024, total: 1000 * 1024 }, swap: { used: 50 * 1024, total: 200 * 1024 },
    });
    vi.setSystemTime(1_002_000);
    machine.write('proc/stat', 'cpu  150 0 150 750 150 0 0 0 0 0\n');
    machine.write('proc/vmstat', 'pgpgin 1010\npgpgout 2004\n');
    expect(await host.read()).toMatchObject({ cpu: { load: 50 }, disk: { read: 5 * 1024, write: 2 * 1024 } });
  });

  it('reports nothing instead of zero when /proc is closed', async () => {
    machine.remove('proc');
    const host = new HostReader();
    await host.read();
    expect(await host.read()).toMatchObject({ cpu: { load: null }, mem: { used: null, total: null }, swap: { used: null, total: null }, disk: { read: null } });
    expect(await readConnections(80)).toEqual(new Map());
  });

  it('tries nvidia-smi again later, and drops a card that is no longer reported', async () => {
    machine.useCommands(false);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const host = stopLater(new HostReader());
    host.start();
    await eventually(() => expect(host.gpuError).toContain('nvidia-smi is not available'));
    machine.useCommands(true);
    vi.advanceTimersByTime(15_000);
    await eventually(() => expect(host.gpuError).toBeNull());
    expect((await host.read()).gpus).toMatchObject([{ name: 'Test GPU', util: 90 }]);
    vi.setSystemTime(Date.now() + 6000);
    expect((await host.read()).gpus).toEqual([]);
  });
});

describe('followJournal', () => {
  const follow = (parser: JournalParser, onError: (message: string | null) => void = () => {}): Journal => stopLater(followJournal('ollama', 1_700_000_000_000, parser, onError));
  const calls = () => readFileSync(join(machine.root, 'bin/journalctl.calls'), 'utf8').trim().split('\n');

  it('reads the past, then goes on right after its last line', async () => {
    const parser = new JournalParser();
    await follow(parser).ready;
    expect(parser.requests).toHaveLength(1);
    expect(parser.loads.has(BLOB)).toBe(true);
    await eventually(() => expect(parser.http).toHaveLength(1));
    expect(calls()[0]).toContain('-u ollama -o json --output-fields=MESSAGE --no-pager --since @1700000000 --grep');
    expect(calls()[1]).toContain('-f --no-tail --after-cursor=past-7');
  });

  it('starts with recent lines when the past has none', async () => {
    machine.write('bin/history', '');
    const parser = new JournalParser();
    await follow(parser).ready;
    await eventually(() => expect(parser.http).toHaveLength(1));
    expect(calls()[1]).toMatch(/-f -n 5000$/);
  });

  it('says that the journal is not readable, and tries again', async () => {
    machine.useCommands(false);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let error: string | null = null;
    const parser = new JournalParser();
    await follow(parser, (message) => (error = message)).ready;
    await eventually(() => expect(error).toMatch(/^Journal of unit "ollama" is not readable: .*ENOENT/));
    machine.useCommands(true);
    vi.advanceTimersByTime(5000);
    await eventually(() => expect(parser.http).toHaveLength(1));
    expect(error).toBeNull();
  });
});

describe('DeviceFinder', () => {
  it('reads what the server of the unit logged at its start, once', async () => {
    const finder = new DeviceFinder('ollama');
    await finder.update([SERVER_PID]);
    await eventually(() => expect(finder.devices).toMatchObject([{ library: 'CUDA' }]));
    expect(finder).toMatchObject({ config: { OLLAMA_KEEP_ALIVE: '1h0m0s' }, modelsDir: `${machine.root}/models` });
    await finder.update([SERVER_PID]);
    expect(readFileSync(join(machine.root, 'bin/journalctl.calls'), 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('starts over for a new server, and leaves one outside the unit alone', async () => {
    const finder = new DeviceFinder('ollama');
    await finder.update([SERVER_PID]);
    await eventually(() => expect(finder.devices).not.toBeNull());
    machine.addProcess(101, ['ollama', 'serve']);
    machine.write('bin/start-101', 'level=INFO msg="inference compute" id=cpu library=cpu name=cpu\n');
    await finder.update([101]);
    expect(finder.devices).toBeNull();
    await eventually(() => expect(finder.devices).toMatchObject([{ library: 'cpu' }]));
    machine.write('proc/101/cgroup', '0::/system.slice/docker-1.scope\n');
    await finder.update([101]);
    expect(finder).toMatchObject({ devices: null, config: null, modelsDir: null });
  });

  it('asks again after a while when the server has not logged its devices yet', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    machine.write(`bin/start-${SERVER_PID}`, '');
    const finder = new DeviceFinder('ollama');
    const calls = () => readFileSync(join(machine.root, 'bin/journalctl.calls'), 'utf8').trim().split('\n').length;
    await finder.update([SERVER_PID]);
    await eventually(() => expect(calls()).toBe(1));
    machine.write(`bin/start-${SERVER_PID}`, 'level=INFO msg="inference compute" library=CUDA\n');
    await finder.update([SERVER_PID]); // too early
    vi.setSystemTime(Date.now() + 15_000);
    await finder.update([SERVER_PID]);
    await eventually(() => expect(finder.devices).toHaveLength(1));
    expect(calls()).toBe(2);
  });
});

describe('SlowReader', () => {
  it('measures the files of the models, and asks again only after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const slow = new SlowReader('ollama');
    const dir = `${machine.root}/models`;
    slow.update(dir);
    await eventually(() => expect(slow).toMatchObject({ service: { restarts: 1, peakMemory: 4096 }, storage: { models: 900, total: expect.any(Number) } }));
    machine.write('models/blobs/sha256-b', 'x'.repeat(100));
    machine.write('bin/unit', 'NRestarts=2\nMemoryPeak=[not set]\n');
    slow.update(dir);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(slow.service!.restarts).toBe(1);
    vi.setSystemTime(Date.now() + 60_000);
    slow.update(dir);
    await eventually(() => expect(slow).toMatchObject({ service: { restarts: 2, peakMemory: null }, storage: { models: 1000 } }));
  });

  it('knows the disk of a directory it cannot read, and does without systemd', async () => {
    const slow = new SlowReader('ollama');
    slow.update(`${machine.root}/closed/models`);
    await eventually(() => expect(slow.storage).toEqual({ free: expect.any(Number), total: expect.any(Number), models: null }));
    await eventually(() => expect(slow.service).not.toBeNull());
    machine.useCommands(false);
    slow.update(null);
    await eventually(() => expect(slow.service).toBeNull());
  });
});

describe('processes', () => {
  it('finds the server first, then its runners, and nothing else', async () => {
    machine.addProcess(50, ['ollama', 'runner', '--parallel', '3']);
    expect((await findProcesses()).map(({ pid, kind, settings }) => [pid, kind, settings])).toEqual([
      [SERVER_PID, 'server', null], [50, 'runner', 'parallel 3'], [RUNNER_PID, 'runner', 'ctx 8K, parallel 2'],
    ]);
  });

  it('reads memory, age and load, and skips a process that has ended', async () => {
    const reader = new ProcessReader();
    expect(await reader.read([SERVER_PID, 999])).toEqual(new Map([[SERVER_PID, { cpu: null, memory: 2048 * 1024, threads: 9, uptimeMs: 600_000 }]]));
    machine.write(`proc/${SERVER_PID}/stat`, statLine(SERVER_PID, 600, 40_000));
    expect((await reader.read([SERVER_PID])).get(SERVER_PID)!.cpu).toBeGreaterThan(0);
    // The same number for another process: its CPU time cannot be compared.
    machine.write(`proc/${SERVER_PID}/stat`, statLine(SERVER_PID, 700, 50_000));
    expect((await reader.read([SERVER_PID])).get(SERVER_PID)).toMatchObject({ cpu: null, uptimeMs: 500_000 });
  });
});

describe('what Ollama answers', () => {
  it('leaves what it does not say as missing', async () => {
    machine.api['/api/ps'] = { models: [{ name: 'bare' }] };
    machine.api['/api/version'] = {};
    expect(await readOllama(machine.url)).toEqual({
      up: true, version: null, digests: new Map([['bare', 'bare']]), models: [{ name: 'bare', size: null, vram: null, context: null, params: null, quant: null, expiresAt: null }],
    });
    machine.api['/api/ps'] = {};
    expect((await readOllama(machine.url)).models).toEqual([]);
  });

  it('asks for the weights file of a model until it is told, then never again', async () => {
    const names = new BlobNames(machine.url);
    const digests = new Map([['chat:7b', 'd1']]);
    const show = machine.api['/api/show'];
    delete machine.api['/api/show'];
    expect(await names.resolve(digests)).toEqual(new Map());
    machine.api['/api/show'] = show;
    expect(await names.resolve(digests)).toEqual(new Map([[BLOB, 'chat:7b']]));
    await names.resolve(digests);
    expect(machine.asked).toHaveLength(2);
    machine.api['/api/show'] = { modelfile: 'FROM somewhere else' };
    expect(await names.resolve(new Map([['remote', 'd2']]))).toEqual(new Map());
  });

  it('keeps the last list of models while Ollama does not answer', async () => {
    const library = new AvailableModels(machine.url, 0, 0);
    expect(await library.read()).toHaveLength(2);
    delete machine.api['/api/tags'];
    expect(await library.read()).toHaveLength(2);
    expect(await new AvailableModels(machine.url).read()).toBeNull();
  });

  it('keeps the details of a model until models change', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const details = new ModelDetails(machine.url);
    const first = await details.read('chat:7b');
    expect(await details.read('chat:7b', 999_000)).toBe(first);
    expect(await details.read('chat:7b', 1_000_001)).not.toBe(first);
    vi.setSystemTime(2_000_000);
    await details.read('chat:7b');
    expect(machine.asked).toHaveLength(3);
    delete machine.api['/api/show'];
    await expect(details.read('gone')).rejects.toThrow('404');
  });
});
