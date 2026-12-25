import { z } from 'zod';
import type { ProfileSection } from './profile';

/**
 * P3.3 — improve one bullet.
 *
 * Blueprint (Feature 2): "Open a section. Improve one bullet with a click" /
 * "Review each suggestion: Accept, Reject or Try another." / "When a number
 * is missing, the suggestion carries a question and a placeholder. The
 * user's answer is written straight into the bullet and the profile." /
 * "Every suggestion lists the facts it used." / "If the user edits a bullet
 * while a suggestion is pending, the suggestion is marked stale."
 */

export const DAILY_SUGGESTION_LIMIT = 20;
export const ANSWER_MAX_LENGTH = 100;

export const SuggestionQuestionSchema = z.object({
  placeholder: z.string().trim().min(1),
  question: z.string().trim().min(1),
});
export type SuggestionQuestion = z.infer<typeof SuggestionQuestionSchema>;

/** The prompts/improve/bullet contract. */
export const BulletSuggestionOutputSchema = z.object({
  suggestedText: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  factsUsed: z.array(z.string()),
  questions: z.array(SuggestionQuestionSchema),
});
export type BulletSuggestionOutput = z.infer<
  typeof BulletSuggestionOutputSchema
>;

export const SuggestionStatusSchema = z.enum([
  'pending',
  'accepted',
  'rejected',
  'stale',
]);
export type SuggestionStatus = z.infer<typeof SuggestionStatusSchema>;

export const SuggestionSchema = z.object({
  id: z.uuid(),
  /** The item holding the bullet; with originalText it names the bullet. */
  targetRef: z.string().min(1),
  originalText: z.string(),
  suggestedText: z.string().min(1),
  reason: z.string(),
  factsUsed: z.array(z.string()),
  questions: z.array(SuggestionQuestionSchema),
  status: SuggestionStatusSchema,
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const SuggestionStateResponseSchema = z.object({
  /** The open suggestions: one bullet's, or a section's list of changes. */
  suggestions: z.array(SuggestionSchema),
  used: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});
export type SuggestionStateResponse = z.infer<
  typeof SuggestionStateResponseSchema
>;

export const CreateSuggestionRequestSchema = z.object({
  itemId: z.string().min(1),
  bullet: z.string().trim().min(1).max(2000),
  /** "Fix a finding": the roast finding whose fix direction goes along. */
  findingId: z.uuid().optional(),
});
export type CreateSuggestionRequest = z.infer<
  typeof CreateSuggestionRequestSchema
>;

export const AcceptSuggestionRequestSchema = z.object({
  /** Keyed by placeholder; an unanswered one stays in the bullet. */
  answers: z.record(z.string(), z.string().max(ANSWER_MAX_LENGTH)),
});
export type AcceptSuggestionRequest = z.infer<
  typeof AcceptSuggestionRequestSchema
>;

export const AcceptSuggestionResponseSchema = z.object({
  /** The bullet as it should now read. */
  text: z.string().min(1),
});
export type AcceptSuggestionResponse = z.infer<
  typeof AcceptSuggestionResponseSchema
>;

export interface BulletPosition {
  section: number;
  item: number;
  bullet: number;
}

/** P3.4 — improve a whole section. */
export const ImproveSectionRequestSchema = z.object({
  /** Position of the section; its title guards against a reorder. */
  section: z.number().int().nonnegative(),
  title: z.string(),
});
export type ImproveSectionRequest = z.infer<typeof ImproveSectionRequestSchema>;

/** The prompts/improve/section contract: only the lines it reworded. */
export const ConsistencyOutputSchema = z.object({
  changes: z.array(z.object({ id: z.string(), text: z.string() })),
});

/** The server-sent events of a section run. */
export const SectionRunEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    done: z.number().int().nonnegative(),
    total: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('done'),
    state: SuggestionStateResponseSchema,
    /** What could not be done, in plain words. */
    note: z.string().nullable(),
  }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type SectionRunEvent = z.infer<typeof SectionRunEventSchema>;

/** Find a bullet by its item and exact text; null when it was edited away. */
export function locateBullet(
  sections: ProfileSection[],
  itemId: string,
  text: string,
): BulletPosition | null {
  for (const [s, section] of sections.entries()) {
    for (const [i, item] of section.items.entries()) {
      if (item.id !== itemId) continue;
      const b = item.bullets.indexOf(text);
      if (b >= 0) return { section: s, item: i, bullet: b };
    }
  }
  return null;
}
