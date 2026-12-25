/**
 * P3.8 — the parse-back test.
 *
 * Blueprint: "Parse-back test: after export, our own parser reads the PDF and
 * checks that every section is found." The expected headings come from the
 * exported HTML itself ("Preview and PDF use the same HTML and CSS template"),
 * so hidden sections are never expected. A check that cannot run is reported,
 * never thrown: it must not block the export. Nothing here logs.
 */

import type { ParseBack } from '@tempercv/shared';
import { ParseUploadError, parseResumePdf } from '../parse/parse-resume';

/** A long heading may wrap onto this many lines. */
const MAX_HEADING_LINES = 3;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** The visible text of every <h2>, in order. An empty heading prints nothing. */
function headingsOf(html: string): string[] {
  return Array.from(html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/g), (match) =>
    (match[1] as string)
      // The template escapes "<" and ">" in all data, so this only meets tags.
      .replace(/<[^>]*>/g, '')
      // One pass, so "&amp;lt;" stays the "&lt;" the user typed.
      .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] as string)
      .trim(),
  ).filter((heading) => key(heading) !== '');
}

/**
 * What survives PDF extraction: ligatures are unfolded (NFKC), case is folded
 * (CSS uppercases headings; upper-then-lower also folds "ß" to "ss"), and all
 * spacing is dropped (letter spacing, wrapped lines, invisible characters).
 */
function key(text: string): string {
  return text
    .normalize('NFKC')
    .toUpperCase()
    .toLowerCase()
    .replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '');
}

/**
 * Which headings have their own line (or wrapped run of lines), in document
 * order. It takes the largest such set rather than the first hit, so one
 * missing heading never drags the later ones down with it.
 */
function matchHeadings(headings: string[], lines: string[]): boolean[] {
  const wanted = headings.map(key);
  /** spans[j]: key of each run of lines starting at j, mapped to its length. */
  const spans = lines.map((_, j) => {
    const runs = new Map<string, number>();
    for (let n = 1; n <= MAX_HEADING_LINES && j + n <= lines.length; n += 1) {
      const run = key(lines.slice(j, j + n).join(''));
      if (!runs.has(run)) runs.set(run, n);
    }
    return runs;
  });

  // best[i][j]: most headings from i on that fit into the lines from j on.
  const best = Array.from({ length: wanted.length + 1 }, () =>
    new Array<number>(lines.length + 1).fill(0),
  );
  const at = (i: number, j: number): number => best[i]?.[j] ?? 0;
  const taking = (i: number, j: number): number => {
    const length = spans[j]?.get(wanted[i] as string);
    return length === undefined ? -1 : 1 + at(i + 1, j + length);
  };
  for (let i = wanted.length - 1; i >= 0; i -= 1) {
    for (let j = lines.length - 1; j >= 0; j -= 1) {
      (best[i] as number[])[j] = Math.max(
        at(i + 1, j),
        at(i, j + 1),
        taking(i, j),
      );
    }
  }

  const found = wanted.map(() => false);
  let i = 0;
  let j = 0;
  while (i < wanted.length && j < lines.length) {
    // On a tie the earlier heading takes the line.
    if (taking(i, j) === at(i, j)) {
      found[i] = true;
      j += spans[j]?.get(wanted[i] as string) as number;
      i += 1;
    } else if (at(i, j + 1) === at(i, j)) {
      j += 1;
    } else {
      i += 1;
    }
  }
  return found;
}

export async function checkParseBack(
  pdf: Uint8Array,
  html: string,
  parse: typeof parseResumePdf = parseResumePdf,
): Promise<ParseBack> {
  let headings: string[] = [];
  try {
    headings = headingsOf(html);
    const parsed = await parse(pdf);
    const found = matchHeadings(
      headings,
      parsed.pages.flatMap((page) => page.lines),
    );
    const missing = headings.filter((_, i) => !found[i]);
    return {
      status: missing.length === 0 ? 'passed' : 'failed',
      total: headings.length,
      found: headings.length - missing.length,
      missing,
      message: null,
    };
  } catch (err) {
    // A rejection is a result: our parser would turn this file away.
    const rejected = err instanceof ParseUploadError;
    return {
      status: rejected ? 'failed' : 'unchecked',
      total: headings.length,
      found: 0,
      missing: rejected ? headings : [],
      message: rejected ? err.message : null,
    };
  }
}
