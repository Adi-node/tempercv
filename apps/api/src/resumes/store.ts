import type { ParsedResume } from '@tempercv/shared';

/**
 * The resumes persistence seam, same convention as the P1.3 AuthStore:
 * the pg implementation is real, the in-memory one keeps route tests off
 * Postgres (the P1.2 test convention — DB behavior is proven by the live
 * smoke run instead).
 */

/** What the API reports about the created resumes row. */
export interface ResumeRecord {
  id: string;
  title: string;
  /** ISO timestamp. */
  createdAt: string;
}

export interface ResumesStore {
  /**
   * One row per uploaded resume (blueprint: "resumes — One per uploaded
   * resume"). `parseResult` rides along in resumes.parse_result: the
   * bridge from this step to P1.5's profile extraction.
   */
  createResume(
    userId: string,
    title: string,
    parseResult: ParsedResume,
  ): Promise<ResumeRecord>;
}
