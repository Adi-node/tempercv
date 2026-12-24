import type { Pool } from 'pg';
import type {
  RoastRunsStore,
  StoredFinding,
  StoredRoastRun,
} from './runs-store';

interface RunRow {
  id: string;
  version_id: string;
  status: StoredRoastRun['status'];
  input_hash: string;
  prompt_version: string;
  ratings: StoredRoastRun['ratings'];
  verdict: string | null;
  strengths: string[] | null;
  tone_texts: StoredRoastRun['toneTexts'] | null;
}

const RUN_COLS =
  'id, version_id, status, input_hash, prompt_version, ratings, verdict, strengths, tone_texts';

/** Plain SQL over the pg Pool (locked stack: no ORM). */
export function pgRoastRunsStore(db: Pool): RoastRunsStore {
  async function findings(runId: string): Promise<StoredFinding[]> {
    const { rows } = await db.query<{
      id: string;
      category: string;
      severity: StoredFinding['severity'];
      quote: string;
      item_ref: string | null;
      neutral_reason: string;
      fix_direction: string;
      tone_texts: StoredFinding['toneTexts'] | null;
    }>(
      `select id, category, severity, quote, item_ref, neutral_reason,
              fix_direction, tone_texts
       from findings where run_id = $1 and source = 'roast'
       order by created_at, id`,
      [runId],
    );
    return rows.map((r) => ({
      id: r.id,
      category: r.category,
      severity: r.severity,
      quote: r.quote,
      itemRef: r.item_ref,
      neutralReason: r.neutral_reason,
      fixDirection: r.fix_direction,
      toneTexts: r.tone_texts ?? {},
    }));
  }

  async function hydrate(row: RunRow): Promise<StoredRoastRun> {
    return {
      id: row.id,
      versionId: row.version_id,
      status: row.status,
      inputHash: row.input_hash,
      promptVersion: row.prompt_version,
      ratings: row.ratings,
      verdict: row.verdict,
      strengths: row.strengths,
      toneTexts: row.tone_texts ?? {},
      findings: await findings(row.id),
    };
  }

  const store: RoastRunsStore = {
    async findByHash(versionId, inputHash) {
      const { rows } = await db.query<RunRow>(
        `select ${RUN_COLS} from roast_runs
         where version_id = $1 and input_hash = $2
           and status in ('running', 'complete')
         limit 1`,
        [versionId, inputHash],
      );
      return rows[0] ? hydrate(rows[0]) : null;
    },

    async createRun(versionId, inputHash, promptVersion, jdId = null) {
      const { rows } = await db.query<RunRow>(
        `insert into roast_runs
           (version_id, input_hash, prompt_version, status, jd_id)
         values ($1, $2, $3, 'running', $4)
         on conflict do nothing
         returning ${RUN_COLS}`,
        [versionId, inputHash, promptVersion, jdId],
      );
      if (rows[0]) return { run: await hydrate(rows[0]), created: true };
      const existing = await store.findByHash(versionId, inputHash);
      if (!existing) {
        // The winner failed between our insert and read — try once more.
        return store.createRun(versionId, inputHash, promptVersion, jdId);
      }
      return { run: existing, created: false };
    },

    async completeRun(runId, result) {
      const client = await db.connect();
      try {
        await client.query('begin');
        for (const f of result.findings) {
          // clock_timestamp() (not now()) keeps insertion order stable
          // inside the transaction — created_at is the display order.
          await client.query(
            `insert into findings
               (source, run_id, category, severity, quote, item_ref,
                neutral_reason, fix_direction, created_at)
             values ('roast', $1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
            [
              runId,
              f.category,
              f.severity,
              f.quote,
              f.itemRef,
              f.neutralReason,
              f.fixDirection,
            ],
          );
        }
        await client.query(
          `update roast_runs
           set status = 'complete', ratings = $2, verdict = $3, strengths = $4
           where id = $1`,
          [
            runId,
            JSON.stringify(result.ratings),
            result.verdict,
            JSON.stringify(result.strengths),
          ],
        );
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      } finally {
        client.release();
      }
    },

    async failRun(runId) {
      await db.query("update roast_runs set status = 'failed' where id = $1", [
        runId,
      ]);
    },

    async saveToneTexts(runId, texts) {
      const client = await db.connect();
      try {
        await client.query('begin');
        const { rows } = await client.query<{ id: string }>(
          `select id from findings where run_id = $1 and source = 'roast'
           order by created_at, id`,
          [runId],
        );
        // Positional by construction (assembleToneTexts): same length.
        for (let i = 0; i < rows.length; i++) {
          const text = texts.findings[i];
          if (!text) continue;
          await client.query(
            `update findings
             set tone_texts = coalesce(tone_texts, '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)
             where id = $1`,
            [rows[i].id, texts.tone, JSON.stringify(text)],
          );
        }
        await client.query(
          `update roast_runs
           set tone_texts = coalesce(tone_texts, '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)
           where id = $1`,
          [
            runId,
            texts.tone,
            JSON.stringify({
              verdict: texts.verdict,
              strengths: texts.strengths,
            }),
          ],
        );
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      } finally {
        client.release();
      }
    },

    async latestComplete(versionId) {
      const { rows } = await db.query<RunRow>(
        `select ${RUN_COLS} from roast_runs
         where version_id = $1 and status = 'complete'
         order by created_at desc
         limit 1`,
        [versionId],
      );
      return rows[0] ? hydrate(rows[0]) : null;
    },

    async getRun(runId) {
      const { rows } = await db.query<RunRow>(
        `select ${RUN_COLS} from roast_runs where id = $1`,
        [runId],
      );
      return rows[0] ? hydrate(rows[0]) : null;
    },
  };
  return store;
}
