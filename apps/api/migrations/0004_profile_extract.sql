-- 0004_profile_extract.sql — P1.5: first LLM call (profile extraction).
--
-- Plumbing beside the blueprint's table list, same convention as P1.3's
-- sessions (recorded in plan.md's open-defaults section, not a product
-- change):
--   * resumes.profile_status / profile_error — where the async profile
--     extraction stands: 'pending' at upload, 'ready' once the base
--     resume_versions row exists, 'failed' with a human message otherwise.
--     Values are fixed by our code, not the blueprint, so no CHECK
--     (the P1.2 rule: CHECK constraints only where the blueprint fixes
--     values).
--   * llm_daily_usage — "one daily counter shared by all users" (blueprint,
--     free-tier ceiling). One row per day; the day boundary is the Postgres
--     server's CURRENT_DATE, fine for a friends-tested dev deployment.

ALTER TABLE resumes
  ADD COLUMN profile_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN profile_error text;

CREATE TABLE llm_daily_usage (
  day date PRIMARY KEY,
  requests integer NOT NULL DEFAULT 0
);
