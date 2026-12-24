-- P3.3 — blueprint, "Improve one bullet": the output is "Suggestion, short
-- reason, questions for missing facts"; the P1.2 table had no reason column.
ALTER TABLE suggestions ADD COLUMN reason text NOT NULL DEFAULT '';

-- "One suggestion at a time": at most one open suggestion per version.
CREATE UNIQUE INDEX idx_suggestions_one_pending
  ON suggestions (version_id)
  WHERE status = 'pending';
