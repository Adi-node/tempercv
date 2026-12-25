import { z } from 'zod';
import { VersionSummarySchema } from './editor';
import { ProfileSectionSchema } from './profile';
import { ROAST_JD_MAX_LENGTH } from './roast-run';

/**
 * P3.5 — the Improver's other workflows.
 *
 * Blueprint (Feature 2):
 * | Skills cleanup      | Mostly code | Aliases merged, duplicates removed,
 * |                     |             | skills grouped, unproven skills flagged
 * | Headline or summary | LLM         | Short text based only on the profile
 * | Tailor for job      | Code scores relevance, one LLM call explains | A new
 * |                     |             | version with projects and bullets
 * |                     |             | reordered, plus suggestions
 */

export const SkillsCleanupSectionSchema = z.object({
  /** Position of the skills section in the version. */
  section: z.number().int().nonnegative(),
  /** As stored; the editor applies `after` only while this still matches. */
  before: ProfileSectionSchema,
  after: ProfileSectionSchema,
  /** What changed, one plain sentence each. */
  changes: z.array(z.string()),
  /** Skills no project, role or repository shows. Flagged, never removed. */
  unproven: z.array(z.string()),
});
export type SkillsCleanupSection = z.infer<typeof SkillsCleanupSectionSchema>;

export const SkillsCleanupResponseSchema = z.object({
  sections: z.array(SkillsCleanupSectionSchema),
});
export type SkillsCleanupResponse = z.infer<typeof SkillsCleanupResponseSchema>;

/** A summary or headline, written from the resume's own lines only. */
export const HeadlineKindSchema = z.enum(['headline', 'summary']);
export type HeadlineKind = z.infer<typeof HeadlineKindSchema>;

export const HeadlineRequestSchema = z.object({
  kind: HeadlineKindSchema,
  /** Texts already shown, for "Try another". */
  previous: z.array(z.string().max(600)).max(5),
});
export type HeadlineRequest = z.infer<typeof HeadlineRequestSchema>;

/** The prompts/improve/headline contract. */
export const HeadlineOutputSchema = z.object({
  text: z.string().trim().min(1),
  factsUsed: z.array(z.string()),
});

export const HeadlineResponseSchema = z.object({
  text: z.string().min(1).max(600),
  factsUsed: z.array(z.string()),
  used: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});
export type HeadlineResponse = z.infer<typeof HeadlineResponseSchema>;

export const TailorRequestSchema = z.object({
  jdText: z.string().trim().min(1).max(ROAST_JD_MAX_LENGTH),
});
export type TailorRequest = z.infer<typeof TailorRequestSchema>;

/** The prompts/improve/tailor contract: code did the work, this explains it. */
export const TailorExplanationSchema = z.object({
  explanation: z.string().trim().min(1).max(800),
});

export const TailorResponseSchema = z.object({
  version: VersionSummarySchema,
  explanation: z.string().min(1),
  /** What the code reordered, one sentence each. */
  moves: z.array(z.string()),
  /** JD keywords the resume shows, and those it does not. */
  matched: z.array(z.string()),
  missing: z.array(z.string()),
});
export type TailorResponse = z.infer<typeof TailorResponseSchema>;
