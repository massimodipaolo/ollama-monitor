import { Box, Text } from 'ink';
import type { DetectedDevice, GpuCard, HttpRecord, Num, OllamaProcess, RequestRecord, Slot, Snapshot } from '../types.js';
import { clock, duration, fixed, gib, GIB, kilo } from './format.js';
import { Bar, Table, Tile, type Cell, type Column, type Theme, type TileProps } from './widgets.js';

export interface ViewProps {
  snapshot: Snapshot;
  theme: Theme;
  width: number;
  /** Rows the view may use. */
  height: number;
  filter: string;
  offset: number;
}

export const matches = (filter: string, ...fields: unknown[]) => !filter || fields.join(' ').toLowerCase().includes(filter.toLowerCase());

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
    promptTps: fixed(request.promptTps),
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
  promptTps: { title: 'READ/S', width: 6, align: 'right' },
  took: { title: 'TOOK', width: 7, align: 'right' },
  model: { title: 'MODEL', width: 28 },
};

function RequestTable({ requests, keys, theme, empty }: { requests: RequestRecord[]; keys: string[]; theme: Theme; empty: string }) {
  return (
    <Table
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

export function Overview({ snapshot, theme, width, height, filter, offset }: ViewProps) {
  const slots = snapshot.slots ?? [];
  const busy = slots.filter((slot) => slot.state !== 'idle');
  const state = overallState(snapshot);
  const color = state === 'Error' ? theme.error : state === 'Reading' ? theme.reading : theme.accent;
  const tileWidth = Math.max(18, Math.floor((width - 3) / 4));
  const all = tiles(snapshot, theme);
  const tileRows = height >= 24 ? [all.slice(0, 4), all.slice(4)] : [all.slice(0, 4)];
  const spare = height >= 27 ? 1 : 0;
  const left = height - 2 - tileRows.length * 5 - spare - snapshot.notes.length;
  const requests = snapshot.requests.filter((r) => matches(filter, r.status, r.model, r.task));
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
            requests={requests.slice(offset, offset + Math.max(1, left - 2))}
            keys={keys}
            theme={theme}
            empty={snapshot.mode === 'full' ? 'None finished yet' : 'Not visible over the Ollama API'}
          />
        </Box>
      </Box>
    </Box>
  );
}

export function Slots({ snapshot, theme, width, height, filter, offset }: ViewProps) {
  const slots = (snapshot.slots ?? []).filter((slot) => matches(filter, slot.model, slot.state, slot.task));
  return (
    <Box flexDirection="column">
      {!slots.length && <Text dimColor>{snapshot.slots ? 'No slot matches' : 'No runner reports slots'}</Text>}
      {slots.slice(offset, offset + Math.max(1, Math.floor(height / 5))).map((slot) => {
        const reading = slot.state === 'reading';
        const [done, whole] = reading ? [slot.promptDone, slot.promptTokens] : [slot.output, slot.maxOutput];
        return (
          <Box key={slot.key} flexDirection="column" marginBottom={1}>
            <Text wrap="truncate">
              <Text bold color={theme.accent}>{`Slot ${slot.id}  `}</Text>
              <Text color={slot.state === 'idle' ? undefined : slotColor(slot, theme)} dimColor={slot.state === 'idle'}>{slot.state.padEnd(12)}</Text>
              {`${slot.model ?? '--'}`}
              <Text dimColor>{slot.task === null ? '' : `  task ${slot.task}`}</Text>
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

const byRequest = (filter: string) => (r: RequestRecord) => matches(filter, r.status, r.model, r.task);
const byHttp = (filter: string) => (r: HttpRecord) => matches(filter, r.status, r.client, r.method, r.path);

export function Requests({ snapshot, theme, height, width, filter, offset }: ViewProps) {
  const requests = snapshot.requests.filter(byRequest(filter));
  const http = snapshot.http.filter(byHttp(filter));
  const top = Math.max(2, Math.floor((height - 5) / 2));
  const bottom = Math.max(2, height - 5 - top);
  const pathWidth = Math.max(12, width - 50);
  return (
    <Box flexDirection="column">
      <Text bold color={theme.accent}>{`Finished generations (${requests.length})`}</Text>
      <RequestTable
        requests={requests.slice(offset, offset + top)}
        keys={['time', 'status', 'prompt', 'reused', 'output', 'tps', 'promptTps', 'took', 'model']}
        theme={theme}
        empty="None"
      />
      <Text> </Text>
      <Text bold color={theme.accent}>{`HTTP calls (${http.length})`}</Text>
      <Table
        columns={[
          { title: 'TIME', width: 8 }, { title: 'CODE', width: 4 }, { title: 'TOOK', width: 10, align: 'right' },
          { title: 'CLIENT', width: 15 }, { title: 'ENDPOINT', width: pathWidth },
        ]}
        rows={http.slice(offset, offset + bottom).map((call) => [
          clock(call.at),
          { text: String(call.status), color: call.status < 400 ? theme.accent : call.status < 500 ? theme.warn : theme.error },
          call.duration, call.client, `${call.method} ${call.path}`,
        ])}
        empty="None"
      />
    </Box>
  );
}

const byName = (filter: string) => (model: { name: string }) => matches(filter, model.name);

export function Models({ snapshot, theme, width, height, filter, offset }: ViewProps) {
  const now = Date.now();
  const loaded = snapshot.models.filter(byName(filter));
  const available = snapshot.available?.filter(byName(filter));
  const wide = width >= 121;
  const nameWidth = Math.max(20, Math.min(56, width - (wide ? 81 : 53)));
  const name: Column = { title: 'MODEL', width: nameWidth };
  // Two titles, two headers and a blank line; notes wrap, so their height is an estimate on the safe side.
  const left = height - 5 - snapshot.notes.reduce((sum, note) => sum + Math.ceil((note.length + 2) / (width - 12)), 0);
  const top = Math.max(1, Math.min(loaded.length, Math.floor(left / 2)));
  const room = Math.max(1, left - top);
  const running = new Set(snapshot.models.map((model) => model.name));
  const shown = available?.slice(offset, offset + room) ?? [];
  const part = available && shown.length < available.length ? `${offset + 1}-${offset + shown.length} of ${available.length}` : available?.length;
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{`Loaded models (${top < loaded.length ? `${top} of ` : ''}${loaded.length})`}</Text>
        <Text dimColor>{`   Ollama ${snapshot.ollama.version ?? '--'}`}</Text>
      </Text>
      <Table
        columns={[
          name, { title: 'PARAMS', width: 7, align: 'right' }, { title: 'QUANT', width: 8 },
          { title: 'SIZE GB', width: 7, align: 'right' }, { title: 'ON GPU', width: 6, align: 'right' }, { title: 'CTX', width: 5, align: 'right' }, { title: 'UNLOADS', width: 8, align: 'right' },
        ]}
        rows={loaded.slice(0, top).map((model) => {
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
        columns={[
          name, { title: 'PARAMS', width: 7, align: 'right' }, { title: 'QUANT', width: 8 },
          { title: 'SIZE GB', width: 7, align: 'right' }, { title: 'MAX CTX', width: 7, align: 'right' }, { title: 'MODIFIED', width: 10 },
          ...(wide ? [{ title: 'CAPABILITIES', width: 30 }] : []),
        ]}
        rows={shown.map((model) => [
          running.has(model.name) ? { text: model.name, color: theme.accent } : model.name,
          model.params ?? '--', model.quant ?? '--', gib(model.size), kilo(model.maxContext), model.modifiedAt?.slice(0, 10) ?? '--',
          // Nearly every model has "completion"; what sets them apart is the rest.
          model.capabilities.filter((capability) => capability !== 'completion').join(', '),
        ])}
        empty={!snapshot.available ? 'Not reported' : snapshot.available.length ? 'No model matches' : 'None on disk'}
      />
    </Box>
  );
}

const pair = (value: Num, limit: Num, digits = 0) => `${fixed(value, digits)}${limit === null ? '' : ` / ${fixed(limit, digits)}`}`;

function GpuTable({ cards, width }: { cards: GpuCard[]; width: number }) {
  const wide = width >= 118;
  return (
    <Table
      columns={[
        { title: 'GPU', width: wide ? 26 : 18 }, { title: 'LOAD', width: 5, align: 'right' }, { title: 'TEMP', width: 5, align: 'right' },
        { title: 'MEMORY GB', width: 13, align: 'right' }, { title: 'POWER W', width: 9, align: 'right' }, { title: 'CLOCK MHZ', width: 13, align: 'right' },
        { title: 'STATE', width: 5 }, ...(wide ? [{ title: 'FAN', width: 5, align: 'right' as const }, { title: 'BUS', width: 16 }] : []),
      ]}
      rows={cards.map((card) => [
        `${card.index} ${card.name.replace(/^NVIDIA /, '')}`, `${fixed(card.util)} %`, `${fixed(card.temp)}°C`,
        card.memTotal === null ? 'shared' : pair(card.memUsed === null ? null : card.memUsed / GIB, card.memTotal / GIB, 1),
        pair(card.power, card.powerLimit), pair(card.clock, card.clockMax), card.pstate ?? '--',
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

function ProcessTable({ processes, width }: { processes: OllamaProcess[]; width: number }) {
  const settings = width - 84;
  const wide = settings >= 24;
  return (
    <Table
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

export function Hardware({ snapshot, theme, width, height, offset }: ViewProps) {
  const { host, connections } = snapshot;
  if (!host) return <Text dimColor>Hardware is only visible through a monitor running beside Ollama.</Text>;
  const all = tiles(snapshot, theme).slice(1);
  const { gpus, detected = null, processes = [] } = host;
  const driver = gpus?.find((card) => card.driver)?.driver;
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
        <Text dimColor>{`   memory ${gib(host.mem.used)} / ${gib(host.mem.total, 0)} GB${driver ? `   NVIDIA driver ${driver}` : ''}   charts: last two minutes`}</Text>
      </Text>
      {Array.from({ length: rows }, (_, row) => (
        <Box key={row} columnGap={1}>
          {all.slice(row * perRow, (row + 1) * perRow).map((tile) => <Tile key={tile.title} {...tile} width={tileWidth} />)}
        </Box>
      ))}
      {gpus ? (
        <>
          <GpuTable cards={gpus} width={width} />
          <Detected devices={detected} theme={theme} />
          <Box marginTop={spare >= 1 ? 1 : 0}><ProcessTable processes={processes} width={width} /></Box>
        </>
      ) : (
        <Text dimColor>GPU details and processes need a newer monitor server on that machine.</Text>
      )}
      <Box flexDirection="column" marginTop={spare >= 2 ? 1 : 0}>
        <Text bold color={theme.accent}>Connected clients</Text>
        <Text wrap="truncate">
          {connections?.clients.length ? connections.clients.slice(offset).map((client) => `${client.address} x${client.count}`).join('   ') : 'none'}
        </Text>
      </Box>
    </Box>
  );
}

export function Logs({ snapshot, theme, height, filter, offset }: ViewProps) {
  const logs = snapshot.logs.filter((line) => matches(filter, line.text));
  const end = Math.max(0, logs.length - offset);
  const shown = logs.slice(Math.max(0, end - height + 1), end);
  return (
    <Box flexDirection="column">
      <Text bold color={theme.accent}>{`Ollama log (${logs.length})`}</Text>
      {!shown.length && <Text dimColor>{snapshot.mode === 'full' ? 'Nothing to show' : 'Not visible over the Ollama API'}</Text>}
      {shown.map((line, index) => (
        <Text key={index} wrap="truncate" color={/level=ERROR/.test(line.text) ? theme.error : /level=WARN/.test(line.text) ? theme.warn : undefined}>
          <Text dimColor>{`${clock(line.at)}  `}</Text>
          {line.text}
        </Text>
      ))}
    </Box>
  );
}

/** How far a view can scroll. */
export function rowCount(view: number, snapshot: Snapshot, filter: string): number {
  switch (view) {
    case 0: return snapshot.requests.filter(byRequest(filter)).length;
    case 1: return snapshot.slots?.length ?? 0;
    case 2: return Math.max(snapshot.requests.filter(byRequest(filter)).length, snapshot.http.filter(byHttp(filter)).length);
    case 3: return snapshot.available?.filter(byName(filter)).length ?? 0;
    case 4: return snapshot.connections?.clients.length ?? 0;
    default: return snapshot.logs.filter((line) => matches(filter, line.text)).length;
  }
}
