import type { Num } from '../types.js';

export const GIB = 1024 ** 3;

export const fixed = (value: Num | undefined, digits = 0) =>
  value == null ? '--' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const gib = (value: Num | undefined, digits = 1) => fixed(value == null ? null : value / GIB, digits);

export const kilo = (value: Num | undefined) => (value == null ? '--' : value >= 1024 ? `${Math.round(value / 1024)}K` : String(Math.round(value)));

export const clock = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour12: false });

export function duration(ms: Num | undefined): string {
  if (ms == null) return '--';
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  if (whole < 3600) return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
  return `${Math.floor(whole / 3600)}h${String(Math.floor((whole % 3600) / 60)).padStart(2, '0')}m`;
}

const RAMP = '▁▂▃▄▅▆▇█';

/** One row of blocks for the last `width` samples; a missing sample stays blank. */
export function spark(values: Num[], width: number, low?: number, high?: number): string {
  const shown = values.slice(-width);
  const known = shown.filter((value) => value !== null);
  if (!known.length) return ' '.repeat(width);
  const min = low ?? Math.min(...known);
  let max = high ?? Math.max(...known);
  if (max - min < 1e-9) max = min + 1;
  const cells = shown.map((value) => (value === null ? ' ' : RAMP[Math.min(7, Math.max(0, Math.floor(((value - min) / (max - min)) * 7.999)))]));
  return cells.join('').padStart(width);
}

export function fit(text: string, width: number, align: 'left' | 'right' = 'left'): string {
  const cut = text.length > width ? (width > 1 ? `${text.slice(0, width - 1)}…` : text.slice(0, width)) : text;
  return align === 'right' ? cut.padStart(width) : cut.padEnd(width);
}

/** Removes control characters from every string, so nothing a server or a log line contains can drive the terminal. */
export function clean<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ') as T;
  if (Array.isArray(value)) return value.map(clean) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) as T;
  return value;
}
