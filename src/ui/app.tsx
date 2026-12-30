import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useEffect, useRef, useState } from 'react';
import type { Source, Update } from '../source.js';
import type { Snapshot } from '../types.js';
import { clean, fit } from './format.js';
import { Detail, detailLines, detailRoom, type ModelState } from './details.js';
import { FACE, hasSplash, Logo, LOGO_HEIGHT, manyColors, Splash } from './logo.js';
import { LOGS_VIEW, sectionsOf, type Row } from './rows.js';
import { Hardware, Logs, Models, overallState, Overview, Requests, Slots, type ViewProps } from './views.js';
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

/** The first reading of a local Ollama comes at once: without this the logo would only flash by. */
const INTRO_MS = 1000;
const CONNECTING = 'Connecting…';

const HELP = [
  '1-6, Tab, ←/→   change view',
  '↑/↓, j/k, PgUp/PgDn, Home, End   select   n   next table in the view',
  'Enter   open the selected row   Esc   back',
  '/   filter requests, slots, models and logs   Esc clears it',
  'e   in Logs: warnings and errors only, with how often each was logged',
  'Space   freeze the screen   t   next theme   q   quit',
  '',
  'Stopped = the task was cancelled before it ended on its own, usually because the client went away.',
  'Waiting or idle = connections beyond the busy slots. Ollama does not say which of them are queued.',
  'REUSED = prompt tokens taken from the cache. READING, WRITING = time spent on the prompt and on the answer.',
  'FITS NOW = the weights fit in the memory free now; the context needs some more on top.',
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
  selected: number;
  problemsOnly: boolean;
  /** The open row; `gone` when the last reading no longer has it. */
  detail: { row: Row; gone: boolean; offset: number; model: ModelState } | null;
  help: boolean;
}

/** Rows the help takes, with its long lines wrapped. */
const helpRows = (width: number) => HELP.reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / (width - 10))), 0);

const TITLE = ` ${FACE} OLLAMA MONITOR `;

/** Rows left for the view under the header, and above the key line. */
const bodyHeight = (height: number, filterLine: boolean, errorLine: boolean) => Math.max(3, height - 4 - (filterLine ? 1 : 0) - (errorLine ? 1 : 0));
const screenWidth = (width: number) => Math.min(width, 140);

/** The whole screen as a function of its state. */
export function Screen(props: ScreenProps) {
  const { snapshot, error, stale, frozen, label, view, theme, height, filter, typing, selected, problemsOnly, detail, help } = props;
  const width = screenWidth(props.width);
  const marker = frozen ? 'FROZEN' : error ? 'DISCONNECTED' : !snapshot ? 'CONNECTING' : stale ? 'STALE' : 'LIVE';
  const state = snapshot && !error ? overallState(snapshot) : null;
  const models = snapshot?.models.map((model) => model.name).join(', ') ?? '';
  const right = `${state ? `● ${state}   ` : ''}[${marker}]`;
  const room = Math.max(0, width - TITLE.length - 2 - right.length - 2);
  const { View } = VIEWS[view]!;
  const filterLine = typing || filter !== '';
  const body = bodyHeight(height, filterLine, Boolean(error && snapshot));
  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Text wrap="truncate">
        <Text bold color={theme.ink} backgroundColor={theme.badge}>{TITLE}</Text>
        {'  '}
        <Text bold>{fit(`${label}${models ? `   ${models}` : ''}`, room)}</Text>
        {'  '}
        <Text color={state === 'Error' ? theme.error : state === 'Reading' ? theme.reading : theme.live}>{state ? `● ${state}   ` : ''}</Text>
        <Text bold color={marker === 'LIVE' ? theme.live : theme.warn}>{`[${marker}]`}</Text>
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
          <>
            {HELP.map((line, index) => <Text key={index}>{line || ' '}</Text>)}
            {body > helpRows(width) + LOGO_HEIGHT && manyColors() && <Box marginTop={1}><Logo /></Box>}
          </>
        ) : snapshot && detail ? (
          <Detail {...detail} snapshot={snapshot} theme={theme} width={width} height={body} />
        ) : snapshot ? (
          <View snapshot={snapshot} theme={theme} width={width} height={body} filter={filter} selected={selected} problemsOnly={problemsOnly} />
        ) : (
          <Splash width={width} height={body} text={error ? `${error}. Retrying.` : CONNECTING} color={error ? theme.error : undefined} />
        )}
      </Box>
      {filterLine && <Text wrap="truncate"><Text color={theme.accent}>{'filter: '}</Text>{filter}{typing ? '▏' : ''}</Text>}
      <Text dimColor wrap="truncate">
        {detail && !help ? 'Esc back   ↑↓ scroll   1-6 views   Space freeze   ? help   q quit' : '1-6 views   ↑↓ select   Enter open   / filter   Space freeze   ? help   q quit'}
      </Text>
    </Box>
  );
}

const TOP = { key: null, index: 0 };
const NO_MODEL: ModelState = { detail: null, error: null };

export function App({ source, theme: first = THEMES[0]! }: { source: Source; theme?: Theme }) {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [update, setUpdate] = useState<Update>({ snapshot: null, error: null });
  const [intro, setIntro] = useState(true);
  const [stale, setStale] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [view, setView] = useState(0);
  const [theme, setTheme] = useState(first);
  const [filter, setFilter] = useState('');
  const [typing, setTyping] = useState(false);
  // The key is null while the selection was not moved: it then stays on the first row, whatever comes in there.
  const [cursor, setCursor] = useState<{ key: string | null; index: number }>(TOP);
  const [open, setOpen] = useState<{ row: Row; offset: number } | null>(null);
  const [model, setModel] = useState<ModelState>(NO_MODEL);
  const asked = useRef(0);
  const [problemsOnly, setProblemsOnly] = useState(false);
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

  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), INTRO_MS);
    return () => clearTimeout(timer);
  }, []);

  const { snapshot } = update;
  const sections = snapshot ? sectionsOf(view, snapshot, filter, problemsOnly) : [];
  const list = sections.flat();
  const indexOf = ({ key, index }: typeof cursor) => {
    const found = key === null ? 0 : list.findIndex((row) => row.key === key);
    // A row that has gone leaves the selection where it was.
    return found >= 0 ? found : Math.max(0, Math.min(index, list.length - 1));
  };
  const selected = indexOf(cursor);
  // Looked up without the filter, and in the whole log too.
  const current = open && snapshot ? [...list, ...sectionsOf(view, snapshot, '').flat()].find((row) => row.key === open.row.key) : undefined;
  const openRow = open && (current ?? open.row);
  const filterLine = typing || filter !== '';
  const maxOffset = () => {
    if (!openRow || !snapshot) return 0;
    const room = detailRoom(bodyHeight(Math.max(8, rows - 1), filterLine, Boolean(update.error)));
    return Math.max(0, detailLines(openRow, snapshot, model, screenWidth(columns)).lines.length - room);
  };

  /** From the selection as it is by then: keys can come faster than the screen is drawn. */
  const select = (to: (index: number) => number) =>
    setCursor((previous) => {
      const target = Math.max(0, Math.min(list.length - 1, to(indexOf(previous))));
      return target === 0 ? TOP : { key: list[target]?.key ?? null, index: target };
    });
  const reset = () => {
    setCursor(TOP);
    setOpen(null);
  };
  const go = (next: number) => {
    setView((next + VIEWS.length) % VIEWS.length);
    reset();
    setHelp(false);
  };
  /** Downwards on the screen is positive. The log has its newest line, the first row, at the bottom. */
  const move = (amount: number) => {
    if (open) setOpen((now) => now && { ...now, offset: Math.max(0, Math.min(maxOffset(), now.offset + amount)) });
    else select((index) => index + (view === LOGS_VIEW ? -amount : amount));
  };
  const nextSection = () => {
    const starts = sections.map((_, index) => sections.slice(0, index).flat().length).filter((_, index) => sections[index]!.length);
    select((index) => starts.find((start) => start > index) ?? 0);
  };
  const openSelected = () => {
    const row = list[selected];
    if (!row) return;
    // From here on the selection keeps to this row, so that closing it leads back to it.
    setCursor({ key: row.key, index: selected });
    setOpen({ row, offset: 0 });
    setModel(NO_MODEL);
    const request = ++asked.current;
    if (row.kind !== 'loaded' && row.kind !== 'available') return;
    const answer = source.model?.(row.model.name) ?? Promise.reject(new Error('not available from this source'));
    answer.then(
      (detail) => request === asked.current && setModel({ detail: clean(detail), error: null }),
      (error: Error) => request === asked.current && setModel({ detail: null, error: clean(error.message) }),
    );
  };

  useInput((input, key) => {
    setIntro(false); // whoever presses a key does not want to wait
    if (typing) {
      if (key.return) setTyping(false);
      else if (key.escape) {
        setTyping(false);
        setFilter('');
      } else if (key.backspace || key.delete) setFilter((text) => text.slice(0, -1));
      else if (input && !key.ctrl && !key.meta) setFilter((text) => clean(text + input).slice(0, 60));
      reset();
      return;
    }
    if (input === 'q') exit();
    else if (/^[1-6]$/.test(input)) go(Number(input) - 1);
    else if (key.leftArrow || (key.tab && key.shift)) go(view - 1);
    else if (key.rightArrow || key.tab) go(view + 1);
    else if (key.downArrow || input === 'j') move(1);
    else if (key.upArrow || input === 'k') move(-1);
    else if (key.pageDown) move(10);
    else if (key.pageUp) move(-10);
    else if (key.home) open ? setOpen({ ...open, offset: 0 }) : select(() => 0);
    else if (key.end) open ? setOpen({ ...open, offset: maxOffset() }) : select(() => list.length - 1);
    else if (key.return && !help) open ? setOpen(null) : openSelected();
    else if (input === 'n' && !open) nextSection();
    else if (input === 'e' && view === LOGS_VIEW) {
      setProblemsOnly((only) => !only);
      reset();
    }
    else if (input === '/') {
      setTyping(true);
      setHelp(false);
      setOpen(null);
    } else if (input === ' ') {
      frozenRef.current = !frozenRef.current;
      setFrozen(frozenRef.current);
    } else if (input === 't') setTheme((current) => THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]!);
    else if (input === '?') setHelp((open) => !open);
    else if (key.escape) {
      // One step back at a time.
      if (help) setHelp(false);
      else if (open) setOpen(null);
      else {
        setFilter('');
        setCursor(TOP);
      }
    }
  });

  return (
    <Screen
      {...update}
      snapshot={intro && hasSplash(screenWidth(columns), bodyHeight(Math.max(8, rows - 1), false, false), CONNECTING) ? null : snapshot}
      stale={stale}
      frozen={frozen}
      label={source.label}
      view={view}
      theme={theme}
      width={columns}
      height={Math.max(8, rows - 1)}
      filter={filter}
      typing={typing}
      selected={selected}
      problemsOnly={problemsOnly}
      detail={openRow && open ? { row: openRow, gone: !current, offset: open.offset, model } : null}
      help={help}
    />
  );
}
