import { JdKeywordsSchema } from '@tempercv/shared';
import type { Pool } from 'pg';
import type { JdStore } from './store';

export function pgJdStore(db: Pool): JdStore {
  return {
    async find(userId, textHash) {
      const { rows } = await db.query<{ id: string; keywords: unknown }>(
        'select id, keywords from job_descriptions where user_id = $1 and text_hash = $2',
        [userId, textHash],
      );
      const row = rows[0];
      if (!row) return null;
      const keywords = JdKeywordsSchema.safeParse(row.keywords);
      // An unreadable cached row is a cache miss, never a crash.
      return keywords.success ? { id: row.id, keywords: keywords.data } : null;
    },

    async save(userId, jd) {
      const { rows } = await db.query<{ id: string }>(
        `insert into job_descriptions (user_id, text_hash, text, keywords)
         values ($1, $2, $3, $4)
         on conflict (user_id, text_hash) do update set keywords = excluded.keywords
         returning id`,
        [userId, jd.textHash, jd.text, JSON.stringify(jd.keywords)],
      );
      return { id: rows[0].id, keywords: jd.keywords };
    },
  };
}
