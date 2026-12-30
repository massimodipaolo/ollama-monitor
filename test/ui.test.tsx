import { renderToString } from 'ink';
import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import type { Source } from '../src/source.js';
import type { Snapshot } from '../src/types.js';
import { App, Screen, VIEWS } from '../src/ui/app.js';
import { clean, duration, spark } from '../src/ui/format.js';
import { THEMES } from '../src/ui/widgets.js';
import { sample } from './sample.js';

const screen = (over: Partial<Parameters<typeof Screen>[0]> = {}) => {
  const width = over.width ?? 110;
  return renderToString(
    <Screen
      snapshot={sample} error={null} stale={false} frozen={false} label="local" view={0} theme={THEMES[0]!} width={width} height={34}
      filter="" typing={false} offset={0} help={false} {...over}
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
    for (const part of ['0 GB10', '2,522 / 3,003', 'shared', 'driver 580.196.07', 'CUDA  NVIDIA GB10, 121.7 GiB, integrated, compute 12.1', 'server', 'runner mistral-5-nano', '52785', '52.1', '43m01s', '127.0.0.1 x5', 'Disk read']) {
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
    expect(models({ offset: 10 })).toContain('Available models (11-20 of 20)');
    expect(models({ offset: 10 })).toContain('gemma4:19b');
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

describe('App', () => {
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
    const app = render(<App source={source} />);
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
