import type {
  FindingCategory,
  FindingSeverity,
  ProfileItem,
  ProfileSection,
  Rating,
  ReportFinding,
  RoastFinding,
  RoastRatings,
  RoastReport,
  RoastReportInput,
} from '@tempercv/shared';
import { renderSectionText } from './analyze';

/**
 * P2.4 — the validation + ratings report stage. Pure code: no I/O, no
 * LLM, no DB, no Date, no randomness — "The same resume gives the same
 * roast" holds by construction. `buildRoastReport` turns the raw
 * engine output (P2.1/P2.2 code findings + P2.3 per-section findings)
 * into the final report; queue wiring, persistence and routes belong
 * to later steps.
 *
 * Blueprint quotes baked into this module:
 * - "Validation in code: every quote must exist in the resume,
 *   duplicates are merged and the top 3 are picked by severity."
 * - "Category ratings are Impact, Clarity, Relevance and Structure,
 *   each Weak, OK or Strong. Code computes them from the severity of
 *   the findings."
 * - "Report nothing when nothing is wrong. Findings per section are
 *   capped." — clean input yields the empty all-Strong report.
 *
 * Golden rule: "Ratings are computed by code from findings, never
 * chosen by the LLM." — every Weak/OK/Strong below is derived from the
 * FINAL surviving findings, so what the report shows is what scored
 * it.
 *
 * House rules:
 * - QUOTES: only the section-analysis findings are existence-checked,
 *   per rendered LINE, whitespace-collapsed. Code-check quotes are
 *   exact substrings of stored fields or parsed lines BY CONSTRUCTION
 *   (roast/checks/types.ts) and pass untouched — re-checking them
 *   would drop true findings on a rendering nuance the checks never
 *   promised to match.
 * - ORDER: the canonical input order is all codeFindings (array
 *   order), then each sectionFindings pair (pair order, findings in
 *   array order). Every sort tie-breaks on that order, so equal
 *   severities keep stable positions; the caller's arrays are never
 *   sorted or mutated.
 * - PRIVACY: no finding text is logged here — stats are counts only,
 *   and the RangeError message carries indexes, never finding text.
 */

/** Blueprint: "Findings per section are capped." The cap itself. */
export const ROAST_PER_SECTION_CAP = 5;

/** Lower rank = more severe: critical(0) > major(1) > minor(2). */
const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 0,
  major: 1,
  minor: 2,
};

/**
 * Blueprint: "Category ratings are Impact, Clarity, Relevance and
 * Structure" — which finding categories feed which dimension. A
 * category may feed two dimensions (content -> impact + clarity) and a
 * dimension may be fed by two categories (impact <- content +
 * evidence; structure <- formatting + missing_information).
 */
const DIMENSION_FEEDS: Readonly<
  Record<keyof RoastRatings, ReadonlyArray<FindingCategory>>
> = {
  impact: ['content', 'evidence'],
  clarity: ['content', 'errors'],
  relevance: ['unnecessary_content'],
  structure: ['formatting', 'missing_information'],
};

/** One finding moving through the pipeline, plus its resolved home. */
interface WorkingFinding {
  finding: RoastFinding;
  /**
   * The section index the finding resolved to, or null = global (a
   * structural finding, or one whose itemRef points at no stored
   * item). Stage 2 owns the value; later stages only read it.
   */
  sectionIndex: number | null;
  /** Position in the canonical input order — the stable sort key. */
  canonicalIndex: number;
}

/**
 * The quote normalization both sides of the existence check use: trim,
 * then collapse every whitespace run (spaces, tabs, newlines) to one
 * space. Character-for-character quotes pass untouched; only
 * whitespace drift is forgiven.
 */
function normalizeWs(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** The four fields a quote can live in — the same set analyze.ts maps. */
function fieldsOf(item: ProfileItem): string[] {
  return [
    ...(item.heading !== null ? [item.heading] : []),
    ...(item.subheading !== null ? [item.subheading] : []),
    ...(item.dates !== null ? [item.dates] : []),
    ...item.bullets,
  ];
}

/**
 * Golden rule 2, the code side: does the quote exist in the section's
 * rendered text? Per LINE — the whitespace-collapsed quote must be a
 * substring of some whitespace-collapsed rendered line, so a quote
 * spanning two rendered lines fails by design, and an empty quote
 * fails outright.
 */
function quoteExistsInSection(section: ProfileSection, quote: string): boolean {
  const normalizedQuote = normalizeWs(quote);
  if (normalizedQuote === '') {
    return false;
  }
  return renderSectionText(section)
    .split('\n')
    .some((line) => normalizeWs(line).includes(normalizedQuote));
}

/**
 * Stage 2 for codeFindings: resolve an itemRef onto a section index.
 * Item ids are per-section counters (`${kind}:${n}`, profile/build.ts),
 * so two same-kind sections can both hold e.g. `education:1` — the
 * itemRef alone is ambiguous. The quote disambiguates: prefer the
 * first section holding an item with the id WHOSE OWN FIELDS contain
 * the quote as a raw substring; fall back to the first section holding
 * the id at all; no id anywhere -> null (global).
 */
function resolveCodeFindingSection(
  sections: ProfileSection[],
  itemRef: string,
  quote: string | null,
): number | null {
  let firstWithId: number | null = null;
  for (const [index, section] of sections.entries()) {
    for (const item of section.items) {
      if (item.id !== itemRef) {
        continue;
      }
      if (firstWithId === null) {
        firstWithId = index;
      }
      if (quote === null || fieldsOf(item).some((f) => f.includes(quote))) {
        return index;
      }
    }
  }
  return firstWithId;
}

/**
 * The duplicate key (stage 3): same resolved section AND same non-null
 * itemRef AND same category — and, within that key, overlapping quotes
 * (`sameProblem`): two different lines of one item are two problems. Global findings (null section) and
 * item-less findings (null itemRef) are never mergeable, so their key
 * is null. '\u0000' cannot appear in a profile item id, so the triple
 * cannot collide.
 */
function mergeKeyOf(entry: WorkingFinding): string | null {
  const { finding, sectionIndex } = entry;
  if (sectionIndex === null || finding.itemRef === null) {
    return null;
  }
  return `${sectionIndex}\u0000${finding.itemRef}\u0000${finding.category}`;
}

/**
 * Are two findings of one item and category the same problem? Yes when
 * their quotes overlap. A missing fact is also one problem however two
 * different stages anchor it ("no dates": heading here, bullet there).
 */
function sameProblem(a: RoastFinding, b: RoastFinding): boolean {
  if (a.category === 'missing_information' && a.check !== b.check) return true;
  const qa = normalizeWs(a.quote ?? '');
  const qb = normalizeWs(b.quote ?? '');
  if (qa === '' || qb === '') return qa === qb;
  return qa.includes(qb) || qb.includes(qa);
}

/** Most severe first; ties keep canonical input order. */
function bySeverityStable(a: WorkingFinding, b: WorkingFinding): number {
  return (
    SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] ||
    a.canonicalIndex - b.canonicalIndex
  );
}

/**
 * P2.8 — the read path's "top 3 are picked by severity": the stored
 * findings ARE the final canonical order, so this is exactly stage 5
 * recomputed at read time (P2.4's deliberate decision: topFindings is
 * not a column). Fewer than three (or none) is honest: all of them.
 * Generic over the finding shape because only severity and input
 * order decide the pick.
 */
export function pickTopFindings<T extends { severity: FindingSeverity }>(
  findings: ReadonlyArray<T>,
): T[] {
  return [...findings]
    .map((finding, canonicalIndex) => ({ finding, canonicalIndex }))
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] ||
        a.canonicalIndex - b.canonicalIndex,
    )
    .slice(0, 3)
    .map((entry) => entry.finding);
}

/**
 * P2.8b — a keyword gap is filed under missing_information (the P2.1
 * mapping) but it says the resume does not match the JOB, so it scores
 * Relevance, not Structure.
 */
function feeds(finding: RoastFinding, dimension: keyof RoastRatings): boolean {
  if (finding.check === 'jd.keyword_gaps') {
    return dimension === 'relevance';
  }
  return DIMENSION_FEEDS[dimension].includes(finding.category);
}

/**
 * Stage 6 — one dimension's Weak/OK/Strong from the FINAL surviving
 * findings: Strong when nothing feeds it, OK when only minor findings
 * feed it, Weak when any feeding finding is major or critical.
 */
function ratingFor(
  finalEntries: ReadonlyArray<WorkingFinding>,
  dimension: keyof RoastRatings,
): Rating {
  let fed = false;
  let fedByMajorOrCritical = false;
  for (const { finding } of finalEntries) {
    if (!feeds(finding, dimension)) {
      continue;
    }
    fed = true;
    if (finding.severity !== 'minor') {
      fedByMajorOrCritical = true;
    }
  }
  if (!fed) {
    return 'strong';
  }
  return fedByMajorOrCritical ? 'weak' : 'ok';
}

/** Stage 7 — a final finding as the report emits it: null quote -> ''. */
function toReportFinding(finding: RoastFinding): ReportFinding {
  return { ...finding, quote: finding.quote ?? '' };
}

export function buildRoastReport(input: RoastReportInput): RoastReport {
  const sections = input.sections;

  // Stage 1a — every pair's sectionIndex must map onto a stored
  // section. A wrong index is a programming error that would silently
  // misattribute findings, so it fails loudly BEFORE any finding is
  // processed.
  for (const [pairIndex, pair] of input.sectionFindings.entries()) {
    if (pair.sectionIndex < 0 || pair.sectionIndex >= sections.length) {
      throw new RangeError(
        `sectionFindings[${pairIndex}].sectionIndex is ${pair.sectionIndex}, but the report input has ${sections.length} section(s) — findings must map onto a stored section`,
      );
    }
  }

  // Canonical order, part 1: the code findings, untouched whatever
  // their quote (trust by construction, roast/checks/types.ts), each
  // resolved to its section (or global) by itemRef.
  const working: WorkingFinding[] = [];
  for (const finding of input.codeFindings) {
    working.push({
      finding,
      sectionIndex:
        finding.itemRef === null
          ? null
          : resolveCodeFindingSection(sections, finding.itemRef, finding.quote),
      canonicalIndex: working.length,
    });
  }

  // Canonical order, part 2: the section-analysis findings, each quote
  // checked against its own section's rendered lines. A failing quote
  // drops the WHOLE finding and counts; survivors keep their original
  // quote text, unnormalized. (The section-analysis contract always
  // carries a quote — a null here normalizes to empty and is dropped
  // the same way, never persisted.)
  let droppedQuotes = 0;
  for (const pair of input.sectionFindings) {
    const section = sections[pair.sectionIndex];
    for (const finding of pair.findings) {
      if (!quoteExistsInSection(section, finding.quote ?? '')) {
        droppedQuotes += 1;
        continue;
      }
      working.push({
        finding,
        // A section finding's home is its pair's section, period —
        // itemRef is a merge key only, never re-derived here.
        sectionIndex: pair.sectionIndex,
        canonicalIndex: working.length,
      });
    }
  }

  // Stage 3 — duplicate merge in canonical order. Duplicates share a
  // resolved section, a non-null itemRef and a category; the most
  // severe survives (a tie keeps the earlier), keeping its own quote,
  // reason and fix direction; every absorbed finding is counted.
  const kept: WorkingFinding[] = [];
  const slotsByKey = new Map<string, number[]>();
  let mergedDuplicates = 0;
  for (const entry of working) {
    const key = mergeKeyOf(entry);
    if (key === null) {
      kept.push(entry);
      continue;
    }
    const slots = slotsByKey.get(key) ?? [];
    const slot = slots.find((i) => sameProblem(kept[i].finding, entry.finding));
    if (slot === undefined) {
      slotsByKey.set(key, [...slots, kept.length]);
      kept.push(entry);
      continue;
    }
    const survivor = kept[slot];
    if (
      SEVERITY_RANK[entry.finding.severity] <
      SEVERITY_RANK[survivor.finding.severity]
    ) {
      // A later, more severe duplicate takes over the earlier slot —
      // the earlier one becomes the absorbed finding.
      kept[slot] = entry;
    }
    mergedDuplicates += 1;
  }

  // Stage 4 — the per-section cap. Globals are never capped (the
  // blueprint caps per section; the code checks bound their own
  // counts); within one section the most severe survive, ties keeping
  // canonical input order.
  const bySection = new Map<number, WorkingFinding[]>();
  for (const entry of kept) {
    if (entry.sectionIndex !== null) {
      const list = bySection.get(entry.sectionIndex);
      if (list === undefined) {
        bySection.set(entry.sectionIndex, [entry]);
      } else {
        list.push(entry);
      }
    }
  }
  const cappedAway = new Set<WorkingFinding>();
  let cappedFindings = 0;
  for (const list of bySection.values()) {
    if (list.length <= ROAST_PER_SECTION_CAP) {
      continue;
    }
    const mostSevereFirst = [...list].sort(bySeverityStable);
    for (const entry of mostSevereFirst.slice(ROAST_PER_SECTION_CAP)) {
      cappedAway.add(entry);
      cappedFindings += 1;
    }
  }
  // The final list stays in canonical input order — the cap removes
  // entries, it never reorders them.
  const finalEntries = kept.filter((entry) => !cappedAway.has(entry));

  // Stage 5 — "the top 3 are picked by severity": the final list
  // stably sorted most-severe-first, cut at three. Fewer than three
  // (or none) is honest: all of them.
  const topFindings: ReportFinding[] = [...finalEntries]
    .sort(bySeverityStable)
    .slice(0, 3)
    .map((entry) => toReportFinding(entry.finding));

  // Stage 6 — ratings from the FINAL surviving findings, never chosen
  // by the LLM: what the report shows is what scored it.
  const ratings: RoastRatings = {
    impact: ratingFor(finalEntries, 'impact'),
    clarity: ratingFor(finalEntries, 'clarity'),
    relevance: ratingFor(finalEntries, 'relevance'),
    structure: ratingFor(finalEntries, 'structure'),
  };

  return {
    ratings,
    topFindings,
    // Stage 7 — the final list in canonical input order, with null
    // quotes mapped to '' (the UI reads '' as "no line to highlight").
    findings: finalEntries.map((entry) => toReportFinding(entry.finding)),
    stats: { droppedQuotes, mergedDuplicates, cappedFindings },
  };
}
