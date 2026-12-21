-- P1.2 — all tables from the blueprint's database design, in dependency order.
--
-- Blueprint rules baked into this DDL (copied from the source of truth):
--   "Postgres holds everything, with JSON columns for flexible parts such as
--    profile sections. The base version of a resume is the Resume Profile."
--   JSON columns below use jsonb.
--   resume_versions.contact is "never sent to an LLM" (enforced in code, noted here).
--   "Findings belong to a Roast run or an interview session" — hence the two
--    nullable owner columns plus the findings_owner check.
--   "A resume has one base version plus tailored versions" — parent_version_id.
--   evidence_items: "GitHub, LeetCode, Codeforces only" — source CHECK.
--   Enum-ish CHECKs only where the blueprint fixes the values (tone, severity,
--   findings.source, suggestions.status, interview type/length/style/mode,
--   input_method). Anything the blueprint leaves open (run statuses, question
--   kinds, triggers, report target types) stays unconstrained text.
--
-- Every table gets created_at for stable ordering (implementation detail; the
-- blueprint lists key columns only). UUID ids keep URLs collision-free.

-- Login identity (Google sign-in arrives in P1.3).
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_id text NOT NULL UNIQUE,
  email text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Daily limits: 3 Roasts, 20 Improver suggestions, 2 Interviews (blueprint).
CREATE TABLE usage_counters (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day date NOT NULL,
  roasts integer NOT NULL DEFAULT 0,
  improver_suggestions integer NOT NULL DEFAULT 0,
  interviews integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Keywords split into required and preferred, cached by text hash per user.
CREATE TABLE job_descriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text_hash text NOT NULL,
  text text NOT NULL,
  keywords jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, text_hash)
);

-- One row per uploaded resume.
CREATE TABLE resumes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_resumes_user ON resumes (user_id);

-- Base version plus tailored versions; each version stores a full copy.
CREATE TABLE resume_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id uuid NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
  name text NOT NULL,
  jd_id uuid REFERENCES job_descriptions (id) ON DELETE SET NULL,
  sections jsonb NOT NULL,
  contact jsonb NOT NULL, -- never sent to an LLM (blueprint privacy rule)
  template_id text NOT NULL DEFAULT 'classic', -- v1 has exactly one template
  parent_version_id uuid REFERENCES resume_versions (id) ON DELETE SET NULL,
  content_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_resume_versions_resume ON resume_versions (resume_id);
CREATE INDEX idx_resume_versions_parent ON resume_versions (parent_version_id);

-- Evidence is fetched once at upload, refreshed only on user click.
CREATE TABLE evidence_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id uuid NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('github', 'leetcode', 'codeforces')),
  kind text NOT NULL,
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_evidence_items_resume ON evidence_items (resume_id);

-- Cached by input_hash (resume + JD + prompt version). Honest tone is default.
CREATE TABLE roast_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES resume_versions (id) ON DELETE CASCADE,
  jd_id uuid REFERENCES job_descriptions (id) ON DELETE SET NULL,
  tone text NOT NULL DEFAULT 'honest' CHECK (tone IN ('gentle', 'honest', 'savage')),
  input_hash text NOT NULL,
  prompt_version text NOT NULL,
  status text NOT NULL,
  ratings jsonb,
  verdict text,
  strengths jsonb,
  previous_run_id uuid REFERENCES roast_runs (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_roast_runs_version ON roast_runs (version_id);
CREATE INDEX idx_roast_runs_input_hash ON roast_runs (input_hash);

-- Setup choices fixed by the blueprint: type Technical / HR-behavioral /
-- Mixed; length Quick 5 / Standard 10 / Deep 15; style Friendly / Standard /
-- Tough; mode Interview (feedback at end) / Practice (per question).
CREATE TABLE interview_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES resume_versions (id) ON DELETE CASCADE,
  jd_id uuid REFERENCES job_descriptions (id) ON DELETE SET NULL,
  type text NOT NULL CHECK (type IN ('technical', 'hr-behavioral', 'mixed')),
  length integer NOT NULL CHECK (length IN (5, 10, 15)),
  style text NOT NULL CHECK (style IN ('friendly', 'standard', 'tough')),
  mode text NOT NULL CHECK (mode IN ('interview', 'practice')),
  input_method text NOT NULL DEFAULT 'text' CHECK (input_method IN ('text', 'voice')),
  status text NOT NULL,
  prompt_version text NOT NULL,
  summary jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX idx_interview_sessions_user ON interview_sessions (user_id);

-- One findings list serves both sources. Neutral wording is stored, so a
-- tone change never re-runs the analysis; tone_texts holds the rewrites.
-- severity per blueprint: Critical, Major, Minor.
CREATE TABLE findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('roast', 'interview')),
  run_id uuid REFERENCES roast_runs (id) ON DELETE CASCADE,
  session_id uuid REFERENCES interview_sessions (id) ON DELETE CASCADE,
  category text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical', 'major', 'minor')),
  quote text NOT NULL,
  item_ref text,
  neutral_reason text NOT NULL,
  fix_direction text NOT NULL,
  tone_texts jsonb,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT findings_owner CHECK (
    (
      source = 'roast'
      AND run_id IS NOT NULL
      AND session_id IS NULL
    )
    OR (
      source = 'interview'
      AND session_id IS NOT NULL
      AND run_id IS NULL
    )
  )
);

CREATE INDEX idx_findings_run ON findings (run_id);
CREATE INDEX idx_findings_session ON findings (session_id);

-- status per blueprint: pending, accepted, rejected, stale.
CREATE TABLE suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES resume_versions (id) ON DELETE CASCADE,
  target_ref text NOT NULL,
  original_text text NOT NULL,
  suggested_text text NOT NULL,
  facts_used jsonb NOT NULL,
  questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'stale')),
  trigger text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_suggestions_version ON suggestions (version_id);

-- The hidden checklist is never shown during the interview.
-- followup_angles: the plan-builder call also returns "follow-up angles"
-- (blueprint, interview phase 1), and the plan is saved and resumable, so
-- they are persisted alongside the question they belong to.
CREATE TABLE interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES interview_sessions (id) ON DELETE CASCADE,
  position integer NOT NULL,
  kind text NOT NULL,
  topic_ref text,
  text text NOT NULL,
  checklist jsonb NOT NULL,
  followup_angles jsonb NOT NULL DEFAULT '[]'::jsonb,
  difficulty text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, position)
);

-- The full conversation log.
CREATE TABLE interview_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES interview_questions (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('assistant', 'user')),
  text text NOT NULL,
  is_followup boolean NOT NULL DEFAULT false,
  judge_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_interview_turns_question ON interview_turns (question_id);

-- Written after each question thread; one per question.
CREATE TABLE question_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL UNIQUE REFERENCES interview_questions (id) ON DELETE CASCADE,
  signals jsonb NOT NULL,
  ratings jsonb NOT NULL,
  missed_points jsonb NOT NULL DEFAULT '[]'::jsonb,
  stronger_outline text NOT NULL,
  facts_used jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The Report button on feedback and questions.
CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_reports_user ON reports (user_id);
