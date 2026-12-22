import type {
  EvidenceItem,
  EvidenceSource,
  EvidenceSourceStatus,
} from '@tempercv/shared';

/**
 * P1.6 — the evidence_items persistence seam, same convention as the
 * P1.3 AuthStore: the pg implementation is real, the in-memory one keeps
 * tests off Postgres (the P1.2 test convention — DB behavior is proven by
 * the live smoke run instead).
 *
 * Blueprint DB design: evidence_items holds "id, resume_id, source, kind,
 * data (JSON), fetched_at — GitHub, LeetCode, Codeforces only". Every
 * item is tagged with its source (the CHECK constraint from 0001) and
 * its data blob has already passed the matching shared schema at write
 * time (evidenceDataSchemaFor).
 */

/**
 * One item as the write path hands it in — the caller (the job handler)
 * has already validated `data` against the per-source schema; the store
 * only assigns id and fetched_at.
 */
export interface EvidenceItemInput {
  kind: string;
  data: unknown;
}

export interface EvidenceStore {
  /**
   * Store the rows a fetch produced for one source. Deletes that
   * source's previous rows for the resume first, so a pg-boss retry or a
   * Refresh click can never duplicate evidence.
   */
  replaceSourceItems(
    resumeId: string,
    source: EvidenceSource,
    items: EvidenceItemInput[],
  ): Promise<EvidenceItem[]>;

  /** The resume's rows, ordered oldest first (stable for the UI list). */
  listForResume(resumeId: string): Promise<EvidenceItem[]>;

  /**
   * One honest "could not be checked" row for a source whose job died
   * before any fetcher result existed (the dead-letter path).
   */
  insertFetchError(
    resumeId: string,
    source: EvidenceSource,
    status: EvidenceSourceStatus,
  ): Promise<void>;
}
