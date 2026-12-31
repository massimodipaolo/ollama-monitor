// A made-up Ollama machine for the tests: its /proc, its commands and its HTTP servers. Nothing here reads the real one.
//
// A test file that uses it needs these lines, because only the file itself can replace a module; without them it would read the real machine:
//   vi.mock('node:fs/promises', async (original) => (await import('./machine.js')).withFakeProc(await original()));
//   vi.mock('../src/collect/commands.js', async () => (await import('./machine.js')).fakeCommands);
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type * as Fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';

/** Reads below /proc go to the folder in FAKE_PROC. An environment variable, because it outlives vi.resetModules(). */
export function withFakeProc(real: typeof Fs): typeof Fs {
  const moved = (path: unknown) => (typeof path === 'string' && /^\/proc(\/|$)/.test(path) ? join(process.env.FAKE_PROC ?? '/nonexistent', path.slice(5)) : path);
  const wrap = (read: (...args: never[]) => unknown) => (path: unknown, ...rest: unknown[]) => read(...([moved(path), ...rest] as never[]));
  return { ...real, readFile: wrap(real.readFile) as typeof Fs.readFile, readdir: wrap(real.readdir) as typeof Fs.readdir };
}

/** The commands come from the folder in FAKE_BIN. */
export const fakeCommands = { command: (name: string) => join(process.env.FAKE_BIN ?? '/nonexistent', name) };

export const BLOB = `sha256-${'a'.repeat(64)}`;
export const SERVER_PID = 100, RUNNER_PID = 200;

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const DEVICE = 'time=x level=INFO msg="inference compute" id=0 library=CUDA compute=8.9 name=CUDA0 description="Test GPU" driver=13.0 type=discrete total="24.0 GiB"';

/** Each prints a file beside it, by what it is asked for; those that follow something then stay, as the real ones do. */
const COMMANDS = {
  'nvidia-smi': `case "$1" in *utilization*) cat "$here/gpus" ;; *event_reasons*) cat "$here/throttles" ;; *) cat "$here/apps" ;; esac
exec sleep 60`,
  journalctl: `echo "$*" >> "$here/journalctl.calls"
case " $* " in
  *" _PID="*) cat "$here/start-$(echo "$2" | cut -d= -f2)" ;;
  *" -f "*) cat "$here/follow"; exec sleep 60 ;;
  *) cat "$here/history" ;;
esac`,
  systemctl: 'cat "$here/unit"',
};

const journal = (lines: [at: number, text: string][], cursor: string) =>
  lines.map(([at, text], i) => `${JSON.stringify({ MESSAGE: text, __REALTIME_TIMESTAMP: String(Math.round(at * 1000)), __CURSOR: `${cursor}${i}` })}\n`).join('');

/** /proc/<pid>/stat with the CPU time used and the time since boot of its start, both in ticks. */
export const statLine = (pid: number, ticks: number, started: number) => `${pid} (a name) S 1 2 2 0 -1 4194560 0 0 0 0 ${ticks} 0 0 0 20 0 17 0 ${started} 0`;

/** One loaded model with two slots, the first of them writing. */
export async function fakeMachine() {
  const root = mkdtempSync(join(tmpdir(), 'ollama-monitor-'));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const servers: Server[] = [];
  const serve = (answer: (path: string, body: { model?: string }) => unknown) => {
    const server = createServer((req, res) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => {
        const body = answer(req.url!, text ? JSON.parse(text) : {});
        res.writeHead(body === undefined ? 404 : 200).end(JSON.stringify(body ?? {}));
      });
    });
    servers.push(server);
    return listen(server);
  };

  /** What Ollama answers, by path; a test may change it. Every call is noted in `asked`. */
  const api: Record<string, unknown> = {
    '/api/version': { version: '0.40.26' },
    '/api/ps': { models: [{ name: 'chat:7b', digest: 'd1', size: 1000, size_vram: 1000, context_length: 4096, details: { parameter_size: '7B', quantization_level: 'Q4_K_M' } }] },
    '/api/tags': { models: [{ name: 'chat:7b', size: 900 }, { name: 'other:3b', size: 300 }] },
    '/api/show': { thinking: { values: ['low', true, 'high'], default: 'high' }, modelfile: `# made by a test\nFROM ${root}/models/blobs/${BLOB}\n`, model_info: { 'general.architecture': 'llama', 'llama.block_count': 32 } },
  };
  const asked: string[] = [];
  const url = await serve((path, body) => {
    asked.push(body.model ? `${path} ${body.model}` : path);
    return api[path];
  });
  let output = 100;
  /** Fields the runner adds to its first slot; a test may change them. */
  const slot: { prompt?: string } = {};
  const runnerUrl = await serve((path) =>
    path === '/slots'
      ? [
          { id: 0, n_ctx: 4096, is_processing: true, id_task: 11, n_prompt_tokens: 500 + (output += 10), n_prompt_tokens_processed: 400, n_prompt_tokens_cache: 100, params: { n_predict: -1, temperature: 1 }, next_token: [{ n_decoded: output }], ...slot },
          { id: 1, n_ctx: 4096, is_processing: false },
        ]
      : undefined,
  );

  for (const [name, body] of Object.entries(COMMANDS)) {
    write(`bin/${name}`, `#!/bin/sh\nhere=$(dirname "$0")\n${body}\n`);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  write('bin/gpus', '0, Test GPU, 90, 65, 300.5, 450, 2500, 3000, 1024, 24576, 40, P2, 580.1, 0:01:00.0\n');
  write('bin/throttles', '0, 0x0000000000000004, 5000, 0, 0\n');
  write('bin/apps', `${RUNNER_PID}, GPU-a, 512\n`);
  write('bin/unit', 'NRestarts=1\nMemoryPeak=4096\n');
  write(`bin/start-${SERVER_PID}`, `time=x level=INFO msg="server config" env="map[OLLAMA_KEEP_ALIVE:1h0m0s OLLAMA_MODELS:${root}/models]"\n${DEVICE}\n`);

  // One request that has finished, and one that is still running. They end now, so that they are of today at any hour.
  const now = Date.now();
  const history: [number, string][] = [
    [now - 9000, 'time=x level=INFO msg="server config" env="map[OLLAMA_KEEP_ALIVE:1h]"'],
    [now - 8000, `time=x level=INFO msg="using llama-server for model" model=${root}/models/blobs/${BLOB}`],
    [now - 7000, 'load_tensors: offloaded 33/33 layers to GPU'],
    [now - 6500, 'time=x level=INFO msg="llama-server started in 1.50 seconds"'],
    [now - 5000, 'slot launch_slot_: id  0 | task 10 | processing task, is_child = 0'],
    [now - 5000, 'slot   operator(): id  0 | task 10 | new prompt, n_ctx_slot = 4096, n_keep = 4, task.n_tokens = 70'],
    [now, 'slot print_timing: id  0 | task 10 |        eval time =    2000.00 ms /   100 tokens (   20.00 ms per token,    50.00 tokens per second)'],
    [now, 'slot      release: id  0 | task 10 | stop processing: n_tokens = 170, truncated = 0'],
  ];
  write('bin/history', journal(history, 'past-'));
  write('bin/follow', `${journal([
    [now - 3000, 'slot launch_slot_: id  0 | task 11 | processing task, is_child = 0'],
    [now, '[GIN] 2026/12/30 - 12:00:00 | 200 |    5s |    192.0.2.21 | POST     "/api/chat"'],
  ], 'new-')}{"MESSAGE": "cut o\n`);

  write(`models/blobs/${BLOB}`, 'x'.repeat(900));
  write('proc/stat', 'cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 1 1 1\n');
  write('proc/meminfo', 'MemTotal:       1000 kB\nMemAvailable:    400 kB\nSwapTotal:       200 kB\nSwapFree:        150 kB\n');
  write('proc/vmstat', 'pgpgin 1000\npgpgout 2000\n');
  write('proc/uptime', '1000.00 5000.00\n');
  // One client on Ollama's port.
  const port = Number(new URL(url).port).toString(16).toUpperCase().padStart(4, '0');
  write('proc/net/tcp', `  sl  local_address rem_address   st\n   0: 0100007F:${port} 150200C0:BE76 01 0 0\n`);
  const process_ = (pid: number, argv: string[]) => {
    write(`proc/${pid}/cmdline`, `${argv.join('\0')}\0`);
    write(`proc/${pid}/stat`, statLine(pid, 500, 40_000));
    write(`proc/${pid}/status`, 'Name:\tx\nVmRSS:\t    2048 kB\nThreads:\t9\n');
    write(`proc/${pid}/cgroup`, '0::/system.slice/ollama.service\n');
  };
  process_(1, ['/sbin/init']);
  process_(SERVER_PID, ['/usr/local/bin/ollama', 'serve']);
  const startRunner = (pid = RUNNER_PID, address = runnerUrl) =>
    process_(pid, ['/usr/local/lib/ollama/llama-server', '--model', `${root}/models/blobs/${BLOB}`, '--port', new URL(address).port, '-c', '8192', '-np', '2']);
  startRunner();
  mkdirSync(join(root, 'empty'));

  const useCommands = (installed: boolean) => vi.stubEnv('FAKE_BIN', join(root, installed ? 'bin' : 'empty'));
  vi.stubEnv('FAKE_PROC', join(root, 'proc'));
  useCommands(true);

  return {
    root, url, api, asked, slot, write, startRunner,
    /** Whether nvidia-smi, journalctl and systemctl are there at all. */
    useCommands,
    addProcess: process_,
    remove: (name: string) => rmSync(join(root, name), { recursive: true, force: true }),
    async close() {
      vi.unstubAllEnvs();
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export type Machine = Awaited<ReturnType<typeof fakeMachine>>;
