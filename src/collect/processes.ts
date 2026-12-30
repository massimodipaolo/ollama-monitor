import { readdir, readFile } from 'node:fs/promises';
import type { Num, OllamaProcess } from '../types.js';
import { parseRunner, type Runner } from './runners.js';

/** Linux reports CPU time to user space in 1/100 s, whatever the kernel's own tick is. */
const TICKS_PER_SECOND = 100;

export interface FoundProcess {
  pid: number;
  kind: OllamaProcess['kind'];
  runner: Runner | null;
  settings: string | null;
  modelsDir?: string | null;
}

/** Where the weights of a runner come from: the models directory, as the server set it. */
export const modelsDirOf = (argv: string[]) => /^(\/.+)\/blobs\/sha256-/.exec(argv[argv.indexOf('--model') + 1] ?? '')?.[1] ?? null;

/** Only these flags are published: the rest of a command line is nobody else's business. */
export function runnerSettings(argv: string[]): string | null {
  const value = (...flags: string[]) => {
    const at = argv.findIndex((arg) => flags.includes(arg));
    const text = at < 0 ? undefined : argv[at + 1];
    return text && /^[\w.-]{1,16}$/.test(text) ? text : undefined;
  };
  const context = Number(value('-c', '--ctx-size'));
  const parallel = value('-np', '--parallel');
  const cache = value('--cache-type-k', '-ctk');
  const flash = value('--flash-attn', '-fa');
  const batch = value('-b', '--batch-size');
  const layers = value('-ngl', '--n-gpu-layers', '--gpu-layers');
  const parts = [
    context > 0 && `ctx ${context >= 1024 ? `${Math.round(context / 1024)}K` : context}`,
    parallel && `parallel ${parallel}`,
    cache && `kv ${cache}`,
    flash && `flash ${flash}`,
    batch && `batch ${batch}`,
    layers && `gpu layers ${layers}`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

export function parseProcess(pid: number, argv: string[]): FoundProcess | null {
  const runner = parseRunner(pid, argv);
  if (runner) return { pid, kind: 'runner', runner, settings: runnerSettings(argv), modelsDir: modelsDirOf(argv) };
  if (!/(^|\/)ollama$/.test(argv[0] ?? '')) return null;
  if (argv[1] === 'serve') return { pid, kind: 'server', runner: null, settings: null };
  return argv[1] === 'runner' ? { pid, kind: 'runner', runner: null, settings: runnerSettings(argv) } : null;
}

export async function findProcesses(): Promise<FoundProcess[]> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => parseProcess(Number(pid), (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).split('\0'))),
  );
  return found.filter((process) => process !== null).sort((a, b) => Number(b.kind === 'server') - Number(a.kind === 'server') || a.pid - b.pid);
}

/** `ticks` is the CPU time used so far, `started` the time since boot at which it began, both in ticks. */
export function parseStat(stat: string): { ticks: number; started: number } | null {
  // The second field is the program name, which may itself contain spaces and brackets.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(fields[11]) + Number(fields[12]);
  const started = Number(fields[19]);
  return Number.isFinite(ticks) && Number.isFinite(started) ? { ticks, started } : null;
}

export type ProcessUsage = Pick<OllamaProcess, 'cpu' | 'memory' | 'threads' | 'uptimeMs'>;

/** CPU, memory, threads and age of a few processes; the load is what they used since the previous round. */
export class ProcessReader {
  private previous = new Map<number, { at: number; ticks: number; started: number }>();

  async read(pids: number[]): Promise<Map<number, ProcessUsage>> {
    const boot = Number.parseFloat(await readFile('/proc/uptime', 'utf8').catch(() => ''));
    const usage = new Map<number, ProcessUsage>();
    const samples: typeof this.previous = new Map();
    await Promise.all(
      pids.map(async (pid) => {
        const [statText, status] = await Promise.all(['stat', 'status'].map((name) => readFile(`/proc/${pid}/${name}`, 'utf8').catch(() => '')));
        const at = performance.now();
        const stat = parseStat(statText!);
        if (!stat) return; // it ended in the meantime
        samples.set(pid, { at, ...stat });
        const before = this.previous.get(pid);
        const pick = (key: string): Num => {
          const text = new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(status!)?.[1];
          return text === undefined ? null : Number(text);
        };
        const rss = pick('VmRSS');
        usage.set(pid, {
          cpu: before && before.started === stat.started && at > before.at ? ((stat.ticks - before.ticks) / TICKS_PER_SECOND / ((at - before.at) / 1000)) * 100 : null,
          memory: rss === null ? null : rss * 1024,
          threads: pick('Threads'),
          uptimeMs: Number.isFinite(boot) ? Math.max(0, (boot - stat.started / TICKS_PER_SECOND) * 1000) : null,
        });
      }),
    );
    this.previous = samples;
    return usage;
  }
}
