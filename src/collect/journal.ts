import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { HttpRecord, LogLine, ModelLoad, Num, Problem, RequestRecord } from '../types.js';
import { command } from './commands.js';

const GIN = /^\[GIN\] \S+ - \S+ \|\s*(\d+) \|\s*(\S+) \|\s*(\S+) \|\s*(\S+)\s+"(.*)"/;
const SLOT = /^slot\s+\S+: id\s+(\d+) \| task (-?\d+) \| (.*)$/;
const CANCEL = /^srv\s+stop: cancel task, id_task = (\d+)/;

/** Only operational lines leave the machine: at debug levels Ollama's log can carry prompt text on lines of any other shape. */
const LOGGABLE = /^(\[GIN\] |slot\s|srv\s|time=\S+ level=(INFO|WARN|ERROR) )/;
/** Per-second progress and cache bookkeeping, which would push everything useful out of the buffer. */
const NOISE = /n_gen =|find_better|memory_seq_rm|context checkpoint|create_check|- skipping|checking checkpoint|cache state|- prompt |sampler|graphs reused|graph reallocs|checking sim/;

/** What this monitor itself asks a local Ollama. Listing it would bury the real traffic. */
const OWN_POLL = /\|\s+(127\.0\.0\.1|::1) \| GET\s+"\/api\/(ps|tags|version)"/;

/** Calls after which the list of available models may differ. */
const CHANGES_MODELS = /^\/api\/(pull|create|copy|delete)$/;

/** The only lines worth reading back: the rest is progress, which on a busy day is most of the log. */
const HISTORY = [
  '^\\[GIN\\] ', '^time=\\S+ level=(INFO|WARN|ERROR) ', '^slot .*(processing task|task\\.n_tokens = |cached n_tokens = |eval time =|stop processing)',
  '^srv\\s+stop: cancel task', '^load_tensors: offloaded', ' buffer size =',
].join('|');

const LOADING = /msg="using llama-server for model" model=\S*(sha256-[0-9a-f]{64})/;
const LAYERS = /^load_tensors: offloaded (\d+)\/(\d+) layers to GPU/;
const BUFFER = /^\w+:\s+(\S+)\s+(model|KV|RS|rotation|compute|output) buffer size =\s*([\d.]+) MiB/;
const LOADED = /msg="llama-server started in ([\d.]+) seconds"/;
const MIB = 1024 * 1024;

/** The server prints its environment, where proxy addresses and the like can hold passwords. */
export const redact = (line: string) =>
  line
    .replace(/\/\/[^\s/@"]+@/g, '//<hidden>@')
    .replace(/\b(\w*(?:PROXY|KEY|TOKEN|SECRET|PASSWORD)):(?!\s|\])[^\s\]]+/gi, (all, name: string) => (line.includes('msg="server config"') ? `${name}:<hidden>` : all));

interface Active {
  slot: number;
  task: number;
  startedAt: number;
  prompt: Num;
  reused: Num;
  output: Num;
  tps: Num;
  promptTps: Num;
  promptMs: Num;
  writingMs: Num;
  blob: string | null;
  finished: boolean;
  cancelled: boolean;
}

const last = <T>(items: T[], limit: number) => {
  if (items.length > limit) items.splice(0, items.length - limit);
};

/** Turns Ollama / llama-server journal lines into finished requests, HTTP calls and a readable log tail. */
export class JournalParser {
  readonly requests: (Omit<RequestRecord, 'model'> & { blob: string | null })[] = [];
  readonly http: HttpRecord[] = [];
  readonly logs: LogLine[] = [];
  /** Epoch ms of the last call that added or removed a model. */
  modelsChangedAt = 0;
  /** By weights file. */
  readonly loads = new Map<string, ModelLoad>();
  private loading: ModelLoad | undefined;
  /** Weights files loaded since the server started; undefined when its start was not seen, so that others may be loaded too. */
  private blobs: Set<string> | undefined;
  private problemsByText = new Map<string, Problem>();
  private active = new Map<string, Active>();

  /** Warnings and errors, latest last, each once. */
  get problems(): Problem[] {
    return [...this.problemsByText.values()];
  }

  startedAt(slot: number, task: number): Num {
    return this.active.get(`${slot}:${task}`)?.startedAt ?? null;
  }

  push(at: number, line: string): void {
    if (OWN_POLL.test(line)) return;
    if (LOGGABLE.test(line) && !NOISE.test(line)) {
      const text = redact(line).slice(0, 1000);
      this.logs.push({ at, text });
      last(this.logs, 300);
      if (/^time=\S+ level=(WARN|ERROR) /.test(line)) this.problem(at, text);
    }
    if (this.loadLine(at, line)) return;
    const gin = GIN.exec(line);
    if (gin) {
      const [, status, duration, client, method, path] = gin as unknown as string[];
      this.http.push({ at, status: Number(status), duration: duration!, client: client!, method: method!, path: path! });
      last(this.http, 200);
      if (CHANGES_MODELS.test(path!)) this.modelsChangedAt = at;
      return;
    }
    const cancel = CANCEL.exec(line);
    if (cancel) {
      for (const entry of this.active.values()) if (entry.task === Number(cancel[1])) entry.cancelled = true;
      return;
    }
    const slot = SLOT.exec(line);
    if (slot) this.slotLine(at, Number(slot[1]), Number(slot[2]), slot[3]!);
  }

  private problem(at: number, text: string): void {
    const key = text.replace(/^time=\S+ /, '');
    const known = this.problemsByText.get(key);
    this.problemsByText.delete(key); // and back in at the end
    this.problemsByText.set(key, { at, text, count: (known?.count ?? 0) + 1, firstAt: known?.firstAt ?? at });
    if (this.problemsByText.size > 100) this.problemsByText.delete(this.problemsByText.keys().next().value!);
  }

  private loadLine(at: number, line: string): boolean {
    if (line.includes('msg="server config"')) this.blobs = new Set();
    let m = LOADING.exec(line);
    if (m) {
      const none = () => ({ weights: 0, context: 0, compute: 0 });
      this.loading = { at, tookMs: null, layersOnGpu: null, layers: null, gpu: none(), cpu: none() };
      this.loads.delete(m[1]!);
      this.loads.set(m[1]!, this.loading);
      if (this.loads.size > 50) this.loads.delete(this.loads.keys().next().value!);
      this.blobs?.add(m[1]!);
      return true;
    }
    const load = this.loading;
    if (!load) return false;
    if ((m = LAYERS.exec(line))) {
      load.layersOnGpu = Number(m[1]);
      load.layers = Number(m[2]);
    } else if ((m = BUFFER.exec(line))) {
      const side = m[1]!.startsWith('CPU') || m[1]!.includes('Host') ? load.cpu : load.gpu;
      const kind = m[2] === 'model' ? 'weights' : m[2] === 'compute' || m[2] === 'output' ? 'compute' : 'context';
      side[kind] += Number(m[3]) * MIB;
    } else if ((m = LOADED.exec(line))) {
      load.tookMs = Number(m[1]) * 1000;
      this.loading = undefined; // anything later is not about loading
    } else return false;
    return true;
  }

  private slotLine(at: number, slot: number, task: number, rest: string): void {
    const key = `${slot}:${task}`;
    if (rest.startsWith('processing task')) {
      // A slot runs one task at a time, so an older entry can only be one whose end was never logged.
      for (const [other, entry] of this.active) if (entry.slot === slot && at - entry.startedAt > 86_400_000) this.active.delete(other);
      this.active.set(key, {
        slot, task, startedAt: at, prompt: null, reused: null, output: null, tps: null, promptTps: null, promptMs: null, writingMs: null, finished: false, cancelled: false,
        // Runner lines do not name their model. With a single one loaded since the start there is no doubt.
        blob: this.blobs?.size === 1 ? [...this.blobs][0]! : null,
      });
      return;
    }
    const entry = this.active.get(key);
    if (!entry) return;
    let m: RegExpExecArray | null;
    if ((m = /task\.n_tokens = (\d+)/.exec(rest))) entry.prompt = Number(m[1]);
    else if ((m = /^cached n_tokens = (\d+)/.exec(rest))) entry.reused ??= Number(m[1]); // later ones are prefill progress
    else if ((m = /^prompt processing, .*t =\s*([\d.]+) s \/\s*([\d.]+) tokens per second/.exec(rest))) {
      entry.promptMs = Number(m[1]) * 1000;
      entry.promptTps = Number(m[2]);
    } else if ((m = /^\s*(prompt eval|eval) time =\s*([\d.]+) ms \/\s*(\d+) tokens \([^,]*,\s*([\d.]+) tokens per second/.exec(rest))) {
      if (m[1] === 'eval') {
        entry.writingMs = Number(m[2]);
        entry.output = Number(m[3]);
        entry.tps = Number(m[4]);
        entry.finished = true;
      } else {
        entry.promptMs = Number(m[2]);
        entry.promptTps = Number(m[4]);
      }
    } else if ((m = /^n_gen =\s*(\d+), tg =\s*([\d.]+) t\/s/.exec(rest))) {
      entry.output = Number(m[1]);
      entry.tps = Number(m[2]);
    } else if ((m = /^stop processing: n_tokens = (\d+), truncated = (\d+)/.exec(rest))) {
      this.active.delete(key);
      // n_tokens is prompt + output, unless the context was shifted (truncated).
      if (!entry.finished && entry.prompt !== null && m[2] === '0') entry.output = Math.max(0, Number(m[1]) - entry.prompt);
      this.requests.push({
        at, slot, task,
        status: entry.finished && !entry.cancelled ? 'done' : 'stopped',
        prompt: entry.prompt, reused: entry.reused, output: entry.output, tps: entry.tps, promptTps: entry.promptTps,
        durationMs: at - entry.startedAt, readingMs: entry.promptMs, blob: entry.blob,
        writingMs: entry.writingMs ?? (entry.output !== null && entry.tps ? (entry.output / entry.tps) * 1000 : null),
      });
      last(this.requests, 5000);
    }
  }
}

export interface Journal {
  /** Resolves once the past has been read, or could not be. */
  ready: Promise<void>;
  stop(): void;
}

/** Reads the unit's journal back to `since`, then follows it. */
export function followJournal(unit: string, since: number, parser: JournalParser, onError: (message: string | null) => void): Journal {
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let cursor: string | undefined;
  const run = (args: string[], onEnd: (reason: string) => void) => {
    child = spawn(command('journalctl'), ['-u', unit, '-o', 'json', '--output-fields=MESSAGE', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let failure: string | undefined;
    child.stderr!.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-500)));
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (raw) => {
      try {
        const row = JSON.parse(raw) as { MESSAGE?: unknown; __REALTIME_TIMESTAMP: string; __CURSOR: string };
        cursor = row.__CURSOR;
        if (typeof row.MESSAGE === 'string') parser.push(Number(row.__REALTIME_TIMESTAMP) / 1000, row.MESSAGE);
        onError(null);
      } catch {
        // A line cut off when journalctl stops is not worth reporting.
      }
    });
    child.on('error', (error) => (failure = error.message));
    // Not the end of the process: its last lines may still be on their way.
    lines.on('close', () => !stopped && onEnd(failure ?? (stderr.trim().split('\n')[0] || 'journalctl stopped')));
  };
  const follow = () =>
    run(['-f', ...(cursor ? ['--no-tail', `--after-cursor=${cursor}`] : ['-n', '5000'])], (reason) => {
      onError(`Journal of unit "${unit}" is not readable: ${reason}`);
      timer = setTimeout(follow, 5000);
    });
  const ready = new Promise<void>((resolve) => {
    // Without a match, or without --grep in this systemd, there is no cursor and following starts with recent lines.
    run(['--no-pager', '--since', `@${Math.floor(since / 1000)}`, '--grep', HISTORY, '--case-sensitive=yes'], () => {
      follow();
      resolve();
    });
  });
  return {
    ready,
    stop() {
      stopped = true;
      clearTimeout(timer);
      child?.kill();
    },
  };
}
