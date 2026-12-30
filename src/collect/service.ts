import { execFile } from 'node:child_process';
import { readdir, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Host, Num } from '../types.js';
import { command } from './commands.js';
import { numberOf } from './fields.js';

const EVERY_MS = 60_000;

/** systemd prints "[not set]" or the largest 64-bit number for what it does not know. */
export function parseService(text: string): NonNullable<Host['service']> {
  const value = (key: string): Num => {
    const found = numberOf(text, key);
    return found === null || found > 2 ** 53 ? null : found;
  };
  return { restarts: value('NRestarts'), peakMemory: value('MemoryPeak') };
}

async function readStorage(modelsDir: string): Promise<NonNullable<Host['storage']>> {
  let disk = null;
  // The directory may be closed to us, but its disk is the same as its parent's unless it is a mount point itself.
  for (let path = modelsDir; !disk; path = dirname(path)) {
    disk = await statfs(path).catch(() => null);
    if (path === dirname(path)) break;
  }
  const blobs = join(modelsDir, 'blobs');
  const sizes = await readdir(blobs).then((names) => Promise.all(names.map((name) => stat(join(blobs, name)).then((file) => file.size, () => 0))), () => null);
  return {
    free: disk ? disk.bavail * disk.bsize : null,
    total: disk ? disk.blocks * disk.bsize : null,
    // Measured on the files: models share some of them, so the sizes Ollama lists add up to more.
    models: sizes ? sizes.reduce((all, size) => all + size, 0) : null,
  };
}

/** Things that change slowly: the unit's restarts and memory peak, and the disk that holds the models. */
export class SlowReader {
  service: Host['service'] = null;
  storage: Host['storage'] = null;
  private readAt = 0;
  private dir: string | null = null;

  constructor(private unit: string) {}

  update(modelsDir: string | null): void {
    const now = Date.now();
    if (now - this.readAt < EVERY_MS && modelsDir === this.dir) return;
    this.readAt = now;
    this.dir = modelsDir;
    execFile(command('systemctl'), ['show', this.unit, '-p', 'NRestarts,MemoryPeak'], { timeout: 10_000 }, (error, stdout) => {
      this.service = error ? null : parseService(String(stdout));
    });
    if (modelsDir) void readStorage(modelsDir).then((storage) => (this.storage = storage), () => (this.storage = null));
  }
}
