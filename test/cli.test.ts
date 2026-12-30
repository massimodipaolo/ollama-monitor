import { spawn } from 'node:child_process';
import { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMonitorServer } from '../src/server.js';
import { fakeMachine, listen, type Machine } from './machine.js';
import { sample } from './sample.js';

vi.mock('node:fs/promises', async (original) => (await import('./machine.js')).withFakeProc(await original()));
vi.mock('../src/collect/commands.js', async () => (await import('./machine.js')).fakeCommands);

// Ink draws in memory instead of on the terminal.
const ink = vi.hoisted(() => {
  process.env.FORCE_COLOR = '3'; // read once, when Ink loads
  return { options: {} };
});
vi.mock('ink', async (original) => {
  const real = await original<typeof import('ink')>();
  return { ...real, render: (node: Parameters<typeof real.render>[0], options: object) => real.render(node, { ...options, ...ink.options }) };
});

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 20 });

it('gives its exit code and messages to the shell', async () => {
  const root = resolve(import.meta.dirname, '..');
  const cli = (...args: string[]) =>
    new Promise<object>((done) => {
      const child = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, 'src/cli.tsx'), ...args]);
      let [out, err] = ['', ''];
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('close', (code) => done({ code, out, err }));
    });
  const [help, wrong] = await Promise.all([cli('--help'), cli('--nope')]);
  expect(help).toEqual({ code: 0, out: expect.stringContaining('ollama-monitor serve'), err: '' });
  expect(wrong).toEqual({ code: 1, out: '', err: expect.stringMatching(/^ollama-monitor: Unknown option '--nope'/) });
}, 20_000);

// The same file run inside this process, where coverage sees it.
describe('cli', () => {
  class Exit extends Error {
    constructor(readonly code: unknown) {
      super(`exit ${code}`);
    }
  }
  let machine: Machine;
  let out: string;
  let err: string;
  const servers: { server: Server; host: unknown }[] = [];
  const signals = ['SIGINT', 'SIGTERM'] as const;
  let before: Map<string, Function[]>;
  /** Only what the program added: the test runner listens to signals too. */
  const added = (signal: (typeof signals)[number]) => process.listeners(signal).filter((listener) => !before.get(signal)!.includes(listener));

  /** Runs cli.tsx from the start. Gives the exit code, 0 when it ends by itself. */
  async function run(...args: string[]): Promise<unknown> {
    process.argv = ['node', 'ollama-monitor', ...args];
    vi.resetModules();
    try {
      await import('../src/cli.js');
      return 0;
    } catch (error) {
      if (error instanceof Exit) return error.code;
      throw error;
    }
  }
  const pretend = (target: object, key: string, value: unknown) => {
    const own = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true });
    restore.push(() => (own ? Object.defineProperty(target, key, own) : Reflect.deleteProperty(target, key)));
  };
  const restore: (() => unknown)[] = [];
  const setTty = (isTTY: boolean) => [process.stdin, process.stdout].forEach((stream) => pretend(stream, 'isTTY', isTTY));

  beforeEach(async () => {
    machine = await fakeMachine();
    vi.stubEnv('OLLAMA_MONITOR_TOKEN', '');
    out = err = '';
    before = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    pretend(process, 'platform', 'linux');
    pretend(process, 'argv', process.argv);
    setTty(false);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Exit(code);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => Boolean((out += text)));
    vi.spyOn(console, 'log').mockImplementation((text) => void (out += `${text}\n`));
    vi.spyOn(console, 'error').mockImplementation((text) => void (err += `${text}\n`));
  });
  afterEach(async () => {
    for (const signal of signals) {
      for (const listener of added(signal)) {
        if (signal === 'SIGTERM') try { (listener as () => void)(); } catch { /* it ends with process.exit */ }
        process.removeListener(signal, listener as () => void);
      }
    }
    vi.restoreAllMocks();
    for (const undo of restore.splice(0).reverse()) undo();
    await Promise.all(servers.splice(0).map(({ server }) => new Promise((done) => server.close(done))));
    await machine.close();
  });

  it('explains the options', async () => {
    expect(await run('-h')).toBe(0);
    expect(out).toContain('--port <number>');
  });

  it.each([
    [['http://['], 'not an address: http://['],
    [['--ollama', 'http://['], 'not an address: http://['],
    [['http://:secret@host:11435'], 'put the token in OLLAMA_MONITOR_TOKEN, not in the address'],
    [['host', 'other'], 'unexpected argument: other'],
    [['host', 'a\u001b[2J\nb'], 'unexpected argument: a [2J b'], // nothing that steers the terminal or fakes a line
    [['serve', '--port', '70000'], 'not a port: 70000'],
    [['serve', '--port', 'http'], 'not a port: http'],
    [['--theme', 'mint'], 'not a theme: mint (there are ollama, violet, light)'],
    [[], 'the monitor needs a terminal; use --json for scripts'],
  ])('refuses %j', async (args, message) => {
    // Commands that ask for a terminal are refused later than a wrong address.
    if (args[0]?.startsWith('http')) setTty(true);
    expect(await run(...args)).toBe(1);
    expect(err).toBe(`ollama-monitor: ${message}\n`);
    expect(out).toBe('');
  });

  it('refuses an option it does not know', async () => {
    expect(await run('--nope')).toBe(1);
    expect(err).toMatch(/^ollama-monitor: Unknown option '--nope'/);
  });

  it.each([[['serve']], [['--json']], [[]]])('reads this machine only on Linux: %j', async (args) => {
    pretend(process, 'platform', 'darwin');
    setTty(true);
    expect(await run(...args)).toBe(1);
    expect(err).toContain('needs Linux; give the address of a monitor server instead');
  });

  describe('--json', () => {
    it('prints one reading of this machine, with speeds and totals', async () => {
      expect(await run('--json', '--ollama', machine.url)).toBe(0);
      expect(out.trim().split('\n')).toHaveLength(1);
      const snapshot = JSON.parse(out);
      expect(snapshot).toMatchObject({ schema: 1, mode: 'full', models: [{ name: 'chat:7b' }], today: { requests: 1 } });
      expect(snapshot.rates.gen).toBeGreaterThan(0);
    }, 10_000);

    it('prints the reading of another machine, given its token', async () => {
      const server = createMonitorServer(() => sample, 'secret');
      servers.push({ server, host: null });
      const url = await listen(server);
      expect(await run('--json', url)).toBe(1);
      expect(err).toContain('wants a token');
      expect(out).toBe('');
      vi.stubEnv('OLLAMA_MONITOR_TOKEN', 'secret');
      expect(await run('--json', `${url.replace('http://', '')}/`)).toBe(0); // as people type it
      expect(JSON.parse(out)).toEqual(sample);
    });
  });

  describe('serve', () => {
    /** Listens on loopback whatever the program asks for, which is noted: a test should not open a port to the network. */
    beforeEach(() => {
      const real = Server.prototype.listen as (...args: unknown[]) => Server;
      vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
        const [port, host, ...rest] = args;
        servers.push({ server: this, host });
        return real.call(this, port, '127.0.0.1', ...rest);
      } as never);
    });
    const serve = (...args: string[]) => run('serve', '--ollama', machine.url, '--port', '0', ...args);
    const read = (token?: string) => {
      const { port } = servers.at(-1)!.server.address() as AddressInfo;
      return fetch(`http://127.0.0.1:${port}/v1/snapshot`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    };

    it('listens beyond this machine only with a token, which it makes and prints', async () => {
      expect(await serve()).toBe(0);
      expect(servers.at(-1)!.host).toBe('0.0.0.0');
      const token = /^Token {2}([0-9a-f]{48})$/m.exec(out)![1]!;
      expect(out).toContain(`Monitoring ${machine.url}`);
      expect(out).toMatch(new RegExp(`^ {2}http://127\\.0\\.0\\.1:\\d+/#token=${token}$`, 'm'));
      expect(out).toMatch(new RegExp(`^ {2}OLLAMA_MONITOR_TOKEN=${token} ollama-monitor http://`, 'm'));
      expect(out).toContain('new at each start');
      expect((await read()).status).toBe(401);
      expect(await (await read(token)).json()).toMatchObject({ mode: 'full', models: [{ name: 'chat:7b' }] });
    });

    it('needs no token on loopback', async () => {
      expect(await serve('--host', '127.0.0.1')).toBe(0);
      expect(out).toMatch(/Web page\n {2}http:\/\/127\.0\.0\.1:\d+\n$/);
      expect((await read()).status).toBe(200);
    });

    it('does not repeat a token that was set into the log of a service', async () => {
      vi.stubEnv('OLLAMA_MONITOR_TOKEN', 'my-own');
      expect(await serve()).toBe(0);
      expect(out).toContain('the value of OLLAMA_MONITOR_TOKEN');
      expect(out).not.toContain('my-own');
      expect((await read('my-own')).status).toBe(200);
    });

    it('shows a token that was set in a terminal, quoted for the shell', async () => {
      vi.stubEnv('OLLAMA_MONITOR_TOKEN', "it's mine");
      setTty(true);
      expect(await serve('--host', '127.0.0.1')).toBe(0);
      expect(out).toContain(`OLLAMA_MONITOR_TOKEN='it'\\''s mine' ollama-monitor http://127.0.0.1:`);
      expect(out).toContain("#token=it's%20mine");
      expect(out).not.toContain('new at each start');
    });

    it('gives the details of a model', async () => {
      expect(await serve('--host', '127.0.0.1')).toBe(0);
      const { port } = servers.at(-1)!.server.address() as AddressInfo;
      expect(await (await fetch(`http://127.0.0.1:${port}/v1/model?name=chat:7b`)).json()).toMatchObject({ name: 'chat:7b', layers: 32 });
    });

    it('fails when the port is taken', async () => {
      const taken = new URL(machine.url).port;
      const exit = vi.mocked(process.exit).mockImplementation((() => {}) as never); // called from an event, where nobody could catch
      await run('serve', '--ollama', machine.url, '--host', '127.0.0.1', '--port', taken);
      await eventually(() => expect(exit).toHaveBeenCalledWith(1));
      expect(err).toContain('EADDRINUSE');
      servers.pop(); // it never opened
    });

    it.each(signals)('ends on %s', async (signal) => {
      await serve('--host', '127.0.0.1');
      expect(added(signal)).toHaveLength(1);
      expect(() => (added(signal)[0] as () => void)()).toThrow('exit 0');
    });
  });

  describe('in a terminal', () => {
    let frame: string;
    let colored: string;
    let stdin: PassThrough;
    beforeEach(() => {
      setTty(true);
      frame = colored = '';
      const stdout = Object.assign(new PassThrough(), { columns: 120, rows: 40, isTTY: true });
      stdout.write = ((text: string, ...rest: unknown[]) => {
        if (text.includes('OLLAMA MONITOR')) frame = stripVTControlCharacters((colored = text));
        const done = rest.at(-1);
        if (typeof done === 'function') queueMicrotask(() => done());
        return true;
      }) as typeof stdout.write;
      stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
      ink.options = { stdout, stdin, debug: true, patchConsole: false, alternateScreen: false, incrementalRendering: false };
    });

    it('watches this machine until q', async () => {
      const ended = run('--ollama', machine.url);
      await eventually(() => expect(frame).toMatch(/chat:7b[^]*\[LIVE\][^]*1 \/ 2 slots busy/));
      expect(frame).toContain(`local ${machine.url}`);
      stdin.write('q');
      expect(await ended).toBe(0);
    });

    it('watches another machine', async () => {
      const server = createMonitorServer(() => sample);
      servers.push({ server, host: null });
      const url = await listen(server);
      const ended = run(url);
      await eventually(() => expect(frame).toMatch(/mistral-5-nano:latest[^]*3 \/ 4 slots busy/));
      expect(frame).toContain(url);
      stdin.write('q');
      expect(await ended).toBe(0);
    });

    it('starts in the theme asked for, and t goes to the next', async () => {
      const server = createMonitorServer(() => sample);
      servers.push({ server, host: null });
      const ended = run(await listen(server), '--theme', 'light');
      /** The true colour of the text, or 48 of its ground, in the codes just before it. */
      const color = (text: string, kind = 38) => {
        const codes = colored.slice(0, colored.indexOf(text)).match(/(?:\x1b\[[\d;]*m)*$/)![0];
        return new RegExp(`\\[${kind};2;([\\d;]+)m`).exec(codes)?.[1];
      };
      const colors = () => ({ title: color(' ^•>•^', 48), tab: color('[1 Overview]'), live: color('● Generating') });
      await eventually(() => expect(colors()).toEqual({ title: '63;63;70', tab: '63;63;70', live: '12;138;96' }));
      stdin.write('t');
      // Grey, with the live readings in mint; the tab in the terminal's own colour, to be readable on any ground.
      await eventually(() => expect(colors()).toEqual({ title: '228;228;231', tab: undefined, live: '52;211;153' }));
      stdin.write('t');
      await eventually(() => expect(colors()).toEqual({ title: '163;145;255', tab: '163;145;255', live: '163;145;255' }));
      stdin.write('q');
      expect(await ended).toBe(0);
    });
  });
});
