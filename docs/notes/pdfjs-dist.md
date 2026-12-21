# pdfjs-dist research notes — for build step P1.4 (Upload + PDF parsing)

**Date:** 2026-12-21 · **Researched by:** pdfjs-dist subagent
**Version under test:** `pdfjs-dist@6.5.438` (npm `latest` as of Dec 2026) · Node v26.15.0 · pnpm 12.28.0 · TypeScript 7.1.2

Everything below was verified by _running code_ in a scratch workspace at `/tmp/opencode/pdfjs-probe` (its own `package.json`, `pnpm add pdfjs-dist@latest typescript @types/node`), against **hand-crafted fixture PDFs** (generator in the appendix) and three **real resumes** from `test_resumes/` (aggregate stats only — no personal data recorded here). Observed outputs are quoted trimmed.

---

## Install (what the main agent should run)

```bash
cd /home/adi/tempercv
pnpm --filter @tempercv/api add -E pdfjs-dist@6.5.438
```

- `-E` (exact pin) recommended: pdfjs-dist releases fast and removes APIs across minor lines (see §8).
- **No `allowBuilds` entry is needed.** Verified: `pdfjs-dist/package.json` has `"scripts": {}`; its optional dep `@napi-rs/canvas` has no `install`/`postinstall` (only dev-time `build`/`artifacts` scripts) and ships prebuilt platform binaries via `optionalDependencies` (`skia.linux-x64-gnu.node` was present in the pnpm store). `pnpm add` printed no ignored-builds warning.
- `@napi-rs/canvas` is only lazily `require`d when you call `page.render()`. P1.4 (text + links) never loads it. If a future pnpm version does flag it, it can stay unbuilt until rendering is needed.
- TypeScript types are bundled (`"types": "types/src/pdf.d.ts"`); nothing extra to install. Verified `tsc --noEmit` strict-clean under both `moduleResolution: "NodeNext"` and `"bundler"` (the repo's mode, per `tsconfig.base.json`).

---

## Q1 — Version, import specifier, types

**Verified:** `npm view pdfjs-dist version` → `6.5.438`; `engines` → `node >=22.13.0 || >=24` (Node 26.15 OK). Only dist-tag is `latest`.

Two builds work in Node; the package has **no `exports` map** (plain `main: "build/pdf.mjs"`), so deep imports are unrestricted:

| Specifier                                  | Behavior in Node 26                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `pdfjs-dist` (= `build/pdf.mjs`, "modern") | Works, but prints **`Warning: Please use the `legacy` build in Node.js environments.`** once per process |
| `pdfjs-dist/legacy/build/pdf.mjs`          | **Recommended.** No warning.                                                                             |

**Parity verified** — ran the same PDF through both builds and compared items: `PARITY legacy vs modern: IDENTICAL` (same `str`, `transform`, `width`, `height`). The warning is cosmetic, but use legacy to keep server logs clean.

```js
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'; // Node import
```

**Types are bundled and resolve for both specifiers** (root: `types/src/pdf.d.ts`; legacy: adjacent `pdf.d.mts`). Verified `tsc --noEmit` exit 0 with strict + `moduleResolution: bundler` (repo config) and with `NodeNext`.

⚠️ **Type gotcha (verified):** `TextItem` / `TextContent` are **not re-exported** from the package-root types (`types/src/pdf.d.ts` re-exports only `PDFDocumentProxy`, `PDFPageProxy`, `RenderTask`, `PageViewport`, …). Type them via the API's return type — this compiled clean:

```ts
type TextContent = Awaited<ReturnType<pdfjs.PDFPageProxy['getTextContent']>>;
type TextItem = Extract<TextContent['items'][number], { str: string }>; // drops TextMarkedContent
```

---

## Q2 — `getDocument` config for pure Node (no DOM, no worker file)

```js
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// Plain filesystem path WITH trailing slash — pdfjs does `${baseUrl}${filename}` then fs.readFile:
const standardFontDataUrl =
  join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') +
  '/';

const task = pdfjs.getDocument({
  data: bytes, // Uint8Array ONLY — a Node Buffer throws (see Q9)
  standardFontDataUrl, // see below
  verbosity: pdfjs.VerbosityLevel.ERRORS, // 0 — silences warnings (verified); default is WARNINGS(1)
});
```

Option-by-option (defaults verified in source `build/pdf.mjs` lines ~16220–16242):

| Option                       | Node default    | What we verified / should do                                                                                                                                                                                                                                                                |
| ---------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data`                       | —               | `Uint8Array` only; Buffer throws; exact-cover arrays get detached (Q9)                                                                                                                                                                                                                      |
| `verbosity`                  | `1` (WARNINGS)  | `VerbosityLevel.ERRORS`(0) silences the standard-font warnings; values: ERRORS 0, WARNINGS 1, INFOS 5                                                                                                                                                                                       |
| `standardFontDataUrl`        | none            | **Set it** (plain path works — consumed by `fs.readFile` via `node_utils_fetchData`). Omitting it does NOT break extraction (see below)                                                                                                                                                     |
| `useSystemFonts`             | `false` in Node | Leave default                                                                                                                                                                                                                                                                               |
| `disableFontFace`            | `true` in Node  | Leave default (correct for headless)                                                                                                                                                                                                                                                        |
| `useWorkerFetch`             | `false` in Node | Leave default                                                                                                                                                                                                                                                                               |
| `stopAtErrors`               | `false`         | **Unreliable for our needs**: a hand-crafted malformed content stream (`BT (unbalanced junk (Tj ET`) still resolved `getTextContent()` with 0 items and only `Warning: Unterminated strings` — **even with `stopAtErrors: true`**. Detect broken pages by chars-per-page, not by exceptions |
| `isEvalSupported`            | —               | **REMOVED in v6.** Passing it is a TS error (`TS2353: 'isEvalSupported' does not exist in type 'DocumentInitParameters'`) and a no-op at runtime (0 occurrences in the build)                                                                                                               |
| `cMapUrl`/`iccUrl`/`wasmUrl` | none            | Not needed for Latin resumes; set `cMapUrl` (same path pattern, `cmaps/`) if CJK support is ever required                                                                                                                                                                                   |

**What actually happens without `standardFontDataUrl`** (verified 3-way on a valid Helvetica PDF):

- No URL: per standard font, logs `Warning: UnknownErrorException: Ensure that the `standardFontDataUrl` API parameter is provided.` — extraction **succeeds anyway**. `str`, `transform`, `width`, `height` are **identical** to the run with the URL; only `tc.styles[*].ascent/descent` differ (fallback `0.718/-0.207` vs real Liberation Sans `0.905/-0.212`). The files it wants are `LiberationSans-Regular.ttf` / `LiberationSans-Bold.ttf` from `standard_fonts/`.
- Bad path: `Warning: UnknownErrorException: Unable to load font data at: /nonexistent/standard_fonts/LiberationSans-Regular.ttf` — still extracts.
- Good path: zero warnings.

So: it's a log-cleanliness setting for text extraction, not a correctness setting. Set it.

**Worker: not needed, not used, can't be enabled.** Verified in source — `PDFWorker` has a static block: `if (isNodeJS) { this.#isWorkerDisabled = true; GlobalWorkerOptions.workerSrc ||= "./pdf.worker.mjs"; }`. In Node, parsing **always runs on the main thread** through a `LoopbackPort` (async via microtasks + `structuredClone`). No `GlobalWorkerOptions.workerSrc` setup, no worker file to copy/serve. Tutorials that set `workerSrc` in Node are obsolete. (The "Setting up fake worker." warning never even prints because the disable flag is pre-set.)

---

## Q3 — `page.getTextContent()`: item shape, coordinates, order, `hasEOL`

**Exact item shape** (verified by dumping a real extraction):

```json
{
  "str": "Adi Sharma",
  "dir": "ltr",
  "width": 133.37,
  "height": 24,
  "transform": [24, 0, 0, 24, 72, 720],
  "fontName": "g_d0_f2",
  "hasEOL": false
}
```

- `transform` = `[a,b,c,d,e,f]`. For normal horizontal text it's `[fontSize, 0, 0, fontSize, x, y]`.
- **`e`,`f` = x,y of the text baseline start in PDF user space: origin bottom-left, y increases UP.** Verified: drew text with `72 720 Td` on a 612×792 page → `transform=[24,0,0,24,72,720]`.
- `height` = font size in device space (== `|transform[3]|` at scale 1). Verified: 24pt title → `height:24, transform[3]:24`; 12pt body → `12/12`.
- `width` = advance width in device space (verified against known Helvetica metrics).
- `dir`: `'ltr' | 'rtl' | 'ttb'` (we only saw `ltr`).
- `fontName`: pdfjs-internal `g_d{docId}_f{n}` — **doc-scoped and increments per `getDocument` call in the same process** (`g_d0_…`, `g_d1_…`); never persist it.

**Items arrive in CONTENT-STREAM order, NOT visual/reading order — verified.** Fixture: the _bottom_ line (`Td 72 500`) drawn first in the stream, title (`Td 72 720`) drawn last. Extraction returned:

```
Experience: Intern at Acme 2024-2025  y=500   <- first item
Skills: JavaScript, SQL, React        y=600
...
Adi Sharma                           y=720   <- last item
```

**Viewport conversion (verified):** `page.getViewport({ scale: 1 }).transform` for rotation 0 is `[1, 0, 0, -1, 0, 792]` — a pure y-flip. Compose to get top-left-origin device coords:

```js
const vp = page.getViewport({ scale: 1 });
const tx = pdfjs.Util.transform(vp.transform, item.transform);
const xTopLeft = tx[4],
  yTopLeft = tx[5]; // e.g. baseline 720 -> y=72 from top
```

`getViewport({scale:1})` is exactly what you want: it normalizes rotation (see Q4/Q5) and flips y, without rescaling. **Cluster lines in raw user space (`transform[5]`) and use the viewport only when you need top-left coords for output.**

**`hasEOL` is a heuristic and only partially reliable (verified):** pdfjs's text state machine sets it when it _infers_ a line break after an item. Observed failure modes on our fixtures:

1. The break is sometimes emitted as a **separate empty-string item** instead: `{"str":"","transform":[12,0,0,12,72,720],"hasEOL":true}` appeared between two real lines, while the previous real item had `hasEOL:false`.
2. The last item of a page is typically `hasEOL:false`.
3. With a superscript, `"E = mc"` got `hasEOL:false` and the raised `"2"` got `hasEOL:true` — same visual line.

Recommendation: treat `hasEOL` as a hint only; **filter `str === ""` items** and derive line breaks from baseline-y clustering.

Also verified: two adjacent `Tj` in one `BT…ET` block merge into ONE item (`(Left ) Tj (right) Tj` → single item `"Left right"`), and this merging is not configurable — `disableCombineTextItems` no longer exists (§8).

---

## Q4 — Link annotations

**Call:** `await page.getAnnotations()` — the default `intent` is `'display'` (per `.d.ts`: "The default value is 'display'"). Verified on our fixture: default == `{intent:'display'}` == `{intent:'any'}` → 2 annots; **`{intent:'print'}` → 0 annots** (links without a print `/F` flag are silently dropped — never use `'print'`).

**Shape of a Link item (verified dump):**

```json
{ "annotationType": 2,            // === pdfjs.AnnotationType.LINK (verified: 2)
  "subtype": "Link",
  "url": "https://github.com/adi",// set ONLY when pdfjs can build a valid absolute URL
  "unsafeUrl": "https://github.com/adi",
  "dest": null,                   // or [{num:3,gen:0},{name:"Fit"}] for internal /Dest links
  "rect": [136, 696, 216, 712],   // [x1,y1,x2,y2]
  "id": "7R", "contentsObj": {"str":"","dir":"ltr"}, "borderStyle": {...}, ... }
```

- `annotationType === pdfjs.AnnotationType.LINK` (=== 2) is the robust check; `subtype === "Link"` also worked.
- **`rect` uses the SAME unrotated user space as text `transform`** (bottom-left origin, y-up). Verified: text drawn at `Td 72 700` has rect `[136,696,216,712]` bracketing its baseline. On a `/Rotate 90` page, both the text transform AND the rect stay in unrotated user space — map both through the same `viewport.transform` before comparing (verified: rect `[136,696,216,712]` → device `[696,136]`,`[712,216]` with the rotated viewport).
- **`url` vs `unsafeUrl` — verified on a real resume** (`test_resumes/cv.pdf`): one link has `url: null` and `unsafeUrl: "2021.emnlp.org"` (scheme-less `/URI` in the PDF). Always read `a.url ?? a.unsafeUrl` and normalize (prepend `https://` when scheme-less). This is exactly the blueprint's "a label such as 'GitHub' hides the real URL" case.
- `dest` (internal destination) is returned alongside; for P1.4 only external URLs matter, keep `dest` for completeness.

**Mapping a link rect to the text line under it (verified):** find the cluster whose baseline y satisfies `rect[1] <= y <= rect[3]` and whose items overlap horizontally (`it.transform[4] + it.width >= rect[0] && it.transform[4] <= rect[2]`). Our fixture's link resolved to `"adi@example.com | github.com/adi | adi.dev"`.

Bonus (v6): annotations now carry **`overlaidText`** — pdfjs's own glyph-rect intersection text (worker computes it; verified value `"le.com | github."` on our fixture, i.e. approximate — it catches glyphs that merely touch the rect). Use only as a hint/cross-check, not as the mapping.

---

## Q5 — Reading-order reconstruction for resumes

Verified recipe (numbers from fixtures with 12pt body, 24pt title, 20pt line pitch):

1. **Filter:** drop items without `str` (marked content, if enabled) and `str === ""` (pdfjs EOL artifacts).
2. **Cluster into lines by baseline y** (`transform[5]`, user space). Tolerance **`max(2, 0.5 * item.height)`**:
   - Verified good: superscript with 6pt text-rise on a 12pt line (baselines 640 vs 646, `0.5*12 = 6 ≥ 6`) merged into one line: `"E = mc 2"`.
   - Verified safe: distinct lines 20pt apart never merged (tolerance 6 < 20).
   - `height` (== font size) is the right scale: real resumes cluster cleanly (verified: 41–54 lines/page on the real fixtures).
3. **Sort lines top-to-bottom** = descending `transform[5]` (y-up space).
4. **Sort items left-to-right within a line** = ascending `transform[4]`.

**Known pitfalls (each verified or explicitly checked):**

- **Sup/subscripts:** same visual line, different baseline (text rise), often _same_ `transform[3]` — the `Ts` operator doesn't shrink `d`. Handled by the 0.5em tolerance above.
- **Two-column layouts:** y-clustering recovers visual ROWS, not column-major reading order. Verified on a row-major-interleaved fixture: stream order `Left one | Right one | Left two | …`; clustering yields `"Left column line one   Right column line one"` etc. For a true two-column resume the correct order is _column-major_ — so detect it (persistent large x-gap inside clustered lines / bimodal item-x distribution) and **report a "scrambled text order" warning** instead of pretending to fix it (blueprint: "report bad parses as a finding").
- **`/Rotate` pages:** cluster in user space (unrotated) — text transforms are unaffected by page rotation, so baseline clustering stays correct; only convert to device coords at the end. Verified: `/Rotate 90` fixture extracted identical items to the unrotated one, viewport became 792×612.
- **In-page rotated text** (e.g. a vertical "REFERENCES" sidebar): `transform = [0,12,-12,0,580,100]` — `b`/`c` non-zero. `e,f` is just the run's start point and the run extends _along_ its own direction. Detect via `transform[1] !== 0 || transform[2] !== 0`, bucket those items separately, and don't x-sort them with normal lines.
- **Same-line items with different y beyond tolerance** (weird baselines, `Tz`/`TL` games): falls out of clustering as split lines — one more reason the parse-warnings path exists.
- **Empty-string items:** filter before clustering (verified they appear once+ per doc).
- **Real-world sanity:** all three real `test_resumes/` PDFs (2–3 pages each) produced clean per-page line sets, 1193–4151 chars/page, and 7–18 links/page with correct hosts.

---

## Q6 — Scanned / image-only PDF detection

Built an image-only PDF by hand (page = single flate-compressed RGB image via `q 612 0 0 792 0 0 cm /Im0 Do Q`) and an empty-content-stream PDF. Verified results:

| Fixture        | `getTextContent()`   | `getOperatorList()` image ops            | `page.stats` |
| -------------- | -------------------- | ---------------------------------------- | ------------ |
| image-only.pdf | `items: []`, 0 chars | **1 × `OPS.paintImageXObject`** (=== 85) | `null`       |
| empty-page.pdf | `items: []`, 0 chars | 0 image ops                              | `null`       |

- A scanned page yields **zero text items** — the cheapest reliable signal is **chars per page ≈ 0**.
- `page.getOperatorList()` + counting `OPS.paintImageXObject`(85) / `OPS.paintInlineImageXObject` / `OPS.paintJpegXObject` distinguishes "it's a scan" (0 chars + images present) from "it's broken/empty" (0 chars + no images) → different error message with tips.
- `page.stats` is **null** in this flow — useless as a signal.
- Caveat: a scan _with_ an invisible OCR text layer parses as normal text — not our error case. A pure scan has no text layer, so 0 chars is reliable for the "clear error with tips" path. Mixed pages (some text + images) parse fine.

```js
const opList = await page.getOperatorList();
const imageOps = opList.fnArray.filter(
  (fn) =>
    fn === OPS.paintImageXObject ||
    fn === OPS.paintInlineImageXObject ||
    fn === OPS.paintJpegXObject,
).length;
// chars < 30 && imageOps > 0  -> scanned  -> clear error + tips (OCR comes later)
// chars < 30 && imageOps == 0 -> empty/broken -> different error
```

---

## Q7 — Encrypted / password-protected PDFs

Fixtures made with the system `qpdf` (`qpdf --encrypt secret123 ownerpass 256 -- in.pdf out.pdf`, plus an owner-only variant with empty user password). Verified:

| Case                                       | Result from `getDocument({...}).promise`                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Encrypted, no `password` option            | **`PasswordException`**, `e.name === "PasswordException"`, **`e.code === 1`** (`PasswordResponses.NEED_PASSWORD`), message `"No password given"` |
| Encrypted, wrong `password`                | **`PasswordException`**, `e.code === 2` (`PasswordResponses.INCORRECT_PASSWORD`), `"Incorrect Password"`                                         |
| Encrypted, correct `password: "secret123"` | parses normally                                                                                                                                  |
| Owner-password-only (empty user password)  | parses normally, no password needed (pdfjs ignores permission flags)                                                                             |

- Both classes are **runtime exports** (verified: `typeof pdfjs.PasswordException === "function"`, same for `InvalidPDFException`) so `instanceof` works; `e.name` also matches.
- **Distinguish from corrupt** (verified): corrupt file → **`InvalidPDFException`**, `"Invalid PDF structure."`, plus a `Warning: Indexing all PDF objects` recovery attempt on stderr. So: `PasswordException` → "password-protected, we can't open it" error; `InvalidPDFException` → "corrupt file" error; anything else → generic parse failure (rule 7: report what could not be checked).
- Alternative to catching: the loading task exposes an `onPassword` callback (per `.d.ts`) — not needed for our flow; we just fail fast.

---

## Q8 — Deprecations / renames vs older tutorials (all verified against 6.5.438)

1. **`pdfDocument.destroy()` is gone.** Runtime: `typeof doc.destroy === "undefined"` in both builds; the v6 types correctly omit it (v5.7.284 still had it). Use **`loadingTask.destroy()`**; `doc.cleanup(keepLoadedFonts?)` exists for resource cleanup.
2. **`getTextContent({ disableCombineTextItems: true })` — removed** (0 occurrences in build AND types of 6.5.438; already absent in 5.7.284). Passing it is silently ignored — adjacent `Tj`s still merge. Don't cargo-cult it from v4-era snippets.
3. **`getDocument({ isEvalSupported })` — removed in v6.** TS error `TS2353`, no runtime effect. Don't pass it.
4. **Worker setup is browser-only.** In Node, workers are statically disabled (Q2); `GlobalWorkerOptions.workerSrc = …pdf.worker.mjs` tutorials are obsolete for us.
5. **Use the `legacy` build in Node** — the modern build warns on import (Q1).
6. **No UMD/`pdfjsLib` global, no `.js` builds** — ESM `.mjs` only (`pdf.mjs` / `pdf.min.mjs` and `legacy/` equivalents, plus `sandbox`/`renderer` variants we don't need).
7. **`renderTextLayer()` → `TextLayer` class** (browser text layer; irrelevant server-side, but old snippets reference it).
8. **`getAnnotations({ intent: 'print' })` silently drops non-print-flagged links** (verified 2 → 0). Default `'display'` is what we want.
9. v6 additions you may bump into: `annotation.overlaidText`, `doc.getAnnotationsByType()`, `doc.extractPages()`, `doc.saveDocument()`, new `getDocument` options `iccUrl` / `wasmUrl` / `useWasm`, optional `@napi-rs/canvas` for rendering.
10. **`TextItem`/`TextContent` types not exported from the package root** — use the `Extract<>` recipe in Q1.

---

## Q9 — Buffer handling: does `getDocument({ data })` detach the caller's bytes?

**Yes for exact-cover Uint8Arrays — verified all three variants:**

| What you pass                                                                     | Verified outcome                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node `Buffer`                                                                     | **Throws immediately**: `Error: Please provide binary data as `Uint8Array`, rather than `Buffer`.`                                                                                                                                                       |
| `new Uint8Array(fileBytes)` (copy: byteOffset 0, spans its whole ArrayBuffer)     | **Detached.** After `await task.promise`: `bytes.byteLength === 0`. Mechanism (source): `data.buffer` goes into the postMessage transfer list, and even on the main thread the `LoopbackPort` does `structuredClone(obj, { transfer })`, which detaches. |
| `new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)` (view over a Buffer) | **NOT detached** — pdfjs detects `val.byteLength !== val.buffer.byteLength` and silently **copies** it first (`getDataProp`). Original Buffer stayed 893/893 bytes.                                                                                      |

Recommendation for P1.4: pass a deliberate copy — `getDocument({ data: new Uint8Array(uploadBytes) })` — and treat it as consumed by the parser (which matches "PDF bytes deleted immediately after parsing": free the upload Buffer right after, the copy dies with the parser). If a test needs the bytes afterwards (e.g. to assert deletion), keep its own copy — the parsed one reads as length 0.

---

## Q10 — Verified minimal end-to-end Node snippet (the template for P1.4)

This exact code ran against the hand-crafted resume fixture (text + superscript + 2 link annots, scrambled stream order) **and** three real `test_resumes/` PDFs. Output below.

```js
// pdfjs-dist 6.5.438, Node 26 — verified minimal text + link extraction.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'; // Node import — no worker setup needed

const require = createRequire(import.meta.url);
const standardFontDataUrl =
  join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') +
  '/';

export async function parseResumePdf(bytes /* Uint8Array — gets detached! */) {
  const task = pdfjs.getDocument({
    data: bytes, // NOT a Buffer (throws); an exact-cover Uint8Array is detached after this
    standardFontDataUrl, // plain fs path, trailing slash; silences per-font warnings
    verbosity: pdfjs.VerbosityLevel.WARNINGS,
  });
  const doc = await task.promise; // throws InvalidPDFException (corrupt) / PasswordException (encrypted)
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 }); // transform [1,0,0,-1,0,h] — y-flip to top-left origin
    const { items } = await page.getTextContent(); // content-stream order, NOT reading order

    // Cluster into visual lines by baseline y (user space, y-up).
    const lines = []; // { y, items: TextItem[] }
    for (const it of items) {
      if (!('str' in it) || it.str === '') continue; // drop marked-content + pdfjs's empty EOL items
      const y = it.transform[5]; // baseline y
      const tol = Math.max(2, (it.height || 10) * 0.5); // height == font size (device space)
      const line = lines.find((l) => Math.abs(l.y - y) <= tol);
      if (line) line.items.push(it);
      else lines.push({ y, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y); // top-to-bottom (y-up user space)
    for (const l of lines)
      l.items.sort((a, b) => a.transform[4] - b.transform[4]); // left-to-right

    // Links: same user space as text transforms. rect = [x1, y1, x2, y2], bottom-left origin.
    const annots = await page.getAnnotations(); // default intent 'display' — 'print' can drop links
    const links = annots
      .filter((a) => a.subtype === 'Link' && (a.url || a.unsafeUrl))
      .map((a) => ({
        url: a.url ?? null,
        unsafeUrl: a.unsafeUrl ?? null,
        dest: a.dest ?? null,
        rect: a.rect,
        lineText:
          lines
            .find(
              (l) =>
                l.y >= a.rect[1] &&
                l.y <= a.rect[3] &&
                l.items.some(
                  (it) =>
                    it.transform[4] + it.width >= a.rect[0] &&
                    it.transform[4] <= a.rect[2],
                ),
            )
            ?.items.map((it) => it.str)
            .join(' ') ?? null,
      }));

    pages.push({
      pageNumber: n,
      width: viewport.width,
      height: viewport.height,
      rotation: viewport.rotation,
      text: lines.map((l) => l.items.map((it) => it.str).join(' ')),
      chars: lines.reduce(
        (c, l) => c + l.items.reduce((c2, it) => c2 + it.str.length, 0),
        0,
      ),
      links,
    });
  }
  await task.destroy(); // NOT doc.destroy() — removed in v6
  return pages;
}

const pages = await parseResumePdf(
  new Uint8Array(readFileSync('pdfs/resume-scrambled.pdf')),
);
for (const p of pages) {
  console.log(
    `page ${p.pageNumber} (${p.width}x${p.height}, rot ${p.rotation}), ${p.chars} chars`,
  );
  p.text.forEach((t, i) => console.log(`  line ${i + 1}: ${t}`));
  for (const l of p.links)
    console.log(`  link ${l.url} rect=${l.rect} on line: "${l.lineText}"`);
}
```

**Observed output (fixture):**

```
page 1 (612x792, rot 0), 135 chars
  line 1: Adi Sharma
  line 2: adi@example.com | github.com/adi | adi.dev
  line 3: Left right
  line 4: E = mc 2
  line 5: Skills: JavaScript, SQL, React
  line 6: Experience: Intern at Acme 2024-2025
  link https://github.com/adi rect=136,696,216,712 on line: "adi@example.com | github.com/adi | adi.dev"
```

Reading order restored despite the scrambled stream; superscript merged into its line; the link's rect mapped to its text line. On the real resumes (aggregate only): 2–3 pages each, 1193–4151 chars/page, 41–54 clustered lines/page, 7–18 links/page, hosts resolved correctly, and one real `unsafeUrl`-only link (`"2021.emnlp.org"`) confirming the `url ?? unsafeUrl` fallback is required.

---

## Appendix — fixture generator (for P1.4 tests)

All fixtures were hand-written with this minimal builder (no external PDF tool needed except `qpdf`/encryption and `zlib`). Copy into a Vitest fixture helper.

```js
import { deflateSync } from 'node:zlib';

// objects: string (plain dict) or { dict, stream: Buffer }; "<LEN>" in dict is replaced by stream length.
export function buildPdf(objects) {
  const parts = [Buffer.from('%PDF-1.7\n', 'latin1')];
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(parts.reduce((n, p) => n + p.length, 0));
    parts.push(Buffer.from(`${i + 1} 0 obj\n`, 'latin1'));
    const o = objects[i];
    if (typeof o === 'string')
      parts.push(Buffer.from(o + '\nendobj\n', 'latin1'));
    else {
      const s = o.stream ?? Buffer.alloc(0);
      parts.push(
        Buffer.from(
          o.dict.replace('<LEN>', String(s.length)) + '\nstream\n',
          'latin1',
        ),
        s,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      );
    }
  }
  const xrefPos = parts.reduce((n, p) => n + p.length, 0);
  let x = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++)
    x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  x += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  parts.push(Buffer.from(x, 'latin1'));
  return Buffer.concat(parts);
}
```

| Fixture                            | Content                                                                                                                        | Demonstrates                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `resume-scrambled.pdf`             | 6 text lines (24pt title, 12pt body, superscript, two `Tj` on one line) + URI link + `/Dest` link; stream order ≠ visual order | stream vs reading order, clustering, link→line mapping                                   |
| `rotated90.pdf`                    | same, `/Rotate 90`                                                                                                             | rotation-safe clustering; text+rects stay in unrotated user space                        |
| `image-only.pdf`                   | one flate RGB image filling the page (`/Im0 Do`)                                                                               | scanned-PDF detection (0 chars + 1 `paintImageXObject`)                                  |
| `empty-page.pdf`                   | empty content stream                                                                                                           | 0 chars + 0 image ops = broken/empty, not scanned                                        |
| `two-column.pdf`                   | two columns, stream interleaved row-major                                                                                      | y-clustering recovers rows; column-major order still needs the "scrambled" warning       |
| `broken-stream.pdf`                | `BT (unbalanced junk (Tj ET`                                                                                                   | parse recovery: 0 items + `Unterminated strings` warning, even with `stopAtErrors: true` |
| `corrupt.pdf`                      | `%PDF-1.7` + 200 junk bytes                                                                                                    | `InvalidPDFException`                                                                    |
| `encrypted.pdf` / `owner-only.pdf` | via `qpdf --encrypt secret123 ownerpass 256 --` (and empty user password)                                                      | `PasswordException` code 1 / 2; owner-only opens fine                                    |

⚠️ Builder bug to avoid (cost me an hour): don't embed the `N 0 obj` prefix inside object strings — the builder adds it. A malformed font object makes pdfjs silently fall back to a default font ("Font F1 is not available") while still extracting text, which looks like a pdfjs quirk but is a broken fixture.
