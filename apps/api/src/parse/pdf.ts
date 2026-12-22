/**
 * P1.4 — the pdfjs-dist adapter. Verified usage lives in
 * docs/notes/pdfjs-dist.md (version 6.5.438, legacy build, Node): no
 * worker in Node, `getDocument({ data })` takes a Uint8Array and detaches
 * it (a Buffer throws), text items arrive in content-stream order with
 * baseline coordinates, link annotations share the same user space.
 *
 * Blueprint: "The server extracts the text and the link annotations with
 * pdfjs-dist. Annotations matter because a label such as 'GitHub' hides
 * the real URL." — hence `url ?? unsafeUrl` with scheme normalization
 * (verified on a real resume whose link was scheme-less).
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { TEXTLESS_TOTAL_CHARS } from './inspect';
import type { PageItem } from './reading-order';

// pdfjs's own types do not re-export TextItem — derive it from the API.
type TextContent = Awaited<ReturnType<pdfjs.PDFPageProxy['getTextContent']>>;
type TextItem = Extract<TextContent['items'][number], { str: string }>;

export interface ExtractedLink {
  /** Normalized absolute URL (scheme-less values get https://). */
  url: string;
  /** [x1, y1, x2, y2] in PDF user space — same space as text baselines. */
  rect: [number, number, number, number];
}

export interface ExtractedPage {
  pageNumber: number;
  /** Viewport width — the layout detectors scale gutters by it. */
  width: number;
  items: PageItem[];
  links: ExtractedLink[];
  chars: number;
  /** How many image-drawing operators the page ran (scanned detection). */
  imageOps: number;
}

const require = createRequire(import.meta.url);

// Plain fs path with trailing slash (pdfjs concatenates baseUrl + filename
// and fs.readFile's it). Silences per-standard-font warnings; extraction
// is identical without it (verified in the notes).
const STANDARD_FONTS =
  join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') +
  '/';

export class PdfPasswordError extends Error {
  constructor() {
    super('PDF requires a password');
    this.name = 'PdfPasswordError';
  }
}

export class PdfInvalidError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'PdfInvalidError';
  }
}

/**
 * Prepend https:// to scheme-less URI values (verified on a real resume),
 * and keep only the schemes this product actually uses. A PDF annotation
 * can carry javascript: or data: — dropped here, so app-side validation
 * (not a framework sanitizer) is the backstop.
 */
const ALLOWED_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

export function normalizeUrl(raw: string): string | null {
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const { protocol } = new URL(candidate);
    if (!ALLOWED_URL_SCHEMES.has(protocol)) {
      return null;
    }
    // An allowed scheme with nothing after it ('mailto:') carries no
    // destination — not a usable link.
    return candidate.slice(protocol.length) === '' ? null : candidate;
  } catch {
    return null; // not a parseable URL at all
  }
}

function itemToPageItem(item: TextItem, streamIdx: number): PageItem {
  return {
    str: item.str,
    x: item.transform[4],
    y: item.transform[5],
    width: item.width,
    fontSize: Math.abs(item.transform[3]),
    streamIdx,
    // In-page rotated runs (transform b/c non-zero) cluster separately.
    rotated: item.transform[1] !== 0 || item.transform[2] !== 0,
  };
}

/** Only when a page extracted almost no text (the scanned check). */
async function countImageOps(page: pdfjs.PDFPageProxy): Promise<number> {
  // v6 OPS members (verified against the installed types): XObject images,
  // inline images, and image masks (fax-style scans draw as masks).
  const { OPS } = pdfjs;
  const opList = await page.getOperatorList();
  return opList.fnArray.filter(
    (fn) =>
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject,
  ).length;
}

export interface RawPdfPages {
  pages: ExtractedPage[];
  destroy: () => Promise<void>;
}

/**
 * Extract text items and link annotations from PDF bytes.
 * `bytes` is CONSUMED: pdfjs detaches the Uint8Array it is handed (verified),
 * which is exactly the blueprint's "the uploaded PDF is deleted right after
 * parsing" — the caller's buffer is zeroed separately by the route.
 */
export async function extractPdfPages(
  upload: Uint8Array,
): Promise<RawPdfPages> {
  // pdfjs throws on a Buffer; hand it a copy it is allowed to detach.
  const data = new Uint8Array(upload);
  const task = pdfjs.getDocument({
    data,
    standardFontDataUrl: STANDARD_FONTS,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });

  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    // instanceof verified in the notes; e.name is the same string.
    if (
      err instanceof pdfjs.PasswordException ||
      (err instanceof Error && err.name === 'PasswordException')
    ) {
      throw new PdfPasswordError();
    }
    const detail =
      err instanceof Error ? err.message : 'unreadable PDF structure';
    throw new PdfInvalidError(detail);
  }

  const pages: ExtractedPage[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();

    const pageItems: PageItem[] = [];
    let chars = 0;
    let streamIdx = 0;
    for (const raw of items) {
      // pdfjs emits empty-string artifacts carrying the hasEOL hint —
      // filter them (verified in the notes: hasEOL is unreliable).
      if (!('str' in raw) || raw.str === '') {
        continue;
      }
      pageItems.push(itemToPageItem(raw, streamIdx));
      chars += raw.str.length;
      streamIdx += 1;
    }

    // Default intent 'display' keeps links; 'print' silently drops them.
    const annotations = await page.getAnnotations();
    const links: ExtractedLink[] = [];
    const seen = new Set<string>();
    for (const annotation of annotations) {
      if (annotation.subtype !== 'Link') {
        continue;
      }
      const raw = annotation.url ?? annotation.unsafeUrl;
      if (typeof raw !== 'string' || raw === '') {
        continue; // internal /Dest links carry no external URL
      }
      const url = normalizeUrl(raw);
      if (!url) {
        continue;
      }
      const key = `${n}:${url}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const [x1, y1, x2, y2] = annotation.rect;
      links.push({
        url,
        rect: [
          Math.min(x1, x2),
          Math.min(y1, y2),
          Math.max(x1, x2),
          Math.max(y1, y2),
        ],
      });
    }

    pages.push({
      pageNumber: n,
      width: viewport.width,
      items: pageItems,
      links,
      chars,
      // Operator parsing only pays off on (near-)textless pages — and the
      // scanned-PDF check needs the signal from pages with a small real
      // text layer too (a 30–99-char selectable footer over a scan), so
      // the gate matches the scanned branch's total-text threshold.
      imageOps: chars < TEXTLESS_TOTAL_CHARS ? await countImageOps(page) : 0,
    });
  }

  return {
    pages,
    // v6: doc.destroy() is gone; destroy the loading task (verified).
    destroy: () => task.destroy(),
  };
}
