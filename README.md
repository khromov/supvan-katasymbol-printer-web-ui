# Supvan & Katasymbol web print studio

**[Click here to open the app](https://khromov.github.io/supvan-katasymbol-printer-web-ui/)**

| Full studio                                                                                                                                                | Quick label (phone)                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src=".github/screenshot.png" width="560" alt="Katasymbol Web: a 50 × 80 mm label with text and a globe icon in the editor, showing the printed dots"> | <img src=".github/katasymbol-combined.gif" width="376" alt="Quick label on a phone: a hand icon above &quot;Hello world!&quot; on a 50 × 80 mm label, printed on a Katasymbol T50M Pro"> |

Design and print labels on Katasymbol / Supvan label printers straight from the browser, over USB or Bluetooth.
A web replacement for the KatasymbolEditor desktop app: add text, icons (all ~1,850 Lucide icons,
searchable), QR codes, barcodes, shapes, images and tables, tilt text or run it along an arc or around an
ellipse, edit the label in portrait or landscape, see exactly which dots will print, and print. Designs can be saved as named templates in the browser
(**Templates** in the header), filtered by name or size, and exported to / imported from `.json` files.

```sh
npm install
npm run dev        # https://localhost:5173 (self-signed, also on the LAN), open in Chrome or Edge
```

Click **Connect printer** and pick the SUPVAN "USB Device". After the first time the app reconnects
automatically. The printer's loaded label is detected (T50/T80 and G series) and the design follows it.

### Tilted and curved text

Select a text element to set how it runs, under **Shape**:

- **Straight**, tilted by any angle with **Tilt**. The box stays upright and the text turns inside it,
  so give steep text a taller box.
- **Arc**: **Bend** curves the text up or down, to half a circle at most. It can be tilted too.
- **Ellipse**: text around an ellipse that fills the box, along its top or its bottom, both readable
  the right way up. **Position** moves it round; the alignment buttons choose whether it starts, is
  centred or ends there. With "Fit text to box", **Reaches around** sets how far it may go.
  **Ellipse text** in the Add panel makes one that follows the edge of a round label.

Text on an arc or ellipse only breaks where you press Enter; each line gets its own curve.

## Connecting your printer

| Device        | Browser                                                                  | How to connect                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mac / Windows | Chrome or Edge                                                           | **USB cable:** plug the printer in and click **Connect USB**.<br>**Wireless:** turn on Bluetooth, click **Bluetooth** and pick the printer (`T0…`). No pairing needed. |
| Android       | Chrome                                                                   | Turn on Bluetooth, tap **Bluetooth** and pick the printer (`T0…`).                                                                                                     |
| iPhone / iPad | [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055) | Safari can't connect to printers. Open the site in Bluefy, tap **Bluetooth** and pick the printer (`T0…`).                                                             |

The printer takes one connection at a time, so close the Katasymbol or SUPRINT app on your other
devices first. The E10/T10 series are Bluetooth-only (see below). USB only works on computers: Android Chrome has no WebHID, and iOS browsers have no USB
access at all.

### Install as an app

The site is an installable web app: in Chrome or Edge choose **Install app** (or **Add to Home
screen** on Android). Long-press the icon for **Quick label** and **Full studio** shortcuts. On iPhone
you can add it to the home screen too, but home-screen apps there can't use Bluetooth, so print from
Bluefy.

## Bluetooth (T50/T80 series)

The T50M Pro and its siblings also print wirelessly. Their Bluetooth chip is dual-mode, and the app
can use either side:

- **Bluetooth LE via Web Bluetooth** (default where available: desktop Chrome/Edge, Android Chrome,
  and **Bluefy on iPhone/iPad**, since Safari has no Web Bluetooth). No pairing needed: click
  **Bluetooth** and pick the printer (`T0…`). GATT service `0000e0ff-3c17-d293-8e48-14fe2e4da212`,
  write `ffe9`, notify `ffe1`. Verified printing from desktop Chrome on macOS and from Bluefy on iOS.
- **Classic Bluetooth (SPP) via Web Serial**, used when Web Bluetooth isn't available, or forced with
  `?bt=serial`. Pair the printer in the OS first. Verified from Android Chrome. On macOS it only works
  in the first session after pairing (later opens fail until the printer is re-paired).

Both carry the same `7E 5A` frames (ported from the Katasymbol Android app; see
`src/lib/printer/families/t5080-bt.ts` and `ble.ts`). Over LE the printer doesn't acknowledge data
frames. Add `?debug` to the URL to see a copyable protocol log.

**On Linux**, use classic Bluetooth. Chrome can't ask BlueZ for an LE connection there, so BlueZ may
connect to the printer over classic Bluetooth and Web Bluetooth fails with "Unknown error when
connecting to the device". Pair the printer (`bluetoothctl`: `pair`, then `trust`), restart Chrome and
open the app with `?bt=serial` (`&bt=serial` if the address already has a `?`). Reported working with a
T50M Pro on Ubuntu with BlueZ 5.72 ([#14](https://github.com/khromov/supvan-katasymbol-printer-web-ui/issues/14)). Chrome on Linux has Web
Bluetooth off by default (`chrome://flags/#enable-web-bluetooth`); while it is off, the app uses
classic Bluetooth without `?bt=serial`.

## Bluetooth (E10 / T10 series)

The E10 and the T10, T10A, T11, T12, T10 Plus, T10 Pro, T1, A10 Plus and A10 Pro are small Bluetooth
label makers with a 96-dot head (12 mm) at 203 dpi. They are recognized by their Bluetooth name
(`T0010…`, `T0126…` and 93 other prefixes, `src/lib/printer/devices.ts`), or over classic
Bluetooth by the model name they report (an E10 answers `E10pro`), and driven by
`src/lib/printer/families/t15.ts`,
a port of `T15Print` from the SUPRINT Android app (`com.supvan.IPrinterEn` 1.5.0). They use the same
`7E 5A` frames as the T50/T80 over Bluetooth, with their own job: a head-rate (density) command,
one LZMA stream per 332-column buffer, and a paper pull-back so printing starts near the cutter.

- The app prints the middle 88 dots of the head. Designs print 1:1, so on 12 mm tape the top and
  bottom 0.5 mm (2 mm on 15 mm tape) can't be printed; the editor shades them. (SUPRINT instead
  scales the whole design into the 88 dots.)
- SUPRINT talks to them over **classic Bluetooth (SPP)**, which works here from Android Chrome via
  Web Serial; that link is driven exactly like SUPRINT. Supvan's iOS app (`com.supvan.IPrinter`
  3.9.16) only has **Bluetooth LE**, and the BLE link follows it: any of five GATT services, writes
  without response where the printer allows them, a reply expected after every data frame, only
  status requests retried, and the iOS app's firmware workaround for frame markers inside a write.
- The E11 and E12 have their own drivers (see below). The E16/T16/A16 share this one with
  a different job sequence (see below).
- The loaded tape is read from the printer (its RFID serial is the catalog ID), so auto-detection
  follows the tape.
- There is no USB data connection (the port only charges).

**Tested on an E10** (Bluetooth name `T0179G…`): over Bluetooth LE from Chrome on macOS, where it
offers the T50/T80 service (`e0ff`, write `ffe9` with and without response, notify `ffe1`) and
answers every data frame, and over classic Bluetooth from Android Chrome (`?bt=serial`). On macOS,
classic Bluetooth has the same trouble as with the T50/T80 (Chrome can't open the port, and only the
first session after pairing works), so use Bluetooth LE there. Darkness 1 and 7 print almost alike on
15 mm white tape, although the printer accepts both head rates (80 and 140).

Before that, `npm run test:t15` prints a set of jobs to an emulated
printer (`scripts/t15-emulator.ts`), decodes what it received and checks every dot. The same jobs
also ran through SUPRINT's own print code (`scripts/suprint-oracle`, which runs the app's classes
converted with dex2jar against a twin emulator): given the app's LZMA streams, the driver writes
exactly the app's bytes, and with its own encoder the printer decodes exactly the app's buffers. (The
app uses the LZMA SDK 4.x encoder, which sometimes picks different matches than LZMA-JS; both are
valid streams, and the T50/T80 already print from LZMA-JS over Bluetooth.) The BLE link and fault
handling (missing replies, printer errors) have their own emulator scenarios, checked against what the
iOS app does, read from its disassembly. To redo the comparison with SUPRINT:

```sh
scripts/suprint-oracle/run.sh SUPRINT_1.5.0.xapk   # needs a JDK, dex2jar and python3
```

## Bluetooth (E16 / T16 / A16)

The E16 (`T0053…`–`T0055…`, `T0105…`–`T0107…`, `T0122…`, `T0123…`) uses the same tapes,
head and print buffers as the E10, so it is part of the `t15` family; `T15BtDriver` takes `process: 16` for
it. The job sequence follows [CcHhDdOo/katasymbol-e16](https://github.com/CcHhDdOo/katasymbol-e16), a Python
driver tested on real E16s over classic Bluetooth: density and device check before START, no wait for
"printing", 48 columns of paper back on any tape, and one job per label. `npm run test:t15` covers it in
emulation.

**Tested on an E16** (Bluetooth name `T0123A…`) from Chrome on macOS, over Bluetooth LE (the default; service
`e0ff`, write `ffe9` without response, notify `ffe1`, every data frame answered) and over classic Bluetooth
(`?bt=serial`). If the printer is missing from the Bluetooth LE chooser, remove it from the system's Bluetooth
settings and disconnect other devices, then try again.

## Bluetooth LE (E11)

The E11 (Bluetooth name `T0138…`, `T0139…`, `T0181…`–`T0184…`, `T0216…`–`T0219…`, `T0224…`–`T0227…`)
is driven by `src/lib/printer/families/e11.ts`, a port of `G15Print`, which the Katasymbol
(`com.supvan.katasymbol` 1.4.29) and SUPRINT (`com.supvan.IPrinterEn` 1.5.0) Android apps use for
the E11 ("printing process" 4, always over Bluetooth LE). The two apps' E11 code is the same. It
connects over Bluetooth LE only, through any of the services `ble.ts` knows (probably FEE7/FEC1,
like the E12). Same `7E 5A` frames as the T50/T80, with a job much like the E10's:

- one check → start for the whole job; each label opens and closes its own page, and only the job's
  last buffer ends the job;
- 4000-byte buffers of up to 332 columns, one LZMA stream each, committed with `BUF_FULL(0)`; the
  printer answers every data frame;
- the design prints 1:1 in the middle 88 dots of the 96-dot head, not turned or mirrored (as on the
  E10), so on 12 mm tape the top and bottom 0.5 mm can't be printed; the editor shades them;
- the first and last 2 mm of a label, at any length, aren't sent: the buffer header's margins have
  the printer feed them blank, as the apps' editors don't draw there either; the editor shades them
  too, and quick labels keep clear of them;
- density 1–7 goes in each buffer's page register (no head-rate command, no speed); the print
  position goes to the printer (commands `0x38` / `0x39`) instead of moving the dots, doubled like
  SUPRINT and Katasymbol's older editors do (Katasymbol's main editor sends it as is);
- the printer's dot pitch (`0x22`) adjusts the margins, as in the app; a tape the printer doesn't
  recognise is only a warning, as the apps ask and then print as usual;
- tapes are the E10's: Supvan's server lists the same 58 for the E11, so the tape list and
  auto-detection are shared with the `t15` family.

`npm run test:e11` runs the driver against the emulated printer (`scripts/t15-emulator.ts`): jobs
with copies, several pages, continuous tape, long labels, offsets, a non-default dot pitch and
printer errors, plus tape and status readings. It decodes every buffer and checks every dot. The
same scenarios also ran through SUPRINT's own `G15Print` (`scripts/suprint-oracle/run.sh`, which
now runs the E11 scenarios after the E10 ones), called the way its editor calls it, with the blank
ends taken from the app's own `DensityUtil`: given the app's LZMA streams, the driver writes exactly
the app's bytes, and with its own encoder the printer decodes exactly the app's buffers. **Not yet
tested on an E11.** To check first: which end of a label prints first and whether text reads
upright (our E12 driver, ported from supvan-e12, turns the design 180°, while the apps send both
the same way), the GATT service, and which way and how far the print position moves the print.

## Bluetooth LE (E12)

The E12 (Bluetooth name `T0187…`–`T0197…`, `T0228…`–`T0231…`; its firmware answers `RD_DEV_NAME`
with `G15`) is driven by `src/lib/printer/families/e12.ts`, a port of
supvan-e12, a Python driver tested on a real E12 (`T0195A…`, 12 × 40 mm die-cut
tape). It connects over Bluetooth LE only: GATT service `fee7`, one characteristic `fec1` that
notifies and takes writes without response. Same `7E 5A` frames as the T50/T80, with its own job:

- every label is its own job (check → start → data → wait until printed);
- 4096-byte buffers of up to 339 columns; the first and last 1 mm of the label are fed blank rather
  than sent; up to four buffers per LZMA stream, with a print speed from the stream size;
- the printer acknowledges every data frame;
- the design is turned 180° onto the head compared with the E10/T10 (its feed and dot order run the
  other way), and all 96 dots print, so 12 mm tape has no unprintable strips;
- the E12 has no ribbon but reports "ribbon end" after every label, so that bit is ignored;
- tapes are the E10's (a 12 × 40 mm roll reports catalog ID 25004), so the tape list and
  auto-detection are shared with the `t15` family.

`npm run test:e12` checks the print buffers against digests of supvan-e12's own buffers for the same
designs (`scripts/fixtures/e12-python.json`), parses replies captured from the real printer, and runs
whole jobs against the emulated printer. Not yet tested from the browser on hardware; continuous tape
sends material type 0 in the page register (supvan-e12 always sends 1, and was only tried on die-cut
tape).

## Browser support

The printers expose a vendor-defined **HID** interface (usage page `0xFF00`, 64-byte reports), so the
app uses **WebHID** rather than raw WebUSB. Chrome blocks WebUSB from claiming HID-class interfaces,
and the official Electron app uses `navigator.hid` too. WebHID is available in Chromium-based desktop
browsers (Chrome, Edge, Opera, Arc). Designing works everywhere; only printing needs WebHID.

## Supported printers

Every model KatasymbolEditor 1.1.1 knows about (`src/lib/printer/devices.ts`), the newer USB
models of the same families from SupvanEditor 2.4.24 (Windows), plus the E10/T10 series from the
SUPRINT Android app. Models listed only in SupvanEditor are not hardware-tested:

| Family             | Models                                                         | Status                                                                                                         |
| ------------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| T50/T80 (`t5080`)  | T50M, T50M Plus, T50M Pro (incl. the 2026 `1820:207f` revision), T50S, T50i, T50 Max, T80M, T80M Pro, A80 Pro, T80 Max | Encoder byte-identical to the official app; printed on a real T50M Pro (USB `1820:2076`)                       |
| SP (`sp`)          | SP650, SP650E, SP350, SP750, K68, CS603, XS606                  | Byte-identical encoder; not hardware-tested                                                                    |
| TP (`tp`, `tp86a`) | TP76i, TP80A, TP86A, TP96, TP56, TP66i, TP76E, TP86E, TP90, XT/CT variants | Byte-identical encoders and full-job report streams in simulation; not hardware-tested                         |
| G (`g`)            | G11 Pro, G15 Pro, G15 MPro, G15 Max, Q15 Pro, G18 Pro, G21, G21 Pro/Plus, G25, G25M, G25 Plus, Q25, G28, G28 Pro/Plus, CG/XG variants | Byte-identical at 203 dpi; 300 dpi (G25/G28) geometry is a best effort because the official code crashes there; `npm run test:g` checks that designs print dot for dot |
| E10/T10 (`t15`)    | E10, T10, T10A, T11, T12, T10 Plus, T10 Pro, T1, A10 Plus, A10 Pro (Bluetooth only) | Ported from SUPRINT 1.5.0 (classic Bluetooth) and the iOS app (BLE); same bytes as SUPRINT in emulation; printed on an E10 over BLE (macOS Chrome) and classic Bluetooth (Android Chrome) |
| E16 (`t15`)        | E16, T16, A16 (Bluetooth only)                                 | Job sequence from the Python driver katasymbol-e16 (tested on E16s); printed on an E16 over BLE and classic Bluetooth (macOS Chrome); T16 and A16 not hardware-tested |
| E11 (`e11`)        | E11 (Bluetooth LE only)                                        | Ported from Katasymbol 1.4.29 / SUPRINT 1.5.0 (`G15Print`); same bytes as SUPRINT in emulation; not hardware-tested |
| E12 (`e12`)        | E12 (Bluetooth LE only)                                        | Ported from supvan-e12 (Python, tested on an E12); buffers identical to it; emulated jobs pass; not yet printed from the browser |

## How it works

- `src/lib/printer/`: protocol layer, independent of the UI.
  - `transport.ts`: 64-byte report transport (WebHID); `scripts/node-transport.ts` is a node-hid version for testing.
  - `channel.ts`: serialized request → response channel and the `C0 40 vh vl cmd 00 08 00` command framing.
  - `families/*.ts`: one driver per printer family. They port the official `*PrintUtils`/`*ImageEncodeUtils`
    state machines to linear async code: raster rotation/cropping, column packing, 4 KB buffers with
    checksums, Supvan's LZMA streams, and the check → start → transfer → buffer-full → wait sequence.
  - `lzma.js`: LZMA-JS as **modified by Supvan** (8 KB dictionary, no end marker). The firmware needs
    these exact settings, so don't replace it with stock LZMA-JS.
- `src/lib/design/`: the label document model and a canvas renderer. Text, icons, shapes and QR codes
  use the official 180 threshold; emoji are dithered (saturation-aware, outlined) so they keep their
  shading; images have their own threshold/dither controls. Table lines are snapped to whole dots.
  The portrait/landscape toggle edits the label turned a quarter turn (remembered per label); the
  design is rendered in that frame and the bitmap is turned 90° back onto the label just before
  printing, so the printer drivers are unchanged.
  Barcodes (`barcode.ts`: Code 128, EAN-13, EAN-8, UPC-A, Code 39, ITF, ITF-14 and Codabar) are encoded
  by [JsBarcode](https://github.com/lindell/JsBarcode) and drawn here on whole dots, with every bar an
  exact multiple of the thinnest one. Content the format can't hold, or a box too small for one dot per
  bar, prints nothing and the editor says why. `npm run test:barcodes` renders every format at several
  sizes, positions, print densities and all four rotations in headless Chrome and reads the dots back
  with an unrelated decoder ([zxing-wasm](https://github.com/Sec-ant/zxing-wasm)).
  `npm run test:roundtrip` checks that templates survive export and import: it draws a set of designs
  (`scripts/roundtrip/cases.ts`) in headless Chrome, exports them, imports the files in a new browser
  profile and compares the editor's canvas pixel by pixel; then it damages the files on purpose to show
  that a missing element or a shift of one dot is noticed. Images set to white on black are also checked
  to be the negative of the plain picture and to change nothing around it, and two pictures whose data
  is alike at both ends must not be drawn as each other. It needs Google Chrome (or `CHROME_PATH`).
- `src/lib/catalog/`: label catalogs extracted from the official app (`npm run catalog <app.js>`).
  `npm run catalog:download` fetches Supvan's server catalogs (what the Android apps show) into
  `src/lib/catalog/server/`; the E10/T10 list comes from there, as KatasymbolEditor has none.
  `npm run catalog:compare` writes `src/lib/catalog/server/COMPARISON.md`, a diff against the
  KatasymbolEditor catalogs, to check before moving another family over.

## Deployment

Every push to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`
(Pages source: GitHub Actions). The build uses relative asset paths (`base: './'`), so it works under
the `/supvan-katasymbol-printer-web-ui/` subpath.

## Hardware scripts (Node, node-hid)

```sh
npm run probe        # read-only: status and loaded label
npm run print-test   # prints an orientation test pattern on the loaded label
```

## License

[MIT](LICENSE)
