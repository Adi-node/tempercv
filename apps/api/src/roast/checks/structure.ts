import type {
  FindingSeverity,
  ParsedPage,
  ParseWarning,
  ProfileSection,
  RoastFinding,
} from '@tempercv/shared';
import { CORE_SECTIONS, missingSections } from '../../parse/inspect';
import type { RuleCheckInput } from './types';

/**
 * P2.1 (structural third) — the structural rule checks, pure functions:
 * page count, missing sections, parse health. No I/O, no LLM, no DB —
 * `checkStructure` reads the stored profile + parse result and returns
 * findings. The line-level checks (dates, bullets, buzzwords, typos) and
 * the evidence checks are sibling modules, not this one.
 *
 * Blueprint quotes baked into this module:
 * - "Rule checks in code: page count, missing sections, dates, bullet
 *   length, buzzwords, typos, parse health."
 * - "Judge freshers as freshers. No work experience is not a critical
 *   issue. Weigh projects, skills and education." — MISSING_KIND_SEVERITY:
 *   a missing education, skills or projects section is major; a missing
 *   experience section is minor, honest, still useful.
 * - "Report nothing when nothing is wrong. Findings per section are
 *   capped." — a clean input returns [].
 * - "Scrambled layouts become a finding: the resume does not parse
 *   cleanly."
 * - "The same resume gives the same roast." — fully deterministic: no
 *   Date.now, no randomness, no environment reads; kinds are checked in
 *   the fixed CORE_SECTIONS order, warnings in stored order.
 *
 * House rules (roast/checks/types.ts):
 * - PRIVACY: `profile.contact` is never read — contact details never
 *   enter a finding.
 * - SEVERITY: 'major' and 'minor' only; 'critical' is reserved for
 *   LLM-judged findings (P2.3).
 * - STRUCTURAL FINDINGS: quote and itemRef are null — a whole-document
 *   property or an absence has no line to highlight (finding.ts).
 * - The stored wording is NEUTRAL (one plain sentence per field); the
 *   tone layer (P2.6) rewrites it later and never re-runs analysis.
 */

/**
 * Two pages already draws a minor note: one page is the standard for
 * early-career resumes. Fewer pages than this reports nothing.
 */
export const PAGE_COUNT_MINOR = 2;

/** This many pages or more is a major formatting problem. */
export const PAGE_COUNT_MAJOR = 3;

/** The four core kinds, in the fixed reporting order (parse/inspect). */
export type CoreSection = (typeof CORE_SECTIONS)[number];

/**
 * Fresher rule per kind: "Weigh projects, skills and education" makes a
 * missing education, skills or projects section major; "No work
 * experience is not a critical issue" keeps a missing experience
 * section minor.
 */
export const MISSING_KIND_SEVERITY: Readonly<
  Record<CoreSection, FindingSeverity>
> = {
  education: 'major',
  skills: 'major',
  projects: 'major',
  experience: 'minor',
};

/** Capitalized label used inside reasons and fix directions. */
const KIND_LABEL: Readonly<Record<CoreSection, string>> = {
  education: 'Education',
  skills: 'Skills',
  projects: 'Projects',
  experience: 'Experience',
};

/** Fix direction when a kind is truly absent: add the section with X. */
const MISSING_KIND_FIX: Readonly<Record<CoreSection, string>> = {
  education:
    'Add an Education section with your degree, institution and years.',
  skills: 'Add a Skills section listing the technologies and tools you know.',
  projects:
    'Add a Projects section with two or three projects and a link for each.',
  experience:
    'Add an Experience section listing internships, part-time or volunteer work.',
};

/** structure.page_count — straight from parse.pages.length. */
function pageCountFindings(pages: ParsedPage[]): RoastFinding[] {
  const count = pages.length;
  if (count < PAGE_COUNT_MINOR) {
    // One page is the standard. (A validated parse always has at least
    // one page; a zero-page array still reports nothing, never throws.)
    return [];
  }
  const severity: FindingSeverity =
    count >= PAGE_COUNT_MAJOR ? 'major' : 'minor';
  return [
    {
      check: 'structure.page_count',
      category: 'formatting',
      severity,
      quote: null,
      itemRef: null,
      neutralReason: `The resume is ${count} pages; one page is the standard for early-career resumes.`,
      fixDirection: 'Tighten the content so the resume fits on one page.',
    },
  ];
}

/**
 * structure.missing_sections — per core kind with NO section of that
 * kind in the profile, in the fixed CORE_SECTIONS order. The raw-text
 * signal (parse/inspect.missingSections) separates two honest cases:
 * - signal present: the content seems to be there, the heading just was
 *   not recognized as a section — a formatting problem, minor.
 * - signal absent too: the section is truly missing — a
 *   missing-information problem, weighted by MISSING_KIND_SEVERITY.
 */
function missingSectionFindings(
  sections: ProfileSection[],
  text: string,
): RoastFinding[] {
  const profileKinds = new Set(sections.map((section) => section.kind));
  const noTextSignal = new Set(missingSections(text));
  const findings: RoastFinding[] = [];
  for (const kind of CORE_SECTIONS) {
    if (profileKinds.has(kind)) {
      continue;
    }
    const label = KIND_LABEL[kind];
    if (noTextSignal.has(kind)) {
      findings.push({
        check: 'structure.missing_sections',
        category: 'missing_information',
        severity: MISSING_KIND_SEVERITY[kind],
        quote: null,
        itemRef: null,
        neutralReason: `No ${label} section was found in the resume.`,
        fixDirection: MISSING_KIND_FIX[kind],
      });
    } else {
      findings.push({
        check: 'structure.missing_sections',
        category: 'formatting',
        severity: 'minor',
        quote: null,
        itemRef: null,
        neutralReason: `The resume seems to contain ${label} content, but its heading likely does not read as a standard one, so it was not recognized as a section; a clearer heading helps parsers and the profile view.`,
        fixDirection: `Use a standard heading such as "${label}".`,
      });
    }
  }
  return findings;
}

/**
 * structure.parse_health — the profile's parse warnings, one finding per
 * warning in stored order (the parse pipeline emits at most one of each
 * kind). 'missing_sections' is deliberately NOT converted: the
 * profile-based check above is authoritative, and converting both would
 * double-report the same fact. Anything the check does not recognize is
 * ignored — it never throws on its input.
 */
function parseHealthFindings(warnings: ParseWarning[]): RoastFinding[] {
  const findings: RoastFinding[] = [];
  for (const warning of warnings) {
    if (warning.kind === 'scrambled_order') {
      // "Scrambled layouts become a finding: the resume does not parse
      // cleanly." Honest and calm: the text was re-sorted here, but a
      // strict parser reading the raw stream may not be so lucky.
      findings.push({
        check: 'structure.parse_health',
        category: 'formatting',
        severity: 'major',
        quote: null,
        itemRef: null,
        neutralReason:
          "The PDF's internal text order is not its reading order (a multi-column or heavily positioned layout); strict parsers, the ATS kind, can garble it even though the text was re-sorted.",
        fixDirection: 'A single-column layout is safest for machine reading.',
      });
    } else if (warning.kind === 'odd_characters') {
      findings.push({
        check: 'structure.parse_health',
        category: 'formatting',
        severity: 'minor',
        quote: null,
        itemRef: null,
        neutralReason:
          'Text extraction produced odd glyphs or characters, which can confuse strict parsers.',
        fixDirection:
          'Re-export the PDF from its source document so the text extracts cleanly.',
      });
    }
  }
  return findings;
}

/**
 * The structural rule checks, in order: page count, then missing
 * sections (fixed kind order), then parse health (stored warning
 * order). Deterministic; a clean input returns [].
 */
export function checkStructure(input: RuleCheckInput): RoastFinding[] {
  return [
    ...pageCountFindings(input.parse.pages),
    ...missingSectionFindings(input.profile.sections, input.parse.text),
    ...parseHealthFindings(input.profile.warnings),
  ];
}
