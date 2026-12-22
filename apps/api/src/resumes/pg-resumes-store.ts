import type {
  EvidenceSource,
  EvidenceSourceStatus,
  EvidenceStatus,
  ParsedResume,
  ProfileStatus,
} from '@tempercv/shared';
import type { Pool } from 'pg';
import type { OwnedResume, ResumeRecord, ResumesStore } from './store';

/**
 * Plain SQL over the pg Pool (locked stack: no ORM anywhere), matching
 * the pgAuthStore style. The parse result lands in the jsonb column added
 * by migration 0003 — the input P1.5's profile job reads; profile state
 * lives in the 0004 columns.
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

    async getParseResult(resumeId: string): Promise<ParsedResume | null> {
      const { rows } = await db.query<{ parse_result: ParsedResume | null }>(
        `select parse_result from resumes where id = $1`,
        [resumeId],
      );
      return rows[0]?.parse_result ?? null;
    },

    async setProfileStatus(
      resumeId: string,
      status: ProfileStatus,
      error: string | null,
    ): Promise<boolean> {
      const { rowCount } = await db.query(
        `update resumes set profile_status = $2, profile_error = $3
         where id = $1`,
        [resumeId, status, error],
      );
      return (rowCount ?? 0) > 0;
    },

    async getOwnedResume(
      resumeId: string,
      userId: string,
    ): Promise<OwnedResume | null> {
      const { rows } = await db.query<{
        id: string;
        title: string;
        profile_status: ProfileStatus;
        profile_error: string | null;
      }>(
        `select id, title, profile_status, profile_error
         from resumes where id = $1 and user_id = $2`,
        [resumeId, userId],
      );
      const row = rows[0];
      if (!row) {
        return null;
      }
      return {
        id: row.id,
        title: row.title,
        profileStatus: row.profile_status,
        profileError: row.profile_error,
      };
    },

    async setEvidenceStatus(
      resumeId: string,
      status: EvidenceStatus,
    ): Promise<boolean> {
      const { rowCount } = await db.query(
        `update resumes set evidence_status = $2 where id = $1`,
        [resumeId, JSON.stringify(status)],
      );
      return (rowCount ?? 0) > 0;
    },

    async setEvidenceSource(
      resumeId: string,
      source: EvidenceSource,
      status: EvidenceSourceStatus,
    ): Promise<boolean> {
      // One source's key only: jsonb `||` merges at the statement level,
      // so three concurrent fetch jobs can never clobber each other.
      const { rowCount } = await db.query(
        `update resumes
         set evidence_status = coalesce(evidence_status, '{}'::jsonb) || $2::jsonb
         where id = $1`,
        [resumeId, JSON.stringify({ [source]: status })],
      );
      return (rowCount ?? 0) > 0;
    },

    async getEvidenceStatus(resumeId: string): Promise<EvidenceStatus | null> {
      const { rows } = await db.query<{
        evidence_status: EvidenceStatus | null;
      }>(`select evidence_status from resumes where id = $1`, [resumeId]);
      return rows[0]?.evidence_status ?? null;
    },
  };
}
