import { emptyHistory, type Slot, type Snapshot } from '../src/types.js';

const slot = (id: number, over: Partial<Slot> = {}): Slot => ({
  key: `7:${id}`, id, model: 'mistral-5-nano:latest', state: 'generating', task: 100 + id, contextUsed: 28100, contextMax: 131072,
  promptTokens: 14482, promptDone: 14482, reused: 0, output: 13618, maxOutput: 64000, tps: 25, elapsedMs: 552_000, settings: { temperature: '0', top_k: '40', seed: '7' },
  thinking: { level: 'low', visible: true, preset: 'high' }, ...over,
});

const idle: Partial<Slot> = { state: 'idle', task: null, contextUsed: null, promptTokens: null, promptDone: null, reused: null, output: null, maxOutput: null, tps: null, elapsedMs: null, settings: null, thinking: null };

export const sample: Snapshot = {
  schema: 1,
  mode: 'full',
  at: 1_798_482_158_614,
  ollama: { url: 'http://127.0.0.1:11434', up: true, version: '0.40.26' },
  models: [{ name: 'mistral-5-nano:latest', size: 53397904424, vram: 53397904424, context: 131072, params: '98.5B', quant: 'Q4_K_M', expiresAt: null,
    load: {
      at: 1_798_481_000_000, tookMs: 8300, layersOnGpu: 42, layers: 42,
      gpu: { weights: 50779274609, context: 3082163323, compute: 1820401336 }, cpu: { weights: 452984832, context: 0, compute: 666957251 },
    },
  }],
  today: {
    since: 1_798_412_400_000, requests: 30, stopped: 15, prompt: 210_330, output: 417_435, tps: 23.3,
    models: [{ model: 'mistral-5-nano:latest', requests: 30, stopped: 15, prompt: 210_330, output: 417_435, tps: 23.3 }],
  },
  alerts: [],
  problems: [{ at: 1_798_481_835_309, firstAt: 1_798_470_000_000, count: 26, text: 'time=x level=WARN msg="careful"' }],
  available: Array.from({ length: 20 }, (_, i) => ({
    name: i ? `gemma4:${i}b` : 'mistral-5-nano:latest', size: 53016193953 - i * 1e9, params: '98.5B', quant: 'Q4_K_M', maxContext: 1048576,
    capabilities: ['completion', 'vision', 'tools', 'thinking'], modifiedAt: '2026-12-28T09:22:44.773615432+01:00',
  })),
  slots: [slot(0), slot(1), slot(2, { state: 'reading', output: 0, tps: 1300, promptDone: 7000, contextUsed: 7000 }), slot(3, idle)],
  connections: { total: 5, clients: [{ address: '127.0.0.1', count: 5 }] },
  rates: { gen: 50, prompt: 1300 },
  requests: Array.from({ length: 30 }, (_, i) => ({
    at: 1_798_481_835_309 - i * 60_000, slot: i % 4, task: 50 - i, model: null, status: i % 2 ? ('done' as const) : ('stopped' as const),
    prompt: 7011, reused: 2383, output: 13900 + i, tps: 23.32, promptTps: 1221, durationMs: 600_017, readingMs: 5742, writingMs: 594_275,
  })),
  http: [{ at: 1_798_481_835_309, status: 200, duration: '8m10s', client: '127.0.0.1', method: 'POST', path: '/api/chat' }],
  logs: [{ at: 1_798_481_835_309, text: 'time=x level=WARN msg="careful"' }],
  host: {
    name: 'spark', gpu: { name: 'NVIDIA GB10', util: 94, temp: 70, power: 59.4, clock: 2522, memUsed: null, memTotal: null },
    cpu: { load: 5.65, threads: 20 }, mem: { used: 66027253760, total: 130661068800 }, disk: { read: 0, write: 1000 },
    gpus: [{
      index: 0, name: 'NVIDIA GB10', util: 94, temp: 70, power: 59.4, powerLimit: null, clock: 2522, clockMax: 3003, memUsed: null, memTotal: null,
      fan: null, pstate: 'P0', driver: '580.196.07', bus: '0000000F:01:00.0',
      throttle: { reasons: [], powerMs: 593_434, heatMs: 0 },
    }],
    swap: { used: 0, total: 17179865088 }, loadAverage: [2.23, 1.52, 1.29],
    storage: { free: 1887848181760, total: 4031871553536, models: 455053778253 }, service: { restarts: 0, peakMemory: 10314838016 },
    config: { OLLAMA_KEEP_ALIVE: '1h0m0s', OLLAMA_NUM_PARALLEL: '4' },
    detected: [{ library: 'CUDA', name: 'CUDA0', description: 'NVIDIA GB10', compute: '12.1', driver: '13.0', type: 'iGPU', total: '121.7 GiB' }],
    processes: [
      { pid: 2186, kind: 'server', model: null, cpu: 1.2, memory: 66_662_400, gpuMemory: null, threads: 17, uptimeMs: 4_259_000, settings: null },
      {
        pid: 52785, kind: 'runner', model: 'mistral-5-nano:latest', cpu: 105, memory: 5_318_053_888, gpuMemory: 55_980_326_912, threads: 46, uptimeMs: 2_581_000,
        settings: 'ctx 512K, parallel 4, kv q8_0, flash on, batch 2048',
      },
    ],
  },
  history: { ...emptyHistory(), gen: [10, 50, null, 50], gpu: [90, 94, 95, 94] },
  notes: [],
};
