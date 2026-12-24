import { createHash } from 'node:crypto';
import { maskContactDetails } from '@tempercv/shared';
import { extractJdKeywords, JD_KEYWORDS_VERSION } from './keywords';
import type { JdStore, StoredJd } from './store';

/**
 * P2.8b — "code extracts the JD's keywords once (cached per JD)".
 * Extraction reads the text as pasted (masking would eat technology
 * names that look like domains); only the masked text is stored.
 */
export async function loadJd(
  jds: JdStore,
  userId: string,
  jdText: string,
): Promise<StoredJd> {
  const masked = maskContactDetails(jdText, null).text;
  const textHash = createHash('sha256')
    .update(masked.replace(/\s+/g, ' ').trim())
    .digest('hex');
  const cached = await jds.find(userId, textHash);
  if (cached && cached.keywords.version === JD_KEYWORDS_VERSION) return cached;
  return jds.save(userId, {
    textHash,
    text: masked,
    keywords: extractJdKeywords(jdText),
  });
}
