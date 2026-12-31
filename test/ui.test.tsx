import { renderToString } from 'ink';
import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '../src/source.js';
import type { Slot, Snapshot } from '../src/types.js';
import { parseShow } from '../src/collect/ollama.js';
import { App, Screen, VIEWS } from '../src/ui/app.js';
import { clean, duration, spark } from '../src/ui/format.js';
import { sectionsOf, visible, type Row } from '../src/ui/rows.js';
import { THEMES } from '../src/ui/widgets.js';
import { sample } from './sample.js';

const screen = (over: Partial<Parameters<typeof Screen>[0]> = {}) => {
  const width = over.width ?? 110;
  return renderToString(
    <Screen
      snapshot={sample} error={null} stale={false} frozen={false} label="local" view={0} theme={THEMES[0]!} width={width} height={34}
      filter="" typing={false} selected={0} problemsOnly={false} detail={null} help={false} {...over}
    />,
    { columns: width },
  );
};

const basic: Snapshot = { ...sample, mode: 'basic', slots: null, connections: null, requests: [], http: [], logs: [], host: null, rates: { gen: null, prompt: null }, notes: ['only models'] };

describe('Screen', () => {
  it('shows load, speed, slots and requests on one page', () => {
    const text = screen();
    for (const part of ['[LIVE]', '3 / 4 slots busy', '50.0 tok/s', '2 x 25.0 avg', '61.5 / 122 GB', '70 °C', '2 waiting or idle', '27K / 128K  21%', 'Stopped', '13,900']) {
      expect(text).toContain(part);
    }
  });

  it('leaves a slot without a speed yet out of the average', () => {
    const slots = [...sample.slots!.slice(0, 2), { ...sample.slots![0]!, key: '7:9', id: 9, tps: null }];
    expect(screen({ snapshot: { ...sample, slots } })).toContain('2 x 25.0 avg');
  });

  it.each([[80, 23], [80, 30], [110, 34], [140, 50]])('fits every view in %i x %i with its key line', (width, height) => {
    for (const snapshot of [sample, basic]) {
      VIEWS.forEach((_, view) => {
        const lines = screen({ snapshot, view, width, height }).split('\n');
        expect(lines.length).toBeLessThanOrEqual(height);
        expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(width);
        expect(lines.at(-1)).toContain('q quit');
      });
    }
  });

  it('never shows a missing reading as zero', () => {
    const text = screen({ snapshot: basic });
    expect(text).toContain('-- tok/s');
    expect(text).toContain('slots not visible');
    expect(text).not.toMatch(/\b0(\.0)? (tok\/s|%|W|°C)/);
  });

  it.each([[80, 23], [110, 34], [140, 50]])('keeps GPU specs, detection, processes and clients on the Hardware view in %i x %i', (width, height) => {
    const text = screen({ view: 4, width, height });
    for (const part of ['0 GB10', '2,522 / 3,003', 'shared', 'swap 0.0 GB', 'GB free', 'CUDA  NVIDIA GB10, 121.7 GiB, integrated, compute 12.1', 'server', 'runner mistral-5-nano', '52785', '52.1', '43m01s', '127.0.0.1 x5', 'Disk read']) {
      expect(text).toContain(part);
    }
  });

  it('warns when Ollama found no GPU, and copes with an older monitor server', () => {
    const { gpus, detected, processes, ...old } = sample.host!;
    const cpu = { library: 'cpu', name: 'cpu', description: 'cpu', compute: null, driver: null, type: null, total: '121.7 GiB' };
    expect(screen({ view: 4, snapshot: { ...sample, host: { ...old, gpus, processes, detected: [cpu] } } })).toContain('no GPU, models run on the CPU');
    expect(screen({ view: 4, snapshot: { ...sample, host: old } })).toContain('need a newer monitor server');
  });

  it('lists loaded and available models, and scrolls and filters the available ones', () => {
    const models = (over = {}) => screen({ view: 3, width: 140, height: 24, ...over });
    for (const part of ['Loaded models (1)', 'Available models (1-14 of 20)', 'gemma4:13b', '1024K', '2026-12-28', 'vision, tools, thinking']) expect(models()).toContain(part);
    expect(models()).not.toContain('gemma4:14b');
    expect(models({ selected: 20 })).toContain('Available models (7-20 of 20)');
    expect(models({ selected: 20 })).toContain('gemma4:19b');
    expect(models({ filter: 'gemma4:7b' })).toContain('Available models (1)');
    const { available, ...old } = sample;
    expect(models({ snapshot: old })).toContain('Not reported');
  });

  it('says when the reading is not live', () => {
    expect(screen({ stale: true })).toContain('[STALE]');
    expect(screen({ error: 'connection refused' })).toContain('[DISCONNECTED]');
    expect(screen({ snapshot: null })).toContain('[CONNECTING]');
  });
});

describe('Themes', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (light! + 0.05) / (dark! + 0.05);
  };

  it.each(THEMES)('$name is readable on its background', ({ name, accent, badge, ink, live, reading, warn, error }) => {
    const ground = name === 'light' ? '#FFFFFF' : '#0C0C0C';
    for (const color of [accent, live, reading, warn, error]) if (color) expect([color, contrast(color, ground) >= 4]).toEqual([color, true]);
    expect(contrast(ink, badge)).toBeGreaterThan(4.5);
  });
});

describe('Logo', () => {
  const own = Object.getOwnPropertyDescriptor(process.stdout, 'getColorDepth');
  const colors = (depth: number) => Object.defineProperty(process.stdout, 'getColorDepth', { value: () => depth, configurable: true });
  afterEach(() => void (own ? Object.defineProperty(process.stdout, 'getColorDepth', own) : Reflect.deleteProperty(process.stdout, 'getColorDepth')));
  const drawn = (over: Parameters<typeof screen>[0]) => screen(over).split('\n').filter((line) => /[▀▄]/.test(line)).length;

  it('is in the title of every view, in five characters', () => {
    expect(screen({ view: 4 })).toMatch(/^ \^•>•\^ OLLAMA MONITOR /);
  });

  it('fills the screen until the first reading, whole at any height or not at all', () => {
    colors(24);
    for (const height of [16, 17, 24, 25, 50]) {
      const text = screen({ snapshot: null, height });
      expect([height, drawn({ snapshot: null, height })]).toEqual([height, height < 17 ? 0 : 10]);
      expect(text).toContain('Connecting…');
      expect(text.split('\n').length).toBeLessThanOrEqual(height);
    }
    const failed = screen({ snapshot: null, error: 'connection refused' });
    expect(failed).toContain('ollama-monitor');
    expect(failed).toContain('connection refused. Retrying.');
  });

  it('stays for a second when the first reading comes at once, or until a key', async () => {
    colors(24);
    const source: Source = {
      label: 'test',
      start(listener) {
        listener({ snapshot: sample, error: null });
        return () => {};
      },
    };
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const [waiting, hurried] = [openApp(source), openApp(source)];
    await wait(100);
    expect(waiting.lastFrame()).toContain('Connecting…');
    expect(waiting.lastFrame()).toContain('▀');
    hurried.stdin.write('3');
    await wait(600);
    expect(hurried.lastFrame()).toContain('Finished generations (30)');
    expect(waiting.lastFrame()).toContain('Connecting…');
    await vi.waitFor(() => expect(waiting.lastFrame()).toContain('3 / 4 slots busy'), { timeout: 2000 });
    waiting.unmount();
    hurried.unmount();
  });

  it('is under the help when there is room, never over it', () => {
    colors(24);
    for (const [width, height] of [[80, 24], [80, 28], [80, 40], [110, 26], [140, 50]] as const) {
      expect([0, 10]).toContain(drawn({ help: true, width, height }));
      expect(screen({ help: true, width, height }).replace(/\s+/g, ' ')).toContain('the context needs some more on top.');
    }
    expect(drawn({ help: true, height: 40 })).toBe(10);
  });

  it('is left out where there are few colours', () => {
    colors(4);
    expect(drawn({ snapshot: null, height: 40 }) + drawn({ help: true, height: 50 })).toBe(0);
  });
});

describe('Details', () => {
  const model = { detail: null, error: null };
  const opened = (view: number, index: number, over = {}) => {
    const row = sectionsOf(view, sample, '').flat()[index]!;
    return screen({ view, height: 50, detail: { row, gone: false, offset: 0, model, ...over } });
  };

  it.each([
    [0, 0, ['Request 50', 'stopped before it ended', 'writing answer', '9m54s (99%)', '23.3 tok/s']],
    [1, 0, ['Slot 0', '9m12s', '33m35s more', 'temperature', 'top k']],
    [2, 30, ['HTTP call', 'POST /api/chat', '8m10s']],
    [3, 0, ['42 of 42', '47.3 weights + 2.9 context + 1.7 compute', 'asking Ollama']],
    [4, 0, ['NVIDIA GB10', '9m53s since the driver', 'shared with the CPU']],
    [4, 1, ['Ollama server', 'keep alive', '1h0m0s', '0 by systemd']],
    [4, 2, ['Model runner', 'flash on', '52.1 GB']],
    [4, 3, ['Connected clients', '5 open', '127.0.0.1']],
    [5, 0, ['Log line', 'msg="careful"']],
  ])('opens row %# of the views', (view, index, parts) => {
    for (const part of parts) expect(opened(view, index)).toContain(part);
  });

  it('tells the thinking level of a slot, or why it cannot', () => {
    const line = (thinking: Slot['thinking']) => {
      const row = { ...sectionsOf(1, sample, '').flat()[0]!, slot: { ...sample.slots![0]!, thinking } } as Row;
      return /^ *thinking +(.*?) *$/m.exec(opened(1, 0, { row }))?.[1];
    };
    expect(line({ level: 'low', visible: true, preset: 'high' })).toBe('low');
    expect(line({ level: null, visible: true, preset: 'high' })).toBe('not reported');
    expect(line({ level: null, visible: false, preset: 'high' })).toBe('not visible (model default: high)');
    expect(line({ level: null, visible: false, preset: null })).toBe('not visible');
    expect(line(null)).toBeUndefined();
    expect(line(undefined)).toBeUndefined(); // an older monitor server
  });

  it('fits every row of every view in a small terminal', () => {
    VIEWS.forEach((_, view) => sectionsOf(view, sample, '').flat().forEach((row) => {
      const lines = screen({ view, width: 80, height: 23, detail: { row, gone: true, offset: 0, model } }).split('\n');
      expect(lines.length).toBeLessThanOrEqual(23);
      expect(lines.at(-1)).toContain('Esc back');
    }));
  });

  it('shows the model when Ollama has answered, or why it did not', () => {
    const detail = parseShow('m', { model_info: { 'general.architecture': 'nemochonk', 'nemochonk.expert_count': 512, 'nemochonk.expert_used_count': 10 }, parameters: 'top_p 1' });
    const text = opened(3, 1, { model: { detail, error: null } });
    for (const part of ['nemochonk', '512, 10 used per token', 'Default parameters', 'top p']) expect(text).toContain(part);
    expect(opened(3, 1, { model: { detail: null, error: 'it is gone' } })).toContain('it is gone');
  });

  it('keeps the selected row in the part that is shown', () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    for (const selected of [0, 7, 15, 29]) {
      const part = visible(items, 10, selected);
      expect([part.items.length, part.items[part.selected]]).toEqual([10, selected]);
    }
    expect(visible(items, 10, -1)).toMatchObject({ start: 0, selected: -1 });
  });
});

/** The testing library's terminal has no height, and Ink then takes that of the window the tests run in. */
const openApp = (source: Source) => {
  const app = render(<App source={source} />);
  Object.assign(app.stdout, { rows: 24 }).emit('resize');
  return app;
};

describe('App', () => {
  it('selects, opens and closes rows, and stays on a row when new ones come in', async () => {
    let push: (snapshot: Snapshot) => void = () => {};
    const source: Source = {
      label: 'test',
      model: async (name) => parseShow(name, { requires: '0.40.25' }),
      start(listener) {
        push = (snapshot) => listener({ snapshot, error: null });
        push(sample);
        return () => {};
      },
    };
    const app = openApp(source);
    const type = async (...keys: string[]) => {
      for (const key of keys) {
        app.stdin.write(key);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return app.lastFrame()!;
    };
    await type('3');
    expect(await type('j', 'j', '\r')).toContain('Request 48');
    push({ ...sample, requests: [{ ...sample.requests[0]!, at: sample.requests[0]!.at + 1, task: 77 }, ...sample.requests] });
    expect(await type('\r', '\r')).toContain('Request 48');
    push({ ...sample, requests: [] });
    expect(await type('x')).toContain('no longer listed');
    expect(await type('\u001b')).toContain('Finished generations (0)');
    push(sample);
    expect(await type('4', 'n', '\r')).toContain('0.40.25 or newer');
    expect(await type('6', 'e')).toContain('x26');
    await type('3');
    for (let i = 0; i < 5; i++) app.stdin.write('j'); // faster than the screen is drawn
    await type();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await type('\r')).toContain('Request 45');
    app.unmount();
  });

  it('switches views, filters and freezes', async () => {
    let push: (snapshot: Snapshot) => void = () => {};
    const source: Source = {
      label: 'test',
      start(listener) {
        push = (snapshot) => listener({ snapshot, error: null });
        push(sample);
        return () => {};
      },
    };
    const tick = () => new Promise((resolve) => setTimeout(resolve, 60));
    const app = openApp(source);
    await tick();
    expect(app.lastFrame()).toContain('[1 Overview]');
    app.stdin.write('3');
    await tick();
    expect(app.lastFrame()).toContain('Finished generations (30)');
    app.stdin.write('/');
    await tick();
    app.stdin.write('done');
    await tick();
    expect(app.lastFrame()).toContain('Finished generations (15)');
    app.stdin.write('\r');
    await tick();
    app.stdin.write(' ');
    await tick();
    push({ ...sample, requests: [] });
    await tick();
    expect(app.lastFrame()).toContain('[FROZEN]');
    expect(app.lastFrame()).toContain('Finished generations (15)');
    app.unmount();
  });
});

describe('format', () => {
  it('formats durations and sparklines', () => {
    expect([duration(8700), duration(59_990), duration(600_017), duration(3_720_000), duration(null)]).toEqual(['8.7s', '60.0s', '10m00s', '1h02m', '--']);
    expect(spark([0, null, 100], 5, 0, 100)).toBe('  ▁ █');
  });

  it('takes terminal control characters out of server text', () => {
    expect(clean({ a: ['x\u001b[2Jy\u202e'] })).toEqual({ a: ['x [2Jy '] });
  });
});
