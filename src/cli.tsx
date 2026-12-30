#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { render } from 'ink';
import { Collector } from './collect/collector.js';
import { createMonitorServer, isLoopback, monitorUrls, signedInLink } from './server.js';
import { localSource, readRemote, remoteSource } from './source.js';
import { App } from './ui/app.js';
import { clean } from './ui/format.js';
import { THEMES } from './ui/widgets.js';

const USAGE = `ollama-monitor: live terminal monitor for Ollama (read-only)

  ollama-monitor                 watch the Ollama on this machine
  ollama-monitor <url>           watch another machine: a monitor server, or a plain Ollama (models only)
  ollama-monitor serve           publish this machine's readings over HTTP for the line above,
                                 and as a web page at /

Options
  --ollama <url>     Ollama on this machine (default http://127.0.0.1:11434)
  --unit <name>      its systemd unit, for the request history (default ollama)
  --host <address>   serve: address to listen on (default 0.0.0.0, every interface;
                     127.0.0.1 keeps it on this machine)
  --port <number>    serve: port to listen on (default 11435)
  --theme <name>     colours of the terminal monitor: ollama (default), violet,
                     or light for light terminals; the t key changes them too
  --json             print one reading as JSON and exit
  -h, --help         show this help

OLLAMA_MONITOR_TOKEN is the shared secret for serve and for the client. When serve listens beyond this machine and none is set,
it makes a new one at each start and prints it, with a link that signs the browser in.
`;

/** Cleaned, because it can repeat what another server or a pasted address says. */
const fail = (message: string): never => {
  console.error(`ollama-monitor: ${clean(message)}`);
  process.exit(1);
};

function httpUrl(raw: string): string {
  const text = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(text)) return fail(`not an address: ${raw}`);
  const url = new URL(text);
  if (url.username || url.password) return fail('put the token in OLLAMA_MONITOR_TOKEN, not in the address');
  let address = url.origin + url.pathname;
  while (address.endsWith('/')) address = address.slice(0, -1);
  return address;
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        ollama: { type: 'string', default: 'http://127.0.0.1:11434' },
        unit: { type: 'string', default: 'ollama' },
        host: { type: 'string', default: '0.0.0.0' },
        port: { type: 'string', default: '11435' },
        theme: { type: 'string', default: THEMES[0]!.name },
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
const theme = THEMES.find(({ name }) => name === values.theme) ?? fail(`not a theme: ${values.theme} (there are ${THEMES.map(({ name }) => name).join(', ')})`);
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
  const app = render(<App source={source} theme={theme} />, { alternateScreen: true, incrementalRendering: true });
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
  // The readings include client addresses and log lines, so beyond this machine there is always a token.
  const secret = token ?? (isLoopback(values.host) ? undefined : randomBytes(24).toString('hex'));
  const collector = new Collector(options);
  const server = createMonitorServer(() => collector.snapshot, secret, (name) => collector.model(name));
  server.on('error', (error) => fail(error.message));
  server.listen(port, values.host, () => {
    const address = server.address();
    const urls = monitorUrls(values.host, typeof address === 'object' && address ? address.port : port, networkInterfaces());
    // A token that was set is known already, so it is not repeated into the log of a service.
    const shown = token && !process.stdout.isTTY ? undefined : secret;
    const lines = [`Monitoring ${options.ollamaUrl}`, '', 'Web page', ...urls.map((url) => `  ${shown ? signedInLink(url, shown) : url}`)];
    if (shown) {
      const quoted = /^[\w.-]+$/.test(shown) ? shown : `'${shown.replaceAll("'", "'\\''")}'`;
      lines.push('', 'Terminal', `  OLLAMA_MONITOR_TOKEN=${quoted} ollama-monitor ${urls.at(-1)}`, '', `Token  ${shown}`);
      if (!token) lines.push('       new at each start; set OLLAMA_MONITOR_TOKEN to keep one');
    } else if (secret) lines.push('', 'Token  the value of OLLAMA_MONITOR_TOKEN');
    console.log(lines.join('\n'));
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
  // Speeds need two samples, and the totals today's log.
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const limit = new Promise((resolve) => setTimeout(resolve, 20_000).unref()); // must not keep a finished run alive
  await Promise.all([pause(2500), Promise.race([collector.ready.then(() => pause(1200)), limit])]);
  const line = `${JSON.stringify(collector.snapshot)}\n`;
  collector.stop();
  process.stdout.write(line);
}
