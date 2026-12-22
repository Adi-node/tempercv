-- P2.7 — caching + limits.
-- tone_texts: the stored gentle/savage rewrites of the run's verdict and
-- strengths ({"gentle": {"verdict": ..., "strengths": [...]}, ...});
-- per-finding rewrites already live in findings.tone_texts (0001).
-- Neutral (honest) wording stays in verdict/strengths, so a tone change
-- never re-runs the analysis (blueprint engine step 7).
ALTER TABLE roast_runs ADD COLUMN tone_texts jsonb;

-- "The same resume gives the same roast": at most ONE live-or-complete run
-- per (version, input hash). A concurrent second request finds the first
-- instead of creating (and being charged for) a duplicate; failed runs
-- fall outside the index so a retry is possible.
CREATE UNIQUE INDEX uq_roast_runs_cache
  ON roast_runs (version_id, input_hash)
  WHERE status IN ('running', 'complete');
