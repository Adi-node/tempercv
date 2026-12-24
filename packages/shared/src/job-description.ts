import { z } from 'zod';
import { FindingSeveritySchema } from './finding';

/**
 * P2.8b — the optional job description.
 *
 * Blueprint (Feature 1): "With a job description, keyword gaps and
 * irrelevant content are added." Blueprint (database, job_descriptions):
 * "Keywords split into required and preferred, cached".
 */

/**
 * The job_descriptions.keywords JSON. Extracted once by code
 * (roast/jd/keywords.ts); `version` names the extractor so a changed
 * vocabulary recomputes a cached row instead of trusting it.
 */
export const JdKeywordsSchema = z.object({
  version: z.string().min(1),
  required: z.array(z.string().min(1)),
  preferred: z.array(z.string().min(1)),
});
export type JdKeywords = z.infer<typeof JdKeywordsSchema>;

/**
 * The prompts/roast/relevance/v1 contract — "irrelevant content", the
 * one JD finding that needs judgment. The model returns wording and a
 * quote only: the category is fixed by code (unnecessary_content), the
 * section is found by code from the quote, and `critical` is not on
 * offer — an off-topic line never sets a resume aside by itself.
 */
export const RelevanceOutputSchema = z.object({
  findings: z.array(
    z.object({
      quote: z.string().min(1),
      severity: FindingSeveritySchema.extract(['major', 'minor']),
      reason: z.string().trim().min(1),
      fixDirection: z.string().trim().min(1),
    }),
  ),
});
export type RelevanceOutput = z.infer<typeof RelevanceOutputSchema>;
