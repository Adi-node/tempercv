import type { ParsedResume } from '@tempercv/shared';
import type { Pool } from 'pg';
import type { ResumeRecord, ResumesStore } from './store';

/**
 * Plain SQL over the pg Pool (locked stack: no ORM anywhere), matching the
 * pgAuthStore style. The parse result lands in the jsonb column added by
 * migration 0003 — the input P1.5's profile job will read.
 */
export function pgResumesStore(db: Pool): ResumesStore {
  return {
    async createResume(
      userId: string,
      title: string,
      parseResult: ParsedResume,
    ): Promise<ResumeRecord> {
      const { rows } = await db.query<{
        id: string;
        title: string;
        created_at: Date;
      }>(
        `insert into resumes (user_id, title, parse_result)
         values ($1, $2, $3)
         returning id, title, created_at`,
        [userId, title, JSON.stringify(parseResult)],
      );
      return {
        id: rows[0].id,
        title: rows[0].title,
        createdAt: rows[0].created_at.toISOString(),
      };
    },
  };
}
