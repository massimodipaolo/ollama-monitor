// A made-up Ollama machine, used by the README screenshots.
import { HISTORY_LENGTH } from '../src/collect/collector.js';
import { summarize } from '../src/collect/host.js';
import { findAlerts, summarizeToday } from '../src/collect/today.js';
import type { AvailableModel, GpuCard, Host, HttpRecord, LogLine, Model, RequestRecord, Slot, Snapshot } from '../src/types.js';

/** The moment the data describes: run with the clock set to it. */
export const NOW = Date.UTC(2026, 11, 15, 14, 32, 10);
const SECOND = 1000, MIN = 60 * SECOND, HOUR = 60 * MIN;
const GIB = 1024 ** 3;
const iso = (at: number) => new Date(at).toISOString();

/** The same numbers at every run, so that the images only change with the interface. */
let seed = 7;
const random = (from: number, to: number) => {
  seed = (seed * 48271) % 0x7fffffff;
  return from + (seed / 0x7fffffff) * (to - from);
};
const whole = (from: number, to: number) => Math.floor(random(from, to + 1));

/** A wavy series of the last two minutes that ends at `end`. */
const wave = (end: number, swing: number, phase: number) =>
  Array.from({ length: HISTORY_LENGTH }, (_, i) => {
    const left = HISTORY_LENGTH - 1 - i;
    return Math.max(0, end + swing * (Math.sin(i / 5 + phase) * 0.6 + Math.sin(i / 1.9 + phase * 2) * 0.4) * Math.min(1, left / 5));
  });

// ---------- models ----------

const CHAT = 'gpt-oss:20b', CODE = 'qwen3-coder:30b';

const available = ([
  [CHAT, 13.8, '20.9B', 'MXFP4', 131072, ['tools', 'thinking'], '2026-12-11'],
  [CODE, 18.6, '30.5B', 'Q4_K_M', 262144, ['tools'], '2026-12-09'],
  ['gemma3:27b', 17.4, '27.4B', 'Q4_K_M', 131072, ['vision'], '2026-12-02'],
  ['mistral-small3.2:24b', 15.2, '24.0B', 'Q4_K_M', 131072, ['vision', 'tools'], '2026-11-24'],
  ['gpt-oss:120b', 65.4, '116.8B', 'MXFP4', 131072, ['tools', 'thinking'], '2026-11-18'],
  ['llama3.3:70b', 42.5, '70.6B', 'Q4_K_M', 131072, ['tools'], '2026-11-03'],
  ['deepseek-r1:32b', 19.9, '32.8B', 'Q4_K_M', 131072, ['thinking'], '2026-10-27'],
  ['qwen3:8b', 5.2, '8.2B', 'Q4_K_M', 40960, ['tools', 'thinking'], '2026-10-20'],
  ['phi4:14b', 9.1, '14.7B', 'Q4_K_M', 16384, [], '2026-10-06'],
  ['llama3.2:3b', 2, '3.2B', 'Q4_K_M', 131072, ['tools'], '2026-09-15'],
  ['nomic-embed-text:latest', 0.274, '137M', 'F16', 2048, ['embedding'], '2026-09-01'],
] as const).map(([name, size, params, quant, maxContext, capabilities, day]): AvailableModel => ({
  name, size: size * 1e9, params, quant, maxContext, modifiedAt: `${day}T09:15:00Z`,
  capabilities: [...(name.includes('embed') ? [] : ['completion']), ...capabilities],
}));

const loaded = (name: string, size: number, context: number, unloadsIn: number): Model => {
  const { params, quant } = available.find((model) => model.name === name)!;
  return { name, size: size * GIB, vram: size * GIB, context, params, quant, expiresAt: iso(NOW + unloadsIn) };
};
const models = [loaded(CHAT, 17.2, 131072, 59 * MIN), loaded(CODE, 21.3, 65536, 58 * MIN)];

// ---------- running now ----------

const slot = (pid: number, id: number, model: string, contextMax: number, running?: Partial<Slot>): Slot => ({
  key: `${pid}:${id}`, id, model, contextMax, state: 'idle', task: null, contextUsed: null, promptTokens: null, promptDone: null, reused: null, output: null, maxOutput: null, tps: null, ...running,
});
const writing = (task: number, prompt: number, reused: number, output: number, maxOutput: number | null, tps: number): Partial<Slot> => ({
  state: 'generating', task, contextUsed: prompt + output, promptTokens: prompt, promptDone: prompt, reused, output, maxOutput, tps,
  elapsedMs: ((prompt - reused) / 2900 + output / tps) * SECOND,
});
const slots = [
  slot(41207, 0, CHAT, 131072, writing(9120, 38_412, 31_744, 1840, 4096, 71.4)),
  slot(41207, 1, CHAT, 131072, writing(9134, 6204, 2048, 412, null, 68.9)),
  slot(41207, 2, CHAT, 131072, { state: 'reading', task: 9131, contextUsed: 57_344, promptTokens: 84_180, promptDone: 57_344, reused: 0, output: 0, maxOutput: 8192, tps: 3120, elapsedMs: 18_400 }),
  slot(41207, 3, CHAT, 131072),
  slot(41388, 0, CODE, 65536, writing(2214, 21_930, 18_432, 3105, 8192, 58.2)),
  slot(41388, 1, CODE, 65536),
];
const speed = (state: Slot['state']) => slots.reduce((sum, own) => sum + (own.state === state ? own.tps ?? 0 : 0), 0);

// ---------- finished today ----------

const requests: RequestRecord[] = [];
const http: HttpRecord[] = [];
const CLIENTS = ['192.0.2.21', '192.0.2.21', '192.0.2.34', '127.0.0.1'];
const goDuration = (ms: number) => (ms < SECOND ? `${ms.toFixed(1)}ms` : ms < MIN ? `${(ms / SECOND).toFixed(1)}s` : `${Math.floor(ms / MIN)}m${Math.floor((ms % MIN) / SECOND)}s`);

/** When the task after this one starts on each slot, by model: a slot runs one at a time. Filled from the newest back. */
const nextStart = new Map([CHAT, CODE].map((model) => [model, slots.filter((own) => own.model === model).map((own) => NOW - (own.elapsedMs ?? 0))]));

let chatTask = 9119, codeTask = 2213;
let next = NOW - 7 * SECOND;
while (next > NOW - 7 * HOUR) {
  const chat = random(0, 1) < 0.7;
  const stopped = random(0, 1) < 0.07;
  const prompt = whole(900, chat ? 42_000 : 30_000);
  const reused = Math.floor(prompt * random(0, 0.9));
  const output = whole(120, stopped ? 900 : 2600);
  const tps = chat ? random(66, 92) : random(54, 71);
  const promptTps = random(2600, 3400);
  const readingMs = ((prompt - reused) / promptTps) * SECOND;
  const writingMs = (output / tps) * SECOND;
  const durationMs = readingMs + writingMs + random(20, 90);
  const starts = nextStart.get(chat ? CHAT : CODE)!;
  const free = starts.flatMap((start, id) => (start > next ? [id] : []));
  const id = free.length ? free[whole(0, free.length - 1)]! : starts.indexOf(Math.max(...starts));
  const at = Math.min(next, starts[id]! - 5);
  starts[id] = at - durationMs;
  requests.push({
    at, slot: id, task: chat ? chatTask : codeTask, model: chat ? CHAT : CODE, status: stopped ? 'stopped' : 'done',
    prompt, reused, output, tps, promptTps, durationMs, readingMs, writingMs,
  });
  if (chat) chatTask -= whole(2, 9);
  else codeTask -= whole(2, 9);
  const client = CLIENTS[whole(0, 3)]!;
  http.push({ at: at + 2, status: 200, duration: goDuration(durationMs + 40), client, method: 'POST', path: chat ? '/v1/chat/completions' : '/api/chat' });
  if (random(0, 1) < 0.2) {
    const missing = random(0, 1) < 0.3;
    http.push({ at: at - 4 * SECOND, status: missing ? 404 : 200, duration: goDuration(random(1, 60)), client, method: missing ? 'POST' : 'GET', path: missing ? '/api/show' : '/v1/models' });
  }
  next = at - random(9, 140) * SECOND;
}
http.sort((a, b) => b.at - a.at);

// ---------- log ----------

const pad = (value: number | string, width: number) => String(value).padStart(width);
const line = (name: string, id: number, task: number, text: string) => `slot ${pad(name, 12)}: id ${pad(id, 2)} | task ${task} | ${text}`;
const timing = (label: string, ms: number, count: number) =>
  `${pad(label, 16)} time = ${pad(ms.toFixed(2), 10)} ms / ${pad(count, 5)} tokens (${pad((ms / count).toFixed(2), 8)} ms per token, ${pad(((count / ms) * SECOND).toFixed(2), 8)} tokens per second)`;
const launched = (at: number, id: number, task: number): LogLine => ({ at, text: line('launch_slot_', id, task, 'processing task, is_child = 0') });

const warning = `time=${iso(NOW - 41 * SECOND)} level=WARN source=runner.go:153 msg="truncating input prompt" limit=65536 prompt=71204 keep=4 new=65536`;
const logs: LogLine[] = [
  ...requests.slice(0, 40).flatMap(({ at, slot: id, task, status, prompt, reused, output, readingMs, writingMs, durationMs }): LogLine[] => [
    launched(at - durationMs, id, task),
    ...(status === 'stopped'
      ? [{ at: at - 1, text: `srv          stop: cancel task, id_task = ${task}` }]
      : [
          { at: at - 1, text: line('print_timing', id, task, timing('prompt eval', readingMs!, prompt! - reused!)) },
          { at: at - 1, text: line('print_timing', id, task, timing('eval', writingMs!, output!)) },
        ]),
    { at, text: line('release', id, task, `stop processing: n_tokens = ${prompt! + output!}, truncated = 0`) },
  ]),
  ...http.slice(0, 40).map(({ at, status, duration, client, method, path }): LogLine => ({
    at, text: `[GIN] ${iso(at).slice(0, 10).replaceAll('-', '/')} - ${iso(at).slice(11, 19)} | ${status} | ${pad(duration, 12)} | ${pad(client, 15)} | ${method.padEnd(8)} "${path}"`,
  })),
  ...slots.filter((own) => own.task !== null).map((own) => launched(NOW - own.elapsedMs!, own.id, own.task!)),
  { at: NOW - 41 * SECOND, text: warning },
].sort((a, b) => a.at - b.at);

// ---------- hardware ----------

const card = (index: number, util: number, temp: number, power: number, clock: number, memUsed: number, fan: number, bus: string): GpuCard => ({
  index, name: 'NVIDIA GeForce RTX 4090', util, temp, power, powerLimit: 450, clock, clockMax: 3105, memUsed: memUsed * GIB, memTotal: 24564 * 1024 ** 2, fan, pstate: 'P2',
  driver: '580.95.05', bus, throttle: { reasons: [], powerMs: 0, heatMs: 0 },
});
const gpus = [card(0, 96, 71, 338, 2640, 17.9, 62, '00000000:01:00.0'), card(1, 88, 66, 301, 2685, 21.9, 55, '00000000:41:00.0')];
const gpu = summarize(gpus)!;
const detected = (index: number) => ({ library: 'CUDA', name: `CUDA${index}`, description: 'NVIDIA GeForce RTX 4090', compute: '8.9', driver: '13.0', type: 'discrete', total: '24.0 GiB' });

const host: Host = {
  name: 'gpu-01', gpu, gpus, detected: gpus.map(({ index }) => detected(index)),
  cpu: { load: 14.2, threads: 32 }, mem: { used: 21.6 * GIB, total: 125.7 * GIB }, disk: { read: 1.2e6, write: 3.4e6 }, swap: { used: 0, total: 8 * GIB }, loadAverage: [4.12, 3.87, 3.4],
  storage: { free: 812 * GIB, total: 1832 * GIB, models: available.reduce((sum, model) => sum + model.size!, 0) }, service: { restarts: 0, peakMemory: 11.2 * GIB },
  config: { OLLAMA_KEEP_ALIVE: '1h0m0s', OLLAMA_NUM_PARALLEL: '4' },
  processes: [
    { pid: 1874, kind: 'server', model: null, cpu: 3, memory: 0.1 * GIB, gpuMemory: null, threads: 28, uptimeMs: 76 * HOUR, settings: null },
    { pid: 41207, kind: 'runner', model: CHAT, cpu: 118, memory: 1.9 * GIB, gpuMemory: 17.4 * GIB, threads: 41, uptimeMs: 7.2 * HOUR, settings: 'ctx 512K, parallel 4, kv q8_0, flash on' },
    { pid: 41388, kind: 'runner', model: CODE, cpu: 104, memory: 2.3 * GIB, gpuMemory: 21.4 * GIB, threads: 41, uptimeMs: 6.8 * HOUR, settings: 'ctx 128K, parallel 2, kv q8_0, flash on' },
  ],
};

export const sample: Snapshot = {
  schema: 1, mode: 'full', at: NOW, ollama: { url: 'http://127.0.0.1:11434', up: true, version: '0.40.26' },
  models, available, slots,
  connections: { total: 7, clients: [{ address: '192.0.2.21', count: 4 }, { address: '192.0.2.34', count: 2 }, { address: '127.0.0.1', count: 1 }] },
  rates: { gen: speed('generating'), prompt: speed('reading') },
  requests: requests.slice(0, 100), today: summarizeToday(requests, Date.UTC(2026, 11, 15)), alerts: findAlerts(host, models),
  http: http.slice(0, 100), logs: logs.slice(-200), problems: [{ at: NOW - 41 * SECOND, firstAt: NOW - 41 * SECOND, count: 1, text: warning }],
  host,
  history: {
    gen: wave(speed('generating'), 70, 1), prompt: wave(speed('reading'), 900, 2), gpu: wave(gpu.util!, 9, 3).map((value) => Math.min(100, value)), mem: wave(gpu.memUsed!, 0.3 * GIB, 4),
    temp: wave(gpu.temp!, 5, 5), power: wave(gpu.power!, 90, 6), cpu: wave(14.2, 8, 7), disk: wave(1.2e6, 2e6, 8), conns: wave(7, 3, 9).map(Math.round),
  },
  notes: [],
};
