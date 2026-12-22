import { randomUUID } from 'node:crypto';
import type { ResumeProfile } from '@tempercv/shared';
import {
  BASE_VERSION_NAME,
  type StoredVersion,
  type VersionsStore,
} from './store';

/**
 * In-memory VersionsStore for route/orchestration tests (the P1.2
 * no-Postgres convention). Rows carry real UUIDs so response schemas
 * validate exactly like live.
 */
export interface MemoryVersionsStore extends VersionsStore {
  /** resumeId -> the base version, insertion order. */
  rows: Map<
    string,
    { id: string; profile: ResumeProfile; contentHash: string }[]
  >;
}

export function memoryVersionsStore(): MemoryVersionsStore {
  const rows = new Map<
    string,
    { id: string; profile: ResumeProfile; contentHash: string }[]
  >();
  return {
    rows,
    async createBaseVersion(resumeId, profile, contentHash) {
      const id = randomUUID();
      const list = rows.get(resumeId) ?? [];
      list.push({ id, profile, contentHash });
      rows.set(resumeId, list);
      return { id };
    },
    async getBaseVersion(resumeId): Promise<StoredVersion | null> {
      const list = rows.get(resumeId);
      const first = list?.[0];
      if (!first) {
        return null;
      }
      return {
        id: first.id,
        name: BASE_VERSION_NAME,
        sections: first.profile.sections,
        contact: first.profile.contact,
        updatedAt: new Date(0).toISOString(),
      };
    },
  };
}
