import type { ResumeProfile } from '@tempercv/shared';
import type { Pool } from 'pg';
import {
  BASE_VERSION_NAME,
  type StoredVersion,
  type VersionsStore,
} from './store';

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
      const { rows } = await db.query<{
        id: string;
        name: string;
        sections: ResumeProfile['sections'];
        contact: ResumeProfile['contact'];
        updated_at: Date;
      }>(
        `select id, name, sections, contact, updated_at
         from resume_versions
         where resume_id = $1 and parent_version_id is null
         order by created_at
         limit 1`,
        [resumeId],
      );
      if (rows.length === 0) {
        return null;
      }
      return {
        id: rows[0].id,
        name: rows[0].name,
        sections: rows[0].sections,
        contact: rows[0].contact,
        updatedAt: rows[0].updated_at.toISOString(),
      };
    },
  };
}
