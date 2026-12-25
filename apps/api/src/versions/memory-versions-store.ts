import { randomUUID } from 'node:crypto';
import type { ResumeProfile } from '@tempercv/shared';
import {
  BASE_VERSION_NAME,
  type StoredVersion,
  type VersionsStore,
} from './store';

interface Row {
  id: string;
  name: string;
  profile: ResumeProfile;
  contentHash: string;
  jdId?: string;
  edited?: boolean;
}

/**
 * In-memory VersionsStore for route/orchestration tests (the P1.2
 * no-Postgres convention). Rows carry real UUIDs so response schemas
 * validate exactly like live.
 */
export interface MemoryVersionsStore extends VersionsStore {
  /** resumeId -> its versions, insertion order; the first is the base. */
  rows: Map<string, Row[]>;
}

export function memoryVersionsStore(): MemoryVersionsStore {
  const rows = new Map<string, Row[]>();
  const view = (row: Row, index: number): StoredVersion => ({
    id: row.id,
    name: row.name,
    sections: row.profile.sections,
    contact: row.profile.contact,
    updatedAt: new Date(0).toISOString(),
    contentHash: row.contentHash,
    isBase: index === 0,
    edited: row.edited ?? false,
    jdId: row.jdId ?? null,
  });
  const all = (resumeId: string): StoredVersion[] =>
    (rows.get(resumeId) ?? []).map(view);
  const add = (resumeId: string, row: Row): void => {
    rows.set(resumeId, [...(rows.get(resumeId) ?? []), row]);
  };
  return {
    rows,
    async createBaseVersion(resumeId, profile, contentHash) {
      const id = randomUUID();
      add(resumeId, { id, name: BASE_VERSION_NAME, profile, contentHash });
      return { id };
    },
    async getBaseVersion(resumeId) {
      return all(resumeId)[0] ?? null;
    },
    async listVersions(resumeId) {
      return all(resumeId);
    },
    async getVersion(resumeId, versionId) {
      return all(resumeId).find((v) => v.id === versionId) ?? null;
    },
    async copyBaseVersion(resumeId, name) {
      const base = rows.get(resumeId)?.[0];
      if (!base) return null;
      add(resumeId, {
        ...base,
        id: randomUUID(),
        name,
        profile: structuredClone(base.profile),
      });
      return all(resumeId).at(-1) ?? null;
    },
    async createTailoredVersion(resumeId, parentId, copy) {
      const parent = rows.get(resumeId)?.find((r) => r.id === parentId);
      if (!parent) return null;
      const { sections, ...rest } = copy;
      add(resumeId, {
        ...rest,
        id: randomUUID(),
        profile: { ...structuredClone(parent.profile), sections },
      });
      return all(resumeId).at(-1) ?? null;
    },
    async saveSections(resumeId, versionId, { sections, baseHash, newHash }) {
      const row = rows.get(resumeId)?.find((r) => r.id === versionId);
      if (!row || row.contentHash !== baseHash) return false;
      row.profile = { ...row.profile, sections };
      row.contentHash = newHash;
      row.edited = true;
      return true;
    },
  };
}
