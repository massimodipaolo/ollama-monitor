import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { DetectedDevice } from '../types.js';

const RETRY_MS = 15_000;
const MAX_TRIES = 8;

/** Ollama says once, at its start, which devices it will run models on: `msg="inference compute" library=CUDA ...`. */
export function parseDevice(line: string): DetectedDevice | null {
  if (!line.includes('msg="inference compute"')) return null;
  const fields = new Map<string, string>();
  for (const [, key, raw] of line.matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S*)/g)) fields.set(key!, raw!.startsWith('"') ? raw!.slice(1, -1).replace(/\\(.)/g, '$1') : raw!);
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
      this.devices = null;
      this.tries = this.triedAt = 0;
    }
    if (pid === null || this.devices || this.tries >= MAX_TRIES || (this.tries > 0 && Date.now() - this.triedAt < RETRY_MS)) return;
    this.tries++;
    this.triedAt = Date.now();
    execFile('journalctl', ['-b', `_PID=${pid}`, '-g', 'inference compute', '-o', 'cat', '--no-pager'], { timeout: 10_000 }, (_, stdout) => {
      const found = String(stdout).split('\n').map(parseDevice).filter((device) => device !== null);
      if (this.pid === pid && found.length) this.devices = found;
    });
  }
}
