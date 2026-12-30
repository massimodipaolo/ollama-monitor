import { Box, Text } from 'ink';
import type { DetectedDevice, GpuCard, Num, OllamaProcess, RequestRecord, Slot, Snapshot, Totals } from '../types.js';
import { timeLeft } from './details.js';
import { clock, duration, fixed, gib, GIB, kilo } from './format.js';
import { sectionsOf, visible, type Row } from './rows.js';
import { Bar, Table, Tile, type Cell, type Column, type Theme, type TileProps } from './widgets.js';

export interface ViewProps {
  snapshot: Snapshot;
  theme: Theme;
  width: number;
  /** Rows the view may use. */
  height: number;
  filter: string;
  /** Index of the selected row, counted through all sections of the view. */
  selected: number;
  /** Logs: warnings and errors only. */
  problemsOnly: boolean;
}

/** The rows of one kind with the position of the selection among them. */
function pick<K extends Row['kind']>(rows: Row[], kind: K, room: number, selected: number) {
  const own = rows.filter((row): row is Extract<Row, { kind: K }> => row.kind === kind);
  return { ...visible(own, room, selected), count: own.length };
}

const slotColor = (slot: Slot, theme: Theme) => (slot.state === 'generating' ? theme.accent : theme.reading);
const ratio = (part: Num | undefined, whole: Num | undefined): Num => (part == null || !whole ? null : part / whole);
const percent = (value: Num) => (value === null ? '--' : `${Math.round(value * 100)}%`);

export function overallState(snapshot: Snapshot): 'Idle' | 'Reading' | 'Generating' | 'Error' | 'Unknown' {
  if (!snapshot.ollama.up) return 'Error';
  if (!snapshot.slots) return snapshot.mode === 'full' && !snapshot.models.length ? 'Idle' : 'Unknown';
  if (snapshot.slots.some((slot) => slot.state === 'generating')) return 'Generating';
  return snapshot.slots.some((slot) => slot.state === 'reading') ? 'Reading' : 'Idle';
}

function requestCells(request: RequestRecord, theme: Theme): Record<string, Cell> {
  return {
    time: clock(request.at),
    status: request.status === 'done' ? { text: 'Done', color: theme.accent } : { text: 'Stopped', color: theme.warn },
    model: request.model ?? '--',
    prompt: fixed(request.prompt),
    reused: fixed(request.reused),
    output: fixed(request.output),
    tps: fixed(request.tps, 1),
    reading: duration(request.readingMs),
    writing: duration(request.writingMs),
    took: duration(request.durationMs),
  };
}

const REQUEST_COLUMNS: Record<string, Column> = {
  time: { title: 'TIME', width: 8 },
  status: { title: 'STATUS', width: 7 },
  prompt: { title: 'PROMPT', width: 7, align: 'right' },
  reused: { title: 'REUSED', width: 7, align: 'right' },
  output: { title: 'OUTPUT', width: 7, align: 'right' },
  tps: { title: 'TOK/S', width: 6, align: 'right' },
  reading: { title: 'READING', width: 7, align: 'right' },
  writing: { title: 'WRITING', width: 7, align: 'right' },
  took: { title: 'TOOK', width: 7, align: 'right' },
  model: { title: 'MODEL', width: 28 },
};

function RequestTable({ requests, keys, theme, empty, selected }: { requests: RequestRecord[]; keys: string[]; theme: Theme; empty: string; selected: number }) {
  return (
    <Table
      selected={selected}
      columns={keys.map((key) => REQUEST_COLUMNS[key]!)}
      rows={requests.map((request) => {
        const cells = requestCells(request, theme);
        return keys.map((key) => cells[key]!);
      })}
      empty={empty}
    />
  );
}

const Notes = ({ snapshot, theme }: { snapshot: Snapshot; theme: Theme }) => (
  <>
    {snapshot.notes.map((note) => (
      <Text key={note} color={theme.warn} wrap="wrap">
        ! {note}
      </Text>
    ))}
  </>
);

const tokens = (value: number) => (value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 10_000 ? `${Math.round(value / 1000)}K` : fixed(value));
const totalsText = (all: Totals) =>
  `${fixed(all.requests)} requests${all.stopped ? `, ${percent(all.stopped / all.requests)} stopped` : ''}   ${tokens(all.prompt)} tokens in, ${tokens(all.output)} out   ${fixed(all.tps, 1)} tok/s`;

function tiles(snapshot: Snapshot, theme: Theme): Omit<TileProps, 'width'>[] {
  const { host, history, rates, connections } = snapshot;
  const gpu = host?.gpu;
  const shared = gpu?.memTotal == null;
  const memUsed = shared ? host?.mem.used : gpu?.memUsed;
  const memTotal = shared ? host?.mem.total : gpu?.memTotal;
  const busy = snapshot.slots?.filter((slot) => slot.state !== 'idle').length ?? 0;
  // A slot that just started has no speed yet and is not in the total either.
  const measured = snapshot.slots?.filter((slot) => slot.state === 'generating' && slot.tps !== null).length ?? 0;
  return [
    {
      title: 'Speed', value: `${fixed(rates.gen, 1)} tok/s`, color: theme.accent, series: history.gen, low: 0,
      note: measured > 1 && rates.gen !== null ? `${measured} x ${fixed(rates.gen / measured, 1)} avg` : 'all slots',
    },
    { title: 'GPU load', value: `${fixed(gpu?.util)} %`, note: gpu?.name ?? 'no reading', color: theme.accent, series: history.gpu, low: 0, high: 100 },
    {
      title: shared ? 'Memory' : 'VRAM', value: `${gib(memUsed)} / ${gib(memTotal, 0)} GB`, note: shared ? 'CPU and GPU' : 'graphics memory',
      color: theme.accent, series: history.mem, low: 0, high: memTotal ?? undefined,
    },
    { title: 'GPU temp', value: `${fixed(gpu?.temp)} °C`, note: '', color: theme.warn, series: history.temp, low: 20, high: 100 },
    { title: 'Power', value: `${fixed(gpu?.power)} W`, note: gpu?.clock != null ? `${fixed(gpu.clock)} MHz` : '', color: theme.accent, series: history.power, low: 0 },
    {
      title: 'Connections', value: fixed(connections?.total), color: theme.accent, series: history.conns, low: 0,
      // Ollama does not publish its queue. More connections than busy slots are waiting or merely kept open.
      note: connections ? `${Math.max(0, connections.total - busy)} waiting or idle` : 'no reading',
    },
    { title: 'CPU', value: `${fixed(host?.cpu.load)} %`, note: host ? `${host.cpu.threads} threads` : 'no reading', color: theme.accent, series: history.cpu, low: 0, high: 100 },
    {
      title: 'Disk read', value: `${fixed(host?.disk.read == null ? null : host.disk.read / 1e6, 1)} MB/s`,
      note: `write ${fixed(host?.disk.write == null ? null : host.disk.write / 1e6, 1)} MB/s`, color: theme.accent, series: history.disk, low: 0,
    },
  ];
}

export function Overview({ snapshot, theme, width, height, filter, selected }: ViewProps) {
  const slots = snapshot.slots ?? [];
  const busy = slots.filter((slot) => slot.state !== 'idle');
  const state = overallState(snapshot);
  const color = state === 'Error' ? theme.error : state === 'Reading' ? theme.reading : theme.accent;
  const tileWidth = Math.max(18, Math.floor((width - 3) / 4));
  const all = tiles(snapshot, theme);
  const { today, alerts = [] } = snapshot;
  const extra = (today === undefined ? 0 : 1) + (alerts.length ? 1 : 0);
  const tileRows = height - extra >= 23 ? [all.slice(0, 4), all.slice(4)] : [all.slice(0, 4)];
  const spare = height - extra >= 26 ? 1 : 0;
  const left = height - 2 - extra - tileRows.length * 5 - spare - snapshot.notes.length;
  const requests = pick(sectionsOf(0, snapshot, filter)[0]!, 'request', Math.max(1, left - 2), selected);
  const slotWidth = Math.max(28, Math.floor(width * 0.4));
  const slotLimit = Math.max(1, Math.floor((left - 1) / 2));
  const wide = width - slotWidth - 3 >= 60;
  const keys = wide ? ['time', 'status', 'prompt', 'reused', 'output', 'tps', 'took'] : ['time', 'status', 'output', 'tps', 'took'];
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" width={width}>
        <Text wrap="truncate">
          <Text bold color={theme.accent}>Model state  </Text>
          {(['Idle', 'Reading', 'Generating', 'Error'] as const).map((name) =>
            name === state ? <Text key={name} color={color}>{`[${name}]  `}</Text> : <Text key={name} dimColor>{`${name}  `}</Text>,
          )}
        </Text>
        <Text dimColor>{snapshot.slots ? `${busy.length} / ${slots.length} slots busy` : 'slots not visible'}</Text>
      </Box>
      <Bar value={slots.length ? busy.length / slots.length : null} width={width} color={color} />
      {today !== undefined && (
        <Text wrap="truncate"><Text bold color={theme.accent}>{'Today  '}</Text>{today ? totalsText(today) : <Text dimColor>not read from the log</Text>}</Text>
      )}
      {alerts.length > 0 && <Text wrap="truncate" color={theme.warn}>{`! ${alerts.join('   ! ')}`}</Text>}
      <Box flexDirection="column" marginTop={spare}>
        {tileRows.map((row, index) => (
          <Box key={index} columnGap={1}>
            {row.map((tile) => <Tile key={tile.title} {...tile} width={tileWidth} />)}
          </Box>
        ))}
      </Box>
      <Notes snapshot={snapshot} theme={theme} />
      <Box columnGap={3}>
        <Box flexDirection="column" width={slotWidth}>
          <Text bold color={theme.accent}>{`Context per slot${slots.length > slotLimit ? ` (${slotLimit} of ${slots.length})` : ''}`}</Text>
          {!slots.length && <Text dimColor>{snapshot.models.length ? 'Not reported' : 'No model loaded'}</Text>}
          {slots.slice(0, slotLimit).map((slot) => (
            <Box key={slot.key} flexDirection="column">
              <Box justifyContent="space-between">
                <Text wrap="truncate" dimColor={slot.state === 'idle'}>
                  {`${slot.id} `}
                  {slot.state === 'idle' ? 'idle' : <Text color={slotColor(slot, theme)}>{`${fixed(slot.tps, 1)} tok/s`}</Text>}
                </Text>
                <Text dimColor>{`${kilo(slot.contextUsed)} / ${kilo(slot.contextMax)}  ${percent(ratio(slot.contextUsed, slot.contextMax))}`}</Text>
              </Box>
              <Bar value={ratio(slot.contextUsed, slot.contextMax)} width={slotWidth} color={slotColor(slot, theme)} />
            </Box>
          ))}
        </Box>
        <Box flexDirection="column">
          <Text bold color={theme.accent}>Recent requests</Text>
          <RequestTable
            requests={requests.items.map((row) => row.request)}
            selected={requests.selected}
            keys={keys}
            theme={theme}
            empty={snapshot.mode === 'full' ? 'None finished yet' : 'Not visible over the Ollama API'}
          />
        </Box>
      </Box>
    </Box>
  );
}

export function Slots({ snapshot, theme, width, height, filter, selected }: ViewProps) {
  const slots = pick(sectionsOf(1, snapshot, filter)[0]!, 'slot', Math.max(1, Math.floor(height / 5)), selected);
  return (
    <Box flexDirection="column">
      {!slots.count && <Text dimColor>{snapshot.slots ? 'No slot matches' : 'No runner reports slots'}</Text>}
      {slots.items.map(({ slot }, index) => {
        const reading = slot.state === 'reading';
        const time = [slot.elapsedMs == null ? '' : `for ${duration(slot.elapsedMs)}`, timeLeft(slot) === null ? '' : `at most ${duration(timeLeft(slot))} more`].filter(Boolean).join(', ');
        const [done, whole] = reading ? [slot.promptDone, slot.promptTokens] : [slot.output, slot.maxOutput];
        return (
          <Box key={slot.key} flexDirection="column" marginBottom={1}>
            <Text wrap="truncate">
              <Text bold color={theme.accent} inverse={index === slots.selected}>{`Slot ${slot.id}`}</Text>
              {'  '}
              <Text color={slot.state === 'idle' ? undefined : slotColor(slot, theme)} dimColor={slot.state === 'idle'}>{slot.state.padEnd(12)}</Text>
              {`${slot.model ?? '--'}`}
              <Text dimColor>{time && `  ${time}`}</Text>
            </Text>
            <Text wrap="truncate">
              {`${fixed(slot.tps, 1)} tok/s   prompt ${fixed(slot.promptTokens)} (${fixed(slot.reused)} reused)   output ${fixed(slot.output)}`}
              {slot.maxOutput === null ? <Text dimColor>{slot.state === 'idle' ? '' : '   no output limit'}</Text> : ` of max ${fixed(slot.maxOutput)}`}
            </Text>
            <Text>
              <Text dimColor>{'context  '}</Text>
              <Bar value={ratio(slot.contextUsed, slot.contextMax)} width={Math.max(10, width - 32)} color={slotColor(slot, theme)} />
              {`  ${kilo(slot.contextUsed)} / ${kilo(slot.contextMax)}`}
            </Text>
            <Text>
              <Text dimColor>{reading ? 'prompt   ' : 'output   '}</Text>
              <Bar value={ratio(done, whole)} width={Math.max(10, width - 32)} color={slotColor(slot, theme)} />
              {`  ${percent(ratio(done, whole))}`}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

export function Requests({ snapshot, theme, height, width, filter, selected }: ViewProps) {
  const [requestRows, httpRows] = sectionsOf(2, snapshot, filter) as [Row[], Row[]];
  const perModel = snapshot.today?.models ?? [];
  const summary = Math.min(3, perModel.length);
  const left = height - 5 - summary;
  const top = Math.max(2, Math.floor(left / 2));
  const requests = pick(requestRows, 'request', top, selected);
  const http = pick(httpRows, 'http', Math.max(2, left - top), selected - requestRows.length);
  const pathWidth = Math.max(12, width - 50);
  return (
    <Box flexDirection="column">
      <Text bold color={theme.accent}>{`Finished generations (${requests.count})`}</Text>
      {perModel.slice(0, summary).map((own) => (
        <Text key={own.model} wrap="truncate"><Text dimColor>{'today  '}</Text>{`${own.model ?? 'unknown model'}   ${totalsText(own)}`}</Text>
      ))}
      <RequestTable
        requests={requests.items.map((row) => row.request)}
        selected={requests.selected}
        keys={['time', 'status', 'prompt', ...(width >= 100 ? ['reused'] : []), 'output', 'tps', 'reading', 'writing', 'took', 'model']}
        theme={theme}
        empty="None"
      />
      <Text> </Text>
      <Text bold color={theme.accent}>{`HTTP calls (${http.count})`}</Text>
      <Table
        selected={http.selected}
        columns={[
          { title: 'TIME', width: 8 }, { title: 'CODE', width: 4 }, { title: 'TOOK', width: 10, align: 'right' },
          { title: 'CLIENT', width: 15 }, { title: 'ENDPOINT', width: pathWidth },
        ]}
        rows={http.items.map(({ call }) => [
          clock(call.at),
          { text: String(call.status), color: call.status < 400 ? theme.accent : call.status < 500 ? theme.warn : theme.error },
          call.duration, call.client, `${call.method} ${call.path}`,
        ])}
        empty="None"
      />
    </Box>
  );
}

/** Whether the weights fit in the memory that is free now; the context needs some more on top. */
function fits(size: Num, snapshot: Snapshot): string {
  const { host } = snapshot;
  const own = host?.gpu?.memTotal != null;
  const [used, total] = own ? [host.gpu!.memUsed, host.gpu!.memTotal] : [host?.mem.used, host?.mem.total];
  if (size === null || used == null || total == null) return '--';
  return size <= total - used ? 'yes' : size <= total ? 'if freed' : own ? 'partly' : 'no';
}

export function Models({ snapshot, theme, width, height, filter, selected }: ViewProps) {
  const now = Date.now();
  const [loadedRows, availableRows] = sectionsOf(3, snapshot, filter) as [Row[], Row[]];
  const wide = width >= 121;
  const dated = width >= 100;
  const nameWidth = Math.max(20, Math.min(56, width - (wide ? 91 : dated ? 61 : 53)));
  const name: Column = { title: 'MODEL', width: nameWidth };
  // Two titles, two headers and a blank line; notes wrap, so their height is an estimate on the safe side.
  const left = height - 5 - snapshot.notes.reduce((sum, note) => sum + Math.ceil((note.length + 2) / (width - 12)), 0);
  const top = Math.max(1, Math.min(loadedRows.length, Math.floor(left / 2)));
  const loaded = pick(loadedRows, 'loaded', top, selected);
  const room = Math.max(1, left - top);
  const running = new Set(snapshot.models.map((model) => model.name));
  const available = pick(availableRows, 'available', room, selected - loadedRows.length);
  const part = !snapshot.available ? undefined : available.items.length < available.count ? `${available.start + 1}-${available.start + available.items.length} of ${available.count}` : available.count;
  const { storage } = snapshot.host ?? {};
  const disk = storage ? `   disk ${gib(storage.models, 0)} GB used by models, ${gib(storage.free, 0)} GB free` : '';
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{`Loaded models (${top < loaded.count ? `${top} of ` : ''}${loaded.count})`}</Text>
        <Text dimColor>{`   Ollama ${snapshot.ollama.version ?? '--'}${disk}`}</Text>
      </Text>
      <Table
        selected={loaded.selected}
        columns={[
          name, { title: 'PARAMS', width: 7, align: 'right' }, { title: 'QUANT', width: 8 },
          { title: 'SIZE GB', width: 7, align: 'right' }, { title: 'ON GPU', width: 6, align: 'right' }, { title: 'CTX', width: 5, align: 'right' }, { title: 'UNLOADS', width: 8, align: 'right' },
        ]}
        rows={loaded.items.map(({ model }) => {
          const left = model.expiresAt ? Date.parse(model.expiresAt) - now : null;
          return [
            model.name, model.params ?? '--', model.quant ?? '--', gib(model.size), percent(ratio(model.vram, model.size)), kilo(model.context),
            left === null || Number.isNaN(left) ? '--' : left > 365 * 86_400_000 ? 'never' : left <= 0 ? 'now' : duration(left),
          ];
        })}
        empty={snapshot.models.length ? 'No loaded model matches' : 'No model loaded'}
      />
      <Notes snapshot={snapshot} theme={theme} />
      <Text> </Text>
      <Text bold color={theme.accent}>{`Available models${part === undefined ? '' : ` (${part})`}`}</Text>
      <Table
        selected={available.selected}
        columns={[
          name, { title: 'PARAMS', width: 7, align: 'right' }, { title: 'QUANT', width: 8 },
          { title: 'SIZE GB', width: 7, align: 'right' }, { title: 'MAX CTX', width: 7, align: 'right' }, { title: 'FITS NOW', width: 8 },
          ...(dated ? [{ title: 'MODIFIED', width: 10 }] : []),
          ...(wide ? [{ title: 'CAPABILITIES', width: 30 }] : []),
        ]}
        rows={available.items.map(({ model }) => [
          running.has(model.name) ? { text: model.name, color: theme.accent } : model.name,
          model.params ?? '--', model.quant ?? '--', gib(model.size), kilo(model.maxContext), running.has(model.name) ? 'loaded' : fits(model.size, snapshot),
          ...(dated ? [model.modifiedAt?.slice(0, 10) ?? '--'] : []),
          // Nearly every model has "completion"; what sets them apart is the rest.
          model.capabilities.filter((capability) => capability !== 'completion').join(', '),
        ])}
        empty={!snapshot.available ? 'Not reported' : snapshot.available.length ? 'No model matches' : 'None on disk'}
      />
    </Box>
  );
}

const pair = (value: Num, limit: Num, digits = 0) => `${fixed(value, digits)}${limit === null ? '' : ` / ${fixed(limit, digits)}`}`;

/** Five letters at most, for the column. */
const SLOWED: Record<string, string> = { heat: 'heat', 'power limit': 'power', 'power supply': 'power', hardware: 'slow' };

function GpuTable({ cards, width, theme, selected }: { cards: GpuCard[]; width: number; theme: Theme; selected: number }) {
  const wide = width >= 118;
  return (
    <Table
      selected={selected}
      columns={[
        { title: 'GPU', width: wide ? 26 : 18 }, { title: 'LOAD', width: 5, align: 'right' }, { title: 'TEMP', width: 5, align: 'right' },
        { title: 'MEMORY GB', width: 13, align: 'right' }, { title: 'POWER W', width: 9, align: 'right' }, { title: 'CLOCK MHZ', width: 13, align: 'right' },
        { title: 'STATE', width: 5 }, ...(wide ? [{ title: 'FAN', width: 5, align: 'right' as const }, { title: 'BUS', width: 16 }] : []),
      ]}
      rows={cards.map((card) => [
        `${card.index} ${card.name.replace(/^NVIDIA /, '')}`, `${fixed(card.util)} %`, `${fixed(card.temp)}°C`,
        card.memTotal === null ? 'shared' : pair(card.memUsed === null ? null : card.memUsed / GIB, card.memTotal / GIB, 1),
        pair(card.power, card.powerLimit), pair(card.clock, card.clockMax), card.throttle?.reasons.length ? { text: SLOWED[card.throttle.reasons[0]!] ?? 'slow', color: theme.warn } : card.pstate ?? '--',
        card.fan === null ? '--' : `${fixed(card.fan)} %`, card.bus ?? '--',
      ])}
      empty="No card reported by nvidia-smi"
    />
  );
}

function Detected({ devices, theme }: { devices: DetectedDevice[] | null; theme: Theme }) {
  const label = <Text dimColor>{'Ollama detected  '}</Text>;
  if (!devices?.length) return <Text wrap="truncate">{label}<Text dimColor>not found in its log</Text></Text>;
  return devices.map((device, index) => {
    const details = [
      device.total, device.type === 'iGPU' ? 'integrated' : device.type, device.compute && `compute ${device.compute}`,
      // For CUDA this is the API version the driver offers, not the driver's own number.
      device.driver && `driver API ${device.driver}`,
    ].filter(Boolean);
    return (
      <Text key={index} wrap="truncate">
        {label}
        {device.library.toLowerCase() === 'cpu' ? (
          <Text color={theme.warn}>no GPU, models run on the CPU</Text>
        ) : (
          <><Text color={theme.accent}>{device.library}</Text>{`  ${[device.description ?? device.name, ...details].filter(Boolean).join(', ')}`}</>
        )}
      </Text>
    );
  });
}

function ProcessTable({ processes, width, selected }: { processes: OllamaProcess[]; width: number; selected: number }) {
  const settings = width - 84;
  const wide = settings >= 24;
  return (
    <Table
      selected={selected}
      columns={[
        { title: 'OLLAMA PROCESS', width: wide ? 30 : 24 }, { title: 'PID', width: 7, align: 'right' }, { title: 'CPU %', width: 6, align: 'right' },
        { title: 'RAM GB', width: 6, align: 'right' }, { title: 'GPU GB', width: 6, align: 'right' }, { title: 'THREADS', width: 7, align: 'right' },
        { title: 'UP', width: 7, align: 'right' }, ...(wide ? [{ title: 'SETTINGS', width: settings }] : []),
      ]}
      rows={processes.map((process) => [
        process.kind === 'server' ? 'server' : `runner ${process.model ?? '--'}`, String(process.pid), fixed(process.cpu), gib(process.memory), gib(process.gpuMemory),
        fixed(process.threads), duration(process.uptimeMs), process.settings ?? '',
      ])}
      empty="No Ollama process found"
    />
  );
}

export function Hardware({ snapshot, theme, width, height, selected }: ViewProps) {
  const { host, connections } = snapshot;
  if (!host) return <Text dimColor>Hardware is only visible through a monitor running beside Ollama.</Text>;
  const all = tiles(snapshot, theme).slice(1);
  const { gpus, detected = null, processes = [] } = host;
  const facts = [
    `memory ${gib(host.mem.used)} / ${gib(host.mem.total, 0)} GB`, host.swap && `swap ${gib(host.swap.used)} GB`, host.storage && `disk ${gib(host.storage.free, 0)} GB free`,
    host.loadAverage && `load ${host.loadAverage.map((value) => value.toFixed(1)).join(' ')}`, 'charts: last two minutes',
  ].filter(Boolean).join('   ');
  const clients = connections?.clients ?? [];
  const onClients = clients.length > 0 && selected === (gpus?.length ?? 0) + processes.length;
  // The host line, both tables with their header, what Ollama detected, and the clients.
  const details = gpus ? 1 + Math.max(1, gpus.length) + Math.max(1, detected?.length ?? 0) + 1 + Math.max(1, processes.length) : 1;
  const left = height - 3 - details;
  // Wide charts when they all fit, else small ones, so that the tables stay on the screen.
  const perRow = left >= Math.ceil(all.length / 2) * 5 ? 2 : 4;
  const rows = Math.min(Math.ceil(all.length / perRow), Math.max(0, Math.floor(left / 5)));
  const spare = left - rows * 5;
  const tileWidth = Math.floor((width - perRow + 1) / perRow);
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{host.name}</Text>
        <Text dimColor>{`   ${facts}`}</Text>
      </Text>
      {Array.from({ length: rows }, (_, row) => (
        <Box key={row} columnGap={1}>
          {all.slice(row * perRow, (row + 1) * perRow).map((tile) => <Tile key={tile.title} {...tile} width={tileWidth} />)}
        </Box>
      ))}
      {gpus ? (
        <>
          <GpuTable cards={gpus} width={width} theme={theme} selected={selected} />
          <Detected devices={detected} theme={theme} />
          <Box marginTop={spare >= 1 ? 1 : 0}><ProcessTable processes={processes} width={width} selected={selected - gpus.length} /></Box>
        </>
      ) : (
        <Text dimColor>GPU details and processes need a newer monitor server on that machine.</Text>
      )}
      <Box flexDirection="column" marginTop={spare >= 2 ? 1 : 0}>
        <Text bold color={theme.accent}>Connected clients</Text>
        <Text wrap="truncate" inverse={onClients}>
          {clients.length ? clients.map((client) => `${client.address} x${client.count}`).join('   ') : 'none'}
        </Text>
      </Box>
    </Box>
  );
}

export function Logs({ snapshot, theme, height, filter, selected, problemsOnly }: ViewProps) {
  const logs = pick(sectionsOf(5, snapshot, filter, problemsOnly)[0]!, 'log', Math.max(1, height - 1), selected);
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{problemsOnly ? `Warnings and errors (${logs.count})` : `Ollama log (${logs.count})`}</Text>
        <Text dimColor>{problemsOnly ? '   e  whole log' : '   e  warnings and errors only'}</Text>
      </Text>
      {!logs.count && <Text dimColor>{snapshot.mode === 'full' ? 'Nothing to show' : 'Not visible over the Ollama API'}</Text>}
      {logs.items.map((line, index) => (
        <Text
          key={line.key} wrap="truncate" inverse={index === logs.selected}
          color={/level=ERROR/.test(line.text) ? theme.error : /level=WARN/.test(line.text) ? theme.warn : undefined}
        >
          <Text dimColor>{`${clock(line.at)}  `}</Text>
          {line.count > 1 ? `x${line.count}  ` : ''}
          {/* The time is there already, and what matters comes late in these lines. */}
          {line.text.replace(/^time=\S+ /, '')}
        </Text>
      )).reverse()}
    </Box>
  );
}
