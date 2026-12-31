import { Box, Text } from 'ink';
import type { MemorySplit, ModelDetail, Num, OllamaProcess, SlotThinking, Snapshot } from '../types.js';
import { clock, duration, fixed, gib, kilo } from './format.js';
import type { Row } from './rows.js';
import type { Theme } from './widgets.js';

export interface ModelState {
  detail: ModelDetail | null;
  error: string | null;
}

/** [label, value], or a heading. Values that are null are left out: a detail view has no columns to keep. */
type Entry = [label: string, value: string | null | undefined] | string;

export interface Line {
  label: string;
  text: string;
  heading?: boolean;
}

const LABEL_WIDTH = 18;
const known = (value: Num | undefined, show: (value: number) => string) => (value == null ? null : show(value));
const share = (part: Num | undefined, whole: Num | undefined) => (part == null || !whole ? '' : ` (${Math.round((100 * part) / whole)}%)`);
const when = (at: number) => `${new Date(at).toLocaleDateString('en-CA')} ${clock(at)}`;
const split = (memory: MemorySplit) => {
  const total = memory.weights + memory.context + memory.compute;
  return total ? `${gib(total)} GB = ${gib(memory.weights)} weights + ${gib(memory.context)} context + ${gib(memory.compute)} compute` : null;
};
const settings = (all: Record<string, string>, name = (key: string) => key.replaceAll('_', ' ')): Entry[] => Object.entries(all).map(([key, value]) => [name(key), value]);

const thinking = ({ level, visible, preset }: SlotThinking) =>
  level ?? (visible ? 'not reported' : `not visible${preset ? ` (model default: ${preset})` : ''}`);

function modelEntries({ detail, error }: ModelState): Entry[] {
  if (error) return ['Model', ['details', error]];
  if (!detail) return ['Model', ['details', 'asking Ollama…']];
  return [
    'Model',
    ['architecture', [detail.architecture, detail.family !== detail.architecture && detail.family, detail.format].filter(Boolean).join(', ') || null],
    ['built from', detail.parent],
    ['layers', known(detail.layers, fixed)],
    ['experts', known(detail.experts, (count) => `${fixed(count)}${detail.expertsUsed ? `, ${detail.expertsUsed} used per token` : ''}`)],
    ['embedding size', known(detail.embedding, fixed)],
    ['vocabulary', known(detail.vocabulary, fixed)],
    ['context', [known(detail.servingContext, (value) => `${kilo(value)} as Ollama loads it`), known(detail.maxContext, (value) => `${kilo(value)} at most`)].filter(Boolean).join(', ') || null],
    ['capabilities', detail.capabilities.join(', ') || null],
    ['thinking levels', detail.thinking.length ? `${detail.thinking.join(', ')}${detail.thinkingDefault ? `; default ${detail.thinkingDefault}` : ''}` : null],
    ['system prompt', detail.systemPrompt ? `built in, ${fixed(detail.systemPrompt)} characters` : 'none'],
    ['license', detail.license],
    ['needs Ollama', detail.requires && `${detail.requires} or newer`],
    ...(detail.parameters.length ? ['Default parameters', ...detail.parameters.map((line): Entry => [line.split(' ')[0]!.replaceAll('_', ' '), line.split(' ').slice(1).join(' ')])] : []),
  ];
}

function processEntries(process: OllamaProcess, snapshot: Snapshot): Entry[] {
  const { config, service } = snapshot.host ?? {};
  const load = snapshot.models.find((model) => model.name === process.model)?.load;
  const server = process.kind === 'server';
  return [
    ['process', String(process.pid)],
    ['model', process.model],
    ['running for', known(process.uptimeMs, duration)],
    ['CPU', known(process.cpu, (value) => `${fixed(value)} % of one core`)],
    ['memory', known(process.memory, (value) => `${gib(value)} GB, without what the GPU holds`)],
    ['GPU memory', known(process.gpuMemory, (value) => `${gib(value)} GB`)],
    ['threads', known(process.threads, fixed)],
    ['settings', process.settings],
    ...(server
      ? ([
          ['restarts', known(service?.restarts, (value) => `${value} by systemd`)],
          ['peak memory', known(service?.peakMemory, (value) => `${gib(value)} GB, runners and file cache included`)],
          'Ollama settings',
          ...(config ? settings(config, (key) => key.replace('OLLAMA_', '').replaceAll('_', ' ').toLowerCase()) : ([['', 'not found in its log']] as Entry[])),
        ] satisfies Entry[])
      : load ? ([['loaded on GPU', split(load.gpu)], ['loaded in RAM', split(load.cpu)]] satisfies Entry[]) : []),
  ];
}

function entriesOf(row: Row, snapshot: Snapshot, model: ModelState): { title: string; entries: Entry[] } {
  switch (row.kind) {
    case 'request': {
      const r = row.request;
      const other = r.readingMs == null || r.writingMs == null ? null : Math.max(0, r.durationMs - r.readingMs - r.writingMs);
      return {
        title: `Request ${r.task}`,
        entries: [
          ['status', r.status === 'done' ? 'done' : 'stopped before it ended on its own, usually because the client went away'],
          ['model', r.model ?? 'unknown: several were loaded, or the log does not say'],
          ['started', when(r.at - r.durationMs)],
          ['ended', when(r.at)],
          ['slot', String(r.slot)],
          'Time',
          ['reading prompt', known(r.readingMs, (value) => `${duration(value)}${share(value, r.durationMs)}`)],
          ['writing answer', known(r.writingMs, (value) => `${duration(value)}${share(value, r.durationMs)}`)],
          ['other', known(other, duration)],
          ['total', duration(r.durationMs)],
          'Tokens',
          ['prompt', known(r.prompt, fixed)],
          ['reused from cache', known(r.reused, (value) => `${fixed(value)}${share(value, r.prompt)}`)],
          ['read speed', known(r.promptTps, (value) => `${fixed(value)} tok/s`)],
          ['answer', known(r.output, fixed)],
          ['write speed', known(r.tps, (value) => `${fixed(value, 1)} tok/s`)],
        ],
      };
    }
    case 'http': {
      const { call } = row;
      return {
        title: 'HTTP call',
        entries: [['endpoint', `${call.method} ${call.path}`], ['status', String(call.status)], ['client', call.client], ['ended', when(call.at)], ['took', call.duration]],
      };
    }
    case 'slot': {
      const { slot } = row;
      return {
        title: `Slot ${slot.id}`,
        entries: [
          ['state', slot.state],
          ['model', slot.model],
          ['thinking', slot.thinking && thinking(slot.thinking)],
          ['task', known(slot.task, String)],
          ['running for', known(slot.elapsedMs, duration)],
          ['at most', known(timeLeft(slot), (value) => `${duration(value)} more, until the output limit`)],
          ['speed', known(slot.tps, (value) => `${fixed(value, 1)} tok/s`)],
          ['context', `${fixed(slot.contextUsed)} of ${fixed(slot.contextMax)}${share(slot.contextUsed, slot.contextMax)}`],
          ['prompt', known(slot.promptTokens, (value) => `${fixed(value)} tokens, ${fixed(slot.promptDone)} read, ${fixed(slot.reused)} reused from cache`)],
          ['output', known(slot.output, (value) => `${fixed(value)} tokens${slot.maxOutput === null ? ', no limit' : ` of at most ${fixed(slot.maxOutput)}`}`)],
          ...(slot.settings ? ['Settings of this request', ...settings(slot.settings)] : []),
        ],
      };
    }
    case 'loaded': {
      const m = row.model;
      const { load } = m;
      return {
        title: m.name,
        entries: [
          ['size', `${gib(m.size)} GB${m.vram === null ? '' : `, ${gib(m.vram)} on the GPU${share(m.vram, m.size)}`}`],
          ['context', known(m.context, (value) => `${kilo(value)} for each request`)],
          ...(load
            ? ([
                'Loading',
                ['loaded', `${when(load.at)}${load.tookMs === null ? '' : `, in ${duration(load.tookMs)}`}`],
                ['layers on GPU', known(load.layersOnGpu, (value) => `${value} of ${load.layers}`)],
                ['on GPU', split(load.gpu)],
                ['in RAM', split(load.cpu)],
              ] satisfies Entry[])
            : []),
          ...modelEntries(model),
        ],
      };
    }
    case 'available': {
      const m = row.model;
      return {
        title: m.name,
        entries: [['size', `${gib(m.size)} GB`], ['parameters', m.params], ['quantization', m.quant], ['modified', m.modifiedAt?.slice(0, 16).replace('T', ' ')], ...modelEntries(model)],
      };
    }
    case 'gpu': {
      const { card } = row;
      const { throttle } = card;
      return {
        title: card.name,
        entries: [
          ['load', known(card.util, (value) => `${fixed(value)} %`)],
          ['temperature', known(card.temp, (value) => `${fixed(value)} °C`)],
          ['power', known(card.power, (value) => `${fixed(value)} W${card.powerLimit === null ? '' : ` of ${fixed(card.powerLimit)}`}`)],
          ['clock', known(card.clock, (value) => `${fixed(value)} MHz${card.clockMax === null ? '' : ` of ${fixed(card.clockMax)}`}`)],
          ['memory', card.memTotal === null ? 'shared with the CPU' : `${gib(card.memUsed)} of ${gib(card.memTotal)} GB`],
          ['fan', known(card.fan, (value) => `${fixed(value)} %`)],
          ['state', card.pstate && `${card.pstate} (P0 is the fastest)`],
          ['driver', card.driver],
          ['bus', card.bus],
          'Slowed down',
          ...(throttle
            ? ([
                ['now', throttle.reasons.join(', ') || 'no'],
                ['by power limit', known(throttle.powerMs, (value) => `${duration(value)} since the driver was loaded`)],
                ['by heat', known(throttle.heatMs, (value) => `${duration(value)} since the driver was loaded`)],
              ] satisfies Entry[])
            : ([['', 'this driver does not tell']] satisfies Entry[])),
        ],
      };
    }
    case 'process':
      return { title: row.process.kind === 'server' ? 'Ollama server' : 'Model runner', entries: processEntries(row.process, snapshot) };
    case 'clients':
      return { title: 'Connected clients', entries: (snapshot.connections?.clients ?? []).map(({ address, count }): Entry => [`${count} open`, address]) };
    case 'log':
      return {
        title: 'Log line',
        entries: [['time', when(row.at)], ...(row.count > 1 ? ([['repeated', `${row.count} times since ${when(row.firstAt)}`]] satisfies Entry[]) : []), ['text', row.text]],
      };
  }
}

/** The longest the running request can still take: at its speed now, up to its output limit. */
export const timeLeft = (slot: { state: string; maxOutput: Num; output: Num; tps: Num }): Num =>
  slot.state !== 'generating' || slot.maxOutput === null || slot.output === null || !slot.tps ? null : (Math.max(0, slot.maxOutput - slot.output) / slot.tps) * 1000;

/** At spaces where there are some, else anywhere. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const cut = space > width / 2 ? space : width;
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...lines, rest];
}

export function detailLines(row: Row, snapshot: Snapshot, model: ModelState, width: number): { title: string; lines: Line[] } {
  const { title, entries } = entriesOf(row, snapshot, model);
  const lines = entries.flatMap((entry): Line[] => {
    if (typeof entry === 'string') return [{ label: '', text: '' }, { label: entry, text: '', heading: true }];
    const [label, value] = entry;
    return value == null ? [] : wrap(value, Math.max(10, width - LABEL_WIDTH)).map((text, index) => ({ label: index ? '' : label, text }));
  });
  return { title, lines };
}

export const detailRoom = (height: number) => Math.max(1, height - 2);

export function Detail(props: { row: Row; gone: boolean; snapshot: Snapshot; model: ModelState; theme: Theme; width: number; height: number; offset: number }) {
  const { row, gone, snapshot, model, theme, width, height, offset } = props;
  const { title, lines } = detailLines(row, snapshot, model, width);
  const room = detailRoom(height);
  const more = lines.length > room ? `   ${offset + 1}-${Math.min(lines.length, offset + room)} of ${lines.length}` : '';
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{title}</Text>
        <Text dimColor>{more}</Text>
        {gone && <Text color={theme.warn}>{'   no longer listed, last reading'}</Text>}
      </Text>
      <Text> </Text>
      {lines.slice(offset, offset + room).map((line, index) => (
        <Text key={index} wrap="truncate">
          {line.heading ? <Text bold color={theme.accent}>{line.label}</Text> : <><Text dimColor>{line.label.padEnd(LABEL_WIDTH)}</Text>{line.text || ' '}</>}
        </Text>
      ))}
    </Box>
  );
}
