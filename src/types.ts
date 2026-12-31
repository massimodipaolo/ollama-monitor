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
  /** null when the log no longer holds the lines of its loading. */
  load?: ModelLoad | null;
}

/** Bytes by purpose. */
export interface MemorySplit {
  weights: number;
  context: number;
  compute: number;
}

/** What the runner logged while it loaded a model. */
export interface ModelLoad {
  at: number;
  tookMs: Num;
  layersOnGpu: Num;
  layers: Num;
  gpu: MemorySplit;
  cpu: MemorySplit;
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

/** What Ollama tells about one model when asked, without its template, licence text or system prompt. */
export interface ModelDetail {
  name: string;
  architecture: string | null;
  family: string | null;
  format: string | null;
  params: string | null;
  quant: string | null;
  parent: string | null;
  layers: Num;
  experts: Num;
  expertsUsed: Num;
  embedding: Num;
  vocabulary: Num;
  maxContext: Num;
  /** The context Ollama would load it with. */
  servingContext: Num;
  /** Defaults set in the Modelfile, as "name value". */
  parameters: string[];
  thinking: string[];
  thinkingDefault: string | null;
  capabilities: string[];
  license: string | null;
  requires: string | null;
  /** Length of the system prompt built into the model, 0 when there is none. */
  systemPrompt: number;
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
  /** Since the task started; null when its start is not in the log. */
  elapsedMs?: Num;
  /** Sampling settings of the running request. */
  settings?: Record<string, string> | null;
  /** null for an idle slot, and for a model that does not think. */
  thinking?: SlotThinking | null;
}

export interface SlotThinking {
  /** The level the running request is answered with, which can differ from the one it asked for. */
  level: string | null;
  /** Whether the runner shows the prompt, the only place that holds the level. */
  visible: boolean;
  /** What the model uses when a request does not choose. */
  preset: string | null;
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
  readingMs?: Num;
  writingMs?: Num;
}

export interface Totals {
  requests: number;
  stopped: number;
  prompt: number;
  output: number;
  tps: Num;
}

/** Finished requests since the server's midnight. A null model is one that could not be told. */
export interface Today extends Totals {
  since: number;
  models: (Totals & { model: string | null })[];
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

/** A warning or error, with how often it was logged. `at` is the last time. */
export interface Problem extends LogLine {
  count: number;
  firstAt: number;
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
  /** null when the driver does not tell. Times are since the driver was loaded. */
  throttle?: { reasons: string[]; powerMs: Num; heatMs: Num } | null;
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
  swap?: { used: Num; total: Num };
  /** Over 1, 5 and 15 minutes. */
  loadAverage?: number[];
  /** The disk that holds the models, and what they take of it. */
  storage?: { free: Num; total: Num; models: Num } | null;
  service?: { restarts: Num; peakMemory: Num } | null;
  /** Chosen settings of the Ollama server, from its log. */
  config?: Record<string, string> | null;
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
  /** null while the log is still being read. */
  today?: Today | null;
  /** What deserves a look now, in words for the user. */
  alerts?: string[];
  http: HttpRecord[];
  logs: LogLine[];
  problems?: Problem[];
  host: Host | null;
  history: History;
  /** Why something is missing, in words for the user. */
  notes: string[];
}

export const emptyHistory = (): History => Object.fromEntries(SERIES.map((name) => [name, [] as Num[]])) as History;
