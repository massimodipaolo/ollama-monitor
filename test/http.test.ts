import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AvailableModels, parseShow } from '../src/collect/ollama.js';
import { createMonitorServer, isLoopback, monitorUrls, signedInLink } from '../src/server.js';
import { readRemote, remoteSource } from '../src/source.js';
import { logo } from '../src/web/logo.js';
import { PAGE } from '../src/web/page.js';
import { SCRIPT } from '../src/web/script.js';
import { sample } from './sample.js';

const open: Server[] = [];
const listen = async (server: Server) => {
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});

describe('monitor over HTTP', () => {
  it('hands the client the same snapshot', async () => {
    expect(await readRemote(await listen(createMonitorServer(() => sample)))).toEqual(sample);
  });

  it('needs the token when one is set', async () => {
    const url = await listen(createMonitorServer(() => sample, 'secret'));
    await expect(readRemote(url)).rejects.toThrow('OLLAMA_MONITOR_TOKEN');
    await expect(readRemote(url, 'wrong')).rejects.toThrow('OLLAMA_MONITOR_TOKEN');
    expect((await readRemote(url, 'secret')).mode).toBe('full');
  });

  it('gives the details of a known model, with the token only', async () => {
    const detail = parseShow('m:latest', {});
    const url = await listen(createMonitorServer(() => sample, 'secret', async (name) => (name === 'm:latest' ? detail : null)));
    const ask = (name: string, token = 'secret') => fetch(`${url}/v1/model?name=${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } });
    expect((await ask('m:latest', 'wrong')).status).toBe(401);
    expect((await ask('other')).status).toBe(404);
    expect(await (await ask('m:latest')).json()).toEqual(detail);
    expect(await remoteSource(url, 'secret').model!('m:latest')).toEqual(detail);
    await expect(remoteSource(url, 'secret').model!('other')).rejects.toThrow('does not know this model');
  });

  it('only answers reads of its own paths', async () => {
    const url = await listen(createMonitorServer(() => sample));
    expect((await fetch(`${url}/v1/snapshot`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${url}/api/ps`)).status).toBe(404);
  });

  it('serves the dashboard without a token, and without readings', async () => {
    const url = await listen(createMonitorServer(() => sample, 'secret'));
    const response = await fetch(`${url}/`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(html).not.toContain(sample.models[0]!.name);
    expect(html).not.toContain('secret');
    const policy = response.headers.get('content-security-policy');
    for (const tag of ['script', 'style']) {
      const inline = html.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!;
      expect(policy).toContain(`${tag}-src 'sha256-${createHash('sha256').update(inline).digest('base64')}'`);
    }
    expect((await fetch(`${url}/`, { method: 'POST' })).status).toBe(405);
  });

  it('shows the logo in the page and its tab, the same as in the README', () => {
    expect(PAGE).toMatch(/<header>\s*<svg [^>]*aria-hidden="true"/);
    const icon = /<link rel="icon" href="data:image\/svg\+xml,([^"]+)">/.exec(PAGE)![1]!;
    expect(decodeURIComponent(icon)).toBe(logo(''));
    expect(readFileSync(new URL('../assets/logo.svg', import.meta.url), 'utf8')).toBe(logo('role="img" aria-label="ollama-monitor"'));
  });

  it('has every element its script fills in', () => {
    const used = new Set([...SCRIPT.matchAll(/(?:\$|table|update|badge)\('([\w-]+)'/g)].map((match) => match[1]!));
    expect([...used]).toEqual(expect.arrayContaining(['today', 'by-model', 'detail-body', 'available', 'gpus', 'detected', 'processes']));
    for (const id of used) expect(PAGE).toContain(`id="${id}"`);
  });

  it('falls back to loaded models when the address is a plain Ollama', async () => {
    const bodies: Record<string, unknown> = { '/api/version': { version: '0.40.26' }, '/api/ps': { models: [{ name: 'm:latest', size: 10, size_vram: 5 }] },
      '/api/tags': { models: [{ name: 'other:7b', size: 20, details: { parameter_size: '7B', quantization_level: '', context_length: 4096 } }] } };
    const url = await listen(
      createServer((req, res) => {
        const body = bodies[req.url!];
        res.writeHead(body ? 200 : 404).end(body ? JSON.stringify(body) : '404 page not found');
      }),
    );
    const snapshot = await readRemote(url);
    expect(snapshot).toMatchObject({ mode: 'basic', slots: null, connections: null, host: null, rates: { gen: null } });
    expect(snapshot.models[0]).toMatchObject({ name: 'm:latest', vram: 5 });
    expect(snapshot.available).toEqual([{ name: 'other:7b', size: 20, params: '7B', quant: null, maxContext: 4096, capabilities: [], modifiedAt: null }]);
    expect(snapshot.notes[0]).toContain('ollama-monitor serve');
  });

  it('asks for the available models again only after a change', async () => {
    let asked = 0;
    const url = await listen(createServer((_, res) => res.end(JSON.stringify({ models: [{ name: `m${++asked}` }] }))));
    const library = new AvailableModels(url);
    const names = async (changedAt?: number) => (await library.read(changedAt))?.map((model) => model.name);
    expect(await names()).toEqual(['m1']);
    expect(await names(Date.now() - 60_000)).toEqual(['m1']);
    expect(await names(Date.now() + 1000)).toEqual(['m2']);
    expect(asked).toBe(2);
  });

  it('asks a plain Ollama for the monitor page only once', async () => {
    const asked: string[] = [];
    const url = await listen(
      createServer((req, res) => {
        asked.push(req.url!);
        if (req.url === '/v1/snapshot') res.writeHead(404).end();
        else res.end('{}');
      }),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let updates = 0;
      let arrived = () => {};
      const next = () => new Promise<void>((resolve) => (arrived = resolve));
      let wait = next();
      const stop = remoteSource(url).start(() => {
        updates++;
        arrived();
      });
      await wait;
      wait = next();
      await vi.advanceTimersByTimeAsync(5000);
      await wait;
      stop();
      expect(updates).toBe(2);
    } finally {
      vi.useRealTimers();
    }
    expect(asked.filter((path) => path === '/v1/snapshot')).toHaveLength(1);
    expect(asked.filter((path) => path === '/api/tags')).toHaveLength(1);
  });

  it('prints addresses that can be opened, and a link that carries the token after the #', () => {
    const address = (address: string, family: 'IPv4' | 'IPv6', internal = false) => ({ address, family, internal }) as NetworkInterfaceInfo;
    const interfaces = {
      lo: [address('127.0.0.1', 'IPv4', true)], eth0: [address('192.168.1.10', 'IPv4'), address('fe80::1', 'IPv6')], docker0: [address('172.17.0.1', 'IPv4')],
    };
    expect(monitorUrls('0.0.0.0', 11435, interfaces)).toEqual(['http://127.0.0.1:11435', 'http://192.168.1.10:11435']);
    expect(monitorUrls('127.0.0.1', 80, interfaces)).toEqual(['http://127.0.0.1:80']);
    expect(monitorUrls('::1', 80, interfaces)).toEqual(['http://[::1]:80']);
    const link = new URL(signedInLink('http://h:1', 'a+b/&#c'));
    expect([link.search, new URLSearchParams(link.hash.slice(1)).get('token')]).toEqual(['', 'a+b/&#c']);
  });

  it('knows which addresses stay on this machine', () => {
    expect(['127.0.0.1', '127.1.2.3', '::1', 'localhost'].every(isLoopback)).toBe(true);
    expect(['0.0.0.0', '::', '192.168.1.5', '127.0.0.1.example.com'].some(isLoopback)).toBe(false);
  });
});
