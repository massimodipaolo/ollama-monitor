import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import type { Num } from '../types.js';
import { fit, spark } from './format.js';

export interface Theme {
  accent: string;
  reading: string;
  warn: string;
  error: string;
}

export const THEMES: Theme[] = [
  { accent: '#34d399', reading: '#5aa9ff', warn: '#f5c56b', error: '#f28b82' },
  { accent: '#0c8a60', reading: '#1f6fd1', warn: '#9a6700', error: '#c0362c' },
];

export function Bar({ value, width, color }: { value: Num; width: number; color: string }) {
  const filled = value === null ? 0 : Math.round(Math.max(0, Math.min(1, value)) * width);
  return (
    <Text wrap="truncate">
      <Text color={color}>{'█'.repeat(filled)}</Text>
      <Text dimColor>{'░'.repeat(Math.max(0, width - filled))}</Text>
    </Text>
  );
}

export interface TileProps {
  title: string;
  value: string;
  note: string;
  series: Num[];
  low?: number;
  high?: number;
  color: string;
  width: number;
}

/** Drawn by hand because the title sits in the border. */
export function Tile({ title, value, note, series, low, high, color, width }: TileProps) {
  const inner = width - 4;
  const side = <Text dimColor>│</Text>;
  const line = (content: ReactNode) => (
    <Text wrap="truncate">
      {side} {content} {side}
    </Text>
  );
  return (
    <Box flexDirection="column" width={width}>
      <Text dimColor wrap="truncate">{`╭─ ${title} ${'─'.repeat(Math.max(0, width - title.length - 5))}╮`}</Text>
      {line(<Text bold>{fit(value, inner)}</Text>)}
      {line(<Text dimColor>{fit(note, inner)}</Text>)}
      {line(<Text color={color}>{spark(series, inner, low, high)}</Text>)}
      <Text dimColor wrap="truncate">{`╰${'─'.repeat(width - 2)}╯`}</Text>
    </Box>
  );
}

export interface Column {
  title: string;
  width: number;
  align?: 'left' | 'right';
}

export type Cell = string | { text: string; color: string };

export function Table({ columns, rows, empty, selected = -1 }: { columns: Column[]; rows: Cell[][]; empty: string; selected?: number }) {
  return (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate">
        {columns.map((column) => fit(column.title, column.width, column.align)).join('  ')}
      </Text>
      {rows.length === 0 && <Text dimColor>{empty}</Text>}
      {rows.map((row, index) => (
        <Text key={index} wrap="truncate" inverse={index === selected}>
          {columns.map((column, i) => {
            const cell = row[i] ?? '';
            const text = fit(typeof cell === 'string' ? cell : cell.text, column.width, column.align) + (i < columns.length - 1 ? '  ' : '');
            return typeof cell === 'string' ? text : <Text key={i} color={cell.color}>{text}</Text>;
          })}
        </Text>
      ))}
    </Box>
  );
}
