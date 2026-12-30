import { emptyHistory, SERIES, type AvailableModel, type History, type Num, type Slot, type Snapshot } from '../types.js';
import { DeviceFinder } from './devices.js';
import { HostReader, readConnections } from './host.js';
import { followJournal, JournalParser } from './journal.js';
import { AvailableModels, BlobNames, readOllama, type OllamaState } from './ollama.js';
import { findProcesses, ProcessReader, type FoundProcess } from './processes.js';
import { readSlots, SlotRates, toSlot } from './runners.js';

export const HISTORY_LENGTH = 120;

const DOWN: OllamaState = { up: false, version: null, models: [], digests: new Map() };
/** Ollama logs every API call, so loaded models are asked for sparingly; slots come from the runner, which logs nothing. */
const OLLAMA_POLL_MS = 5000;

const total = (values: Num[]): Num => {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

export interface CollectorOptions {
  ollamaUrl: string;
  unit: string;
  intervalMs?: number;
}

/** Reads everything that is only visible on Ollama's own machine, once per interval. Never writes, never loads a model. */
export class Collector {
  private parser = new JournalParser();
  private host = new HostReader();
  private rates = new SlotRates();
  private usage = new ProcessReader();
  private devices: DeviceFinder;
  private names: BlobNames;
  private library: AvailableModels;
  private available: AvailableModel[] | null = null;
  private history: History = emptyHistory();
  private taskModels = new Map<string, string>();
  private journalError: string | null = null;
  private stopJournal: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private ollama: OllamaState = DOWN;
  private ollamaAt = 0;
  private runnerCount = 0;
  private latest: Snapshot | null = null;
  private listeners = new Set<(snapshot: Snapshot) => void>();

  constructor(private options: CollectorOptions) {
    this.names = new BlobNames(options.ollamaUrl);
    this.library = new AvailableModels(options.ollamaUrl);
    this.devices = new DeviceFinder(options.unit);
  }

  get snapshot(): Snapshot | null {
    return this.latest;
  }

  subscribe(listener: (snapshot: Snapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.host.start();
    this.stopJournal = followJournal(this.options.unit, this.parser, (message) => (this.journalError = message));
    const interval = this.options.intervalMs ?? 1000;
    const loop = async () => {
      const started = Date.now();
      try {
        this.latest = await this.collect();
        for (const listener of this.listeners) listener(this.latest);
      } finally {
        // A failed round leaves the last snapshot in place; its age tells the client that it is stale.
        if (!this.stopped) this.timer = setTimeout(() => void loop().catch(() => {}), Math.max(100, interval - (Date.now() - started)));
      }
    };
    await loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.stopJournal?.();
    this.host.stop();
  }

  private async collect(): Promise<Snapshot> {
    const { ollamaUrl } = this.options;
    const port = Number(new URL(ollamaUrl).port || 80);
    const clients = await readConnections(port); // before asking Ollama anything, so our own call is not counted
    const [found, host] = await Promise.all([findProcesses().catch((): FoundProcess[] => []), this.host.read()]);
    const runners = found.flatMap((process) => process.runner ?? []);
    const [usage] = await Promise.all([
      this.usage.read(found.map((process) => process.pid)),
      this.devices.update(found.filter((process) => process.kind === 'server').map((process) => process.pid)),
    ]);
    if (Date.now() - this.ollamaAt >= OLLAMA_POLL_MS || runners.length !== this.runnerCount) {
      this.ollama = await readOllama(ollamaUrl).catch(() => DOWN);
      this.available = this.ollama.up ? await this.library.read(this.parser.modelsChangedAt) : null;
      this.ollamaAt = Date.now();
      this.runnerCount = runners.length;
    }
    const ollama = this.ollama;
    const names = await this.names.resolve(ollama.digests);
    host.detected = this.devices.devices;
    host.processes = found.flatMap(({ pid, kind, runner, settings }) => {
      const used = usage.get(pid);
      return used ? { pid, kind, model: (runner?.blob && names.get(runner.blob)) ?? null, ...used, gpuMemory: this.host.gpuMemory.of(pid, Date.now()), settings } : [];
    });
    let unanswered = 0;
    const perRunner = await Promise.all(
      runners.map(async (runner): Promise<Slot[]> => {
        const model = (runner.blob && names.get(runner.blob)) ?? null;
        const raw = await readSlots(runner).catch(() => null);
        const at = Date.now();
        if (!Array.isArray(raw)) {
          unanswered++;
          return [];
        }
        return raw.map((slot) => toSlot(slot, runner, model, this.rates, at));
      }),
    );
    const slots = perRunner.flat();
    this.rates.keep(new Set(slots.map((slot) => slot.key)));
    for (const slot of slots) if (slot.task !== null && slot.model) this.taskModels.set(`${slot.id}:${slot.task}`, slot.model);
    while (this.taskModels.size > 500) this.taskModels.delete(this.taskModels.keys().next().value!);

    const rates = {
      gen: slots.length ? (total(slots.filter((s) => s.state === 'generating').map((s) => s.tps)) ?? 0) : null,
      prompt: slots.length ? (total(slots.filter((s) => s.state === 'reading').map((s) => s.tps)) ?? 0) : null,
    };
    const connections = [...clients.values()].reduce((a, b) => a + b, 0);
    const sample: Record<(typeof SERIES)[number], Num> = {
      ...rates,
      gpu: host.gpu?.util ?? null,
      mem: host.gpu?.memUsed ?? host.mem.used,
      temp: host.gpu?.temp ?? null,
      power: host.gpu?.power ?? null,
      cpu: host.cpu.load,
      disk: host.disk.read,
      conns: connections,
    };
    for (const name of SERIES) {
      this.history[name].push(sample[name]);
      if (this.history[name].length > HISTORY_LENGTH) this.history[name].shift();
    }

    const notes: string[] = [];
    if (!ollama.up) notes.push(`Ollama does not answer at ${ollamaUrl}`);
    if (unanswered) notes.push(`${unanswered} model runner(s) did not report slots`);
    if (ollama.up && ollama.models.length > runners.length) notes.push('Some loaded models use a runner that does not report slots');
    if (this.journalError) notes.push(this.journalError);
    if (this.host.gpuError) notes.push(this.host.gpuError);

    return {
      schema: 1,
      mode: 'full',
      at: Date.now(),
      ollama: { url: ollamaUrl, up: ollama.up, version: ollama.version },
      models: ollama.models,
      available: this.available,
      slots: slots.length ? slots : null,
      connections: {
        total: connections,
        clients: [...clients].map(([address, count]) => ({ address, count })).sort((a, b) => b.count - a.count).slice(0, 50),
      },
      rates,
      requests: this.parser.requests.slice(-100).reverse().map((request) => ({ ...request, model: this.taskModels.get(`${request.slot}:${request.task}`) ?? null })),
      http: this.parser.http.slice(-100).reverse(),
      logs: this.parser.logs.slice(-200),
      host,
      history: this.history,
      notes,
    };
  }
}
