import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { DetectedDevice } from '../types.js';
import { command } from './commands.js';

/** Settings worth showing. Never all of them: proxy addresses can hold passwords. */
const CONFIG = [
  'OLLAMA_HOST', 'OLLAMA_KEEP_ALIVE', 'OLLAMA_CONTEXT_LENGTH', 'OLLAMA_NUM_PARALLEL', 'OLLAMA_MAX_LOADED_MODELS', 'OLLAMA_MAX_QUEUE', 'OLLAMA_KV_CACHE_TYPE',
  'OLLAMA_FLASH_ATTENTION', 'OLLAMA_SCHED_SPREAD', 'OLLAMA_GPU_OVERHEAD', 'OLLAMA_LOAD_TIMEOUT', 'OLLAMA_VULKAN', 'OLLAMA_NO_CLOUD', 'OLLAMA_DEBUG',
];

export function parseConfig(line: string): { config: Record<string, string>; modelsDir: string | null } | null {
  if (!line.includes('msg="server config"')) return null;
  const values = new Map<string, string>();
  for (const [, key, value] of line.matchAll(/[[ ](OLLAMA_\w+):([^\s\]]+)/g)) if (!values.has(key!)) values.set(key!, value!);
  const config = Object.fromEntries(CONFIG.flatMap((key) => (values.has(key) ? [[key, values.get(key)!.replace(/\/\/[^/@]+@/, '//')]] : [])));
  const origins = /[[ ]OLLAMA_ORIGINS:\[([^\]]*)\]/.exec(line)?.[1]?.split(' ');
  if (origins) config.OLLAMA_ORIGINS = origins.includes('*') ? '* (any website)' : `${origins.length} allowed`;
  return { config, modelsDir: values.get('OLLAMA_MODELS') ?? null };
}

const RETRY_MS = 15_000;
const MAX_TRIES = 8;

/** Ollama says once, at its start, which devices it will run models on: `msg="inference compute" library=CUDA ...`. */
export function parseDevice(line: string): DetectedDevice | null {
  if (!line.includes('msg="inference compute"')) return null;
  const fields = new Map<string, string>();
  for (const [, key, raw] of line.matchAll(/\b(\w+)=("(?:[^"\\]|\\.)*"|\S*)/g)) fields.set(key!, raw!.startsWith('"') ? raw!.slice(1, -1).replace(/\\(.)/g, '$1') : raw!);
  const field = (key: string) => fields.get(key) || null;
  const library = field('library');
  if (!library) return null;
  return {
    library, name: field('name'), description: field('description'), compute: field('compute'), driver: field('driver'),
    type: field('type'), total: field('total'),
  };
}

/** Whether a process belongs to the systemd unit, from its /proc/<pid>/cgroup. */
export const inUnit = (cgroup: string, unit: string) => cgroup.split('\n').some((line) => line.endsWith(`/${unit.replace(/\.service$/, '')}.service`));

/** Looks the devices up in the journal of the running server, so a restart of Ollama is noticed and older starts are not mixed in. */
export class DeviceFinder {
  devices: DetectedDevice[] | null = null;
  config: Record<string, string> | null = null;
  modelsDir: string | null = null;
  private pid: number | null = null;
  private tries = 0;
  private triedAt = 0;

  constructor(private unit: string) {}

  /** Call every round; it only does something for a new server, or while that server has not logged its devices yet. */
  async update(servers: number[]): Promise<void> {
    const cgroups = await Promise.all(servers.map((pid) => readFile(`/proc/${pid}/cgroup`, 'utf8').catch(() => '')));
    const pid = servers.find((_, index) => inUnit(cgroups[index]!, this.unit)) ?? null;
    if (pid !== this.pid) {
      this.pid = pid;
      this.devices = this.config = this.modelsDir = null;
      this.tries = this.triedAt = 0;
    }
    if (pid === null || this.devices || this.tries >= MAX_TRIES || (this.tries > 0 && Date.now() - this.triedAt < RETRY_MS)) return;
    this.tries++;
    this.triedAt = Date.now();
    execFile(command('journalctl'), ['-b', `_PID=${pid}`, '-g', 'msg="(inference compute|server config)"', '-o', 'cat', '--no-pager'], { timeout: 10_000 }, (_, stdout) => {
      if (this.pid !== pid) return;
      const lines = String(stdout).split('\n');
      const found = lines.map(parseDevice).filter((device) => device !== null);
      if (found.length) this.devices = found;
      const config = lines.map(parseConfig).findLast((entry) => entry !== null);
      if (config) ({ config: this.config, modelsDir: this.modelsDir } = config);
    });
  }
}
