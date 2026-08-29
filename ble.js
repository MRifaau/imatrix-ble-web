// ---------------------------------------------------------------------
// BLE transport over the Web Bluetooth API.
//
// This is the browser-side equivalent of connectionManager.py: it finds
// the display, connects, locates the write/read characteristics, and
// exposes a single send() used by every command in protocol.js.
//
// Requires a secure context (https:// or localhost) and, on iOS, a
// browser that implements Web Bluetooth itself — Safari doesn't, so
// this is built for Bluefy (see README).
// ---------------------------------------------------------------------

import { UUID_WRITE, UUID_READ, SERVICE_CANDIDATES, DEVICE_NAME_PREFIX } from './protocol.js';

/**
 * Accepts whatever shape a UUID might be pasted in as — a full 128-bit
 * UUID, a bare 16-bit alias like "fa00" or "0xfa00" (as some BLE scanner
 * apps display custom services), etc. — and expands it to the full form
 * Web Bluetooth requires, via the standard Bluetooth Base UUID.
 */
function canonicalizeUuid(input) {
  if (!input) return null;
  let s = input.trim().toLowerCase().replace(/^0x/, '');
  if (!s) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) return s;
  if (/^[0-9a-f]{4}$/.test(s)) return `0000${s}-0000-1000-8000-00805f9b34fb`;
  if (/^[0-9a-f]{8}$/.test(s)) return `${s}-0000-1000-8000-00805f9b34fb`;
  return s; // not a recognized shorthand — pass through so the browser's own error is visible
}

function describeError(err) {
  if (!err) return 'unknown error';
  const parts = [];
  if (err.name) parts.push(err.name);
  if (err.message) parts.push(err.message);
  if (!parts.length) parts.push(String(err));
  return parts.join(': ');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BleTransport {
  constructor() {
    this.device = null;
    this.server = null;
    this.writeChar = null;
    this.readChar = null;
    this.onDisconnected = null; // set by app.js
    this._writeLock = Promise.resolve(); // serializes every send() below
  }

  get connected() {
    return !!(this.server && this.server.connected);
  }

  static get available() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  /**
   * @param {object} opts
   * @param {boolean} opts.acceptAll - skip the "IDM-" name filter and show every nearby BLE device
   * @param {string|null} opts.manualServiceUuid - tried first, ahead of the built-in candidates
   */
  async connect({ acceptAll = false, manualServiceUuid = null } = {}) {
    if (!BleTransport.available) {
      throw new Error('Web Bluetooth isn\u2019t available in this browser. On iOS, use the Bluefy app.');
    }
    const normalizedOverride = manualServiceUuid ? canonicalizeUuid(manualServiceUuid) : null;
    const candidates = normalizedOverride
      ? [normalizedOverride, ...SERVICE_CANDIDATES.filter((u) => u !== normalizedOverride)]
      : SERVICE_CANDIDATES;

    // Note: an earlier version of this also added each candidate as its own
    // `{services: [uuid]}` filter here, reasoning that Bluefy's error wording
    // implied it checked services against `filters` rather than
    // `optionalServices`. That turned out to break device discovery
    // entirely (Bluefy showed an empty picker) — likely because this
    // device doesn't advertise those service UUIDs in its raw Bluetooth
    // advertisement, and Bluefy doesn't cleanly ignore an unmatchable
    // filter alternative the way the spec intends. Back to name-only
    // matching for discovery; optionalServices below still handles
    // post-connect access to the service itself.
    const requestOptions = acceptAll
      ? { acceptAllDevices: true, optionalServices: candidates }
      : { filters: [{ namePrefix: DEVICE_NAME_PREFIX }], optionalServices: candidates };

    this.device = await navigator.bluetooth.requestDevice(requestOptions);
    this.server = await this.device.gatt.connect();

    // Bluefy's Web Bluetooth bridge appears to need a moment after connect()
    // resolves before GATT service discovery is actually ready — calling
    // getPrimaryService() immediately can fail with an opaque low-level
    // error even for the correct UUID. A short settle delay plus a couple
    // of retries clears this up in practice.
    await delay(400);

    let service = null;
    const attempts = [];
    for (const uuid of candidates) {
      for (let attempt = 1; attempt <= 3 && !service; attempt++) {
        try {
          service = await this.server.getPrimaryService(uuid);
          attempts.push(`${uuid}: matched (try ${attempt})`);
        } catch (err) {
          if (attempt === 3) attempts.push(`${uuid}: ${describeError(err)}`);
          else await delay(300);
        }
      }
      if (service) break;
    }

    // Last resort: ask for every service the browser granted access to
    // (i.e. everything in optionalServices above) without naming one
    // specifically. Some devices/bridges resolve this path even when the
    // by-UUID lookup above doesn't.
    if (!service) {
      try {
        const all = await this.server.getPrimaryServices();
        if (all && all.length) {
          service = all[0];
          attempts.push(`getPrimaryServices(): found ${all.length} \u2014 using ${service.uuid}`);
        } else {
          attempts.push('getPrimaryServices(): none returned');
        }
      } catch (err) {
        attempts.push(`getPrimaryServices(): ${describeError(err)}`);
      }
    }

    if (!service) {
      // no listener attached yet at this point, so this cleanup disconnect
      // won't produce a confusing extra "disconnected" log entry
      if (this.device.gatt.connected) this.device.gatt.disconnect();
      this.device = null;
      this.server = null;
      throw new Error('No matching service. Tried \u2014 ' + attempts.join(' | '));
    }

    this.writeChar = await service.getCharacteristic(UUID_WRITE);
    try {
      this.readChar = await service.getCharacteristic(UUID_READ);
    } catch {
      this.readChar = null; // not strictly needed for sending commands
    }

    this.device.addEventListener('gattserverdisconnected', () => {
      this.server = null;
      this.writeChar = null;
      this.readChar = null;
      if (this.onDisconnected) this.onDisconnected();
    });

    return { name: this.device.name || '(unnamed device)', id: this.device.id };
  }

  async disconnect() {
    if (this.device && this.device.gatt && this.device.gatt.connected) {
      this.device.gatt.disconnect();
    }
    this.server = null;
    this.writeChar = null;
    this.readChar = null;
  }

  /**
   * Sends a byte array to the device, splitting it into small BLE-safe
   * chunks the same way the Python client's ConnectionManager.send()
   * does (it also chunks to whatever the negotiated MTU allows). Web
   * Bluetooth doesn't expose the negotiated MTU to JS, so this uses a
   * conservative fixed chunk size instead.
   *
   * @param {Uint8Array} bytes
   * @param {object} opts
   * @param {boolean} opts.response - write-with-response (gif chunks use this; everything else doesn't)
   * @param {number} opts.chunkSize
   */
  async send(bytes, { response = false, chunkSize = 100 } = {}) {
    if (!this.writeChar) throw new Error('Not connected to a display yet.');
    // Web Bluetooth rejects overlapping GATT operations, and a fast pixel-art
    // drag or a batched send can easily fire calls before the previous one
    // resolves — so every write is chained onto a single queue here,
    // regardless of which caller issued it.
    const run = async () => {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        if (response) {
          await this.writeChar.writeValueWithResponse(chunk);
        } else {
          await this.writeChar.writeValueWithoutResponse(chunk);
        }
      }
    };
    const result = this._writeLock.then(run, run);
    this._writeLock = result.catch(() => {}); // one failure shouldn't jam the queue
    return result;
  }

  /** Sends several packets in order, e.g. protocol Common.reset() or Gif.createPayloads(). */
  async sendAll(packets, opts = {}) {
    for (const p of packets) await this.send(p, opts);
  }
}
