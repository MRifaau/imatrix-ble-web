// ---------------------------------------------------------------------
// Custom clock face — minimalist 32x32 design: blinking-colon time on
// top, month+day in the middle, weekday on the bottom. Ported from the
// design preview that was reviewed and approved before this was wired
// into the app.
//
// This produces a PNG (via canvas), not raw pixel commands — it's
// pushed through the same Image-upload channel as the Image & GIF
// panel, since a full 32x32 frame needs the faster chunked-binary
// transfer to have any chance of updating once a second; the
// one-pixel-at-a-time Graffiti channel is far too slow for that.
//
// Deliberately 32x32 only. At 16x16 there isn't remotely enough height
// for three stacked rows of legible text — see CustomClock.MIN_SIZE.
// ---------------------------------------------------------------------

const GLYPH_5x7 = {
  '0': ['11111', '10001', '10001', '10001', '10001', '10001', '11111'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['11111', '00001', '00001', '11111', '10000', '10000', '11111'],
  '3': ['11111', '00001', '00001', '11111', '00001', '00001', '11111'],
  '4': ['10001', '10001', '10001', '11111', '00001', '00001', '00001'],
  '5': ['11111', '10000', '10000', '11111', '00001', '00001', '11111'],
  '6': ['11111', '10000', '10000', '11111', '10001', '10001', '11111'],
  '7': ['11111', '00001', '00001', '00010', '00100', '01000', '01000'],
  '8': ['11111', '10001', '10001', '11111', '10001', '10001', '11111'],
  '9': ['11111', '10001', '10001', '11111', '00001', '00001', '11111'],
  ':': ['0', '0', '1', '0', '0', '1', '0'],
  ' ': ['00', '00', '00', '00', '00', '00', '00'],
};

const GLYPH_3x5 = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '001', '001'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  ' ': ['00', '00', '00', '00', '00'],
  'A': ['010', '101', '111', '101', '101'],
  'B': ['110', '101', '110', '101', '110'],
  'C': ['011', '100', '100', '100', '011'],
  'D': ['110', '101', '101', '101', '110'],
  'E': ['111', '100', '111', '100', '111'],
  'F': ['111', '100', '111', '100', '100'],
  'G': ['011', '100', '101', '101', '011'],
  'H': ['101', '101', '111', '101', '101'],
  'I': ['111', '010', '010', '010', '111'],
  'J': ['001', '001', '001', '101', '010'],
  'L': ['100', '100', '100', '100', '111'],
  'M': ['101', '111', '111', '101', '101'],
  'N': ['101', '111', '111', '111', '101'],
  'O': ['010', '101', '101', '101', '010'],
  'P': ['110', '101', '110', '100', '100'],
  'R': ['110', '101', '110', '101', '101'],
  'S': ['011', '100', '010', '001', '110'],
  'T': ['111', '010', '010', '010', '010'],
  'U': ['101', '101', '101', '101', '011'],
  'V': ['101', '101', '101', '101', '010'],
  'W': ['101', '101', '111', '111', '101'],
  'Y': ['101', '101', '010', '010', '010'],
};

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS_FULL = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

const SIZE = 32;

function measure(text, glyphs, gap = 1) {
  let w = 0;
  for (const ch of text) w += glyphs[ch][0].length + gap;
  return w - gap;
}
function stamp(grid, text, glyphs, x, y, gap = 1) {
  let cx = x;
  for (const ch of text) {
    const g = glyphs[ch];
    for (let r = 0; r < g.length; r++) {
      for (let c = 0; c < g[r].length; c++) {
        if (g[r][c] !== '1') continue;
        const px = cx + c;
        const py = y + r;
        if (px >= 0 && px < SIZE && py >= 0 && py < SIZE) grid[py][px] = true;
      }
    }
    cx += g[0].length + gap;
  }
}
function stampCentered(grid, text, glyphs, y) {
  // Most words look best with a 1px gap between letters, but a couple of
  // the longer full weekday names (WEDNESDAY, at 9 letters, is the tight
  // case) don't fit the 32px width with that spacing — so this falls back
  // to 0px (letters touching) only when a word actually needs it, rather
  // than cramming every word to accommodate the single longest one.
  let gap = 1;
  let w = measure(text, glyphs, gap);
  if (w > SIZE) {
    gap = 0;
    w = measure(text, glyphs, gap);
  }
  stamp(grid, text, glyphs, Math.floor((SIZE - w) / 2), y, gap);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Pure layout function — returns a 32x32 boolean grid. No canvas, no BLE. */
function buildClockGrid({ hourFormat = '24', dateOrder = 'monthFirst', blinkColon = true, now = new Date() } = {}) {
  const grid = Array.from({ length: SIZE }, () => new Array(SIZE).fill(false));

  const hh = hourFormat === '12' ? pad2(now.getHours() % 12 || 12) : pad2(now.getHours());
  const mm = pad2(now.getMinutes());
  const colonLit = !blinkColon || now.getSeconds() % 2 === 0;
  const timeStr = `${hh}${colonLit ? ':' : ' '}${mm}`;

  const monthName = MONTHS[now.getMonth()];
  const day = pad2(now.getDate());
  const dateStr = dateOrder === 'dayFirst' ? `${day} ${monthName}` : `${monthName} ${day}`;
  const weekdayStr = WEEKDAYS_FULL[now.getDay()];

  stampCentered(grid, timeStr, GLYPH_5x7, 4);      // rows 4-10, 7px tall
  stampCentered(grid, dateStr, GLYPH_3x5, 13);     // rows 13-17, 5px tall
  stampCentered(grid, weekdayStr, GLYPH_3x5, 20);  // rows 20-24, 5px tall
  return grid;
}

/** Draws the grid to an offscreen canvas and returns PNG bytes (Uint8Array). */
async function gridToPng(grid, hexColor) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = hexColor;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (grid[y][x]) ctx.fillRect(x, y, 1, 1);
    }
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

export const CustomClock = {
  MIN_SIZE: SIZE,
  buildClockGrid,
  gridToPng,
  /** One-call helper: current settings -> PNG bytes ready for Image.createPayload(). */
  async renderPng(opts) {
    return gridToPng(buildClockGrid(opts), opts.color || '#2ef2c6');
  },
};
