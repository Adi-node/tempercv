import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProfileSectionKind } from '@tempercv/shared';

/**
 * P1.5 — versioned prompt files (locked stack: "Prompts: versioned files
 * under apps/api/prompts/ — never inline prompt strings. Bump PROMPT_VERSION
 * to bust caches"). The directory name IS the version: bumping
 * PROMPT_VERSIONS.profile to 'v2' makes the loader read v2.md, and future
 * cache keys pick the new version up without touching call sites.
 *
 * P2.3 adds the per-section roast rubrics, one file per section kind:
 * prompts/roast/<kind>/v1.md (blueprint: "Section analysis: one LLM call
 * per section, in parallel, each with a written rubric tuned for
 * freshers"). The `satisfies` below makes the compiler enforce the full
 * set — a new ProfileSectionKind without a rubric file fails the type
 * check, not a runtime call. P2.5 adds prompts/roast/verdict/v1.md —
 * engine step 6, "One LLM call writes the verdict and the strengths".
 *
 * Each file is the SYSTEM prompt of its call; the user message is composed
 * by code (the masked data wrapped in markers) so no prompt string lives in
 * TS and the data boundary is always drawn by code, never by the model.
 */

const PROMPTS_ROOT = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** One version per roast rubric — bump a rubric's version independently. */
export const ROAST_PROMPT_VERSIONS = {
  'roast/education': 'v1',
  'roast/projects': 'v1',
  'roast/skills': 'v1',
  'roast/experience': 'v1',
  'roast/awards': 'v1',
  'roast/certifications': 'v1',
  'roast/other': 'v1',
  // P2.5 — engine step 6, "One LLM call writes the verdict and the
  // strengths". Beside the seven per-section rubrics, same rule set.
  'roast/verdict': 'v1',
  // P2.6 — engine step 7, the tone layer (gentle/savage rewrites).
  'roast/tone': 'v1',
  // P2.8b — "irrelevant content", only when a job description is given.
  'roast/relevance': 'v1',
} as const satisfies Record<
  | RoastPromptKind
  | RoastVerdictPromptKind
  | RoastTonePromptKind
  | RoastRelevancePromptKind,
  string
>;

export const PROMPT_VERSIONS = {
  profile: 'v1',
  // P3.3 — rewrite one bullet from real facts only.
  // v3 (P3.5) adds FIX REQUESTED; v4 (P3.6) adds the style guard.
  'improve/bullet': 'v4',
  // P3.5 — headline or summary, and the explanation of a tailored copy.
  'improve/headline': 'v2',
  'improve/tailor': 'v1',
  // P3.4 — even out a section's rewrites, adding nothing.
  'improve/section': 'v2',
  ...ROAST_PROMPT_VERSIONS,
} as const;

export type PromptKind = keyof typeof PROMPT_VERSIONS;

/** The rubric prompt kinds: one per profile section kind. */
export type RoastPromptKind = `roast/${ProfileSectionKind}`;

/** P2.5 — the verdict + strengths prompt kind (not a section rubric). */
export type RoastVerdictPromptKind = 'roast/verdict';

/** P2.6 — the tone-rewrite prompt kind (not a section rubric). */
export type RoastTonePromptKind = 'roast/tone';

/** P2.8b — the job-description relevance prompt kind. */
export type RoastRelevancePromptKind = 'roast/relevance';

/** Map a section kind onto its rubric prompt kind. */
export function roastPromptKind(kind: ProfileSectionKind): RoastPromptKind {
  return `roast/${kind}`;
}

export function promptVersion(kind: PromptKind): string {
  return PROMPT_VERSIONS[kind];
}

/** Load a prompt file. Throws loudly if it is missing — fail fast. */
export function loadPrompt(kind: PromptKind): string {
  const path = join(PROMPTS_ROOT, kind, `${PROMPT_VERSIONS[kind]}.md`);
  const text = readFileSync(path, 'utf8');
  if (!text.trim()) {
    throw new Error(`prompt file is empty: ${path}`);
  }
  return text;
}

/**
 * P2.7 — the prompt version that keys the roast cache (blueprint:
 * "Results are cached by a hash of the resume, the job description and
 * the prompt version"). Every prompt that shapes the NEUTRAL stored
 * analysis counts — the seven rubrics and the verdict. The tone prompt
 * is deliberately excluded: tones are stored beside the neutral
 * analysis, so bumping the tone prompt must not bust cached roasts.
 * The relevance prompt counts only when a job description is given, so
 * a roast without one keeps the key it had before JD support.
 */
export function roastAnalysisPromptVersion(
  opts: { jd?: boolean } = {},
): string {
  return (
    Object.keys(ROAST_PROMPT_VERSIONS) as (keyof typeof ROAST_PROMPT_VERSIONS)[]
  )
    .filter((k) => k !== 'roast/tone' && (opts.jd || k !== 'roast/relevance'))
    .sort()
    .map((k) => `${k}@${ROAST_PROMPT_VERSIONS[k]}`)
    .join(',');
}
