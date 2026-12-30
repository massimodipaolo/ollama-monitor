/** Runs in the browser. Plain JavaScript without backticks, so it can sit in a template. All text goes through textContent, never innerHTML. */
export const SCRIPT = String.raw`
'use strict';
const TOKEN_KEY = 'ollama-monitor-token';
const HISTORY = 120;
const GIB = 1024 ** 3;
const $ = (id) => document.getElementById(id);

const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ');
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(clean(child)));
  return node;
}

const fixed = (value, digits = 0) =>
  value == null ? '--' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const gib = (value, digits = 1) => fixed(value == null ? null : value / GIB, digits);
const mega = (value) => fixed(value == null ? null : value / 1e6, 1);
const kilo = (value) => (value == null ? '--' : value >= 1024 ? Math.round(value / 1024) + 'K' : String(Math.round(value)));
const ratio = (part, whole) => (part == null || !whole ? null : part / whole);
const percent = (value) => (value === null ? '--' : Math.round(value * 100) + '%');
const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour12: false });
function duration(ms) {
  if (ms == null) return '--';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  const whole = Math.round(ms / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  if (whole < 3600) return Math.floor(whole / 60) + 'm' + pad(whole % 60) + 's';
  return Math.floor(whole / 3600) + 'h' + pad(Math.floor((whole % 3600) / 60)) + 'm';
}

let token = sessionStorage.getItem(TOKEN_KEY) || '';
let snapshot = null;
let latest = null;
let latestError = null;
let paused = false;
let waitingForToken = false;
let busy = false;
let timer;
let receivedAt = Date.now();

const matches = (...fields) => {
  const filter = $('filter').value.trim().toLowerCase();
  return !filter || fields.join(' ').toLowerCase().includes(filter);
};

/** Replaces the children only when their data changed, so scrolling and text selection survive the polling. */
const drawn = new Map();
function update(id, data, build) {
  const key = JSON.stringify(data);
  if (drawn.get(id) === key) return;
  drawn.set(id, key);
  $(id).replaceChildren(...build());
}

function badge(id, text, kind) {
  $(id).textContent = text;
  $(id).className = 'badge ' + (kind || '');
}

function overallState(s) {
  if (!s.ollama.up) return ['Error', 'critical'];
  if (!s.slots) return s.models.length ? ['Unknown', ''] : ['Idle', ''];
  if (s.slots.some((slot) => slot.state === 'generating')) return ['Generating', 'generating'];
  return s.slots.some((slot) => slot.state === 'reading') ? ['Reading', 'reading'] : ['Idle', ''];
}

function metrics(s) {
  const host = s.host;
  const gpu = host && host.gpu;
  const history = s.history;
  const shared = !gpu || gpu.memTotal == null;
  const used = shared ? host && host.mem.used : gpu.memUsed;
  const total = shared ? host && host.mem.total : gpu.memTotal;
  const slots = s.slots || [];
  const active = slots.filter((slot) => slot.state !== 'idle').length;
  // A slot that just started has no speed yet and is not in the total either.
  const measured = slots.filter((slot) => slot.state === 'generating' && slot.tps !== null).length;
  const cpu = host && host.cpu;
  const disk = host && host.disk;
  return [
    { title: 'Speed', value: fixed(s.rates.gen, 1) + ' tok/s', series: history.gen, low: 0, show: (v) => fixed(v, 1) + ' tok/s',
      note: measured > 1 && s.rates.gen !== null ? measured + ' x ' + fixed(s.rates.gen / measured, 1) + ' avg' : 'all slots' },
    { title: 'GPU load', value: fixed(gpu && gpu.util) + ' %', series: history.gpu, low: 0, high: 100, show: (v) => fixed(v) + ' %', note: gpu ? gpu.name : 'no reading' },
    { title: shared ? 'Memory' : 'VRAM', value: gib(used) + ' / ' + gib(total, 0) + ' GB', series: history.mem, low: 0, high: total || undefined,
      show: (v) => gib(v) + ' GB', note: shared ? 'CPU and GPU' : 'graphics memory' },
    { title: 'GPU temp', value: fixed(gpu && gpu.temp) + ' °C', series: history.temp, low: 20, high: 100, show: (v) => fixed(v) + ' °C', note: '' },
    { title: 'Power', value: fixed(gpu && gpu.power) + ' W', series: history.power, low: 0, show: (v) => fixed(v) + ' W', note: gpu && gpu.clock != null ? fixed(gpu.clock) + ' MHz' : '' },
    { title: 'Connections', value: fixed(s.connections && s.connections.total), series: history.conns, low: 0, show: (v) => fixed(v),
      note: s.connections ? Math.max(0, s.connections.total - active) + ' waiting or idle' : 'no reading' },
    { title: 'CPU', value: fixed(cpu && cpu.load) + ' %', series: history.cpu, low: 0, high: 100, show: (v) => fixed(v) + ' %', note: cpu ? cpu.threads + ' threads' : 'no reading' },
    { title: 'Disk read', value: mega(disk && disk.read) + ' MB/s', series: history.disk, low: 0, show: (v) => mega(v) + ' MB/s', note: 'write ' + mega(disk && disk.write) + ' MB/s' },
  ];
}

const SVG = 'http://www.w3.org/2000/svg';
function createTile() {
  const title = el('div', 'muted');
  const value = el('div', 'value');
  const note = el('div', 'note');
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + (HISTORY - 1) + ' 48');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  svg.append(path);
  const cross = el('div', 'cross');
  const tip = el('div', 'tip');
  cross.hidden = tip.hidden = true;
  const plot = el('div', 'plot', svg, cross, tip);
  let metric = null;
  let hover = null;
  const drawTip = () => {
    cross.hidden = tip.hidden = hover === null || !metric;
    if (tip.hidden) return;
    const ago = Math.round((1 - hover) * (HISTORY - 1));
    const sample = metric.series[metric.series.length - 1 - ago];
    const left = (1 - ago / (HISTORY - 1)) * 100;
    cross.style.left = left + '%';
    tip.style.left = Math.max(25, Math.min(75, left)) + '%';
    tip.textContent = (sample == null ? 'no reading' : metric.show(sample)) + (ago ? ' · ~' + ago + ' s ago' : ' · now');
  };
  plot.addEventListener('pointermove', (event) => {
    const box = plot.getBoundingClientRect();
    hover = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    drawTip();
  });
  for (const name of ['pointerleave', 'pointercancel']) plot.addEventListener(name, () => { hover = null; drawTip(); });
  return {
    node: el('div', 'card', title, value, note, plot),
    draw(next) {
      metric = next;
      title.textContent = next.title;
      value.textContent = value.title = next.value;
      note.textContent = note.title = clean(next.note);
      const known = next.series.filter((v) => v !== null);
      const high = Math.max(next.high === undefined ? Math.max(...known, 0) : next.high, next.low + 1e-9);
      let line = '';
      let pen = false;
      next.series.forEach((v, i) => {
        if (v === null) { pen = false; return; }
        const x = HISTORY - next.series.length + i;
        const y = 47 - Math.max(0, Math.min(1, (v - next.low) / (high - next.low))) * 45;
        // The zero-length segment makes a sample with gaps on both sides visible as a dot.
        line += pen ? 'L' + x + ' ' + y.toFixed(1) : 'M' + x + ' ' + y.toFixed(1) + 'h0';
        pen = true;
      });
      path.setAttribute('d', line);
      drawTip();
    },
  };
}
const tiles = Array.from({ length: 8 }, createTile);
$('tiles').append(...tiles.map((tile) => tile.node));

function bar(value, kind) {
  const fill = el('i');
  fill.style.width = Math.max(0, Math.min(1, value || 0)) * 100 + '%';
  return el('div', 'bar ' + kind, fill);
}

function slotNode(slot) {
  const reading = slot.state === 'reading';
  const idle = slot.state === 'idle';
  const done = reading ? ratio(slot.promptDone, slot.promptTokens) : ratio(slot.output, slot.maxOutput);
  const node = el('div', 'slot',
    el('div', 'row', el('span', 'badge ' + slot.state, 'Slot ' + slot.id + ' · ' + slot.state + (idle ? '' : ' · ' + fixed(slot.tps, 1) + ' tok/s')), el('span', 'muted', slot.model || '--')),
    bar(ratio(slot.contextUsed, slot.contextMax), slot.state),
    el('div', 'row muted', el('span', '', 'context ' + kilo(slot.contextUsed) + ' / ' + kilo(slot.contextMax)), el('span', '', percent(ratio(slot.contextUsed, slot.contextMax)))));
  if (!idle) {
    node.append(el('div', 'row muted',
      el('span', '', 'prompt ' + fixed(slot.promptTokens) + ' (' + fixed(slot.reused) + ' reused) · output ' + fixed(slot.output) + (slot.maxOutput === null ? ', no limit' : ' of max ' + fixed(slot.maxOutput))),
      el('span', '', done === null ? '' : (reading ? 'prompt ' : 'output ') + percent(done))));
  }
  return node;
}

/** Columns are [title, isNumber]. A cell is text or a node. */
function table(id, columns, rows, empty) {
  update(id, [rows.map((row) => row.map((cell) => (cell instanceof Node ? cell.className + cell.textContent : cell))), empty], () => {
    if (!rows.length) return [el('div', 'muted', empty)];
    const kind = (i) => (columns[i][1] ? 'num' : '');
    const head = el('tr', '', ...columns.map((column, i) => el('th', kind(i), column[0])));
    const body = rows.map((row) => el('tr', '', ...row.map((cell, i) => el('td', kind(i), cell))));
    return [el('table', '', el('thead', '', head), el('tbody', '', ...body))];
  });
}

const limited = (value, limit, digits = 0) => fixed(value, digits) + (limit == null ? '' : ' / ' + fixed(limit, digits));

function drawAvailable(s) {
  const all = s.available || [];
  const running = new Set(s.models.map((model) => model.name));
  $('available-title').textContent = 'Available models' + (s.available ? ' (' + all.length + ')' : '');
  table('available', [['Model'], ['State'], ['Params', true], ['Quant'], ['Size GB', true], ['Max context', true], ['Modified'], ['Capabilities']],
    all.filter((model) => matches(model.name)).map((model) => [
      model.name, running.has(model.name) ? el('span', 'badge good', 'Loaded') : '', model.params || '--', model.quant || '--', gib(model.size), kilo(model.maxContext),
      model.modifiedAt ? model.modifiedAt.slice(0, 10) : '--',
      // Nearly every model has "completion"; what sets them apart is the rest.
      model.capabilities.filter((capability) => capability !== 'completion').join(', '),
    ]), !s.available ? 'Not reported' : all.length ? 'No model matches' : 'None on disk');
}

function detectedNode(device) {
  if (device.library.toLowerCase() === 'cpu') return el('div', 'badge warning', 'Ollama detected no GPU, models run on the CPU');
  const details = [device.description || device.name, device.total, device.type === 'iGPU' ? 'integrated' : device.type, device.compute && 'compute ' + device.compute,
    // For CUDA this is the API version the driver offers, not the driver's own number.
    device.driver && 'driver API ' + device.driver];
  return el('div', '', el('span', 'muted', 'Ollama detected '), el('strong', '', device.library), ' ' + details.filter(Boolean).join(', '));
}

function drawHardware(s) {
  const host = s.host || {};
  table('gpus', [['Card'], ['Load', true], ['Temp', true], ['Memory GB', true], ['Power W', true], ['Clock MHz', true], ['State'], ['Fan', true], ['Bus'], ['Driver']],
    (host.gpus || []).map((card) => [
      card.index + ' ' + card.name, fixed(card.util) + ' %', fixed(card.temp) + ' °C',
      card.memTotal === null ? 'shared' : gib(card.memUsed) + ' / ' + gib(card.memTotal), limited(card.power, card.powerLimit), limited(card.clock, card.clockMax),
      card.pstate || '--', card.fan === null ? '--' : fixed(card.fan) + ' %', card.bus || '--', card.driver || '--',
    ]), 'No card reported by nvidia-smi');
  const detected = host.detected || [];
  update('detected', detected, () => (detected.length ? detected.map(detectedNode) : [el('div', 'muted', 'Ollama detected: not found in its log')]));

  const processes = host.processes || [];
  table('processes', [['Process'], ['PID', true], ['CPU %', true], ['RAM GB', true], ['GPU GB', true], ['Threads', true], ['Up', true], ['Settings']],
    processes.filter((process) => matches(process.kind, process.model, process.pid)).map((process) => [
      process.kind === 'server' ? 'server' : 'runner ' + (process.model || '--'), String(process.pid), fixed(process.cpu), gib(process.memory), gib(process.gpuMemory),
      fixed(process.threads), duration(process.uptimeMs), process.settings || '',
    ]), processes.length ? 'No process matches' : 'No Ollama process found');
}

function drawHistory(all) {
  if (!$('history-box').open) return;
  const length = Math.max(...all.map((metric) => metric.series.length));
  const rows = Array.from({ length }, (_, ago) => ['~' + ago + ' s', ...all.map((metric) => {
    const value = metric.series[metric.series.length - 1 - ago];
    return value == null ? '--' : metric.show(value);
  })]);
  table('history', [['Ago'], ...all.map((metric) => [metric.title, true])], rows, 'No samples yet');
}

function draw() {
  const s = snapshot;
  if (!s) return;
  const full = s.mode === 'full';
  $('where').textContent = clean([s.host && s.host.name, 'Ollama ' + (s.ollama.version || '--'), s.models.map((model) => model.name).join(', ')].filter(Boolean).join(' · '));
  badge('state', ...overallState(s));
  update('notes', s.notes, () => s.notes.map((note) => el('div', 'badge warning', note)));
  const all = metrics(s);
  all.forEach((metric, i) => tiles[i].draw(metric));
  drawHistory(all);

  const slots = (s.slots || []).filter((slot) => matches(slot.model, slot.state, slot.task));
  const active = (s.slots || []).filter((slot) => slot.state !== 'idle').length;
  $('slots-title').textContent = 'Slots' + (s.slots ? ' (' + active + ' of ' + s.slots.length + ' busy)' : '');
  const noSlots = s.slots && s.slots.length ? 'No slot matches' : s.models.length ? 'Not reported' : 'No model loaded';
  update('slots', [slots, noSlots], () => (slots.length ? slots.map(slotNode) : [el('div', 'muted', noSlots)]));

  table('models', [['Model'], ['Params', true], ['Quant'], ['Size GB', true], ['On GPU', true], ['Context', true], ['Unloads', true]],
    s.models.filter((model) => matches(model.name)).map((model) => {
      // Against the server's clock: this machine's may differ.
      const left = model.expiresAt ? Date.parse(model.expiresAt) - s.at : NaN;
      const unloads = Number.isNaN(left) ? '--' : left > 365 * 86400000 ? 'never' : left <= 0 ? 'now' : duration(left);
      return [model.name, model.params || '--', model.quant || '--', gib(model.size), percent(ratio(model.vram, model.size)), kilo(model.context), unloads];
    }), s.models.length ? 'No model matches' : 'No model loaded');

  drawAvailable(s);
  drawHardware(s);

  const clients = s.connections ? s.connections.clients : [];
  table('clients', [['Client'], ['Connections', true]], clients.filter((client) => matches(client.address)).map((client) => [client.address, String(client.count)]),
    !s.connections ? 'Not reported' : clients.length ? 'No client matches' : 'None');

  const none = (list) => (!full ? 'Not visible over the Ollama API' : list.length ? 'Nothing matches' : 'None yet');
  table('requests', [['Time'], ['Status'], ['Prompt', true], ['Reused', true], ['Output', true], ['Tok/s', true], ['Read/s', true], ['Took', true], ['Model']],
    s.requests.filter((r) => matches(r.status, r.model, r.task)).map((r) => [
      clock(r.at), r.status === 'done' ? el('span', 'badge good', 'Done') : el('span', 'badge warning', 'Stopped'),
      fixed(r.prompt), fixed(r.reused), fixed(r.output), fixed(r.tps, 1), fixed(r.promptTps), duration(r.durationMs), r.model || '--',
    ]), none(s.requests));
  table('http', [['Time'], ['Code'], ['Took', true], ['Client'], ['Endpoint']],
    s.http.filter((call) => matches(call.status, call.client, call.method, call.path)).map((call) => [
      clock(call.at), el('span', 'badge ' + (call.status < 400 ? 'good' : call.status < 500 ? 'warning' : 'critical'), call.status), call.duration, call.client, call.method + ' ' + call.path,
    ]), none(s.http));

  const logs = s.logs.filter((line) => matches(line.text));
  const box = $('logs');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  update('logs', [logs, none(s.logs)], () => (logs.length
    ? logs.map((line) => el('div', /level=ERROR/.test(line.text) ? 'error' : /level=WARN/.test(line.text) ? 'warn' : '', el('span', 'muted', clock(line.at) + '  '), line.text))
    : [el('div', 'muted', none(s.logs))]));
  if (atEnd) box.scrollTop = box.scrollHeight;
}

function drawStatus() {
  $('login').hidden = !waitingForToken;
  $('board').hidden = waitingForToken || !snapshot;
  for (const id of ['state', 'pause']) $(id).hidden = $('board').hidden;
  $('forget').hidden = !token || waitingForToken;
  if (waitingForToken) {
    $('where').textContent = '';
    badge('live', 'Token needed', 'warning');
  } else if (paused) badge('live', 'Paused', 'warning');
  else if (latestError) badge('live', 'Disconnected', 'critical');
  else if (!snapshot) badge('live', 'Connecting', '');
  else if (Date.now() - receivedAt > 6000) badge('live', 'Stale', 'warning');
  else badge('live', 'Live', 'good');
  $('error').hidden = !latestError || waitingForToken;
  $('error').textContent = latestError ? latestError + (snapshot ? '. Showing the last reading, retrying.' : '. Retrying.') : '';
}

function askForToken(message) {
  waitingForToken = true;
  snapshot = latest = null;
  token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  $('login-error').textContent = message;
  drawStatus();
  $('token').focus();
}

async function poll() {
  clearTimeout(timer);
  if (busy || waitingForToken || document.hidden) return;
  busy = true;
  const used = token;
  try {
    const response = await fetch('/v1/snapshot', { headers: used ? { authorization: 'Bearer ' + used } : {}, signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (waitingForToken) return;
    if (response.status === 401) return askForToken(used ? 'That token was not accepted.' : '');
    if (response.status === 503) throw new Error('The monitor server is starting');
    if (!response.ok) throw new Error('The monitor server answered ' + response.status);
    const next = await response.json();
    if (waitingForToken) return;
    if (next.schema !== 1) throw new Error('The server was updated: reload this page');
    if (used) sessionStorage.setItem(TOKEN_KEY, used);
    if (!latest || next.at !== latest.at) receivedAt = Date.now();
    latest = next;
    latestError = null;
    if (!paused) snapshot = next;
  } catch (error) {
    latestError = error.name === 'TimeoutError' ? 'The monitor server did not answer in time' : error instanceof TypeError ? 'Cannot reach the monitor server' : error.message;
  } finally {
    busy = false;
    if (!waitingForToken) timer = setTimeout(poll, 1000);
  }
  drawStatus();
  if (!paused) draw();
}

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const typed = $('token').value.trim();
  if (!typed) return;
  // A header can only carry these; anything else would make fetch throw.
  if (!/^[\x21-\x7e]+$/.test(typed)) { $('login-error').textContent = 'A token has no spaces or special letters.'; return; }
  token = typed;
  $('token').value = '';
  $('login-error').textContent = '';
  waitingForToken = false;
  latestError = null;
  drawStatus();
  poll();
});
$('forget').addEventListener('click', () => askForToken(''));
$('pause').addEventListener('click', () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  if (!paused) snapshot = latest;
  drawStatus();
  draw();
});
$('filter').addEventListener('input', draw);
$('history-box').addEventListener('toggle', draw);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
setInterval(drawStatus, 1000);
drawStatus();
poll();
`;
