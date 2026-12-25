import { randomUUID } from 'node:crypto';
import type { Suggestion, SuggestionStatus } from '@tempercv/shared';
import type { Pool } from 'pg';

/** P3.3 — the suggestions table behind the usual pg / in-memory seam. */

export type SuggestionTrigger =
  'improve-bullet' | 'improve-section' | 'try-another' | 'fix-finding';

export type NewSuggestion = Omit<Suggestion, 'id' | 'status'> & {
  versionId: string;
  trigger: SuggestionTrigger;
  fixDirection?: string | null;
};

export interface SuggestionsStore {
  /** The open suggestions, oldest first. */
  listPending(versionId: string): Promise<Suggestion[]>;
  get(versionId: string, id: string): Promise<Suggestion | null>;
  /** Earlier rewrites of this bullet, oldest first. */
  previousTexts(
    versionId: string,
    targetRef: string,
    originalText: string,
  ): Promise<string[]>;
  /** The fix a "fix a finding" suggestion was asked for, or null. */
  fixDirectionOf(id: string): Promise<string | null>;
  /** Null when this bullet already has an open suggestion. */
  insert(row: NewSuggestion): Promise<Suggestion | null>;
  /** Close an open suggestion; false when it was not open. */
  close(
    id: string,
    status: Exclude<SuggestionStatus, 'pending'>,
  ): Promise<boolean>;
}

interface Row {
  id: string;
  target_ref: string;
  original_text: string;
  suggested_text: string;
  reason: string;
  facts_used: string[];
  questions: Suggestion['questions'];
  status: SuggestionStatus;
}

const COLS =
  'id, target_ref, original_text, suggested_text, reason, facts_used, questions, status';

const toSuggestion = (row: Row): Suggestion => ({
  id: row.id,
  targetRef: row.target_ref,
  originalText: row.original_text,
  suggestedText: row.suggested_text,
  reason: row.reason,
  factsUsed: row.facts_used,
  questions: row.questions,
  status: row.status,
});

export function pgSuggestionsStore(db: Pool): SuggestionsStore {
  return {
    async listPending(versionId) {
      const { rows } = await db.query<Row>(
        `select ${COLS} from suggestions
         where version_id = $1 and status = 'pending'
         order by created_at, id`,
        [versionId],
      );
      return rows.map(toSuggestion);
    },
    async get(versionId, id) {
      const { rows } = await db.query<Row>(
        `select ${COLS} from suggestions where version_id = $1 and id = $2`,
        [versionId, id],
      );
      return rows[0] ? toSuggestion(rows[0]) : null;
    },
    async previousTexts(versionId, targetRef, originalText) {
      const { rows } = await db.query<{ suggested_text: string }>(
        `select suggested_text from suggestions
         where version_id = $1 and target_ref = $2 and original_text = $3
         order by created_at`,
        [versionId, targetRef, originalText],
      );
      return rows.map((r) => r.suggested_text);
    },
    async fixDirectionOf(id) {
      const { rows } = await db.query<{ fix_direction: string | null }>(
        'select fix_direction from suggestions where id = $1',
        [id],
      );
      return rows[0]?.fix_direction ?? null;
    },
    async insert(row) {
      const { rows } = await db.query<Row>(
        `insert into suggestions
           (version_id, target_ref, original_text, suggested_text, reason,
            facts_used, questions, trigger, fix_direction)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict do nothing
         returning ${COLS}`,
        [
          row.versionId,
          row.targetRef,
          row.originalText,
          row.suggestedText,
          row.reason,
          JSON.stringify(row.factsUsed),
          JSON.stringify(row.questions),
          row.trigger,
          row.fixDirection ?? null,
        ],
      );
      return rows[0] ? toSuggestion(rows[0]) : null;
    },
    async close(id, status) {
      const { rowCount } = await db.query(
        `update suggestions set status = $2
         where id = $1 and status = 'pending'`,
        [id, status],
      );
      return rowCount === 1;
    },
  };
}

export function memorySuggestionsStore(): SuggestionsStore & {
  rows: (Suggestion & { versionId: string })[];
} {
  const rows: (Suggestion & { versionId: string })[] = [];
  const fixes = new Map<string, string>();
  const view = ({ versionId: _, ...rest }: (typeof rows)[number]) => ({
    ...rest,
  });
  const find = (match: (r: (typeof rows)[number]) => boolean) => {
    const row = rows.find(match);
    return row ? view(row) : null;
  };
  return {
    rows,
    async listPending(versionId) {
      return rows
        .filter((r) => r.versionId === versionId && r.status === 'pending')
        .map(view);
    },
    async get(versionId, id) {
      return find((r) => r.versionId === versionId && r.id === id);
    },
    async previousTexts(versionId, targetRef, originalText) {
      return rows
        .filter(
          (r) =>
            r.versionId === versionId &&
            r.targetRef === targetRef &&
            r.originalText === originalText,
        )
        .map((r) => r.suggestedText);
    },
    async fixDirectionOf(id) {
      return fixes.get(id) ?? null;
    },
    async insert({ trigger: _, fixDirection, ...row }) {
      if (
        rows.some(
          (r) =>
            r.versionId === row.versionId &&
            r.status === 'pending' &&
            r.targetRef === row.targetRef &&
            r.originalText === row.originalText,
        )
      ) {
        return null;
      }
      const stored = { ...row, id: randomUUID(), status: 'pending' as const };
      rows.push(stored);
      if (fixDirection) fixes.set(stored.id, fixDirection);
      return view(stored);
    },
    async close(id, status) {
      const row = rows.find((r) => r.id === id && r.status === 'pending');
      if (!row) return false;
      row.status = status;
      return true;
    },
  };
}
