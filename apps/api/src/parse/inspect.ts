/**
 * P1.4 — parse inspection, pure functions: the blueprint's three parse
 * warnings plus the two early rejections. All thresholds live here,
 * documented and unit-tested; the pdfjs adapter and route are thin.
 *
 * Blueprint quotes baked into this module:
 * - "Parse warnings: Scrambled text order, missing sections, odd characters"
 * - "Scrambled layouts become a finding: the resume does not parse cleanly."
 * - "Scanned or image PDFs get a clear error with tips. OCR comes later."
 * - "Files that are not resumes are rejected early."
 */

import type { OrderedLine } from './reading-order';

/**
 * Displacement beyond this counts as "moved by the visual sort". Small
 * within-line reorders (a right-tab date emitted first) never reach it;
 * whole blocks emitted out of order always do.
 */
const DISPLACEMENT_FLOOR = 3;
/** A page needs at least this many items before its scramble ratio counts. */
const MIN_ITEMS_FOR_SCRAMBLE = 20;
/** More than 15% of items displaced => the stream order is not reading order. */
export const SCRAMBLE_RATIO_LIMIT = 0.15;

/** A gap inside a line this wide (pt) is a candidate column gutter. */
const COLUMN_GAP_MIN_PT = 30;
/** Both sides of a real column must carry substantial content. */
const COLUMN_SIDE_MIN_FRACTION = 0.18;
/** A column layout needs this many split lines, this consistently placed. */
const COLUMN_MIN_SPLIT_LINES = 8;
const COLUMN_CONSISTENCY = 0.8;

/** Fewer than 3 odd characters stays silent — a single stray glyph is noise. */
export const ODD_CHARACTERS_MIN = 3;

/** Below this many extracted characters the PDF is treated as textless. */
export const TEXTLESS_TOTAL_CHARS = 100;

/** A non-resume is only rejected when it is long enough to be sure. */
const NOT_RESUME_MIN_CHARS = 1200;

export interface PageLayout {
  lines: OrderedLine[];
  pageWidth: number;
  displacement: number[];
  itemCount: number;
}

/**
 * Fraction of items the visual sort moved beyond the floor, across all pages
 * big enough to judge. The route reports a scrambled_order warning when this
 * exceeds SCRAMBLE_RATIO_LIMIT: the PDF's internal text order is not its
 * reading order (multi-column or heavily positioned layout), and strict
 * parsers — the ATS kind — can garble it even though we re-sorted.
 */
export function scrambledFraction(pages: PageLayout[]): number {
  let moved = 0;
  let total = 0;
  for (const page of pages) {
    if (page.itemCount < MIN_ITEMS_FOR_SCRAMBLE) {
      continue;
    }
    const floor = Math.max(DISPLACEMENT_FLOOR, 0.03 * page.itemCount);
    for (const d of page.displacement) {
      if (d > floor) {
        moved += 1;
      }
    }
    total += page.itemCount;
  }
  return total === 0 ? 0 : moved / total;
}

/** Largest internal gap (pt) inside one line, with the gutter it came from. */
function widestGap(line: OrderedLine): {
  width: number;
  center: number;
  leftSpan: number;
  rightSpan: number;
} | null {
  const items = line.items;
  if (items.length < 2) {
    return null;
  }
  let best: { width: number; center: number } | null = null;
  let prevEnd = items[0].x + items[0].width;
  for (let i = 1; i < items.length; i += 1) {
    const gap = items[i].x - prevEnd;
    if (best === null || gap > best.width) {
      best = { width: gap, center: (prevEnd + items[i].x) / 2 };
    }
    prevEnd = items[i].x + items[i].width;
  }
  if (best === null || best.width <= 0) {
    return null;
  }
  const gutterStart = best.center - best.width / 2;
  return {
    width: best.width,
    center: best.center,
    leftSpan: gutterStart - line.left,
    rightSpan: line.right - (best.center + best.width / 2),
  };
}

/**
 * Detect a persistent two-column / sidebar layout on one page. Deliberately
 * high-precision: a single-column resume with right-aligned dates (tiny
 * right side) must NOT trigger it — only pages where both sides of a
 * consistent wide gutter carry real content on many lines.
 *
 * Per the blueprint this is REPORTED (a scrambled_order warning), not
 * silently re-flowed: "report bad parses as a finding".
 */
export function hasColumnLayout(page: {
  lines: OrderedLine[];
  pageWidth: number;
}): boolean {
  const minSide = COLUMN_SIDE_MIN_FRACTION * page.pageWidth;
  const minGap = Math.max(COLUMN_GAP_MIN_PT, 0.1 * page.pageWidth);
  const gaps = page.lines
    .map(widestGap)
    .filter(
      (g): g is NonNullable<ReturnType<typeof widestGap>> =>
        g !== null &&
        g.width >= minGap &&
        g.leftSpan >= minSide &&
        g.rightSpan >= minSide,
    );
  if (gaps.length < COLUMN_MIN_SPLIT_LINES) {
    return false;
  }
  // The gutters must sit at (roughly) the same x — one persistent column
  // boundary, not scattered wide tabs.
  const centers = [...gaps].sort((a, b) => a.center - b.center);
  const median = centers[Math.floor(centers.length / 2)].center;
  const tolerance = 0.1 * page.pageWidth;
  const consistent = gaps.filter(
    (g) => Math.abs(g.center - median) <= tolerance,
  ).length;
  return consistent / gaps.length >= COLUMN_CONSISTENCY;
}

/**
 * Count extraction-damaged characters in the raw item strings: replacement
 * chars, pdfjs "(cid:N)" markers (counted per marker), control characters,
 * private-use glyphs (e.g. symbol-font bullets) and line/paragraph
 * separators.
 */
export function countOddCharacters(strings: string[]): number {
  let count = 0;
  for (const str of strings) {
    count += (str.match(/\(cid:\d+\)/g) ?? []).length;
    for (const ch of str) {
      const code = ch.codePointAt(0) as number;
      const odd =
        code === 0xfffd ||
        (code >= 0xe000 && code <= 0xf8ff) ||
        (code >= 0x2028 && code <= 0x2029) ||
        code <= 0x08 ||
        code === 0x0b ||
        code === 0x0c ||
        (code >= 0x0e && code <= 0x1f) ||
        (code >= 0x7f && code <= 0x9f);
      if (odd) {
        count += 1;
      }
    }
  }
  return count;
}

/** The four sections a resume text is expected to show somewhere. */
export const CORE_SECTIONS = [
  'education',
  'skills',
  'projects',
  'experience',
] as const;

const SECTION_PATTERNS: Readonly<
  Record<(typeof CORE_SECTIONS)[number], RegExp>
> = {
  // Word-boundary guards: "be" never matches "B.E" (the dot is required).
  education:
    /\b(education|university|college|institute|school|b\.tech|b\.e\b\.?|b\.sc\b\.?|m\.tech|bachelor|master'?s?|c?gpa)\b/i,
  skills: /\b(skills?|technolog(?:y|ies)|tech stack|tools)\b/i,
  projects: /\bprojects?\b/i,
  experience: /\b(experience|internships?|intern\b|employment|work history)\b/i,
};

/** Which of the four core sections are missing from the extracted text. */
export function missingSections(text: string): string[] {
  return CORE_SECTIONS.filter(
    (section) => !SECTION_PATTERNS[section].test(text),
  );
}

/**
 * Non-resume rejection score: how many distinct resume-signal families the
 * text hits (0–4). The route rejects when the score is ≤ 1 AND the text is
 * long — conservative, because a real resume wrongly rejected is far worse
 * than a stray document that slips through and gets roasted.
 */
const SIGNAL_FAMILIES: RegExp[] = [
  // Section headings, including the "Objective/Summary" openers.
  /\b(education|skills?|experience|projects?|internships?|certifications?|achievements?|awards?|objective|qualifications?|summary)\b/i,
  // Academic history words.
  /\b(university|college|institute|school|b\.tech|b\.e\b\.?|b\.sc\b\.?|m\.tech|bachelor|master'?s?|c?gpa)\b/i,
  // Words that appear on resumes and almost nowhere else.
  /\b(resume|curriculum vitae|portfolio|github|linkedin|references)\b/i,
  // Contact labels.
  /\b(email|e-mail|phone|mobile)\b/i,
];

export function resumeSignalFamilies(text: string): number {
  return SIGNAL_FAMILIES.filter((pattern) => pattern.test(text)).length;
}

/** A text long enough to be confidently judged "not a resume". */
export function isLongText(chars: number): boolean {
  return chars > NOT_RESUME_MIN_CHARS;
}
