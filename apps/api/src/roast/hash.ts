import { createHash } from 'node:crypto';
import type { ProfileSection } from '@tempercv/shared';

/**
 * P2.7 — the roast cache key. Blueprint: "Results are cached by a hash
 * of the resume, the job description and the prompt version."
 *
 * - resume = the stored SECTIONS only. Contact is never hashed (it is
 *   never analyzed, and a hash must not become a contact fingerprint).
 * - job description = normalized text (whitespace-collapsed), or none.
 * - prompt version = roastAnalysisPromptVersion() (tone excluded).
 * - tone is NOT part of the key: tones are stored beside the neutral
 *   analysis (blueprint engine step 7).
 *
 * Pure and deterministic: same inputs, same hash; JSON key order is
 * fixed by the stored section shape, and a field separator prevents
 * ambiguous concatenation.
 */
export function computeRoastInputHash(input: {
  sections: ProfileSection[];
  jdText: string | null;
  promptVersion: string;
  /** P3.9 — entry links of an edited version; the sections above omit them. */
  links?: string[][];
}): string {
  const jd = input.jdText?.replace(/\s+/g, ' ').trim() ?? '';
  const h = createHash('sha256');
  h.update(JSON.stringify(input.sections));
  h.update('\u0000');
  h.update(jd);
  h.update('\u0000');
  h.update(input.promptVersion);
  if (input.links !== undefined) {
    h.update('\u0000');
    h.update(JSON.stringify(input.links));
  }
  return h.digest('hex');
}
