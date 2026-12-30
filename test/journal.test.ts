import { describe, expect, it } from 'vitest';
import { JournalParser } from '../src/collect/journal.js';

const feed = (lines: [number, string][]) => {
  const parser = new JournalParser();
  for (const [seconds, line] of lines) parser.push(seconds * 1000, line);
  return parser;
};

const start: [number, string][] = [
  [0, 'slot launch_slot_: id  1 | task 24668 | processing task, is_child = 0'],
  [0, 'slot   operator(): id  1 | task 24668 | new prompt, n_ctx_slot = 131072, n_keep = 4, task.n_tokens = 7011'],
  [0, 'slot   operator(): id  1 | task 24668 | cached n_tokens = 2383, memory_seq_rm [2383, end)'],
  [2, 'slot   operator(): id  1 | task 24668 | cached n_tokens = 4428, memory_seq_rm [4428, end)'],
  [3, 'slot print_timing: id  1 | task 24668 | prompt processing, n_tokens =   4090, progress = 0.75, t =   3.12 s / 1310.13 tokens per second'],
  [50, 'slot print_timing: id  1 | task 24668 | n_gen =   1315, tg =  25.06 t/s, tg_3s =  25.01 t/s'],
];

describe('JournalParser', () => {
  it('records a request that ran to its end', () => {
    const { requests } = feed([
      ...start,
      [60, 'slot print_timing: id  1 | task 24668 | prompt eval time =   11628.89 ms / 4628 tokens (    0.77 ms per token,  1290.92 tokens per second)'],
      [60, 'slot print_timing: id  1 | task 24668 |        eval time =  579424.33 ms / 13516 tokens (   42.87 ms per token,    23.32 tokens per second)'],
      [60, 'slot      release: id  1 | task 24668 | stop processing: n_tokens = 20526, truncated = 0'],
    ]);
    expect(requests).toEqual([
      { at: 60_000, slot: 1, task: 24668, status: 'done', prompt: 7011, reused: 2383, output: 13516, tps: 23.32, promptTps: 1290.92, durationMs: 60_000, readingMs: 11628.89, writingMs: 579424.33, blob: null },
    ]);
  });

  it('marks a cancelled request as stopped and counts the output it had', () => {
    const { requests } = feed([
      ...start,
      [600, 'srv          stop: cancel task, id_task = 24668'],
      [600, 'slot      release: id  1 | task 24668 | stop processing: n_tokens = 20911, truncated = 0'],
    ]);
    expect(requests[0]).toMatchObject({ status: 'stopped', output: 13900, tps: 25.06, durationMs: 600_000 });
  });

  it('ignores the end of a request whose start it never saw', () => {
    expect(feed([[1, 'slot      release: id  2 | task 5 | stop processing: n_tokens = 10, truncated = 0']]).requests).toEqual([]);
  });

  it('notices when a model was added or removed', () => {
    const call = (method: string, path: string) => `[GIN] 2026/12/28 - 19:12:52 | 200 |    8m10s |       127.0.0.1 | ${method}     "${path}"`;
    expect(feed([[1, call('POST', '/api/chat')]]).modelsChangedAt).toBe(0);
    expect(feed([[1, call('POST', '/api/pull')], [2, call('DELETE', '/api/delete')], [3, call('POST', '/api/show')]]).modelsChangedAt).toBe(2000);
  });

  it('reads HTTP calls and leaves out its own polling', () => {
    const { http, logs } = feed([
      [1, '[GIN] 2026/12/28 - 19:12:52 | 200 |    8m10s |       127.0.0.1 | POST     "/api/chat"'],
      [2, '[GIN] 2026/12/28 - 19:12:53 | 200 |   72.2µs |       127.0.0.1 | GET      "/api/ps"'],
      [2, '[GIN] 2026/12/28 - 19:12:53 | 200 |    3.1ms |       127.0.0.1 | GET      "/api/tags"'],
      [3, '[GIN] 2026/12/28 - 19:12:54 | 500 |    1.2ms |    192.168.1.20 | POST     "/v1/chat/completions"'],
    ]);
    expect(http).toEqual([
      { at: 1000, status: 200, duration: '8m10s', client: '127.0.0.1', method: 'POST', path: '/api/chat' },
      { at: 3000, status: 500, duration: '1.2ms', client: '192.168.1.20', method: 'POST', path: '/v1/chat/completions' },
    ]);
    expect(logs).toHaveLength(2);
  });

  it('keeps anything that could be prompt text out of the log', () => {
    const { logs } = feed([
      [1, '<|im_start|>user'],
      [1, 'my secret prompt<|im_end|>'],
      [1, 'time=2026-12-28T18:44:53.518+01:00 level=DEBUG source=routes.go:1 msg="chat request" prompt="my secret prompt"'],
      [1, 'time=2026-12-28T18:44:53.518+01:00 level=INFO source=sched.go:803 msg="loaded runners" count=1'],
    ]);
    expect(logs.map((line) => line.text)).toEqual(['time=2026-12-28T18:44:53.518+01:00 level=INFO source=sched.go:803 msg="loaded runners" count=1']);
  });

  const blob = (digit: string) => `sha256-${digit.repeat(64)}`;
  const load = (digit: string) => `time=x level=INFO source=server.go:108 msg="using llama-server for model" model=/m/blobs/${blob(digit)}`;
  const config = 'time=x level=INFO msg="server config" env="map[HTTPS_PROXY:http://me:pw@proxy:3128 NO_PROXY: OLLAMA_KEEP_ALIVE:1h]"';
  const run = (task: number, at: number): [number, string][] => [
    [at, `slot launch_slot_: id  0 | task ${task} | processing task, is_child = 0`],
    [at + 1, `slot      release: id  0 | task ${task} | stop processing: n_tokens = 10, truncated = 0`],
  ];

  it('names the model of a request only when no other can be loaded', () => {
    expect(feed([[0, load('a')], ...run(1, 1)]).requests[0]!.blob).toBeNull(); // the start was not seen
    const { requests } = feed([[0, config], [1, load('a')], ...run(1, 2), [5, load('b')], ...run(2, 6)]);
    expect(requests.map((request) => request.blob)).toEqual([blob('a'), null]);
  });

  it('adds up what a model takes while it loads', () => {
    const { loads } = feed([
      [0, load('a')], [1, 'load_tensors: offloaded 42/42 layers to GPU'], [1, 'load_tensors:        CUDA0 model buffer size = 100.00 MiB'], [1, 'load_tensors:    CUDA_Host model buffer size =   4.00 MiB'],
      [1, 'llama_kv_cache:      CUDA0 KV buffer size =  20.00 MiB'], [1, 'llama_memory_recurrent:      CUDA0 RS buffer size =   2.00 MiB'], [1, 'sched_reserve:      CUDA0 compute buffer size =  7.00 MiB'],
      [8, 'time=x level=INFO source=llama_server.go:1557 msg="llama-server started in 8.30 seconds"'], [9, 'llama_kv_cache:      CUDA0 KV buffer size =  20.00 MiB'],
    ]);
    const mib = 1024 * 1024;
    expect(loads.get(blob('a'))).toEqual({
      at: 0, tookMs: 8300, layersOnGpu: 42, layers: 42, gpu: { weights: 100 * mib, context: 22 * mib, compute: 7 * mib }, cpu: { weights: 4 * mib, context: 0, compute: 0 },
    });
  });

  it('counts repeated warnings, and hides passwords in the log', () => {
    const { problems, logs } = feed([[1, config], [2, 'time=a level=WARN msg="again"'], [3, 'time=b level=ERROR msg="once"'], [4, 'time=c level=WARN msg="again"']]);
    expect(problems.map(({ at, firstAt, count }) => [at, firstAt, count])).toEqual([[3000, 3000, 1], [4000, 2000, 2]]);
    expect(logs[0]!.text).toContain('HTTPS_PROXY:<hidden> NO_PROXY: OLLAMA_KEEP_ALIVE:1h');
    expect(logs[0]!.text).not.toContain('pw');
  });
});
