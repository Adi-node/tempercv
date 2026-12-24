import { randomUUID } from 'node:crypto';
import type { JdStore, StoredJd } from './store';

export function memoryJdStore(): JdStore & {
  rows: Map<string, StoredJd & { text: string }>;
} {
  const rows = new Map<string, StoredJd & { text: string }>();
  return {
    rows,
    async find(userId, textHash) {
      return rows.get(`${userId}|${textHash}`) ?? null;
    },
    async save(userId, jd) {
      const key = `${userId}|${jd.textHash}`;
      const row = {
        id: rows.get(key)?.id ?? randomUUID(),
        keywords: jd.keywords,
        text: jd.text,
      };
      rows.set(key, row);
      return row;
    },
  };
}
