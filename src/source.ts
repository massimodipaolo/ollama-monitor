import { Collector, type CollectorOptions } from './collect/collector.js';
import { AvailableModels, readOllama } from './collect/ollama.js';
import { fetchJson, HttpError } from './http.js';
import { emptyHistory, type Snapshot } from './types.js';

export interface Update {
  snapshot: Snapshot | null;
  error: string | null;
}

export interface Source {
  /** What the header shows as the connection. */
  label: string;
  start(listener: (update: Update) => void): () => void;
}

export function localSource(options: CollectorOptions): Source {
  return {
    label: `local ${options.ollamaUrl}`,
    start(listener) {
      const collector = new Collector(options);
      collector.subscribe((snapshot) => listener({ snapshot, error: null }));
      collector.start().catch((error: Error) => listener({ snapshot: null, error: error.message }));
      return () => collector.stop();
    },
  };
}

/** Reads a monitor server; when the address turns out to be a plain Ollama, falls back to the little its API offers. */
export async function readRemote(url: string, token?: string, library = new AvailableModels(url)): Promise<Snapshot> {
  try {
    const snapshot = await fetchJson<Snapshot>(`${url}/v1/snapshot`, { token });
    if (snapshot.schema !== 1) throw new Error(`${url} speaks a different monitor version: update both sides`);
    return snapshot;
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) throw new Error('The monitor server wants a token: set OLLAMA_MONITOR_TOKEN');
    if (error instanceof HttpError && error.status === 503) throw new Error('The monitor server is starting');
    if (!(error instanceof HttpError && error.status === 404)) throw error;
  }
  return readPlainOllama(url, library);
}

async function readPlainOllama(url: string, library: AvailableModels): Promise<Snapshot> {
  const ollama = await readOllama(url);
  const available = await library.read();
  return {
    schema: 1,
    mode: 'basic',
    at: Date.now(),
    ollama: { url, up: true, version: ollama.version },
    models: ollama.models,
    available,
    slots: null,
    connections: null,
    rates: { gen: null, prompt: null },
    requests: [],
    http: [],
    logs: [],
    host: null,
    history: emptyHistory(),
    notes: ["Connected to Ollama's own API, which only lists models. For traffic and speed, run `ollama-monitor serve` beside Ollama and connect to that."],
  };
}

export function remoteSource(url: string, token?: string, intervalMs = 1000): Source {
  return {
    label: url,
    start(listener) {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      const library = new AvailableModels(url);
      let plain = false; // once known, stop asking Ollama for a page it does not have: it logs every call
      const loop = async () => {
        const update = await (plain ? readPlainOllama(url, library) : readRemote(url, token, library)).then(
          (snapshot): Update => ({ snapshot, error: null }),
          (error: Error): Update => ({ snapshot: null, error: error.message || String((error as NodeJS.ErrnoException).code ?? 'connection failed') }),
        );
        if (stopped) return;
        plain = update.snapshot?.mode === 'basic';
        listener(update);
        timer = setTimeout(() => void loop(), plain ? Math.max(intervalMs, 5000) : intervalMs);
      };
      void loop();
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}
