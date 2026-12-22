import type {
  EvidenceItem,
  ParsedResume,
  ResumeProfile,
  RoastFinding,
} from '@tempercv/shared';

/**
 * P2.1 + P2.2 — the code-side roast check contract. Three pure modules
 * implement it (structure.ts, text.ts, evidence.ts), each fully
 * unit-tested; the roast run orchestration (P2.3+) reads the resume's
 * stored profile, parse_result and evidence rows and calls them.
 *
 * Blueprint rules every check obeys (Feature 1, "How the engine runs"):
 * - "Rule checks in code: page count, missing sections, dates, bullet
 *   length, buzzwords, typos, parse health."
 * - "Evidence checks in code: skills compared with project stacks and
 *   GitHub data."
 * - "Report nothing when nothing is wrong. Findings per section are
 *   capped." — a check returns [] on a clean input, and a check never
 *   speculates: it reports only what its own input shows.
 * - "Judge freshers as freshers. No work experience is not a critical
 *   issue. Weigh projects, skills and education." — severity policy
 *   baked into each check, documented at the emitting site.
 *
 * House rules binding all three modules:
 * - DETERMINISM: "The same resume gives the same roast" (blueprint). No
 *   Date.now(), no randomness, no environment reads. Iterate sections in
 *   stored order, items in stored order; equal candidates keep stable
 *   order (Array.prototype.sort is stable in Node).
 * - PRIVACY: never read `profile.contact`. Contact details live in their
 *   own field, are masked before any LLM call, and never enter a
 *   finding — quotes come from section text only.
 * - QUOTES: a finding's quote is always an exact substring of a stored
 *   item field (heading, subheading, dates or bullet) or a parsed line —
 *   never synthesized text. P2.4's quote-exists check passes them by
 *   construction.
 * - SEVERITY: the code checks emit 'major' and 'minor' only — 'critical'
 *   is reserved for LLM-judged findings (P2.3).
 */

/**
 * P2.1 — everything the rule checks read. `parse` is the retained
 * parse_result (migration 0003; kept deliberately per the P1.8
 * decision): page count comes from its pages, link lines from its links.
 * `profile` is the stored Resume Profile (sections + warnings).
 */
export interface RuleCheckInput {
  profile: ResumeProfile;
  parse: ParsedResume;
}

/**
 * P2.2 — the evidence checks additionally read the resume's evidence
 * rows exactly as the store returns them. Each row's `data` blob was
 * validated against its per-source schema at write time
 * (evidenceDataSchemaFor); a check narrows it again with the same
 * schemas and ignores any row it does not recognize — evidence problems
 * never throw.
 */
export interface EvidenceCheckInput extends RuleCheckInput {
  evidence: EvidenceItem[];
}

/** The shared signature the two P2.1 rule-check modules implement. */
export type RuleCheck = (input: RuleCheckInput) => RoastFinding[];

/** The signature the P2.2 evidence-check module implements. */
export type EvidenceCheck = (input: EvidenceCheckInput) => RoastFinding[];
