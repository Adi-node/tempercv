/**
 * P1.4 — parse orchestration: PDF bytes in, a Zod-valid ParsedResume out,
 * or a ParseUploadError with a machine-readable code.
 *
 * Blueprint (shared foundation): "1. The user uploads a PDF. The server
 * extracts the text and the link annotations with pdfjs-dist... 3. The
 * uploaded PDF is deleted. Only the structured profile stays." — this
 * module is step 1; the bytes it was handed are consumed (pdfjs detaches
 * its copy, the route zeroes its own buffer), and only structured text
 * survives.
 *
 * Blueprint (edge cases): "Scanned or image PDFs get a clear error with
 * tips. OCR comes later." · "Scrambled layouts become a finding: the resume
 * does not parse cleanly." · "Files that are not resumes are rejected
 * early."
 */

import {
  type ParsedLink,
  type ParsedPage,
  type ParsedResume,
  ParsedResumeSchema,
  type ParseWarning,
  type UploadErrorCode,
} from '@tempercv/shared';
import {
  countOddCharacters,
  hasColumnLayout,
  isLongText,
  missingSections,
  ODD_CHARACTERS_MIN,
  type PageLayout,
  resumeSignalFamilies,
  SCRAMBLE_RATIO_LIMIT,
  scrambledFraction,
  TEXTLESS_TOTAL_CHARS,
} from './inspect';
import {
  type ExtractedPage,
  extractPdfPages,
  PdfInvalidError,
  PdfPasswordError,
  type RawPdfPages,
} from './pdf';
import { type OrderedLine, orderPageLines } from './reading-order';

/** One upload failure: a code the UI maps to copy, a human message, a status. */
export class ParseUploadError extends Error {
  constructor(
    readonly code: UploadErrorCode,
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'ParseUploadError';
  }
}

/** Blueprint: "Scanned or image PDFs get a clear error with tips. OCR comes later." */
const SCANNED_TIPS =
  'This looks like a scanned or image-only PDF — no selectable text was found. ' +
  'Re-export your resume as a text PDF (File → Download → PDF, or Print → Save as PDF) ' +
  'and upload it again. Scanned resumes need OCR, which is not supported yet.';

const EMPTY_TEXT_MESSAGE =
  'No readable text could be extracted from this PDF — the file may be damaged, empty, ' +
  'or built in a way our reader cannot handle.';

const NOT_A_RESUME_MESSAGE =
  'This file does not look like a resume — no resume sections (education, skills, ' +
  'projects, experience) or resume-specific wording were found in its text.';

const PASSWORD_MESSAGE =
  'This PDF is password-protected. Remove the password, re-export the file, and upload again.';

const INVALID_PDF_MESSAGE =
  'The file is not a readable PDF — its structure appears to be corrupt.';

/** Blueprint: "Scrambled layouts become a finding: the resume does not parse cleanly." */
const COLUMN_LAYOUT_MESSAGE =
  'A two-column or sidebar layout was detected. Text from both columns can sit on one ' +
  'line, and strict parsers (the ATS kind) may scramble such layouts.';

const DISPLACED_MESSAGE =
  "The PDF's internal text order does not match its visual reading order — often a " +
  'multi-column or heavily positioned layout. Lines were rebuilt in visual order, but ' +
  'strict parsers (the ATS kind) can still scramble this resume.';

const ODD_CHARACTERS_MESSAGE =
  'Odd characters were found in the extracted text ({count}). The file may use unusual ' +
  'fonts — check for garbled words.';

/** The visible text on the line a link annotation points at, if any. */
export function matchLinkText(
  rect: [number, number, number, number],
  lines: OrderedLine[],
): string | null {
  // Verified recipe (docs/notes/pdfjs-dist.md Q4): the line's baseline sits
  // inside the rect's y-range and one of its items overlaps horizontally.
  for (const line of lines) {
    if (line.y < rect[1] || line.y > rect[3]) {
      continue;
    }
    const overlaps = line.items.some(
      (it) => it.x + it.width >= rect[0] && it.x <= rect[2],
    );
    if (overlaps) {
      return line.text;
    }
  }
  return null;
}

/**
 * Parse a resume PDF upload. The buffer is consumed: pdfjs detaches its own
 * copy, and the caller (the route) zeroes the upload buffer afterwards —
 * the blueprint's "the uploaded PDF is deleted right after parsing", with
 * no file ever touching disk.
 */
export async function parseResumePdf(
  upload: Uint8Array,
): Promise<ParsedResume> {
  let raw: RawPdfPages;
  try {
    raw = await extractPdfPages(upload);
  } catch (err) {
    if (err instanceof PdfPasswordError) {
      throw new ParseUploadError('password_protected', PASSWORD_MESSAGE, 422);
    }
    if (err instanceof PdfInvalidError) {
      throw new ParseUploadError('invalid_pdf', INVALID_PDF_MESSAGE, 422);
    }
    // Rule 7 spirit: report what could not be checked, never crash.
    throw new ParseUploadError('invalid_pdf', INVALID_PDF_MESSAGE, 422);
  }

  try {
    const orders = raw.pages.map((page: ExtractedPage) => ({
      pageNumber: page.pageNumber,
      width: page.width,
      chars: page.chars,
      imageOps: page.imageOps,
      links: page.links,
      order: orderPageLines(page.items),
      strings: page.items.map((item) => item.str),
    }));

    const pages: ParsedPage[] = orders.map((po) => ({
      number: po.pageNumber,
      lines: po.order.lines.map((line) => line.text),
    }));
    const text = pages.map((page) => page.lines.join('\n')).join('\n\n');
    const totalChars = orders.reduce((sum, po) => sum + po.chars, 0);

    // Scanned / broken first (blueprint edge case): too little text means
    // there is nothing else to say about the file.
    if (totalChars < TEXTLESS_TOTAL_CHARS) {
      const anyImages = orders.some((po) => po.imageOps > 0);
      if (anyImages) {
        throw new ParseUploadError('scanned_pdf', SCANNED_TIPS, 422);
      }
      throw new ParseUploadError('invalid_pdf', EMPTY_TEXT_MESSAGE, 422);
    }

    // "Files that are not resumes are rejected early" — conservative: only
    // a long text with (almost) no resume-signal families is rejected.
    if (resumeSignalFamilies(text) <= 1 && isLongText(totalChars)) {
      throw new ParseUploadError('not_a_resume', NOT_A_RESUME_MESSAGE, 422);
    }

    // Links: annotation URL plus the visible line text under them.
    const links: ParsedLink[] = [];
    for (const po of orders) {
      for (const link of po.links) {
        links.push({
          url: link.url,
          text: matchLinkText(link.rect, po.order.lines),
          page: po.pageNumber,
        });
      }
    }

    // Warnings (blueprint: scrambled order, missing sections, odd characters).
    const warnings: ParseWarning[] = [];
    const layouts: PageLayout[] = orders.map((po) => ({
      lines: po.order.lines,
      pageWidth: po.width,
      displacement: po.order.displacement,
      itemCount: po.order.itemCount,
    }));
    if (
      layouts.some((layout) =>
        hasColumnLayout({ lines: layout.lines, pageWidth: layout.pageWidth }),
      )
    ) {
      warnings.push({
        kind: 'scrambled_order',
        message: COLUMN_LAYOUT_MESSAGE,
      });
    } else if (scrambledFraction(layouts) > SCRAMBLE_RATIO_LIMIT) {
      warnings.push({ kind: 'scrambled_order', message: DISPLACED_MESSAGE });
    }

    const missing = missingSections(text);
    if (missing.length > 0) {
      warnings.push({
        kind: 'missing_sections',
        message: `No section was found for: ${missing.join(', ')}.`,
      });
    }

    const oddCount = countOddCharacters(orders.flatMap((po) => po.strings));
    if (oddCount >= ODD_CHARACTERS_MIN) {
      warnings.push({
        kind: 'odd_characters',
        message: ODD_CHARACTERS_MESSAGE.replace('{count}', String(oddCount)),
      });
    }

    // Rule 4 spirit: everything this API returns is Zod-validated, our own
    // output included.
    return ParsedResumeSchema.parse({ pages, text, links, warnings });
  } finally {
    // v6: destroy the loading task, not the document (verified in the notes).
    await raw.destroy();
  }
}
