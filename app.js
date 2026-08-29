// ---------------------------------------------------------------------
// iDotMatrix Web Control (iOS / Web Bluetooth build)
// Talks to the display directly from the browser — no backend. Requires
// a browser with Web Bluetooth (on iOS, that means the Bluefy app).
// ---------------------------------------------------------------------

import * as P from './protocol.js';
import { BleTransport } from './ble.js';
import { CustomClock } from './customclock.js';

const $ = (id) => document.getElementById(id);

// ---- color helpers -----------------------------------------------------
function hexToRgbArr(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ---- activity log -------------------------------------------------------
const logBody = $('logBody');
const logDrawer = $('logDrawer');
const logToggle = $('logToggle');

function addLog(action, ok, detail) {
  const line = document.createElement('div');
  line.className = 'log-line';
  const time = new Date().toLocaleTimeString();
  line.innerHTML =
    `<span class="log-time">${time}</span>` +
    `<span class="${ok ? 'log-ok' : 'log-err'}">${ok ? '\u2713' : '\u2717'}</span>` +
    `<span>${escapeHtml(action)}${detail ? ' \u2014 ' + escapeHtml(detail) : ''}</span>`;
  logBody.prepend(line);
  if (!ok) openLogDrawer();
}
function openLogDrawer() {
  logDrawer.classList.add('open');
  logToggle.setAttribute('aria-expanded', 'true');
}
logToggle.onclick = () => {
  const open = logDrawer.classList.toggle('open');
  logToggle.setAttribute('aria-expanded', String(open));
};
$('clearLog').onclick = () => { logBody.innerHTML = ''; };

// ---- BLE transport ---------------------------------------------------
const ble = new BleTransport();

/** Sends one command (Uint8Array) or several in order (array of Uint8Array). */
async function sendCmd(label, bytesOrArray, opts) {
  if (!ble.connected) { addLog(label, false, 'Not connected'); return false; }
  try {
    if (Array.isArray(bytesOrArray)) await ble.sendAll(bytesOrArray, opts);
    else await ble.send(bytesOrArray, opts);
    addLog(label, true);
    return true;
  } catch (e) {
    addLog(label, false, e.message || String(e));
    return false;
  }
}

if (!BleTransport.available) {
  $('noBleBanner').hidden = false;
}

// ---- bitmap font for text rendering ------------------------------------
const fontReady = (async () => {
  try {
    const font = new FontFace('IDMRain', 'url(./fonts/Rain-DRM3.otf)');
    await font.load();
    document.fonts.add(font);
  } catch {
    addLog('load font', false, 'Bitmap font failed to load \u2014 text will render with a fallback font');
  }
})();

// ---- LED matrix renderer --------------------------------------------------
class LedMatrix {
  constructor(mountEl, size) {
    this.mount = mountEl;
    this.build(size);
  }
  build(size) {
    this.size = size;
    this.mount.style.gridTemplateColumns = `repeat(${size}, 1fr)`;
    this.mount.style.gridTemplateRows = `repeat(${size}, 1fr)`;
    this.mount.innerHTML = '';
    this.cells = [];
    this.buffer = Array.from({ length: size }, () => new Array(size).fill(null));
    const frag = document.createDocumentFragment();
    for (let y = 0; y < size; y++) {
      const row = [];
      for (let x = 0; x < size; x++) {
        const cell = document.createElement('div');
        cell.className = 'led';
        cell.dataset.x = String(x);
        cell.dataset.y = String(y);
        frag.appendChild(cell);
        row.push(cell);
      }
      this.cells.push(row);
    }
    this.mount.appendChild(frag);
  }
  setPixel(x, y, hex) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const cell = this.cells[y][x];
    this.buffer[y][x] = hex;
    if (hex) {
      cell.classList.add('lit');
      cell.style.backgroundColor = hex;
      cell.style.color = hex;
    } else {
      cell.classList.remove('lit');
      cell.style.backgroundColor = '';
      cell.style.color = '';
    }
  }
  fill(hex) {
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) this.setPixel(x, y, hex);
  }
  clear() { this.fill(null); }
  paintedPixels() {
    const out = [];
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const hex = this.buffer[y][x];
        if (hex) {
          const [r, g, b] = hexToRgbArr(hex);
          out.push({ x, y, r, g, b });
        }
      }
    }
    return out;
  }
}

const matrix = new LedMatrix($('matrixMount'), 32);

document.querySelectorAll('.size-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const size = parseInt(btn.dataset.size, 10);
    matrix.build(size);
    $('matrixCaption').textContent = `grid \u2014 ${size} \u00d7 ${size}`;
    updateCustomClockAvailability();
  };
});

// ---- readout strip (live preview for text / clock / timers / scoreboard) --
const readoutStrip = $('readoutStrip');
const readoutText = $('readoutText');

function showReadout(text, color, opts = {}) {
  readoutStrip.hidden = false;
  readoutText.textContent = text;
  readoutStrip.style.color = color || 'var(--led-cyan)';
  readoutStrip.classList.toggle('marquee', !!opts.marquee);
}
function hideReadout() {
  readoutStrip.hidden = true;
  readoutStrip.classList.remove('marquee');
}

// ---- pixel art painting ---------------------------------------------------
let activePanelName = 'pixel';
let painting = false;
let lastPaintKey = '';

function paintAtEvent(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el || !el.classList.contains('led')) return;
  paintPixel(parseInt(el.dataset.x, 10), parseInt(el.dataset.y, 10));
}
function paintPixel(x, y) {
  const key = `${x},${y}`;
  if (key === lastPaintKey) return;
  lastPaintKey = key;
  const hex = $('brushColor').value;
  matrix.setPixel(x, y, hex);
  if ($('liveSend').checked && ble.connected) {
    const [r, g, b] = hexToRgbArr(hex);
    sendCmd('pixel', P.Graffiti.setPixel(r, g, b, x, y));
  }
}
$('matrixMount').addEventListener('pointerdown', (e) => {
  if (activePanelName !== 'pixel') return;
  painting = true;
  lastPaintKey = '';
  paintAtEvent(e);
});
window.addEventListener('pointermove', (e) => { if (painting) paintAtEvent(e); });
window.addEventListener('pointerup', () => { painting = false; });

$('clearCanvas').onclick = () => matrix.clear();
$('sendCanvas').onclick = async () => {
  const pixels = matrix.paintedPixels();
  if (!pixels.length) return;
  const btn = $('sendCanvas');
  btn.disabled = true;
  for (const px of pixels) {
    // eslint-disable-next-line no-await-in-loop
    await sendCmd('pixel', P.Graffiti.setPixel(px.r, px.g, px.b, px.x, px.y));
  }
  btn.disabled = false;
};

// ---- swatches ---------------------------------------------------
const PALETTE = ['#ffffff', '#2ef2c6', '#ff3d8a', '#ffb627', '#ff4d5e',
  '#3ddc84', '#4d7cff', '#ffe14d', '#a05eff', '#ff8a5c'];

function buildSwatches(container, targetInput) {
  PALETTE.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = hex;
    b.title = hex;
    b.onclick = () => { targetInput.value = hex; targetInput.dispatchEvent(new Event('input')); };
    container.appendChild(b);
  });
}
buildSwatches($('brushSwatches'), $('brushColor'));
buildSwatches($('fillSwatches'), $('fillColor'));

// ---- nav / panel switching -------------------------------------------------
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $('panel-' + btn.dataset.panel).classList.add('active');
    activePanelName = btn.dataset.panel;
    onPanelChange(activePanelName);
  };
});

function onPanelChange(name) {
  if (name === 'text') updateTextPreview();
  else if (name === 'clock') updateClockPreview();
  else if (name === 'timers') updateTimerPreview();
  else if (name === 'scoreboard') updateScorePreview();
  else hideReadout();
}

// ---- connection bar ---------------------------------------------------
const connectBtn = $('connectBtn');
const disconnectBtn = $('disconnectBtn');
const statusPill = $('statusPill');
const statusText = $('statusText');
const brandLed = $('brandLed');
const advancedConnect = $('advancedConnect');
const advancedConnectToggle = $('advancedConnectToggle');
const acceptAllToggle = $('acceptAllToggle');
const serviceOverride = $('serviceOverride');

// remember the manual override across visits (harmless to keep locally)
try {
  const saved = localStorage.getItem('idm_service_override');
  if (saved) serviceOverride.value = saved;
} catch { /* private browsing etc. */ }

advancedConnectToggle.onclick = () => {
  const open = advancedConnect.hidden;
  advancedConnect.hidden = !open;
  advancedConnectToggle.setAttribute('aria-expanded', String(open));
};

function setConnected(isConn, name) {
  brandLed.classList.toggle('connected', isConn);
  statusPill.classList.toggle('connected', isConn);
  statusText.textContent = isConn ? `Connected \u00b7 ${name}` : 'Disconnected';
  connectBtn.hidden = isConn;
  disconnectBtn.hidden = !isConn;
}
ble.onDisconnected = () => { setConnected(false, null); stopLiveClock(); stopCustomClock(); addLog('disconnected', true); };

connectBtn.onclick = async () => {
  connectBtn.disabled = true;
  const original = connectBtn.textContent;
  connectBtn.textContent = 'Connecting\u2026';
  const manualServiceUuid = serviceOverride.value.trim() || null;
  if (manualServiceUuid) {
    try { localStorage.setItem('idm_service_override', manualServiceUuid); } catch { /* ignore */ }
  }
  try {
    const info = await ble.connect({ acceptAll: acceptAllToggle.checked, manualServiceUuid });
    setConnected(true, info.name);
    addLog('connect', true, info.name);
  } catch (e) {
    addLog('connect', false, e.message || String(e));
  }
  connectBtn.disabled = false;
  connectBtn.textContent = original;
};

disconnectBtn.onclick = async () => {
  stopLiveClock();
  stopCustomClock();
  await ble.disconnect();
  setConnected(false, null);
  addLog('disconnect', true);
};

// ---- text panel ---------------------------------------------------
function updateTextPreview() {
  const text = ($('textValue').value || 'HELLO').toUpperCase();
  const mode = parseInt($('textMode').value, 10);
  const color = $('textColorMode').value === '0' ? '#ffffff' : $('textColor').value;
  showReadout(text, color, { marquee: [1, 2, 3, 4].includes(mode) });
}
['textValue', 'textMode', 'textColorMode', 'textColor'].forEach((id) => {
  $(id).addEventListener('input', updateTextPreview);
});

$('sendText').onclick = async () => {
  await fontReady;
  const packet = P.Text.buildCommand($('textValue').value, 'IDMRain', {
    fontSize: parseInt($('textSize').value, 10),
    textMode: parseInt($('textMode').value, 10),
    speed: parseInt($('textSpeed').value, 10),
    textColorMode: parseInt($('textColorMode').value, 10),
    textColor: hexToRgbArr($('textColor').value),
    textBgMode: parseInt($('textBgMode').value, 10),
    textBgColor: hexToRgbArr($('textBgColor').value),
  });
  await sendCmd('text', packet);
};

// ---- image / gif panel -------------------------------------------------
function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { resolve(img); URL.revokeObjectURL(url); };
    img.onerror = reject;
    img.src = url;
  });
}
async function previewImageFile(file, size) {
  const img = await loadImageFile(file);
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const ctx = off.getContext('2d');
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const alpha = data[i + 3];
      matrix.setPixel(x, y, alpha < 10 ? null : rgbToHex(data[i], data[i + 1], data[i + 2]));
    }
  }
  return off;
}
$('imageFile').addEventListener('change', () => {
  const f = $('imageFile').files[0];
  if (f) previewImageFile(f, matrix.size).catch(() => {});
});
$('gifFile').addEventListener('change', () => {
  const f = $('gifFile').files[0];
  if (f) previewImageFile(f, matrix.size).catch(() => {}); // first-frame preview only
});

$('imageOn').onclick = () => sendCmd('image mode on', P.Image.setMode(1));
$('imageOff').onclick = () => sendCmd('image mode off', P.Image.setMode(0));

$('sendImage').onclick = async () => {
  const f = $('imageFile').files[0];
  if (!f) { addLog('upload image', false, 'Choose a file first'); return; }
  const btn = $('sendImage');
  btn.disabled = true;
  try {
    let pngBytes;
    if ($('imageProcess').checked) {
      const canvas = await previewImageFile(f, matrix.size); // resizes to the grid size
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      pngBytes = new Uint8Array(await blob.arrayBuffer());
    } else {
      pngBytes = new Uint8Array(await f.arrayBuffer());
    }
    const ok = await sendCmd('image mode on', P.Image.setMode(1));
    if (ok) await sendCmd('upload image', P.Image.createPayload(pngBytes));
  } catch (e) {
    addLog('upload image', false, e.message || String(e));
  }
  btn.disabled = false;
};

$('sendGif').onclick = async () => {
  const f = $('gifFile').files[0];
  if (!f) { addLog('upload gif', false, 'Choose a file first'); return; }
  if ($('gifProcess').checked) {
    addLog('upload gif', false, 'Resizing GIFs isn\u2019t supported in this build \u2014 pre-scale it (e.g. ezgif.com) and turn off "process" first');
    return;
  }
  const btn = $('sendGif');
  btn.disabled = true;
  try {
    const gifBytes = new Uint8Array(await f.arrayBuffer());
    const packets = P.Gif.createPayloads(gifBytes);
    await sendCmd('upload gif', packets, { response: true });
  } catch (e) {
    addLog('upload gif', false, e.message || String(e));
  }
  btn.disabled = false;
};

// ---- fullscreen color ---------------------------------------------------
$('sendFill').onclick = () => {
  const hex = $('fillColor').value;
  const [r, g, b] = hexToRgbArr(hex);
  matrix.fill(hex);
  sendCmd('fullscreen color', P.FullscreenColor.setMode(r, g, b));
};

// ---- clock ---------------------------------------------------
function updateClockPreview() {
  const now = new Date();
  let h = now.getHours();
  if (!$('clock24h').checked) h = h % 12 || 12;
  const hh = String(h).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const dateStr = $('clockDate').checked ? now.toLocaleDateString() + '  ' : '';
  showReadout(`${dateStr}${hh}:${mm}:${ss}`, $('clockColor').value);
}
['clockColor', 'clock24h', 'clockDate'].forEach((id) => $(id).addEventListener('input', updateClockPreview));
setInterval(() => { if (activePanelName === 'clock') updateClockPreview(); }, 1000);

$('sendClock').onclick = () => {
  const [r, g, b] = hexToRgbArr($('clockColor').value);
  sendCmd('clock', P.Clock.setMode(
    parseInt($('clockStyle').value, 10),
    $('clockDate').checked,
    $('clock24h').checked,
    r, g, b,
  ));
};
$('clockIndicatorOn').onclick = () => sendCmd('time indicator on', P.Clock.setTimeIndicator(true));
$('clockIndicatorOff').onclick = () => sendCmd('time indicator off', P.Clock.setTimeIndicator(false));

// ---- live clock (testing feature — browser-driven, not the device's own clock mode) ----
let liveClockTimer = null;

function formatLiveClockTime(format) {
  const now = new Date();
  const hh24 = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  if (format === '12') {
    const h12 = now.getHours() % 12 || 12;
    const ampm = now.getHours() >= 12 ? 'PM' : 'AM';
    return `${h12}:${mm} ${ampm}`;
  }
  if (format === '24s') {
    const ss = String(now.getSeconds()).padStart(2, '0');
    return `${hh24}:${mm}:${ss}`;
  }
  return `${hh24}:${mm}`;
}

async function pushLiveClockFrame() {
  await fontReady;
  const [r, g, b] = hexToRgbArr($('liveClockColor').value);
  const packet = P.Text.buildCommand(formatLiveClockTime($('liveClockFormat').value), 'IDMRain', {
    fontSize: 16,
    textMode: 0, // static replace — this is a snapshot, not a marquee
    speed: 95,
    textColorMode: 1,
    textColor: [r, g, b],
    textBgMode: 0,
    textBgColor: [0, 0, 0],
  });
  await sendCmd('live clock update', packet);
}

function startLiveClock() {
  if (liveClockTimer) return;
  const intervalSec = parseInt($('liveClockInterval').value, 10);
  pushLiveClockFrame();
  liveClockTimer = setInterval(pushLiveClockFrame, intervalSec * 1000);
  $('liveClockStart').hidden = true;
  $('liveClockStop').hidden = false;
  $('liveClockStatus').textContent = `Running \u2014 updating every ${intervalSec}s`;
}

function stopLiveClock() {
  if (liveClockTimer) {
    clearInterval(liveClockTimer);
    liveClockTimer = null;
  }
  $('liveClockStart').hidden = false;
  $('liveClockStop').hidden = true;
  $('liveClockStatus').textContent = '';
}

$('liveClockStart').onclick = startLiveClock;
$('liveClockStop').onclick = stopLiveClock;

// ---- custom clock face (pixel-art, pushed via the Image channel) ----
let customClockTimer = null;
let customClockModeSet = false; // Image.setMode(1) only needs sending once per session

function updateCustomClockAvailability() {
  const ok = matrix.size === CustomClock.MIN_SIZE;
  $('customClockStart').disabled = !ok;
  $('customClockHint').textContent = ok
    ? 'Pushes a full pixel-art frame \u2014 time on top with a blinking colon, month + day in the middle, weekday on the bottom.'
    : `Needs the ${CustomClock.MIN_SIZE}\u00d7${CustomClock.MIN_SIZE} grid \u2014 there isn't enough height for three text rows at 16\u00d716. Switch the grid size above to enable this.`;
  if (!ok) stopCustomClock();
}

async function pushCustomClockFrame() {
  const opts = {
    hourFormat: $('customClockHourFormat').value,
    dateOrder: $('customClockDateOrder').value,
    blinkColon: $('customClockBlink').checked,
    color: $('customClockColor').value,
  };
  const pngBytes = await CustomClock.renderPng(opts);
  if (!customClockModeSet) {
    const ok = await sendCmd('image mode on', P.Image.setMode(1));
    if (!ok) return;
    customClockModeSet = true;
  }
  await sendCmd('custom clock frame', P.Image.createPayload(pngBytes));
}

function startCustomClock() {
  if (customClockTimer || matrix.size !== CustomClock.MIN_SIZE) return;
  const intervalSec = parseInt($('customClockInterval').value, 10);
  pushCustomClockFrame();
  customClockTimer = setInterval(pushCustomClockFrame, intervalSec * 1000);
  $('customClockStart').hidden = true;
  $('customClockStop').hidden = false;
  $('customClockStatus').textContent = `Running \u2014 updating every ${intervalSec}s`;
}

function stopCustomClock() {
  if (customClockTimer) {
    clearInterval(customClockTimer);
    customClockTimer = null;
  }
  customClockModeSet = false;
  $('customClockStart').hidden = false;
  $('customClockStop').hidden = true;
  $('customClockStatus').textContent = '';
}

$('customClockStart').onclick = startCustomClock;
$('customClockStop').onclick = stopCustomClock;
updateCustomClockAvailability();

// ---- timers ---------------------------------------------------
function updateTimerPreview() {
  const mm = String(parseInt($('cdMinutes').value || '0', 10)).padStart(2, '0');
  const ss = String(parseInt($('cdSeconds').value || '0', 10)).padStart(2, '0');
  showReadout(`${mm}:${ss}`, '#ffb627');
}
['cdMinutes', 'cdSeconds'].forEach((id) => $(id).addEventListener('input', updateTimerPreview));

document.querySelectorAll('[data-cd-mode]').forEach((btn) => {
  btn.onclick = () => {
    const mode = parseInt(btn.dataset.cdMode, 10);
    const minutes = parseInt($('cdMinutes').value || '0', 10);
    const seconds = parseInt($('cdSeconds').value || '0', 10);
    if (mode === 1 && minutes === 0 && seconds === 0) {
      addLog('countdown', false, "Countdown time can't be zero");
      return;
    }
    sendCmd('countdown', P.Countdown.setMode(mode, minutes, seconds));
  };
});
document.querySelectorAll('[data-cg-mode]').forEach((btn) => {
  btn.onclick = () => sendCmd('chronograph', P.Chronograph.setMode(parseInt(btn.dataset.cgMode, 10)));
});

// ---- scoreboard ---------------------------------------------------
function updateScorePreview() {
  const s1 = String(parseInt($('score1').value || '0', 10)).padStart(3, '0');
  const s2 = String(parseInt($('score2').value || '0', 10)).padStart(3, '0');
  showReadout(`${s1}   :   ${s2}`, '#2ef2c6');
}
['score1', 'score2'].forEach((id) => $(id).addEventListener('input', updateScorePreview));

$('sendScoreboard').onclick = () => sendCmd('scoreboard', P.Scoreboard.setMode(
  parseInt($('score1').value || '0', 10),
  parseInt($('score2').value || '0', 10),
));

// ---- device panel ---------------------------------------------------
$('screenOn').onclick = () => sendCmd('screen on', P.Common.screenOn());
$('screenOff').onclick = () => sendCmd('screen off', P.Common.screenOff());
$('freezeBtn').onclick = () => sendCmd('freeze/unfreeze', P.Common.freezeScreen());

$('brightness').addEventListener('input', () => { $('brightnessOut').textContent = $('brightness').value; });
$('setBrightness').onclick = () => sendCmd('brightness', P.Common.setBrightness(parseInt($('brightness').value, 10)));

$('applyFlip').onclick = () => sendCmd('flip', P.Common.flipScreen($('flipToggle').checked));
$('syncTime').onclick = () => {
  const now = new Date();
  sendCmd('sync time', P.Common.setTime(
    now.getFullYear(), now.getMonth() + 1, now.getDate(),
    now.getHours(), now.getMinutes(), now.getSeconds(),
  ));
};

// ---- advanced panel ---------------------------------------------------
$('sendReset').onclick = () => sendCmd('reset', P.Common.reset());

$('setPassword').onclick = () => {
  const val = $('passwordValue').value.trim();
  if (!/^\d{6}$/.test(val)) { addLog('set password', false, 'Must be exactly 6 digits'); return; }
  sendCmd('set password', P.Common.setPassword(parseInt(val, 10)));
};

$('ecoLight').addEventListener('input', () => { $('ecoLightOut').textContent = $('ecoLight').value; });
$('sendEco').onclick = () => {
  const [sh, sm] = $('ecoStart').value.split(':').map(Number);
  const [eh, em] = $('ecoEnd').value.split(':').map(Number);
  sendCmd('eco schedule', P.Eco.setMode(
    $('ecoFlag').checked ? 1 : 0, sh, sm, eh, em, parseInt($('ecoLight').value, 10),
  ));
};

$('sendEffect').onclick = () => {
  const [r, g, b] = hexToRgbArr($('effectColor').value);
  // the device's effect modes expect 2-7 palette colors; a single picker
  // only gives us one, so duplicate it into a valid minimal palette
  sendCmd('effect', P.Effect.setMode(parseInt($('effectStyle').value, 10), [[r, g, b], [r, g, b]]));
};

// ---- init ---------------------------------------------------
hideReadout();
