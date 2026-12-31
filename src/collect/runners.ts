import { fetchJson } from '../http.js';
import type { Num, Slot } from '../types.js';
import { thinkingLevel } from './thinking.js';

export interface Runner {
  pid: number;
  port: number;
  blob: string | null;
}

/** Ollama starts one llama-server per loaded model on a random loopback port; its command line is the only place that names it. */
export function parseRunner(pid: number, argv: string[]): Runner | null {
  if (!/(^|\/)llama-server$/.test(argv[0] ?? '')) return null;
  const value = (flag: string) => argv[argv.indexOf(flag) + 1 || argv.length];
  const port = Number(value('--port'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const model = value('--model');
  // Someone's own llama-server is not Ollama's: Ollama always loads from its blob store.
  const blob = /\/blobs\/(sha256-[0-9a-f]{64})$/.exec(model ?? '')?.[1];
  return blob ? { pid, port, blob } : null;
}

export interface RawSlot {
  id: number;
  n_ctx?: number;
  is_processing?: boolean;
  id_task?: number;
  n_prompt_tokens?: number;
  n_prompt_tokens_processed?: number;
  n_prompt_tokens_cache?: number;
  params?: Record<string, unknown> & { n_predict?: number };
  next_token?: { n_decoded?: number }[];
  /** Only with LLAMA_SERVER_SLOTS_DEBUG=1. Text of the request: never to be passed on. */
  prompt?: string;
}

/** With LLAMA_SERVER_SLOTS_DEBUG=1 the answer holds the text of every slot: some megabytes when their contexts are full. */
const MAX_SLOTS_BYTES = 64 * 1024 * 1024;

export const readSlots = (runner: Runner) =>
  fetchJson<RawSlot[]>(`http://127.0.0.1:${runner.port}/slots`, { timeoutMs: 2500, maxBytes: MAX_SLOTS_BYTES });

/** Speed per slot from the change of its token counters over a short window. */
export class SlotRates {
  private samples = new Map<string, { task: number; state: string; points: { at: number; count: number }[] }>();

  constructor(private windowMs = 3000) {}

  add(key: string, task: number, state: string, count: number, at: number): Num {
    let entry = this.samples.get(key);
    const previous = entry?.points.at(-1);
    if (!entry || entry.task !== task || entry.state !== state || (previous && count < previous.count)) {
      entry = { task, state, points: [] };
      this.samples.set(key, entry);
    }
    entry.points.push({ at, count });
    while (entry.points.length > 2 && entry.points[1]!.at <= at - this.windowMs) entry.points.shift();
    const first = entry.points[0]!;
    return at - first.at < 500 ? null : ((count - first.count) * 1000) / (at - first.at);
  }

  keep(keys: Set<string>): void {
    for (const key of this.samples.keys()) if (!keys.has(key)) this.samples.delete(key);
  }
}

const SETTINGS = [
  'temperature', 'top_p', 'top_k', 'min_p', 'typical_p', 'seed', 'repeat_penalty', 'repeat_last_n', 'presence_penalty', 'frequency_penalty', 'mirostat', 'stream',
  'n_keep', 'reasoning_format',
];

/** Chosen by name: a runner may add fields that hold text of the request, such as a grammar. */
export function samplingSettings(params: Record<string, unknown> | undefined): Record<string, string> | null {
  if (!params) return null;
  const entries = SETTINGS.flatMap((name): [string, string][] => {
    const value = params[name];
    if (name === 'seed' && value === 0xffffffff) return [[name, 'random']];
    if (typeof value === 'number') return [[name, String(Number(value.toFixed(4)))]]; // they are 32-bit floats: 0.004999999888
    return typeof value === 'boolean' ? [[name, value ? 'yes' : 'no']] : typeof value === 'string' && value ? [[name, value.slice(0, 40)]] : [];
  });
  return entries.length ? Object.fromEntries(entries) : null;
}

/** `known`: what Ollama says about the thinking of the model, if it does think. */
function thinkingOf(prompt: unknown, known: { preset: string | null } | undefined): Slot['thinking'] {
  const visible = typeof prompt === 'string';
  const level = visible ? thinkingLevel(prompt) : null;
  return known || level ? { level, visible, preset: known?.preset ?? null } : null;
}

export function toSlot(raw: RawSlot, runner: Runner, model: string | null, rates: SlotRates, at: number, thinking?: { preset: string | null }): Slot {
  const key = `${runner.pid}:${raw.id}`;
  const base = { key, id: raw.id, model, contextMax: raw.n_ctx ?? null };
  if (!raw.is_processing) {
    return {
      ...base, state: 'idle', task: null, contextUsed: null, promptTokens: null, promptDone: null, reused: null, output: null, maxOutput: null, tps: null,
    };
  }
  const output = raw.next_token?.[0]?.n_decoded ?? 0;
  const total = raw.n_prompt_tokens ?? null; // prompt + output so far
  const reused = raw.n_prompt_tokens_cache ?? null;
  const read = (reused ?? 0) + (raw.n_prompt_tokens_processed ?? 0);
  const state = output > 0 ? 'generating' : 'reading';
  const limit = raw.params?.n_predict;
  return {
    ...base,
    state,
    task: raw.id_task ?? null,
    contextUsed: state === 'reading' ? read : total,
    promptTokens: total === null ? null : Math.max(0, total - output),
    promptDone: read,
    reused,
    output,
    maxOutput: limit !== undefined && limit > 0 ? limit : null,
    settings: samplingSettings(raw.params),
    thinking: thinkingOf(raw.prompt, thinking),
    tps: rates.add(key, raw.id_task ?? -1, state, state === 'reading' ? read : output, at),
  };
}
