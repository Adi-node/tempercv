import {
  type EvidenceItem,
  type EvidenceSource,
  type EvidenceSourceStatus,
  evidenceDataSchemaFor,
} from '@tempercv/shared';
import type { Pool } from 'pg';
import type { EvidenceItemInput, EvidenceStore } from './store';

/**
 * Plain SQL over the pg Pool (locked stack: no ORM), matching the
 * pgResumesStore style. Rows land in the blueprint's evidence_items
 * table (migration 0001); the data blob is re-validated here against the
 * matching shared schema so nothing unvalidated can ever reach the
 * column, whoever the caller is.
 */
export function pgEvidenceStore(db: Pool): EvidenceStore {
  const insert = async (
    resumeId: string,
    source: EvidenceSource,
    items: EvidenceItemInput[],
  ): Promise<EvidenceItem[]> => {
    const out: EvidenceItem[] = [];
    for (const item of items) {
      // The write-side guard (house rule): refuse any blob that does not
      // match its declared source/kind pair.
      const schema = evidenceDataSchemaFor(source, item.kind);
      if (schema?.safeParse(item.data).success !== true) {
        throw new Error(
          `evidence: refusing to store unvalidated item (source=${source}, kind=${item.kind})`,
        );
      }
      const { rows } = await db.query<{
        id: string;
        fetched_at: Date;
      }>(
        `insert into evidence_items (resume_id, source, kind, data)
         values ($1, $2, $3, $4::jsonb)
         returning id, fetched_at`,
        [resumeId, source, item.kind, JSON.stringify(item.data)],
      );
      out.push({
        id: rows[0].id,
        source,
        kind: item.kind,
        data: item.data,
        fetchedAt: rows[0].fetched_at.toISOString(),
      });
    }
    return out;
  };

  return {
    async replaceSourceItems(
      resumeId: string,
      source: EvidenceSource,
      items: EvidenceItemInput[],
    ): Promise<EvidenceItem[]> {
      // Idempotent by construction: a retry or refresh replaces, never
      // duplicates, this source's rows.
      await db.query(
        `delete from evidence_items where resume_id = $1 and source = $2`,
        [resumeId, source],
      );
      return insert(resumeId, source, items);
    },

    async listForResume(resumeId: string): Promise<EvidenceItem[]> {
      const { rows } = await db.query<{
        id: string;
        source: EvidenceSource;
        kind: string;
        data: unknown;
        fetched_at: Date;
      }>(
        `select id, source, kind, data, fetched_at
         from evidence_items where resume_id = $1
         order by fetched_at, id`,
        [resumeId],
      );
      return rows.map((row) => ({
        id: row.id,
        source: row.source,
        kind: row.kind,
        data: row.data,
        fetchedAt: row.fetched_at.toISOString(),
      }));
    },

    async insertFetchError(
      resumeId: string,
      source: EvidenceSource,
      status: EvidenceSourceStatus,
    ): Promise<void> {
      if (status.state !== 'failed' || !status.message) {
        return;
      }
      await insert(resumeId, source, [
        {
          kind: 'fetch_error',
          data: {
            source,
            target: null,
            message: status.message,
          },
        },
      ]);
    },
  };
}
