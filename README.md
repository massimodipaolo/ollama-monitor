<img src="assets/logo.svg" width="96" height="96" alt="">

# ollama-monitor

Live, read-only terminal monitor for [Ollama](https://ollama.com): slots, token speed, requests, connections and hardware.
Built with React and [Ink](https://github.com/vadimdemedes/ink). The layout follows [Strata](https://github.com/Niko1221/Strata)'s terminal monitor.

![The Overview: speed, GPU, memory and connections with their last two minutes, the context of each slot and the recent requests](assets/screen-overview.svg)

<sub>Screenshots use sample data.</sub>

> Unofficial project, not affiliated with or endorsed by Ollama.

## Use

```bash
pnpm install && pnpm build

node dist/cli.js                          # the Ollama on this machine
node dist/cli.js serve                    # publish this machine's readings on port 11435, with a token
node dist/cli.js http://127.0.0.1:11435   # watch a published one
node dist/cli.js --json                   # one reading, for scripts
```

`node dist/cli.js --help` lists the options. Views: `1`-`6`. Keys: `/` filter, `Space` freeze, `t` theme, `?` help, `q` quit.

Three themes: `ollama` (default), `violet`, and `light` for terminals with a light background. `--theme light` starts with that one.

`↑` `↓` select a row, `n` goes to the next table, `Enter` opens the row and `Esc` goes back:

| View | What opens |
|---|---|
| Overview, Requests | one request: time spent on the prompt and on the answer, tokens, cache, speed; or one HTTP call |
| Slots | the running request: sampling settings, [thinking level](#thinking-level-of-a-request), elapsed time, how long it can still take |
| Models | architecture, layers, experts, default parameters, thinking levels, license; for a loaded one also its memory and layers on the GPU |
| Hardware | the GPU with the time it was slowed down, the server with its settings, a runner, all clients |
| Logs | the whole line. `e` shows warnings and errors only, each once with its count |

## Views

**Slots**: what each one is working on, how full its context is and how much it can still write.

![The Slots view: six slots of two models, three writing, one reading its prompt and two idle](assets/screen-slots.svg)

**Requests**: the finished generations with their speed and time, and the HTTP calls.

![The Requests view: totals of today by model, the finished generations and the HTTP calls](assets/screen-requests.svg)

**Models**: the loaded ones, and those on the disk with whether they fit in the memory that is free now.

![The Models view: two loaded models, and eleven available ones](assets/screen-models.svg)

**Hardware**: the graphics cards, what Ollama detected, its processes and who is connected.

![The Hardware view: charts of the last two minutes, two graphics cards, the Ollama processes and the connected clients](assets/screen-hardware.svg)

**Logs**: Ollama's operational log, without the noise.

![The Logs view: the latest log lines, with a warning highlighted](assets/screen-logs.svg)

## What each connection can see

Ollama's HTTP API has no traffic metrics. The useful data is on its own machine: the runner's `/slots` (random loopback port),
the systemd journal, and the kernel. So a collector has to run there; the screen can run anywhere.

| | On the machine | Remote, via `serve` | Remote, plain Ollama URL |
|---|---|---|---|
| Loaded models, size, unload time | yes | yes | yes |
| Available models (on disk), details of a model | yes | yes | yes |
| Totals of today, alerts, disk used by models | yes | yes | no |
| Slots, live tok/s, context fill | yes | yes | no |
| Finished requests, HTTP calls, log | yes | yes | no |
| Connected clients | yes | yes | no |
| GPU, CPU, memory, disk | yes | yes | no |
| GPU specs, what Ollama detected, its processes | yes | yes | no |

## Watching from another machine

`serve` listens on every interface (`--host`, `--port` change that) and always wants a token there. At its start it prints the token,
a command for the terminal monitor, and links that open the web dashboard already signed in:

```
Web page
  http://127.0.0.1:11435/#token=...
  http://192.168.1.10:11435/#token=...

Terminal
  OLLAMA_MONITOR_TOKEN=... ollama-monitor http://192.168.1.10:11435
```

The token is new at each start, unless you set your own: `OLLAMA_MONITOR_TOKEN=... node dist/cli.js serve`. Anyone with the link can read
everything the monitor shows. The token is after the `#`, which browsers do not send, so it stays out of access logs; the readings and the
token still travel in clear text over plain HTTP. On networks you do not trust, put TLS in front, or keep it on loopback and use a tunnel:

```bash
node dist/cli.js serve --host 127.0.0.1   # on the Ollama machine; no token needed
ssh -N -L 11435:127.0.0.1:11435 user@ollama-host
node dist/cli.js http://127.0.0.1:11435
```

The web dashboard shows the same as the terminal; a click, or `Enter`, on a row opens its details. Without the token in the link it asks for it. Either way it is kept in that browser tab only. The page itself loads without a token, but holds no readings.

The readings include model names, client addresses, operational log lines and chosen settings of the server. Lines that could hold prompt text
are dropped, and proxy addresses and passwords are hidden.

## Thinking level of a request

The details of a slot have a `thinking` line. Ollama writes the level into the prompt and reports it nowhere else, so by default the line can only
say `not visible (model default: high)`. To see the level of each request, let Ollama's runners show their prompts. On the Ollama machine:

```bash
sudo systemctl edit ollama      # add the two lines below, then save
sudo systemctl restart ollama   # stops the running requests and unloads the models
```

```ini
[Service]
Environment="LLAMA_SERVER_SLOTS_DEBUG=1"
```

To turn it off again, remove the `Environment` line and restart Ollama.

> **This exposes prompts and answers on that machine.** While it is on, every local user can read the text of all requests from the runner's
> loopback port, also the last one of an idle slot. Leave it off on a machine you share. The monitor takes the level out of the text and drops
> the rest: it does not show, publish or store it.

- It is a setting of the whole server: Ollama cannot turn it on for one request.
- The line shows the level that is applied, which can differ from the one the client sent: a model without a way to stop thinking may turn `false` into `low`.
- Models that only switch thinking show `on` or `off`. `not reported` means that the monitor does not know how this model writes it;
  the known ones are in `src/collect/thinking.ts`.
- Each reading then carries the text of all slots, which is some megabytes a second when long contexts are full.

## Run it as a service

On the Ollama machine, with systemd:

```bash
deploy/install.sh               # install, or update after a git pull; asks for sudo
deploy/install.sh --uninstall   # remove it, except the settings
```

It starts at boot and keeps its token over restarts and updates. The program goes to `/opt/ollama-monitor` with its own copy of Node, so changing
Node versions does not affect it. Token and options are in `/etc/ollama-monitor/env`:

```bash
sudo grep TOKEN /etc/ollama-monitor/env      # sign in at http://<address>:11435/#token=<token>
sudoedit /etc/ollama-monitor/env             # then: sudo systemctl restart ollama-monitor
journalctl -u ollama-monitor                 # addresses and errors
```

The service runs as a temporary user without rights of its own: it can read the journal and the models directory, and write nothing.
If a firewall is on, open the port for your network only, for example `sudo ufw allow from 192.168.1.0/24 to any port 11435 proto tcp`.

## Requirements and limits

- Collecting needs Linux, an Ollama that runs models with `llama-server` (checked with 0.40.26), and read access to its journal
  (group `adm` or `systemd-journal`). The remote screen only needs Node 22+.
- An Ollama inside a container is not supported by the collector: its runner port and log are not visible from the host.
- Ollama does not publish its queue. "Waiting or idle" is the number of connections beyond the busy slots, including unused keep-alive ones.
- "Stopped" means the task was cancelled before it ended on its own, usually because the client closed the connection.
- "Today" counts the requests in the journal since midnight. The model of a request is known if the monitor was running while it ran, or if
  no other model was loaded since Ollama started.
- "Fits now" compares the size of the weights with the free memory. The context needs some more on top.
- Alerts are: a GPU slowed down by heat or its power supply, a model partly on the CPU, swap in use, a nearly full disk, Ollama restarted by
  systemd. Reaching the power limit is not one: many cards run at it under load. It is shown under Hardware.
- Details of a model are asked from Ollama when you open it, which leaves a line in its log, and then kept.
- GPU readings and specs come from `nvidia-smi`. For other makes only the device Ollama detected is shown, from its log.
- `nvidia-smi`, `journalctl` and `systemctl` are looked for in the system's own folders only, not in the `PATH`; the list is in
  `src/collect/commands.ts`.
- CPU % of a process is of one core, as in `top`. Its RAM does not include what the GPU holds.
- `/slots` and the log format are internal to Ollama and can change between versions; the parsers are in `src/collect`.

## Develop

```bash
pnpm dev            # run from source
pnpm test
pnpm test:coverage  # with V8 coverage: summary here, details in coverage/index.html, LCOV in coverage/lcov.info
pnpm typecheck
pnpm screenshots    # redraw the images of this README, logo included
```

The tests never touch the Ollama of the machine they run on: `test/machine.ts` makes one up, with its own `/proc`, commands and HTTP servers.

The screenshots are drawn by `scripts/screenshots.tsx` from the made-up data in `scripts/sample-data.ts`, without contacting Ollama.
A pre-commit hook, turned on by `pnpm install`, redraws them when a commit changes `src/` or `scripts/`; `git commit --no-verify` skips it.

## License

[MIT](LICENSE). The screen layout follows Strata, whose license is in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
