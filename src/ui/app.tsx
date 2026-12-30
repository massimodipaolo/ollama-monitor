import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { Source, Update } from '../source.js';
import type { Snapshot } from '../types.js';
import { clean, fit } from './format.js';
import { Hardware, Logs, Models, overallState, Overview, Requests, rowCount, Slots, type ViewProps } from './views.js';
import { THEMES, type Theme } from './widgets.js';

export const VIEWS: { name: string; View: (props: ViewProps) => React.ReactNode }[] = [
  { name: 'Overview', View: Overview },
  { name: 'Slots', View: Slots },
  { name: 'Requests', View: Requests },
  { name: 'Models', View: Models },
  { name: 'Hardware', View: Hardware },
  { name: 'Logs', View: Logs },
];

/** A plain Ollama is only asked every five seconds. */
const STALE_MS = { full: 6000, basic: 15_000 };

const HELP = [
  '1-6, Tab, ←/→   change view',
  '↑/↓, j/k, PgUp/PgDn, Home   scroll',
  '/   filter requests, slots, models and logs   Esc clears it',
  'Space   freeze the screen   t   light or dark theme   q   quit',
  '',
  'Stopped = the task was cancelled before it ended on its own, usually because the client went away.',
  'Waiting or idle = connections beyond the busy slots. Ollama does not say which of them are queued.',
  'REUSED = prompt tokens taken from the cache. READ/S = prompt tokens per second.',
];

export interface ScreenProps {
  snapshot: Snapshot | null;
  error: string | null;
  stale: boolean;
  frozen: boolean;
  label: string;
  view: number;
  theme: Theme;
  width: number;
  height: number;
  filter: string;
  typing: boolean;
  offset: number;
  help: boolean;
}

/** The whole screen as a function of its state. */
export function Screen(props: ScreenProps) {
  const { snapshot, error, stale, frozen, label, view, theme, height, filter, typing, offset, help } = props;
  const width = Math.min(props.width, 140);
  const marker = frozen ? 'FROZEN' : error ? 'DISCONNECTED' : !snapshot ? 'CONNECTING' : stale ? 'STALE' : 'LIVE';
  const state = snapshot && !error ? overallState(snapshot) : null;
  const models = snapshot?.models.map((model) => model.name).join(', ') ?? '';
  const right = `${state ? `● ${state}   ` : ''}[${marker}]`;
  const room = Math.max(0, width - 'OLLAMA MONITOR  '.length - right.length - 2);
  const { View } = VIEWS[view]!;
  const filterLine = typing || filter !== '';
  const body = Math.max(3, height - 4 - (filterLine ? 1 : 0) - (error && snapshot ? 1 : 0));
  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Text wrap="truncate">
        <Text bold color={theme.accent}>{'OLLAMA MONITOR  '}</Text>
        <Text bold>{fit(`${label}${models ? `   ${models}` : ''}`, room)}</Text>
        {'  '}
        <Text color={state === 'Error' ? theme.error : state === 'Reading' ? theme.reading : theme.accent}>{state ? `● ${state}   ` : ''}</Text>
        <Text bold color={marker === 'LIVE' ? theme.accent : theme.warn}>{`[${marker}]`}</Text>
      </Text>
      <Text wrap="truncate">
        {VIEWS.map(({ name }, index) =>
          index === view ? <Text key={name} bold color={theme.accent}>{`[${index + 1} ${name}]  `}</Text> : `${index + 1} ${name}  `,
        )}
      </Text>
      <Text dimColor>{'─'.repeat(width)}</Text>
      {error && snapshot && <Text color={theme.error} wrap="truncate">{`! ${error}. Showing the last reading, retrying.`}</Text>}
      <Box flexDirection="column" height={body} overflow="hidden">
        {help ? (
          HELP.map((line, index) => <Text key={index}>{line || ' '}</Text>)
        ) : snapshot ? (
          <View snapshot={snapshot} theme={theme} width={width} height={body} filter={filter} offset={offset} />
        ) : (
          <Text color={error ? theme.error : undefined}>{error ? `${error}. Retrying.` : 'Connecting…'}</Text>
        )}
      </Box>
      {filterLine && <Text wrap="truncate"><Text color={theme.accent}>{'filter: '}</Text>{filter}{typing ? '▏' : ''}</Text>}
      <Text dimColor wrap="truncate">1-6 views   / filter   ↑↓ scroll   Space freeze   t theme   ? help   q quit</Text>
    </Box>
  );
}

export function App({ source }: { source: Source }) {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [update, setUpdate] = useState<Update>({ snapshot: null, error: null });
  const [stale, setStale] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [view, setView] = useState(0);
  const [theme, setTheme] = useState(0);
  const [filter, setFilter] = useState('');
  const [typing, setTyping] = useState(false);
  const [offset, setOffset] = useState(0);
  const [help, setHelp] = useState(false);
  const frozenRef = useRef(false);
  const sampledAt = useRef(0);
  const mode = useRef<Snapshot['mode']>('full');
  const receivedAt = useRef(Date.now());

  useEffect(
    () =>
      source.start((next) => {
        // Local arrival time of a new reading, not the server's clock: the two machines may disagree.
        if (next.snapshot && next.snapshot.at !== sampledAt.current) {
          sampledAt.current = next.snapshot.at;
          mode.current = next.snapshot.mode;
          receivedAt.current = Date.now();
        }
        if (frozenRef.current) return;
        setUpdate((previous) => clean({ snapshot: next.snapshot ? { ...next.snapshot } : previous.snapshot, error: next.error }));
      }),
    [source],
  );
  useEffect(() => {
    const timer = setInterval(() => setStale(Date.now() - receivedAt.current > STALE_MS[mode.current]), 1000);
    return () => clearInterval(timer);
  }, []);

  const go = (next: number) => {
    setView((next + VIEWS.length) % VIEWS.length);
    setOffset(0);
    setHelp(false);
  };
  const scroll = (amount: number) => {
    const count = update.snapshot ? rowCount(view, update.snapshot, filter) : 0;
    setOffset((current) => Math.max(0, Math.min(Math.max(0, count - 1), current + amount)));
  };

  useInput((input, key) => {
    if (typing) {
      if (key.return) setTyping(false);
      else if (key.escape) {
        setTyping(false);
        setFilter('');
      } else if (key.backspace || key.delete) setFilter((text) => text.slice(0, -1));
      else if (input && !key.ctrl && !key.meta) setFilter((text) => clean(text + input).slice(0, 60));
      setOffset(0);
      return;
    }
    if (input === 'q') exit();
    else if (/^[1-6]$/.test(input)) go(Number(input) - 1);
    else if (key.leftArrow || (key.tab && key.shift)) go(view - 1);
    else if (key.rightArrow || key.tab) go(view + 1);
    else if (key.downArrow || input === 'j') scroll(1);
    else if (key.upArrow || input === 'k') scroll(-1);
    else if (key.pageDown) scroll(10);
    else if (key.pageUp) scroll(-10);
    else if (key.home) setOffset(0);
    else if (input === '/') {
      setTyping(true);
      setHelp(false);
    } else if (input === ' ') {
      frozenRef.current = !frozenRef.current;
      setFrozen(frozenRef.current);
    } else if (input === 't') setTheme((current) => (current + 1) % THEMES.length);
    else if (input === '?') setHelp((open) => !open);
    else if (key.escape) {
      setHelp(false);
      setFilter('');
      setOffset(0);
    }
  });

  return (
    <Screen
      {...update}
      stale={stale}
      frozen={frozen}
      label={source.label}
      view={view}
      theme={THEMES[theme]!}
      width={columns}
      height={Math.max(8, rows - 1)}
      filter={filter}
      typing={typing}
      offset={offset}
      help={help}
    />
  );
}
