import { fetchJson } from '../http.js';
import type { AvailableModel, Model } from '../types.js';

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
  private byDigest = new Map<string, string | null>();

  constructor(private url: string) {}

  async resolve(digests: Map<string, string>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const [name, digest] of digests) {
      if (!this.byDigest.has(digest)) {
        const shown = await fetchJson<{ modelfile?: string }>(`${this.url}/api/show`, { method: 'POST', body: { model: name } }).catch(() => null);
        if (!shown) continue; // try again on the next round
        this.byDigest.set(digest, /^FROM .*(sha256-[0-9a-f]{64})/m.exec(shown.modelfile ?? '')?.[1] ?? null);
      }
      const blob = this.byDigest.get(digest);
      if (blob) names.set(blob, name);
    }
    return names;
  }
}
