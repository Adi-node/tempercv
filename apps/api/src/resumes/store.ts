import type {
  EvidenceSource,
  EvidenceSourceStatus,
  EvidenceStatus,
  ParsedResume,
  ProfileStatus,
} from '@tempercv/shared';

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

/** A resumes row as its owner sees it on the profile read path (P1.5). */
export interface OwnedResume {
  id: string;
  title: string;
  profileStatus: ProfileStatus;
  profileError: string | null;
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

  /** The stored parse result — the profile job's input. Null if gone. */
  getParseResult(resumeId: string): Promise<ParsedResume | null>;

  /**
   * Where the async profile extraction stands (migration 0004). Returns
   * false when the row no longer exists, so job handlers can no-op on a
   * deleted resume instead of failing forever.
   */
  setProfileStatus(
    resumeId: string,
    status: ProfileStatus,
    error: string | null,
  ): Promise<boolean>;

  /** The owner's row for GET /api/resumes/:id; null = absent or not owned. */
  getOwnedResume(resumeId: string, userId: string): Promise<OwnedResume | null>;

  /**
   * P1.6 — the per-source evidence fetch state (resumes.evidence_status,
   * migration 0005). The whole map is written once at enqueue time;
   * fetch jobs then merge their OWN source's key, so three concurrent
   * jobs can never clobber each other. Returns false when the row is
   * gone (a deleted resume no-ops its jobs, same as setProfileStatus).
   */
  setEvidenceStatus(resumeId: string, status: EvidenceStatus): Promise<boolean>;

  /** Atomic single-source merge into the status map. */
  setEvidenceSource(
    resumeId: string,
    source: EvidenceSource,
    status: EvidenceSourceStatus,
  ): Promise<boolean>;

  /** The current status map; null when the resume predates P1.6. */
  getEvidenceStatus(resumeId: string): Promise<EvidenceStatus | null>;
}
