import type { JdKeywords } from '@tempercv/shared';

/**
 * P2.8b — the job_descriptions seam (migration 0001). Blueprint:
 * "Keywords split into required and preferred, cached" — by text hash
 * per user. The stored text is contact-masked.
 */
export interface StoredJd {
  id: string;
  keywords: JdKeywords;
}

export interface JdStore {
  find(userId: string, textHash: string): Promise<StoredJd | null>;
  /** Insert, or replace the keywords of the row for this (user, hash). */
  save(
    userId: string,
    jd: { textHash: string; text: string; keywords: JdKeywords },
  ): Promise<StoredJd>;
}
