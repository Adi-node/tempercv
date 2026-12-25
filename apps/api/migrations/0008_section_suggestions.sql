-- P3.4 — blueprint, "Improve a section ... A list of changes to review": a
-- version can now hold several open suggestions, still one per bullet.
DROP INDEX idx_suggestions_one_pending;

CREATE UNIQUE INDEX idx_suggestions_pending_bullet
  ON suggestions (version_id, target_ref, md5(original_text))
  WHERE status = 'pending';
