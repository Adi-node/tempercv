-- P1.3 — DB-backed session cookies (the plan's recorded default for login
-- sessions). The blueprint's table list covers product data; sessions are
-- auth plumbing, so they get their own migration rather than a product
-- table.
--
-- "Login: Google sign-in only" (blueprint, decided). The browser holds a
-- random 256-bit token in an HttpOnly cookie; this table stores only its
-- SHA-256 hash, so a database leak cannot be replayed as a login. Sessions
-- expire (7 days); logout deletes the row.

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);
