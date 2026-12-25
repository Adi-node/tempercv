import type { ResumeProfile } from '@tempercv/shared';
import type { Pool } from 'pg';
import {
  BASE_VERSION_NAME,
  type StoredVersion,
  type VersionsStore,
} from './store';

interface VersionRow {
  id: string;
  name: string;
  sections: ResumeProfile['sections'];
  contact: ResumeProfile['contact'];
  updated_at: Date;
  content_hash: string;
  parent_version_id: string | null;
  edited: boolean;
  jd_id: string | null;
}

const COLS =
  'id, name, sections, contact, updated_at, content_hash, parent_version_id, jd_id, updated_at > created_at as edited';

const toVersion = (row: VersionRow): StoredVersion => ({
  id: row.id,
  name: row.name,
  sections: row.sections,
  contact: row.contact,
  updatedAt: row.updated_at.toISOString(),
  contentHash: row.content_hash,
  isBase: row.parent_version_id === null,
  edited: row.edited,
  jdId: row.jd_id,
});

/** Plain SQL over the pg Pool (locked stack: no ORM anywhere). */
export function pgVersionsStore(db: Pool): VersionsStore {
  return {
    async createBaseVersion(
      resumeId: string,
      profile: ResumeProfile,
      contentHash: string,
    ): Promise<{ id: string }> {
      const { rows } = await db.query<{ id: string }>(
        `insert into resume_versions
           (resume_id, name, sections, contact, content_hash)
         values ($1, $2, $3, $4, $5)
         returning id`,
        [
          resumeId,
          BASE_VERSION_NAME,
          JSON.stringify(profile.sections),
          JSON.stringify(profile.contact),
          contentHash,
        ],
      );
      return { id: rows[0].id };
    },

    async getBaseVersion(resumeId: string): Promise<StoredVersion | null> {
      const { rows } = await db.query<VersionRow>(
        `select ${COLS} from resume_versions
         where resume_id = $1 and parent_version_id is null
         order by created_at
         limit 1`,
        [resumeId],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async listVersions(resumeId) {
      const { rows } = await db.query<VersionRow>(
        `select ${COLS} from resume_versions
         where resume_id = $1
         order by (parent_version_id is not null), created_at`,
        [resumeId],
      );
      return rows.map(toVersion);
    },

    async getVersion(resumeId, versionId) {
      const { rows } = await db.query<VersionRow>(
        `select ${COLS} from resume_versions
         where resume_id = $1 and id = $2`,
        [resumeId, versionId],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async copyBaseVersion(resumeId, name) {
      const { rows } = await db.query<VersionRow>(
        `insert into resume_versions
           (resume_id, name, sections, contact, template_id,
            parent_version_id, content_hash)
         select resume_id, $2, sections, contact, template_id, id, content_hash
         from resume_versions
         where resume_id = $1 and parent_version_id is null
         order by created_at
         limit 1
         returning ${COLS}`,
        [resumeId, name],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async createTailoredVersion(resumeId, parentId, copy) {
      const { rows } = await db.query<VersionRow>(
        `insert into resume_versions
           (resume_id, name, sections, contact, template_id,
            parent_version_id, content_hash, jd_id)
         select resume_id, $3, $4, contact, template_id, id, $5, $6
         from resume_versions
         where resume_id = $1 and id = $2
         returning ${COLS}`,
        [
          resumeId,
          parentId,
          copy.name,
          JSON.stringify(copy.sections),
          copy.contentHash,
          copy.jdId,
        ],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async saveSections(resumeId, versionId, { sections, baseHash, newHash }) {
      const { rowCount } = await db.query(
        `update resume_versions
         set sections = $3, content_hash = $5, updated_at = now()
         where resume_id = $1 and id = $2 and content_hash = $4`,
        [resumeId, versionId, JSON.stringify(sections), baseHash, newHash],
      );
      return rowCount === 1;
    },
  };
}
