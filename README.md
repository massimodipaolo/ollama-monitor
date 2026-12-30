# ollama-monitor

Live, read-only terminal monitor for [Ollama](https://ollama.com): slots, token speed, requests, connections and hardware.
Built with React and [Ink](https://github.com/vadimdemedes/ink). The layout follows [Strata](https://github.com/Niko1221/Strata)'s terminal monitor.

## Use

```bash
pnpm install && pnpm build

node dist/cli.js                          # the Ollama on this machine
node dist/cli.js serve                    # publish this machine's readings on 127.0.0.1:11435
node dist/cli.js http://127.0.0.1:11435   # watch a published one
node dist/cli.js --json                   # one reading, for scripts
```

`node dist/cli.js --help` lists the options. Views: `1`-`6`. Keys: `/` filter, `Space` freeze, `t` theme, `?` help, `q` quit.

## What each connection can see

Ollama's HTTP API has no traffic metrics. The useful data is on its own machine: the runner's `/slots` (random loopback port),
the systemd journal, and the kernel. So a collector has to run there; the screen can run anywhere.

| | On the machine | Remote, via `serve` | Remote, plain Ollama URL |
|---|---|---|---|
| Loaded models, size, unload time | yes | yes | yes |
| Available models (on disk) | yes | yes | yes |
| Slots, live tok/s, context fill | yes | yes | no |
| Finished requests, HTTP calls, log | yes | yes | no |
| Connected clients | yes | yes | no |
| GPU, CPU, memory, disk | yes | yes | no |
| GPU specs, what Ollama detected, its processes | yes | yes | no |

## Watching from another machine

The simplest safe way is a tunnel; `serve` stays on loopback:

```bash
ssh -N -L 11435:127.0.0.1:11435 user@ollama-host
node dist/cli.js http://127.0.0.1:11435
```

To listen on the network, a token is required, on both sides. It travels in clear text over plain HTTP, so put TLS in front on networks you do not trust:

```bash
OLLAMA_MONITOR_TOKEN=... node dist/cli.js serve --host 0.0.0.0
OLLAMA_MONITOR_TOKEN=... node dist/cli.js http://ollama-host:11435
```

`serve` also has a web dashboard: open `http://ollama-host:11435/` in a browser. When a token is set the page asks for it, and keeps it
in that browser tab only. The page itself loads without a token, but holds no readings.

The readings include model names, client addresses and operational log lines. Lines that could hold prompt text are dropped.

## Requirements and limits

- Collecting needs Linux, an Ollama that runs models with `llama-server` (checked with 0.40.26), and read access to its journal
  (group `adm` or `systemd-journal`). The remote screen only needs Node 22+.
- An Ollama inside a container is not supported by the collector: its runner port and log are not visible from the host.
- Ollama does not publish its queue. "Waiting or idle" is the number of connections beyond the busy slots, including unused keep-alive ones.
- "Stopped" means the task was cancelled before it ended on its own, usually because the client closed the connection.
- The model of a request is known only if the monitor was running while it ran.
- GPU readings and specs come from `nvidia-smi`. For other makes only the device Ollama detected is shown, from its log.
- CPU % of a process is of one core, as in `top`. Its RAM does not include what the GPU holds.
- `/slots` and the log format are internal to Ollama and can change between versions; the parsers are in `src/collect`.

## Develop

```bash
pnpm dev          # run from source
pnpm test
pnpm typecheck
```
