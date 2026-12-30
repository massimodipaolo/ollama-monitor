import type { AvailableModel, GpuCard, HttpRecord, Model, OllamaProcess, RequestRecord, Slot, Snapshot } from '../types.js';

/** What can be selected and opened. The key finds the same thing again in the next reading. */
export type Row = { key: string } & (
  | { kind: 'request'; request: RequestRecord }
  | { kind: 'http'; call: HttpRecord }
  | { kind: 'slot'; slot: Slot }
  | { kind: 'loaded'; model: Model }
  | { kind: 'available'; model: AvailableModel }
  | { kind: 'gpu'; card: GpuCard }
  | { kind: 'process'; process: OllamaProcess }
  | { kind: 'clients' }
  | { kind: 'log'; at: number; firstAt: number; text: string; count: number }
);

export const LOGS_VIEW = 5;

export const matches = (filter: string, ...fields: unknown[]) => !filter || fields.join(' ').toLowerCase().includes(filter.toLowerCase());

const untimed = (text: string) => text.replace(/^time=\S+ /, '');

function logRows(snapshot: Snapshot, filter: string, problemsOnly: boolean): Row[] {
  if (problemsOnly && snapshot.problems) {
    return snapshot.problems.filter((line) => matches(filter, line.text)).map((line): Row => ({ key: `problem ${untimed(line.text)}`, kind: 'log', ...line })).reverse();
  }
  const rows: Extract<Row, { kind: 'log' }>[] = [];
  for (const { at, text } of snapshot.logs) {
    if (!matches(filter, text) || (problemsOnly && !/level=(WARN|ERROR)/.test(text))) continue;
    const previous = rows.at(-1);
    if (previous && untimed(previous.text) === untimed(text)) Object.assign(previous, { at, text, count: previous.count + 1 });
    else rows.push({ key: `log ${at} ${untimed(text)}`, kind: 'log', at, firstAt: at, text, count: 1 });
  }
  return rows.reverse();
}

/** The rows of a view by section, in the order in which the selection moves through them; in the log the newest is first. */
export function sectionsOf(view: number, snapshot: Snapshot, filter: string, problemsOnly = false): Row[][] {
  const requests = () =>
    snapshot.requests.filter((r) => matches(filter, r.status, r.model, r.task)).map((request): Row => ({ key: `request ${request.at} ${request.slot} ${request.task}`, kind: 'request', request }));
  switch (view) {
    case 0: return [requests()];
    case 1: return [(snapshot.slots ?? []).filter((slot) => matches(filter, slot.model, slot.state, slot.task)).map((slot): Row => ({ key: `slot ${slot.key}`, kind: 'slot', slot }))];
    case 2: return [
      requests(),
      snapshot.http.filter((r) => matches(filter, r.status, r.client, r.method, r.path)).map((call): Row => ({ key: `http ${call.at} ${call.client} ${call.path}`, kind: 'http', call })),
    ];
    case 3: return [
      snapshot.models.filter((model) => matches(filter, model.name)).map((model): Row => ({ key: `loaded ${model.name}`, kind: 'loaded', model })),
      (snapshot.available ?? []).filter((model) => matches(filter, model.name)).map((model): Row => ({ key: `available ${model.name}`, kind: 'available', model })),
    ];
    case 4: return [
      (snapshot.host?.gpus ?? []).map((card): Row => ({ key: `gpu ${card.index}`, kind: 'gpu', card })),
      (snapshot.host?.processes ?? []).map((process): Row => ({ key: `process ${process.pid}`, kind: 'process', process })),
      snapshot.connections?.clients.length ? [{ key: 'clients', kind: 'clients' }] : [],
    ];
    default: return [logRows(snapshot, filter, problemsOnly)];
  }
}

/** The part of a list that fits, moved so that the selected row is in it. `selected` outside the list means none. */
export function visible<T>(items: T[], room: number, selected: number): { items: T[]; start: number; selected: number } {
  const inside = selected >= 0 && selected < items.length;
  const start = inside ? Math.max(0, Math.min(selected - Math.floor(room / 2), items.length - room)) : 0;
  return { items: items.slice(start, start + room), start, selected: inside ? selected - start : -1 };
}
