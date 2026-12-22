import type { Contact, ProfileSection, ResumeProfile } from '@tempercv/shared';

/**
 * P1.5 — the resume_versions persistence seam (same convention as the
 * P1.3 AuthStore: pg implementation is real; the in-memory one keeps
 * route tests off Postgres, DB behavior proven by the live smoke run).
 *
 * Blueprint DB design: resume_versions holds "id, resume_id, name, jd_id,
 * sections (JSON), contact (JSON), template_id, parent_version_id,
 * content_hash, updated_at — Base version plus tailored versions." P1.5
 * stores THE base version (parent null) from the LLM extraction; tailored
 * copies are P3.5's business.
 */

/** The display name of the one base version every resume gets. */
export const BASE_VERSION_NAME = 'Base version';

export interface StoredVersion {
  id: string;
  name: string;
  sections: ProfileSection[];
  contact: Contact;
  /** ISO timestamp. */
  updatedAt: string;
}

export interface VersionsStore {
  /**
   * Insert the base version (parent_version_id NULL). `profile` is split
   * across the table's two jsonb columns: sections and contact — contact
   * separately because "Contact is never sent to an LLM" (it never rides
   * in a prompt, only in this row).
   */
  createBaseVersion(
    resumeId: string,
    profile: ResumeProfile,
    contentHash: string,
  ): Promise<{ id: string }>;

  /** The resume's base version, or null before extraction completes. */
  getBaseVersion(resumeId: string): Promise<StoredVersion | null>;
}
