// ---------------------------------------------------------------------
// idotmatrix protocol — ported from the `idotmatrix` PyPI package v0.0.9
// (https://pypi.org/project/idotmatrix/), the reverse-engineered BLE
// protocol behind derkalle4/python3-idotmatrix-client.
//
// Every exported builder returns a Uint8Array (or, for gif, an array of
// Uint8Arrays) ready to hand to the BLE transport in ble.js. No network,
// no DOM — this file is pure data transformation so it's easy to check
// against the Python source line by line.
// ---------------------------------------------------------------------

export const UUID_WRITE = '0000fa02-0000-1000-8000-00805f9b34fb';
export const UUID_READ = '0000fa03-0000-1000-8000-00805f9b34fb';
export const DEVICE_NAME_PREFIX = 'IDM-';

// The Python library talks to these characteristics through `bleak`,
// which discovers every service on the device automatically and doesn't
// care which one a characteristic lives under — so the exact *service*
// UUID was never written down anywhere. Web Bluetooth requires it up
// front, so this is a best-effort candidate list (see README) tried in
// order at connect time, with a manual-override field in the UI as a
// fallback if none of these match your unit.
export const SERVICE_CANDIDATES = [
  '0000fa00-0000-1000-8000-00805f9b34fb',
  '0000fa01-0000-1000-8000-00805f9b34fb',
  '0000fa02-0000-1000-8000-00805f9b34fb',
  '0000fa03-0000-1000-8000-00805f9b34fb',
];

const u8 = (arr) => new Uint8Array(arr);

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

function packInt16LE(n) {
  const b = new ArrayBuffer(2);
  new DataView(b).setInt16(0, n, true);
  return new Uint8Array(b);
}
function packUint16LE(n) {
  const b = new ArrayBuffer(2);
  new DataView(b).setUint16(0, n & 0xffff, true);
  return new Uint8Array(b);
}
function packInt32LE(n) {
  const b = new ArrayBuffer(4);
  new DataView(b).setInt32(0, n, true);
  return new Uint8Array(b);
}
function packUint32LE(n) {
  const b = new ArrayBuffer(4);
  new DataView(b).setUint32(0, n >>> 0, true);
  return new Uint8Array(b);
}

// Standard CRC32 (matches Python's zlib.crc32)
let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------
// Common — screen power, brightness, flip, time sync, password, reset
// ---------------------------------------------------------------------

export const Common = {
  freezeScreen: () => u8([4, 0, 3, 0]),
  screenOff: () => u8([5, 0, 7, 1, 0]),
  screenOn: () => u8([5, 0, 7, 1, 1]),
  flipScreen: (flip = true) => u8([5, 0, 6, 128, flip ? 1 : 0]),
  setBrightness: (percent) => u8([5, 0, 4, 128, percent]),
  setSpeed: (speed) => u8([5, 0, 3, 1, speed]),
  setJoint: (mode) => u8([5, 0, 12, 128, mode]),

  setTime(year, month, day, hour, minute, second) {
    // Python: datetime.weekday() is Mon=0..Sun=6, then +1 -> Mon=1..Sun=7.
    // JS Date.getDay() is Sun=0..Sat=6, which is already Mon=1..Sat=6;
    // only Sunday needs remapping from 0 to 7.
    const jsDay = new Date(year, month - 1, day).getDay();
    const weekday = jsDay === 0 ? 7 : jsDay;
    return u8([11, 0, 1, 128, year % 100, month, day, weekday, hour, minute, second]);
  },

  setPassword(password) {
    const pwdHigh = Math.floor(password / 10000) % 256;
    const pwdMid = Math.floor(password / 100) % 100 % 256;
    const pwdLow = password % 100 % 256;
    return u8([8, 0, 4, 2, 1, pwdHigh, pwdMid, pwdLow]);
  },

  // returns an array of packets — send both, in order
  reset: () => [u8([0x04, 0x00, 0x03, 0x80]), u8([0x05, 0x00, 0x04, 0x80, 0x50])],
};

// ---------------------------------------------------------------------
// Simple fixed-format commands
// ---------------------------------------------------------------------

export const FullscreenColor = {
  setMode: (r, g, b) => u8([7, 0, 2, 2, r % 256, g % 256, b % 256]),
};

export const Graffiti = {
  setPixel: (r, g, b, x, y) => u8([10, 0, 5, 1, 0, r % 256, g % 256, b % 256, x % 256, y % 256]),
};

export const Scoreboard = {
  setMode(count1, count2) {
    const c1 = Math.max(0, Math.min(999, count1));
    const c2 = Math.max(0, Math.min(999, count2));
    return u8([8, 0, 10, 128, c1 & 0xff, (c1 >> 8) & 0xff, c2 & 0xff, (c2 >> 8) & 0xff]);
  },
};

export const Countdown = {
  setMode: (mode, minutes, seconds) => u8([7, 0, 8, 128, mode % 256, minutes % 256, seconds % 256]),
};

export const Chronograph = {
  setMode: (mode) => u8([5, 0, 9, 128, mode]),
};

export const Clock = {
  setTimeIndicator: (enabled = true) => u8([5, 0, 7, 128, enabled ? 1 : 0]),
  setMode(style, visibleDate = true, hour24 = true, r = 255, g = 255, b = 255) {
    const flags = (style | (visibleDate ? 128 : 0)) | (hour24 ? 64 : 0);
    return u8([8, 0, 6, 1, flags, r % 256, g % 256, b % 256]);
  },
};

export const Eco = {
  setMode: (flag, startHour, startMinute, endHour, endMinute, light) =>
    u8([10, 0, 2, 128, flag % 256, startHour % 256, startMinute % 256, endHour % 256, endMinute % 256, light % 256]),
};

export const Effect = {
  setMode(style, rgbValues) {
    const processed = rgbValues.map(([r, g, b]) => [r % 256, g % 256, b % 256]);
    const header = [6 + processed.length, 0, 3, 2, style % 256, 90, processed.length % 256];
    return u8([...header, ...processed.flat()]);
  },
};

// ---------------------------------------------------------------------
// Image (PNG) — chunked payload, resize done via <canvas> before this
// ---------------------------------------------------------------------

export const Image = {
  setMode: (mode = 1) => u8([5, 0, 4, 1, mode % 256]),

  createPayload(pngBytes) {
    const chunkSize = 4096;
    const chunks = [];
    for (let i = 0; i < pngBytes.length; i += chunkSize) chunks.push(pngBytes.subarray(i, i + chunkSize));
    const idk = pngBytes.length + chunks.length;
    const idkBytes = packInt16LE(idk);
    const pngLenBytes = packInt32LE(pngBytes.length);
    const parts = [];
    chunks.forEach((chunk, i) => {
      parts.push(idkBytes, u8([0, 0, i > 0 ? 2 : 0]), pngLenBytes, chunk);
    });
    return concat(parts);
  },
};

// ---------------------------------------------------------------------
// Gif — chunked payload with per-chunk header + whole-file CRC32.
// Each returned packet must be sent with response=true (see ble.js).
// ---------------------------------------------------------------------

export const Gif = {
  createPayloads(gifBytes, chunkSize = 4096) {
    const gifLenBytes = packUint32LE(gifBytes.length);
    const crcBytes = packUint32LE(crc32(gifBytes));
    const packets = [];
    for (let i = 0; i < gifBytes.length; i += chunkSize) {
      const chunk = gifBytes.subarray(i, i + chunkSize);
      const header = new Uint8Array(16);
      header[2] = 1;
      header[4] = i > 0 ? 2 : 0;
      header.set(gifLenBytes, 5);
      header.set(crcBytes, 9);
      header[13] = 5;
      header[15] = 13;
      const chunkLen = chunk.length + header.length;
      header.set(packUint16LE(chunkLen), 0);
      packets.push(concat([header, chunk]));
    }
    return packets;
  },
};

// ---------------------------------------------------------------------
// Text — renders each character to a 16x32 monochrome bitmap via
// <canvas> (using the bundled Rain-DRM3 font, same one the Python tool
// uses) and packs it exactly like PIL's mode "1" image does in the
// original library.
// ---------------------------------------------------------------------

const GLYPH_W = 16;
const GLYPH_H = 32;
const TEXT_SEPARATOR = [5, 255, 255, 255];

let glyphCanvas = null;
function getGlyphCanvas() {
  if (!glyphCanvas) {
    glyphCanvas = document.createElement('canvas');
    glyphCanvas.width = GLYPH_W;
    glyphCanvas.height = GLYPH_H;
  }
  return glyphCanvas;
}

function charToBitmap(char, fontFamily, fontSizePx) {
  const canvas = getGlyphCanvas();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, GLYPH_W, GLYPH_H);
  ctx.font = `${fontSizePx}px "${fontFamily}"`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  const m = ctx.measureText(char);
  const textWidth = Math.max(1, Math.ceil(m.width));
  const ascent = m.actualBoundingBoxAscent || fontSizePx * 0.8;
  const descent = m.actualBoundingBoxDescent || fontSizePx * 0.2;
  const textHeight = Math.max(1, Math.ceil(ascent + descent));
  const x = Math.floor((GLYPH_W - textWidth) / 2);
  const y = Math.floor((GLYPH_H - textHeight) / 2) + ascent;
  ctx.fillText(char, x, y);

  const data = ctx.getImageData(0, 0, GLYPH_W, GLYPH_H).data;
  const bitmap = [];
  for (let yy = 0; yy < GLYPH_H; yy++) {
    let byte = 0;
    for (let xx = 0; xx < GLYPH_W; xx++) {
      const idx = (yy * GLYPH_W + xx) * 4;
      const on = data[idx] > 128 ? 1 : 0; // red channel; we only draw white-on-black
      byte |= (on & 1) << (xx % 8);
      if (xx % 8 === 7 || xx === GLYPH_W - 1) {
        bitmap.push(byte);
        byte = 0;
      }
    }
  }
  return bitmap;
}

function stringToBitmaps(text, fontFamily, fontSizePx) {
  const out = [];
  for (const char of text) {
    out.push(...TEXT_SEPARATOR, ...charToBitmap(char, fontFamily, fontSizePx));
  }
  return u8(out);
}

function buildStringPacket(textBitmaps, opts) {
  const {
    textMode = 1, speed = 95, textColorMode = 1, textColor = [255, 0, 0],
    textBgMode = 0, textBgColor = [0, 255, 0],
  } = opts;

  let numChars = 0;
  for (let i = 0; i + 3 < textBitmaps.length; i++) {
    if (textBitmaps[i] === 5 && textBitmaps[i + 1] === 255 && textBitmaps[i + 2] === 255 && textBitmaps[i + 3] === 255) {
      numChars++;
    }
  }

  const metadata = new Uint8Array([
    0, 0, // num_chars, overwritten below
    0, 1,
    textMode, speed, textColorMode,
    ...textColor,
    textBgMode,
    ...textBgColor,
  ]);
  metadata.set(packUint16LE(numChars), 0);

  const packet = concat([metadata, textBitmaps]);

  const header = new Uint8Array(16);
  header[2] = 3;
  header[15] = 12;
  const totalLen = packet.length + header.length;
  header.set(packUint16LE(totalLen), 0);
  header.set(packUint32LE(packet.length), 5);
  header.set(packUint32LE(crc32(packet)), 9);

  return concat([header, packet]);
}

export const Text = {
  /**
   * fontFamily must already be loaded (see ensureFontLoaded in app.js)
   * before this is called, or the browser will silently fall back to a
   * system font.
   */
  buildCommand(text, fontFamily, opts = {}) {
    const bitmaps = stringToBitmaps(text, fontFamily, opts.fontSize || 16);
    return buildStringPacket(bitmaps, opts);
  },
};

export const _internal = { crc32, packUint16LE, packUint32LE, packInt16LE, packInt32LE, concat };
