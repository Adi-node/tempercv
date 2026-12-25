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
  contentHash: string;
  /** False for a copy (parent_version_id set). */
  isBase: boolean;
  /** Saved from the editor at least once, so the upload is out of date. */
  edited: boolean;
  /** The job description a tailored copy was made for. */
  jdId: string | null;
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

  /** P3.1 — every version of a resume, the base first. */
  listVersions(resumeId: string): Promise<StoredVersion[]>;

  /** Null when the id is not one of this resume's versions. */
  getVersion(
    resumeId: string,
    versionId: string,
  ): Promise<StoredVersion | null>;

  /**
   * "Each version stores a full copy of its sections": a new row holding
   * the base version's sections and contact, parented to it.
   */
  copyBaseVersion(
    resumeId: string,
    name: string,
  ): Promise<StoredVersion | null>;

  /**
   * P3.5 "The tailored copy is a new version": a full copy of `parentId`
   * with these sections. Null when the parent is not this resume's.
   */
  createTailoredVersion(
    resumeId: string,
    parentId: string,
    copy: {
      name: string;
      jdId: string;
      sections: ProfileSection[];
      contentHash: string;
    },
  ): Promise<StoredVersion | null>;

  /**
   * P3.1 autosave. Writes only if the row still holds `baseHash`, so a
   * stale tab cannot overwrite newer text. False = it did not.
   */
  saveSections(
    resumeId: string,
    versionId: string,
    save: { sections: ProfileSection[]; baseHash: string; newHash: string },
  ): Promise<boolean>;
}
