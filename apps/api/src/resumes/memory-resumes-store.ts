import { randomUUID } from 'node:crypto';
import type { ParsedResume, ProfileStatus } from '@tempercv/shared';
import type { OwnedResume, ResumeRecord, ResumesStore } from './store';

/**
 * In-memory ResumesStore for route tests (the P1.2 no-Postgres convention).
 * Keeps the parse result so tests can assert exactly what was persisted.
 * Rows carry real UUIDs so response schemas validate exactly like live.
 */
export interface MemoryResumesRow {
  record: ResumeRecord;
  userId: string;
  parseResult: ParsedResume;
  profileStatus: ProfileStatus;
  profileError: string | null;
}

export interface MemoryResumesStore extends ResumesStore {
  /** userId -> created rows, insertion order. */
  rows: Map<string, MemoryResumesRow[]>;
  /** Every row regardless of owner, for job-handler tests. */
  allRows(): MemoryResumesRow[];
}

export function memoryResumesStore(): MemoryResumesStore {
  const rows = new Map<string, MemoryResumesRow[]>();
  const store: MemoryResumesStore = {
    rows,
    allRows: () => [...rows.values()].flat(),
    async createResume(
      userId: string,
      title: string,
      parseResult: ParsedResume,
    ): Promise<ResumeRecord> {
      const list = rows.get(userId) ?? [];
      const record: ResumeRecord = {
        id: randomUUID(),
        title,
        createdAt: new Date().toISOString(),
      };
      list.push({
        record,
        userId,
        parseResult,
        profileStatus: 'pending',
        profileError: null,
      });
      rows.set(userId, list);
      return record;
    },
    async getParseResult(resumeId: string): Promise<ParsedResume | null> {
      return (
        store.allRows().find((r) => r.record.id === resumeId)?.parseResult ??
        null
      );
    },
    async setProfileStatus(
      resumeId: string,
      status: ProfileStatus,
      error: string | null,
    ): Promise<boolean> {
      const row = store.allRows().find((r) => r.record.id === resumeId);
      if (!row) {
        return false;
      }
      row.profileStatus = status;
      row.profileError = error;
      return true;
    },
    async getOwnedResume(
      resumeId: string,
      userId: string,
    ): Promise<OwnedResume | null> {
      const row = store
        .allRows()
        .find((r) => r.record.id === resumeId && r.userId === userId);
      if (!row) {
        return null;
      }
      return {
        id: row.record.id,
        title: row.record.title,
        profileStatus: row.profileStatus,
        profileError: row.profileError,
      };
    },
  };
  return store;
}
