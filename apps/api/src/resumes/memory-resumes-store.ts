import { randomUUID } from 'node:crypto';
import type { ParsedResume } from '@tempercv/shared';
import type { ResumeRecord, ResumesStore } from './store';

/**
 * In-memory ResumesStore for route tests (the P1.2 no-Postgres convention).
 * Keeps the parse result so tests can assert exactly what was persisted.
 * Rows carry real UUIDs so response schemas validate exactly like live.
 */
export interface MemoryResumesStore extends ResumesStore {
  /** userId -> created rows, insertion order. */
  rows: Map<string, { record: ResumeRecord; parseResult: ParsedResume }[]>;
}

export function memoryResumesStore(): MemoryResumesStore {
  const rows = new Map<
    string,
    { record: ResumeRecord; parseResult: ParsedResume }[]
  >();
  return {
    rows,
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
      list.push({ record, parseResult });
      rows.set(userId, list);
      return record;
    },
  };
}
