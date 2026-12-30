import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { NetworkInterfaceInfo } from 'node:os';
import type { ModelDetail, Snapshot } from './types.js';
import { PAGE, PAGE_HEADERS } from './web/page.js';

export const isLoopback = (host: string) => host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);

const VIRTUAL = /^(docker|br-|veth|virbr|cni|flannel|podman)/;

/** Addresses to open in a browser. Listening on every interface has no address of its own, so this machine's are listed, loopback first. */
export function monitorUrls(host: string, port: number, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  const url = (address: string) => `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
  if (host !== '0.0.0.0' && host !== '::') return [url(host)];
  const network = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => address.address);
  return ['127.0.0.1', ...new Set(network)].map(url);
}

/** Opens the page already signed in. A browser never sends the part after # to any server, so the token stays out of access logs. */
export const signedInLink = (url: string, token: string) => `${url}/#token=${encodeURIComponent(token)}`;

const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Read-only: one JSON document, details of one model on request, and a page at / that shows the document. The document carries client addresses, model names and log lines, so anything but loopback needs a token; the page itself holds no readings. */
export function createMonitorServer(getSnapshot: () => Snapshot | null, token?: string, getModel?: (name: string) => Promise<ModelDetail | null>): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
      res.end(JSON.stringify(body));
    };
    const [path, query] = (req.url ?? '/').split('?');
    if (path !== '/' && path !== '/healthz' && path !== '/v1/snapshot' && !(path === '/v1/model' && getModel)) return send(404, { error: 'not found' });
    if (req.method !== 'GET') return send(405, { error: 'method not allowed' }, { allow: 'GET' });
    if (path === '/') {
      res.writeHead(200, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...PAGE_HEADERS });
      return res.end(PAGE);
    }
    if (path === '/healthz') return send(200, { ok: true });
    if (token && !same(req.headers.authorization ?? '', `Bearer ${token}`)) return send(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
    if (path === '/v1/model' && getModel) {
      return void getModel(new URLSearchParams(query).get('name') ?? '').then(
        (model) => (model ? send(200, model) : send(404, { error: 'no such model' })),
        () => send(502, { error: 'Ollama did not answer' }),
      );
    }
    const snapshot = getSnapshot();
    return snapshot ? send(200, snapshot) : send(503, { error: 'starting' });
  });
}
