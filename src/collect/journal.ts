import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { HttpRecord, LogLine, Num, RequestRecord } from '../types.js';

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
  finished: boolean;
  cancelled: boolean;
}

const last = <T>(items: T[], limit: number) => {
  if (items.length > limit) items.splice(0, items.length - limit);
};

/** Turns Ollama / llama-server journal lines into finished requests, HTTP calls and a readable log tail. */
export class JournalParser {
  readonly requests: Omit<RequestRecord, 'model'>[] = [];
  readonly http: HttpRecord[] = [];
  readonly logs: LogLine[] = [];
  /** Epoch ms of the last call that added or removed a model. */
  modelsChangedAt = 0;
  private active = new Map<string, Active>();

  push(at: number, line: string): void {
    if (OWN_POLL.test(line)) return;
    if (LOGGABLE.test(line) && !NOISE.test(line)) {
      this.logs.push({ at, text: line.slice(0, 400) });
      last(this.logs, 300);
    }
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

  private slotLine(at: number, slot: number, task: number, rest: string): void {
    const key = `${slot}:${task}`;
    if (rest.startsWith('processing task')) {
      // A slot runs one task at a time, so an older entry can only be one whose end was never logged.
      for (const [other, entry] of this.active) if (entry.slot === slot && at - entry.startedAt > 86_400_000) this.active.delete(other);
      this.active.set(key, {
        slot, task, startedAt: at, prompt: null, reused: null, output: null, tps: null, promptTps: null, promptMs: null, finished: false, cancelled: false,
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
    } else if ((m = /^\s*(prompt eval|eval) time =\s*([\d.]+) ms \/\s*(\d+) tokens.*?([\d.]+) tokens per second/.exec(rest))) {
      if (m[1] === 'eval') {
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
        durationMs: at - entry.startedAt,
      });
      last(this.requests, 200);
    }
  }
}

/** Follows the unit's journal, starting with recent lines so the request list is not empty at launch. */
export function followJournal(unit: string, parser: JournalParser, onError: (message: string | null) => void): () => void {
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let cursor: string | undefined;
  const start = () => {
    const from = cursor ? [`--after-cursor=${cursor}`] : ['-n', '5000'];
    child = spawn('journalctl', ['-u', unit, '-f', ...from, '-o', 'json', '--output-fields=MESSAGE'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-500)));
    createInterface({ input: child.stdout! }).on('line', (raw) => {
      try {
        const row = JSON.parse(raw) as { MESSAGE?: unknown; __REALTIME_TIMESTAMP: string; __CURSOR: string };
        cursor = row.__CURSOR;
        if (typeof row.MESSAGE === 'string') parser.push(Number(row.__REALTIME_TIMESTAMP) / 1000, row.MESSAGE);
        onError(null);
      } catch {
        // A line cut off when journalctl stops is not worth reporting.
      }
    });
    let ended = false;
    const end = (reason: string) => {
      if (stopped || ended) return;
      ended = true;
      onError(`Journal of unit "${unit}" is not readable: ${reason}`);
      timer = setTimeout(start, 5000);
    };
    child.on('error', (error) => end(error.message));
    child.on('close', () => end(stderr.trim().split('\n')[0] || 'journalctl stopped'));
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
