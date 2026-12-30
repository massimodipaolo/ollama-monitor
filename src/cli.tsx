#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { render } from 'ink';
import { Collector } from './collect/collector.js';
import { createMonitorServer, isLoopback } from './server.js';
import { localSource, readRemote, remoteSource } from './source.js';
import { App } from './ui/app.js';

const USAGE = `ollama-monitor: live terminal monitor for Ollama (read-only)

  ollama-monitor                 watch the Ollama on this machine
  ollama-monitor <url>           watch another machine: a monitor server, or a plain Ollama (models only)
  ollama-monitor serve           publish this machine's readings over HTTP for the line above,
                                 and as a web page at /

Options
  --ollama <url>     Ollama on this machine (default http://127.0.0.1:11434)
  --unit <name>      its systemd unit, for the request history (default ollama)
  --host <address>   serve: address to listen on (default 127.0.0.1)
  --port <number>    serve: port to listen on (default 11435)
  --json             print one reading as JSON and exit
  -h, --help         show this help

OLLAMA_MONITOR_TOKEN is the shared secret for serve and for the client. It is required when serve listens beyond this machine.
`;

const fail = (message: string): never => {
  console.error(`ollama-monitor: ${message}`);
  process.exit(1);
};

function httpUrl(raw: string): string {
  const text = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(text)) return fail(`not an address: ${raw}`);
  const url = new URL(text);
  if (url.username || url.password) return fail('put the token in OLLAMA_MONITOR_TOKEN, not in the address');
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        ollama: { type: 'string', default: 'http://127.0.0.1:11434' },
        unit: { type: 'string', default: 'ollama' },
        host: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '11435' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    return fail((error as Error).message);
  }
}

const { values, positionals } = readArgs();
const token = process.env.OLLAMA_MONITOR_TOKEN || undefined;
const options = { ollamaUrl: httpUrl(values.ollama), unit: values.unit };
const [target, ...extra] = positionals;

if (values.help) {
  process.stdout.write(USAGE);
} else if (extra.length) {
  fail(`unexpected argument: ${extra[0]}`);
} else if (target === 'serve') {
  await serve();
} else if (values.json) {
  await printJson();
} else {
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('the monitor needs a terminal; use --json for scripts');
  if (!target) requireLinux();
  const source = target ? remoteSource(httpUrl(target), token) : localSource(options);
  const app = render(<App source={source} />, { alternateScreen: true, incrementalRendering: true });
  await app.waitUntilExit();
  process.exit(0);
}

function requireLinux(): void {
  if (process.platform !== 'linux') fail('reading this machine needs Linux; give the address of a monitor server instead');
}

async function serve(): Promise<void> {
  requireLinux();
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`not a port: ${values.port}`);
  if (!isLoopback(values.host) && !token) fail(`listening on ${values.host} needs OLLAMA_MONITOR_TOKEN: the readings include client addresses and log lines`);
  const collector = new Collector(options);
  const server = createMonitorServer(() => collector.snapshot, token);
  server.on('error', (error) => fail(error.message));
  server.listen(port, values.host, () => {
    const address = server.address();
    console.log(`Monitoring ${options.ollamaUrl} on http://${values.host}:${typeof address === 'object' ? address?.port : port}${token ? ' (token required)' : ''}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      collector.stop();
      process.exit(0);
    });
  }
  await collector.start();
}

async function printJson(): Promise<void> {
  if (target) {
    const snapshot = await readRemote(httpUrl(target), token).catch((error: Error) => fail(error.message));
    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
    return;
  }
  requireLinux();
  const collector = new Collector(options);
  await collector.start();
  await new Promise((resolve) => setTimeout(resolve, 2500)); // speeds need two samples
  const line = `${JSON.stringify(collector.snapshot)}\n`;
  collector.stop();
  process.stdout.write(line);
}
