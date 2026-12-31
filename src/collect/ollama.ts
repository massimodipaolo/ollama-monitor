import { fetchJson } from '../http.js';
import type { AvailableModel, Model, ModelDetail, Num } from '../types.js';

interface PsModel {
  name: string;
  digest?: string;
  size?: number;
  size_vram?: number;
  context_length?: number;
  expires_at?: string;
  details?: { parameter_size?: string; quantization_level?: string };
}

export interface OllamaState {
  up: boolean;
  version: string | null;
  models: Model[];
  digests: Map<string, string>;
}

/** Everything Ollama's public API says about what it is doing: which models are loaded. It reports nothing about traffic. */
export async function readOllama(url: string): Promise<OllamaState> {
  const [version, ps] = await Promise.all([
    fetchJson<{ version?: string }>(`${url}/api/version`),
    fetchJson<{ models?: PsModel[] }>(`${url}/api/ps`),
  ]);
  const models = ps.models ?? [];
  return {
    up: true,
    version: version.version ?? null,
    digests: new Map(models.map((m) => [m.name, m.digest ?? m.name])),
    models: models.map((m) => ({
      name: m.name,
      size: m.size ?? null,
      vram: m.size_vram ?? null,
      context: m.context_length ?? null,
      params: m.details?.parameter_size ?? null,
      quant: m.details?.quantization_level ?? null,
      expiresAt: m.expires_at ?? null,
    })),
  };
}

interface TagsModel {
  name: string;
  size?: number;
  modified_at?: string;
  capabilities?: string[];
  details?: { parameter_size?: string; quantization_level?: string; context_length?: number };
}

/** Kept for long: every time it is asked, Ollama logs a warning for each model without a chat template. */
export class AvailableModels {
  private list: AvailableModel[] | null = null;
  private readAt = 0;
  private nextAt = 0;

  constructor(private url: string, private keepMs = 600_000, private retryMs = 30_000) {}

  /** `changedAt`: when a model was last added or removed, if known. null when Ollama never answered; after a failure the last list stands. */
  async read(changedAt = 0): Promise<AvailableModel[] | null> {
    const now = Date.now();
    if (now < this.nextAt && changedAt <= this.readAt) return this.list;
    this.readAt = now;
    const tags = await fetchJson<{ models?: TagsModel[] | null }>(`${this.url}/api/tags`).catch(() => null);
    this.nextAt = now + (tags ? this.keepMs : this.retryMs);
    if (tags) {
      this.list = (tags.models ?? []).map((m) => ({
        name: m.name,
        size: m.size ?? null,
        params: m.details?.parameter_size || null,
        quant: m.details?.quantization_level || null,
        maxContext: m.details?.context_length ?? null,
        capabilities: m.capabilities ?? [],
        modifiedAt: m.modified_at ?? null,
      }));
    }
    return this.list;
  }
}

/** Maps a runner's weights file to a model name: the runner only knows the blob, `/api/ps` only the manifest digest. */
export class BlobNames {
  private byDigest = new Map<string, { blob: string | null; thinking: { preset: string | null } | null }>();
  /** The models that think, by name, from the same answer: each question to Ollama is a line in its log. */
  readonly thinking = new Map<string, { preset: string | null }>();

  constructor(private url: string) {}

  async resolve(digests: Map<string, string>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const [name, digest] of digests) {
      if (!this.byDigest.has(digest)) {
        const shown = await fetchJson<ShowModel & { modelfile?: string }>(`${this.url}/api/show`, { method: 'POST', body: { model: name } }).catch(() => null);
        if (!shown) continue; // try again on the next round
        this.byDigest.set(digest, {
          blob: /^FROM .*(sha256-[0-9a-f]{64})/m.exec(shown.modelfile ?? '')?.[1] ?? null,
          thinking: shown.thinking || shown.capabilities?.includes('thinking') ? { preset: presetOf(shown) } : null,
        });
      }
      const { blob, thinking } = this.byDigest.get(digest)!;
      if (thinking) this.thinking.set(name, thinking);
      else this.thinking.delete(name);
      if (blob) names.set(blob, name);
    }
    return names;
  }
}

interface ShowModel {
  details?: { family?: string; format?: string; parameter_size?: string; quantization_level?: string; parent_model?: string };
  model_info?: Record<string, unknown>;
  parameters?: string;
  thinking?: { values?: unknown[]; default?: unknown };
  capabilities?: string[];
  license?: string;
  requires?: string;
  system?: string;
  serving_context_length?: number;
}

const level = (value: unknown) => (value === true ? 'on' : value === false ? 'off' : String(value));
const presetOf = ({ thinking }: ShowModel) => (thinking?.default === undefined || thinking.default === null ? null : level(thinking.default).slice(0, 20));

export function parseShow(name: string, shown: ShowModel): ModelDetail {
  const info = shown.model_info ?? {};
  const text = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 200) : null);
  const architecture = text(info['general.architecture']);
  const number = (key: string): Num => {
    const value = info[key];
    return typeof value === 'number' ? value : null;
  };
  const own = (key: string) => number(`${architecture}.${key}`);
  const values = shown.thinking?.values;
  return {
    name,
    architecture,
    family: text(shown.details?.family),
    format: text(shown.details?.format),
    params: text(shown.details?.parameter_size),
    quant: text(shown.details?.quantization_level),
    parent: text(shown.details?.parent_model),
    layers: own('block_count'),
    experts: own('expert_count') || null,
    expertsUsed: own('expert_used_count') || null,
    embedding: own('embedding_length'),
    vocabulary: own('vocab_size'),
    maxContext: own('context_length'),
    servingContext: shown.serving_context_length ?? null,
    parameters: (shown.parameters ?? '').split('\n').map((line) => line.trim().replace(/\s+/g, ' ').slice(0, 200)).filter(Boolean).slice(0, 50),
    thinking: Array.isArray(values) ? values.slice(0, 20).map(level) : [],
    thinkingDefault: presetOf(shown),
    capabilities: shown.capabilities ?? [],
    license: text(info['general.license.name']) ?? text(info['general.license']) ?? text(shown.license?.split('\n').find((line) => line.trim())?.trim()),
    requires: text(shown.requires),
    systemPrompt: shown.system?.length ?? 0,
  };
}

/** Asked for only when someone opens a model, and then kept until models change. */
export class ModelDetails {
  private known = new Map<string, { at: number; detail: ModelDetail }>();

  constructor(private url: string, private keepMs = 600_000) {}

  async read(name: string, changedAt = 0): Promise<ModelDetail> {
    const entry = this.known.get(name);
    const now = Date.now();
    if (entry && now - entry.at < this.keepMs && changedAt <= entry.at) return entry.detail;
    const detail = parseShow(name, await fetchJson<ShowModel>(`${this.url}/api/show`, { method: 'POST', body: { model: name }, timeoutMs: 10_000 }));
    this.known.delete(name);
    this.known.set(name, { at: now, detail });
    if (this.known.size > 200) this.known.delete(this.known.keys().next().value!);
    return detail;
  }
}
