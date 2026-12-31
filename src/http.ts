/** GET JSON over a one-shot connection, so the monitor's own polling does not show up as an open client connection. */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export class HttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(`${url} answered ${status}`);
  }
}

const MAX_BYTES = 8 * 1024 * 1024;

export function fetchJson<T>(url: string, options: { method?: 'GET' | 'POST'; body?: unknown; token?: string; timeoutMs?: number; maxBytes?: number } = {}): Promise<T> {
  const { method = 'GET', body, token, timeoutMs = 3000, maxBytes = MAX_BYTES } = options;
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
      method,
      agent: false,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
      },
    });
    req.on('error', (error) => reject(error.name === 'AbortError' || error.name === 'TimeoutError' ? new Error(`${target.origin} did not answer in time`) : error));
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error(`${target.origin} sent too much data`));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new HttpError(res.statusCode ?? 0, target.origin + target.pathname));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch {
          reject(new Error(`${target.origin}${target.pathname} did not answer with JSON`));
        }
      });
    });
    req.end(payload);
  });
}
