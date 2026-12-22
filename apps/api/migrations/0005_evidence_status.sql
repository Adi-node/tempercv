-- 0005_evidence_status.sql — P1.6: evidence fetchers.
--
-- Plumbing beside the blueprint's table list, same convention as 0004
-- (recorded in plan.md's open-defaults section, not a product change):
--   * resumes.evidence_status — the per-source fetch state the UI streams
--     over SSE (github / leetcode / codeforces → pending / fetching /
--     done / failed / skipped). Evidence rows themselves live in the
--     blueprint's evidence_items table (created in 0001). The map is
--     merged one source at a time with jsonb `||` so three concurrent
--     fetch jobs can never clobber each other's key. NULL means the
--     resume predates the evidence pipeline.
--   * No CHECK constraint: the states are fixed by our code, not the
--     blueprint (the P1.2 rule).

ALTER TABLE resumes
  ADD COLUMN evidence_status jsonb;
