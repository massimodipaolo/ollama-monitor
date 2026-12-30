/** Wire format shared by the collector, the HTTP server and the UI. `null` always means "not reported", never zero. */
export type Num = number | null;

export interface Model {
  name: string;
  size: Num;
  vram: Num;
  context: Num;
  params: string | null;
  quant: string | null;
  expiresAt: string | null;
}

/** A model on Ollama's disk, loaded or not. */
export interface AvailableModel {
  name: string;
  size: Num;
  params: string | null;
  quant: string | null;
  /** The most the model supports, not what it would be loaded with. */
  maxContext: Num;
  capabilities: string[];
  modifiedAt: string | null;
}

export type SlotState = 'idle' | 'reading' | 'generating';

export interface Slot {
  key: string;
  id: number;
  model: string | null;
  state: SlotState;
  task: Num;
  contextUsed: Num;
  contextMax: Num;
  promptTokens: Num;
  promptDone: Num;
  reused: Num;
  output: Num;
  maxOutput: Num;
  /** Generation speed while generating, prompt speed while reading. */
  tps: Num;
}

export type RequestStatus = 'done' | 'stopped';

export interface RequestRecord {
  /** Epoch ms at which the request ended. */
  at: number;
  slot: number;
  task: number;
  model: string | null;
  /** `stopped` = the runner's task was cancelled before it ended on its own (client gone, or Ollama ended it). */
  status: RequestStatus;
  prompt: Num;
  reused: Num;
  output: Num;
  tps: Num;
  promptTps: Num;
  durationMs: number;
}

export interface HttpRecord {
  at: number;
  status: number;
  duration: string;
  client: string;
  method: string;
  path: string;
}

export interface LogLine {
  at: number;
  text: string;
}

/** One graphics card, as nvidia-smi describes it. */
export interface GpuCard {
  index: number;
  name: string;
  util: Num;
  temp: Num;
  power: Num;
  powerLimit: Num;
  clock: Num;
  clockMax: Num;
  /** null on chips that share the machine's memory. */
  memUsed: Num;
  memTotal: Num;
  fan: Num;
  /** Performance state, P0 (fastest) to P12. */
  pstate: string | null;
  driver: string | null;
  bus: string | null;
}

/** A device Ollama found at its start and will run models on, in its own words. `library` is "cpu" when it found no GPU. */
export interface DetectedDevice {
  library: string;
  name: string | null;
  description: string | null;
  compute: string | null;
  driver: string | null;
  type: string | null;
  total: string | null;
}

export interface OllamaProcess {
  pid: number;
  /** `server` answers the API; it starts one `runner` per loaded model. */
  kind: 'server' | 'runner';
  model: string | null;
  /** Percent of one core, as in top: 250 is two and a half cores. */
  cpu: Num;
  /** Resident memory in bytes, without what the GPU holds. */
  memory: Num;
  gpuMemory: Num;
  threads: Num;
  uptimeMs: Num;
  settings: string | null;
}

export interface Host {
  name: string;
  /** All cards as one reading. */
  gpu: { name: string; util: Num; temp: Num; power: Num; clock: Num; memUsed: Num; memTotal: Num } | null;
  cpu: { load: Num; threads: number };
  mem: { used: Num; total: Num };
  /** Bytes per second. */
  disk: { read: Num; write: Num };
  /** The three below are missing when the monitor server is older than this client. */
  gpus?: GpuCard[];
  /** null when Ollama's log does not say. */
  detected?: DetectedDevice[] | null;
  processes?: OllamaProcess[];
}

export const SERIES = ['gen', 'prompt', 'gpu', 'mem', 'temp', 'power', 'cpu', 'disk', 'conns'] as const;
export type SeriesName = (typeof SERIES)[number];
export type History = Record<SeriesName, Num[]>;

export interface Snapshot {
  schema: 1;
  /** `full`: collected beside Ollama. `basic`: only Ollama's own HTTP API was reachable. */
  mode: 'full' | 'basic';
  at: number;
  ollama: { url: string; up: boolean; version: string | null };
  /** The loaded ones. */
  models: Model[];
  /** null when Ollama did not say; missing when the monitor server is older than this client. */
  available?: AvailableModel[] | null;
  /** null when no runner reports slots. */
  slots: Slot[] | null;
  /** Established client connections to Ollama, by address. Includes idle keep-alive ones. */
  connections: { total: number; clients: { address: string; count: number }[] } | null;
  rates: { gen: Num; prompt: Num };
  requests: RequestRecord[];
  http: HttpRecord[];
  logs: LogLine[];
  host: Host | null;
  history: History;
  /** Why something is missing, in words for the user. */
  notes: string[];
}

export const emptyHistory = (): History => Object.fromEntries(SERIES.map((name) => [name, [] as Num[]])) as History;
