import { randomUUID } from 'node:crypto';
import {
  type EvidenceItem,
  type EvidenceSource,
  type EvidenceSourceStatus,
  evidenceDataSchemaFor,
} from '@tempercv/shared';
import type { EvidenceItemInput, EvidenceStore } from './store';

/**
 * In-memory EvidenceStore for tests (the P1.2 no-Postgres convention).
 * Rows carry real UUIDs and ISO timestamps so response schemas validate
 * exactly like the live store. Mirrors pgEvidenceStore's semantics,
 * including the write-side schema guard.
 */
export function memoryEvidenceStore(): EvidenceStore & {
  /** resume_id -> rows, insertion order. */
  rowsByResume: Map<string, EvidenceItem[]>;
} {
  const rowsByResume = new Map<string, EvidenceItem[]>();

  const insert = (
    source: EvidenceSource,
    items: EvidenceItemInput[],
  ): EvidenceItem[] => {
    const out: EvidenceItem[] = [];
    for (const item of items) {
      const schema = evidenceDataSchemaFor(source, item.kind);
      if (schema?.safeParse(item.data).success !== true) {
        throw new Error(
          `evidence: refusing to store unvalidated item (source=${source}, kind=${item.kind})`,
        );
      }
      out.push({
        id: randomUUID(),
        source,
        kind: item.kind,
        data: item.data,
        fetchedAt: new Date().toISOString(),
      });
    }
    return out;
  };

  return {
    rowsByResume,
    async replaceSourceItems(
      resumeId: string,
      source: EvidenceSource,
      items: EvidenceItemInput[],
    ): Promise<EvidenceItem[]> {
      const kept = (rowsByResume.get(resumeId) ?? []).filter(
        (row) => row.source !== source,
      );
      const added = insert(source, items);
      rowsByResume.set(resumeId, [...kept, ...added]);
      return added;
    },
    async listForResume(resumeId: string): Promise<EvidenceItem[]> {
      return [...(rowsByResume.get(resumeId) ?? [])];
    },
    async insertFetchError(
      resumeId: string,
      source: EvidenceSource,
      status: EvidenceSourceStatus,
    ): Promise<void> {
      if (status.state !== 'failed' || !status.message) {
        return;
      }
      const rows = rowsByResume.get(resumeId) ?? [];
      rows.push(
        ...insert(source, [
          {
            kind: 'fetch_error',
            data: { source, target: null, message: status.message },
          },
        ]),
      );
      rowsByResume.set(resumeId, rows);
    },
  };
}
