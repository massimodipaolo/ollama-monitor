import type { Host, Model, Num, RequestRecord, Today } from '../types.js';

const GIB = 1024 ** 3;

export const midnight = (now: number) => new Date(now).setHours(0, 0, 0, 0);

/** Speed over all requests: tokens by the time spent writing them, so a long answer counts for more than a short one. */
function totals(requests: RequestRecord[]) {
  const sum = (pick: (request: RequestRecord) => Num) => requests.reduce((all, request) => all + (pick(request) ?? 0), 0);
  const timed = requests.filter((request) => request.output !== null && request.writingMs);
  const ms = timed.reduce((all, request) => all + request.writingMs!, 0);
  return {
    requests: requests.length,
    stopped: requests.filter((request) => request.status === 'stopped').length,
    prompt: sum((request) => request.prompt),
    output: sum((request) => request.output),
    tps: ms ? (timed.reduce((all, request) => all + request.output!, 0) * 1000) / ms : null,
  };
}

export function summarizeToday(requests: RequestRecord[], since: number): Today {
  const today = requests.filter((request) => request.at >= since);
  const byModel = new Map<string | null, RequestRecord[]>();
  for (const request of today) byModel.set(request.model, [...(byModel.get(request.model) ?? []), request]);
  return {
    since,
    ...totals(today),
    models: [...byModel].map(([model, own]) => ({ model, ...totals(own) })).sort((a, b) => b.output - a.output).slice(0, 20),
  };
}

/** What deserves a look now. Reaching the power limit is not here: under load that is how many cards normally run. */
export function findAlerts(host: Host, models: Model[]): string[] {
  const alerts: string[] = [];
  for (const card of host.gpus ?? []) {
    const reasons = card.throttle?.reasons.filter((reason) => reason !== 'power limit') ?? [];
    if (reasons.length) alerts.push(`GPU ${card.index} slowed down: ${reasons.join(', ')}`);
  }
  if (host.gpus?.length) {
    for (const { name, size, vram } of models) if (size && vram !== null && vram < size * 0.99) alerts.push(`${name} is only ${Math.floor((100 * vram) / size)}% on the GPU`);
  }
  const swap = host.swap?.used;
  if (swap && swap > GIB) alerts.push(`swap in use: ${(swap / GIB).toFixed(1)} GB`);
  const { free, total } = host.storage ?? {};
  if (free != null && total != null && (free < 20 * GIB || free < total * 0.05)) alerts.push(`disk nearly full: ${(free / GIB).toFixed(0)} GB free`);
  const uptime = host.processes?.find((process) => process.kind === 'server')?.uptimeMs;
  if (host.service?.restarts && uptime != null && uptime < 3_600_000) alerts.push(`Ollama was restarted by systemd ${Math.max(1, Math.round(uptime / 60_000))} min ago`);
  return alerts;
}
