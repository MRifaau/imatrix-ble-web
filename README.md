# iDotMatrix Web Control — iOS build

A browser-only control panel for 16×16 / 32×32 iDotMatrix-style Bluetooth
pixel displays. This version talks to the display directly from
JavaScript using the [Web Bluetooth API](https://developer.mozilla.org/docs/Web/API/Web_Bluetooth_API) —
**there's no backend, no server, nothing that needs to stay running.**
Open the page, connect, send something to the display, close it. That's it.

It's a from-scratch port of the same protocol used by
[derkalle4/python3-idotmatrix-client](https://github.com/derkalle4/python3-idotmatrix-client)
(via its underlying [`idotmatrix`](https://pypi.org/project/idotmatrix/) library) — ported to
JavaScript and checked byte-for-byte against the real Python library's output
before being shipped here.

## Why Bluefy and not Safari

Apple's WebKit team has deliberately not implemented Web Bluetooth, and
since every browser on iOS (including Chrome and Firefox for iOS) is
required to use WebKit under the hood, **no browser on iOS supports this
natively.** The fix is a small purpose-built browser that adds it:

**[Bluefy – Web BLE Browser](https://apps.apple.com/app/id1492822055)**
(free) — install it from the App Store and open this page there instead
of Safari. Everything else about using the page is normal.

## Setup

This is a static site — three JS files, an HTML file, a stylesheet, and
a font. Web Bluetooth requires a **secure context**, which in practice
means it needs to be served over **HTTPS** (plain `file://` access is
unreliable across browsers, especially inside Bluefy's wrapper, so it's
not recommended even though it sometimes works).

The easiest free option is **GitHub Pages**:

1. Create a new GitHub repo and push this folder's contents to it.
2. In the repo's Settings → Pages, set the source to your main branch.
3. GitHub gives you a `https://<username>.github.io/<repo>/` URL —
   that's what you open in Bluefy.

Any other static HTTPS host works too (Netlify, Vercel, Cloudflare
Pages, your own server, etc.) — there's nothing server-specific about
this app, it's just files.

## Using it

1. Open the site in Bluefy.
2. Tap **Connect to display**. iOS will show its native Bluetooth device
   picker — pick your `IDM-...` display from the list.
3. Once connected, the sidebar switches between panels — Pixel Art,
   Text, Image & GIF, Fullscreen Color, Clock, Countdown & Stopwatch,
   Scoreboard, Device, and Advanced. The panel at the top mirrors the
   display, and doubles as the paint canvas in Pixel Art mode.
4. The **Log** button (top right) shows every command sent and any
   errors, which is the first place to look if something doesn't work.

### What's different from a desktop/backend version

- **No animated GIF resizing.** Uploading a GIF sends it as-is — it
  needs to already match your display's exact pixel size. Pre-scale it
  with a tool like [ezgif.com/resize](https://ezgif.com/resize) first,
  and leave "process" off when you upload it.
- **No background scanning.** Web Bluetooth always shows the native
  iOS device picker rather than a custom in-page list — that's a
  browser security restriction, not something this app can skip.

## If it can't find your display's Bluetooth service

Web Bluetooth requires knowing the exact low-level Bluetooth "service"
ID up front — and unlike the two data channels it uses (which are
documented in the `idotmatrix` library), that particular ID was never
written down publicly, because the desktop Python version never needed
to know it (it just asks the OS for "every service the device has").

This app tries a short list of well-reasoned candidate IDs automatically
when you connect, and that will very likely work. If it doesn't:

1. Install **[LightBlue](https://apps.apple.com/app/id557428110)** (free) from the App Store.
2. Open it, tap your `IDM-...` device, and look through its list of
   services for one containing characteristics ending in `...fa02` and
   `...fa03`.
3. Copy that service's full UUID.
4. Back in this app, tap the **&hellip;** button next to the connect
   button, paste the UUID into "Service UUID override," and tap
   **Connect to display** again. It's remembered after that.

If you find a different working UUID than the ones this app tries by
default, it'd be worth noting down for next time — that piece of
information doesn't seem to be public anywhere yet.

## Troubleshooting

- **Nothing happens when I tap Connect** — make sure you're in Bluefy,
  not Safari (check the banner at the top of the page).
- **The device picker doesn't show my display** — power-cycle the
  display and make sure it's in range; then try the "show all nearby
  Bluetooth devices" option in the same **&hellip;** menu, since name
  filtering has occasionally been reported to misbehave in Bluefy
  specifically.
- **Connects, but commands fail** — see the section above about the
  service UUID.
- **Pixel art painting feels slow** — that's the underlying protocol,
  not this app: it sends one pixel per Bluetooth write. Turn off "live
  send" to sketch first and push the finished design with **Send whole
  canvas** in one go.

## Credit

The actual device protocol is the reverse-engineering work of
[derkalle4](https://github.com/derkalle4) and contributors, published as
the `idotmatrix` PyPI package. The bundled Rain-DRM3 font (used to
render text onto the display) is by Kosal Sen / Philatype, licensed
under the SIL Open Font License 1.1 — see `fonts/Rain-DRM3-License.txt`.
