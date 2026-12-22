# TemperCV — Build Plan and Logbook

The blueprint (`Resume and Interview Prep Platform Product Blueprint.md`) says **what** and **why**. This file says **how, in what order, by whom (main agent or sub-agent), and what is already done**. It is the source of truth for build state: trust it over memory, and update it before ending any session.

## Session protocol (read this first)

1. Read this file top to bottom, then the blueprint section cited by the next step.
2. Pick the first ⬜ step. Do it. Never skip a review to go faster.
3. Prove the step's "Done when" in the real repo — run it, don't recall it.
4. Run the step review. Fix what it finds.
5. Update the step status, append a log entry, commit.
6. Stop or repeat. One step (or one parallel batch) per session keeps sessions short.

**Anti-hallucination rules:**

- The blueprint wins over memory. If a step and the blueprint disagree, follow the blueprint and note the conflict in the log.
- Never write product behavior from memory: copy the rule from the blueprint into the prompt file or code comment you are writing.
- Sub-agent reports are claims. Re-verify "done" yourself before marking a step.
- Environment facts are verified by running commands, and the result is recorded in the log.

## Status legend

⬜ not started · 🔧 in progress · ✅ done, review passed · 🔍 in feature review · ⛔ blocked (say why in the log)

## Golden rules (from the blueprint, never violate)

1. The AI never invents facts. A missing number becomes a question and a placeholder, never a guess.
2. Every quote must exist in the source text, checked by code. Invalid quotes are dropped.
3. Ratings (Weak/OK/Strong) are computed by code, never chosen by the LLM.
4. Code controls flow; the LLM only judges. Every LLM call returns Zod-validated JSON, with one retry on invalid output.
5. Contact details are masked before any LLM call. The uploaded PDF is deleted right after parsing.
6. Resume, README and answer text is wrapped as data — an injection attempt can never change a score.
7. $0 free tier: every LLM call goes through the pg-boss queue — at most 8 req/min to Google, one shared daily counter (default 500), 429 backs off exponentially and retries. **Amended 2026-12-22 by the user's decision: the blueprint's Mistral fallback was removed — Mistral discontinued free API usage (live 402 billing_no_api_budget_configured). Google-only now.**
8. Daily limits: 3 Roasts, 20 Improver suggestions, 2 Interviews. Cached roasts are free. Improving a section counts each bullet individually, with an estimate shown first.
9. A failed evidence fetch never blocks a feature; it reports what could not be checked.
10. Prompts are versioned files. Bumping the prompt version busts caches.

## Verified environment (2026-12-19)

Docker 29.10.1 + Compose 5.8.1 · Node v26.15.0 · pnpm 12.28.0 · git 2.56.1 — all installed on the dev machine.

## User-provided inputs (prepare before the step that needs them)

| Input                                                                                | Needed by                        | Status                                                                                                                               |
| ------------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Google OAuth client ID + secret                                                      | P1.3                             | ✅                                                                                                                                   |
| Google AI Studio API key (Gemini)                                                    | P1.5                             | ✅                                                                                                                                   |
| Mistral API key                                                                      | P1.5                             | ✗ — free tier discontinued (402 billing_no_api_budget_configured, verified live); fallback removed by the user's decision 2026-12-22 |
| 15–20 anonymized test resumes in the gitignored `resume/` folder                     | P2.9 gate (start collecting now) | ⬜                                                                                                                                   |
| 5 sample interview answers (strong, vague, wrong, don't-know, one injection attempt) | P4.6 gate                        | ⬜                                                                                                                                   |
| The single template design                                                           | P3.2                             | ⬜                                                                                                                                   |
| Hosting decision (VPS is the leading candidate)                                      | P5.7                             | ⬜                                                                                                                                   |

## Reviews — the bug-catching cadence

**Step review, after every step, no exceptions:**

- `pnpm typecheck`, `pnpm lint` (Biome), `pnpm test` (Vitest) all green.
- The step's "Done when" demonstrated for real.
- Diff self-reviewed; conventional commit, e.g. `feat(p1.4): pdf parsing`.
- Status updated and log entry appended.

**Feature review, when a blueprint feature (Roast, Improver, Interview…) is complete:**

- A review sub-agent reads the diff with the blueprint section and the step list as its brief, hunting for: blueprint-rule violations, missing validation, invented behaviors, privacy slips (contact leakage, PDF retention, injection gaps).
- The resume test set runs through the feature; numbers go in the log.
- Every finding is fixed before the next step starts. Log line: "Caught in review: …".

**Phase gate, the official test from the blueprint:**

- Gate test + test-set eval results in the log + git tag (`p1-gate`, `p2-gate`, …). A failed gate blocks the next phase.

## Sub-agent playbook — speed without losing control

Good delegates: pure-code modules (rule checks, fetchers, parsers, tests), research (library APIs and patterns), and reviews. Bad delegates: anything spanning many files, schema design, or prompt writing — core product judgment stays with the main agent.

Every sub-agent starts with **zero context**, so each brief must include: the repo layout, the step's exact text, the quoted blueprint rules it must obey, the files it may touch, its "Done when", and "do not edit plan.md — report back instead".

- `explore` — research: pdfjs-dist text/position/annotation APIs, pg-boss patterns, minimal Google OAuth flow, Puppeteer-in-Docker memory notes, Web Speech API quirks. Output: short notes saved to `docs/notes/<topic>.md`.
- `general` — one vertical implementation chunk each: the three evidence fetchers in parallel, rule-check groups, Playwright tests, eval scripts. Verified by the step review before any step is marked done.
- `general` with a review brief — the feature reviews above.

Parallelization map: P1.6 fetchers (3 agents) · P2.1 + P2.2 rule and evidence checks (2–3 agents) · P5.6 e2e tests + eval scripts.

## Open implementation defaults (decide at the step, then record the outcome here)

- LLM fallback (post-Mistral): **none wired — Google-only, decided 2026-12-22.** Research verdict: Mistral's free API is dead (402/2314; the free plan now includes no API usage at all; retired Dec 7–12, 2026); OpenRouter :free is 50 req/day and free-model providers may train on prompts — unacceptable for friends' resume text; NVIDIA NIM is a one-time 1000–5000 credit pool, phone verification, evaluation-only terms, and guided_json is a nonstandard nvext param; SambaNova 20 RPD; Cerebras/Hyperbolic/Together/Fireworks card-walled or gone. **A second Google Cloud project for overflow quota is against Google ToS §2d (quota-circumvention clause, documented enforcement) — never do this.** Pre-vetted option if the 500/day wall is ever hit for real: **Groq via official `@ai-sdk/groq`** — no card, no retention/training by default, strict `json_schema` (gpt-oss-20b/120b, qwen3.8-27b), limits 10 RPM / 100 RPD / 8K TPM / 200K TPD, overflow-only, fits the 8 req/min queue. Natural decision checkpoint: **P5.5 free-tier audit**. — ✅ user-confirmed 2026-12-22: stay Google-only, Groq parked

- P1.5 LLM pipeline: adopted the plan's defaults — `generateObject` + Zod (blueprint-locked name; the SDK v7 marks it deprecated in favor of generateText+Output.object, kept as the blueprint says, noted for a future major), pg-boss v12 as queue+throttle carrier with the pacing/counter/backoff in code, daily counter as a migration-0004 table (pg, atomic upsert). **Mistral fallback: blueprint conflict — the live key answers 402 billing_no_api_budget_configured (free tier discontinued); the user decided 2026-12-22 to remove the fallback code entirely (`@ai-sdk/mistral` uninstalled; the .env key is the user's to remove). Google 429 → exponential backoff + pg-boss retry (limit 2, 5 s base) → dead-letter → honest failed state.** — ✅ (2026-12-22)
- P1.2 DB access: default `pg` + plain SQL migration files, no ORM. — ✅ (2026-12-21, adopted the default; JSON columns as `jsonb`, uuid PKs, CHECK constraints only where the blueprint fixes values)
- P1.3 sessions: default DB-backed session cookies. — ✅ (2026-12-21, adopted the default: 256-bit token in an HttpOnly `SameSite=Lax` cookie, 7-day expiry; only its SHA-256 hash is stored — `sessions` table, migration `0002`)
- P1.4 upload: default busboy streaming, 10 MB cap. — ✅ (2026-12-21, adopted: busboy 1.6 multipart streaming into a capped in-memory buffer; the PDF is never written to disk at all, so the blueprint's "deleted right after parsing" holds by construction — the one buffer is zero-filled in the route's finally and pdfjs detaches its own copy; no fs write path exists in src/)
- P1.1 dev server: default `tsx watch` for the API (Node 26 native type-stripping was the alternative; tsx avoids constraining future syntax). Shared ships TS source via `exports` — consumed directly by tsx and Vite, no build step. — ✅ (2026-12-20)

---

# P1 — Skeleton and pipeline

**Gate: upload a real PDF and see the structured profile and GitHub evidence in the UI.**

**P1.1 Repo scaffold** — ✅ · delegable
pnpm workspace: `apps/api` (Express + TypeScript strict), `apps/web` (Vite + React + Tailwind), `packages/shared` (Zod schemas + types), root scripts (`dev`, `test`, `lint`, `typecheck`), Biome config, Vitest, `.gitignore` with `resume/`, README stub.
Done when: `pnpm install && pnpm dev` serves the API on :3000 (`/health` ok) and the web app on :5173; lint, typecheck and scaffold tests all pass.

**P1.2 Postgres + migrations** — ✅
docker-compose Postgres; migration runner; **all tables from the blueprint's database design** (users, usage_counters, resumes, resume_versions, evidence_items, job_descriptions, roast_runs, findings, suggestions, interview_sessions, interview_questions, interview_turns, question_evaluations, reports), JSON columns as specified.
Done when: `docker compose up -d`, migrations apply, and an API smoke query returns.

**P1.3 Google sign-in** — ✅
OAuth code flow, users row, DB session cookie, protected routes, logout.
Done when: a real Google sign-in works in dev; a protected route returns the identity.

**P1.4 Upload + PDF parsing** — ✅ · pdfjs-dist research ran via `explore` → `docs/notes/pdfjs-dist.md`
Upload endpoint; `pdfjs-dist` extraction of text in reading order (position data) plus link annotations; non-resume early rejection; parse warnings (scrambled order, odd characters, missing sections); PDF bytes deleted immediately after parsing; scanned PDFs get a clear error with tips.
Done when: a real resume PDF returns ordered text, links and warnings; the uploaded file no longer exists on disk.

**P1.5 First LLM call: profile extraction** — ✅
`packages/shared`: Resume Profile schema (sections, items with stable IDs, contact kept separate, parse warnings). Contact masking utility. Prompt file `prompts/profile/v1`. Vercel AI SDK — `@ai-sdk/google` primary, `@ai-sdk/mistral` fallback — through `generateObject` with Zod. pg-boss queue with the global throttle, shared daily counter (default 500) and backoff. Store the base `resume_versions` row.
Done when: upload produces a Zod-valid profile in the DB; a log dump proves no contact field ever reached a prompt; ~~a forced 429 switches to Mistral~~ — replaced by the user's 2026-12-22 decision: a forced 429 backs off exponentially, retries via pg-boss, then dead-letters to an honest `failed` state (Mistral's free tier no longer exists).

**P1.6 Evidence fetchers** — ✅ · 3 parallel sub-agents
GitHub (repos, languages, README presence, stars, last commit, commit counts; about 60 requests/hour unauthenticated), Codeforces (rating, solved), LeetCode (unofficial endpoint, best effort). Fetches run through pg-boss with SSE progress; every item is tagged with its source; failures become "could not be checked" and never block.
Done when: a resume with all three links produces tagged evidence rows; a dead link blocks nothing.

**P1.7 Minimal UI** — ⬜ · Stitch MCP
Upload screen, profile view, evidence view, SSE progress. Minimal is fine for P1 — references welcome, not required.
Done when: the P1 gate passes in the browser.

**P1.8 P1 gate + feature review** — ⬜
Feature review, then the gate: 3 real resumes through the full pipeline. Eval results in the log; tag `p1-gate`.

---

# P2 — Resume Roast

**Gate: the test set produces findings with verified quotes and zero invented lines.**
The Roast never rewrites anything — fixes live in the Improver.

**P2.1 Rule checks in code** — ⬜ · delegable, pure code
Page count, missing sections, date consistency, bullet length, buzzword list, typo heuristics, parse health. Pure functions with unit tests.

**P2.2 Evidence checks in code** — ⬜ · delegable
Skills vs project stacks vs GitHub data; unproven skills; strong repos missing from the resume; project repos without README.

**P2.3 Section analysis** — ⬜
One LLM call per section, parallel through the queue, freshers-tuned rubric prompts (`prompts/roast/<section>/v1`), Zod-validated findings: quote, severity, category, reason, fix direction. Low temperature. Judge freshers as freshers: no work experience is not a critical issue.

**P2.4 Validation + ratings** — ⬜
Quote-exists check in code, duplicate merge, per-section caps, top 3 by severity; report nothing when nothing is wrong. Ratings (Impact, Clarity, Relevance, Structure = Weak/OK/Strong) computed by code from severities.

**P2.5 Verdict + strengths** — ⬜
One LLM call, stored in neutral tone.

**P2.6 Tone layer** — ⬜
Gentle / Honest (default) / Savage rewrite wording only; quotes, severity and IDs stay locked; neutral findings are stored, so a tone change never re-runs the analysis.

**P2.7 Caching + limits** — ⬜
`roast_runs` cached by input hash (resume + JD + prompt version); the same resume gives the same roast; cached hits are free; the 3/day limit is enforced here.

**P2.8 Roast UI** — ⬜ · Stitch MCP
Tone + optional JD input; SSE progress (formatting → GitHub → each section); report page (verdict, four ratings, top 3 problems, what is working, full findings); a finding click highlights its line; "Fix this in the Improver" stub link.

**P2.9 P2 gate + feature review** — ⬜
Eval script over the full test set: quotes verified (must be 100%), invented lines (must be 0), duplicate rate, caps respected, nothing reported on a clean resume. Sub-agent review; fix everything; tag `p2-gate`.

---

# P3 — Resume Improver

**Gate: every finding from a roast can be fixed end to end and the export passes parse-back.**

**P3.1 Editor core** — ⬜
Section cards that reorder, hide and delete; live preview; undo/redo; autosave; one-page warning; plain-text bullets with simple bold markers; roast findings as badges on sections. Each version stores a full copy; base plus tailored versions.

**P3.2 The single template** — ⬜ (needs the user's design)
One classic single-column HTML/CSS template used by both the live preview and PDF export.

**P3.3 Improve one bullet** — ⬜
Allowed facts = profile + evidence. The suggestion lists the facts it used and asks questions for missing numbers, with placeholders. Code scans for numbers, percentages and technology names; anything outside the allowed facts is rejected and regenerated. Accept / Reject / Try another. One suggestion at a time. User answers go straight into the bullet and the profile. Editing a bullet with a pending suggestion marks it stale.

**P3.4 Improve section** — ⬜
The bullet workflow in parallel, then a consistency pass. Each bullet counts individually against the 20/day limit, with a pre-run estimate.

**P3.5 Other workflows** — ⬜
Skills cleanup (mostly code: aliases merged, duplicates removed, grouping, unproven flagged); headline/summary (profile facts only); tailor for job (JD keywords extracted once and cached, code scores relevance, one LLM call explains, the tailored copy is a new version, rewrites still need Accept); fix a finding (the finding's fix direction goes into the prompt).

**P3.6 Style guard** — ⬜
Banned buzzwords, plain verbs, varied verb starts, the user's own wording kept where already fine. "No change needed" is valid. A skill without evidence triggers "Do you actually know this?".

**P3.7 PDF export** — ⬜
Puppeteer + headless Chromium in the API container; real selectable text and clickable links; export warns if placeholders like [X users] remain; browser print as fallback.

**P3.8 Parse-back test** — ⬜
Our own parser reads the exported PDF and checks that every section is found; the result is shown in the UI.

**P3.9 P3 gate + feature review** — ⬜
Fix every finding from a real roast end to end; parse-back green across the test set; tag `p3-gate`.

---

# P4 — AI Interview

**Gate: a standard 10-question interview completes with a report, a saved log, and working deletion.**

**P4.1 Setup + plan builder** — ⬜
Setup choices: version, type (Technical / HR-behavioral / Mixed), length (5/10/15), style (Friendly / Standard / Tough), mode (Interview / Practice), optional JD. Code builds the topic pool (projects, skills — unproven weighted extra — education, behavioral themes) and fills slots. One LLM call per slot returns the question, a hidden checklist, difficulty and follow-up angles; Zod-validated; the plan is saved and resumable. The user sees topics, never questions.

**P4.2 Conversation loop** — ⬜
The next question streams over SSE. The judge call returns checklist points covered, each with a quote from the answer that code verifies, plus flags: too short, off-topic, don't know. Code decides: follow-up if points are missing and fewer than 2 were used, else next question. A follow-up sees only its own thread. Repeat / Skip / "I don't know" buttons. A one-word answer triggers one nudge that counts as a follow-up.

**P4.3 Evaluation + report** — ⬜
Per question: one call for dimension signals (relevance and correctness, depth, structure, clarity), missed points, and a stronger-answer outline built only from real facts through the same new-fact check. Code computes Weak/OK/Strong from checklist coverage and signals. One summary call writes strengths and the top 3 improvements in the chosen style. Low coverage or "I don't know" on a resume skill/project becomes a finding (source: interview) in the Improver's to-do. The report states the honest limits.

**P4.4 Log + lifecycle** — ⬜
The full log (questions, answers, evaluations, report) is saved when the interview ends. Delete one interview / all interviews with cascades. A pg-boss cron discards unfinished sessions after 24 hours.

**P4.5 Interview UI** — ⬜ · Stitch MCP
Setup screen, text chat interface, report page.

**P4.6 P4 gate + feature review** — ⬜
A standard 10-question interview on a real resume; the 5 sample answers each behave correctly — the injection attempt changes no score; deletion verified end to end; tag `p4-gate`.

---

# P5 — Hardening and launch

**Gate: a fresh friend completes all three features on the deployed URL.**

**P5.1 Limits everywhere + capacity state** — ⬜
3/20/2 enforced on every path; the shared-key ceiling produces the "AI capacity reached for today" state.

**P5.2 Delete controls** — ⬜
One-click delete of everything: resumes, versions, evidence, runs, suggestions, interviews and account data.

**P5.3 Report buttons** — ⬜
On every question and every piece of feedback, writing to the `reports` table.

**P5.4 Voice layer** — ⬜
Browser speech recognition for input, browser TTS for questions, an editable transcript before sending; works best in Chrome.

**P5.5 Free-tier audit** — ⬜
Check the real AI Studio project limit against the 500 default; tune daily limits; watch the first multi-user days.

**P5.6 Playwright e2e** — ⬜ · delegable
Upload → roast → fix → export → interview happy paths.

**P5.7 Hosting + deploy** — ⬜ (user decides; VPS leading)
Docker on the Ubuntu VPS — Chromium fits the 8 GB with the browser-print fallback. Settle Tailscale-vs-public access and the Google OAuth redirect URIs at this step.

**P5.8 Launch review** — ⬜
A fresh friend completes all three features on the deployed URL; tag `v1`.

---

# Build log (append at the bottom, chronological)

- **2026-12-19** — Planning session complete: blueprint fully decided (TemperCV, $0 free-tier AI via Vercel AI SDK, five phases with gates). `plan.md` created. Nothing built yet. Next step: **P1.1**.
- **2026-12-20** — `AGENTS.md` (repo constitution for coding agents) and `README.md` (project front door) added. No build step consumed. Next step: **P1.1**.
- **2026-12-20** — **P1.1 done and review-passed.** Scaffolded the pnpm workspace: `apps/api` (Express 5.3 + TS strict, `tsx watch` dev runner, `/health` built on a Zod schema from shared, app factory split from the listener for supertest), `apps/web` (Vite 8.4 + React 19.3 + Tailwind 4.3 via `@tailwindcss/vite`, dev proxy `/health` → :3000, the page fetches it), `packages/shared` (Zod 4.6 schemas + types, exported as TS source, consumed by both). Root scripts `dev`/`typecheck`/`lint`/`test` (+ `build`, `test:watch`, `lint:fix`), Biome 2.6 (spaces, single quotes, import sorting, `pnpm-lock.yaml` excluded from formatting), Vitest 5 projects for shared + api, root `tsconfig.base.json` (strict), `.gitignore` rewritten, lockfile committed.
- **2026-12-21** — **Local-files correction.** The user marked the blueprint and `test_resumes/` as local files via a new `# local file` section in `.gitignore`. The blueprint had landed in the initial commit; since the remote was empty, the commit was amended (`e6eecd7`) so it is gone from history entirely, not just untracked going forward. `test_resumes/` was never tracked. `AGENTS.md` gained the "Local files" rules (never track local files, never touch the user's ignore section, `git status --porcelain` check before every commit, ask the user if the blueprint is missing); README no longer links the blueprint. Stale upstream tracking cleared. Next step: **P1.2**.
  - Proof, run not recalled: `curl :3000/health` → `{"status":"ok","service":"tempercv-api",…}`; `:5173` → HTTP 200 with `<title>TemperCV</title>`; proxied `:5173/health` returns the API JSON, so the two servers talk; `vite build` succeeds and its emitted CSS contains the Tailwind utilities. Step review: `pnpm typecheck` ✅ (TypeScript 7.1.2 native — resolved as latest, handles the whole config), `pnpm lint` ✅ (29 files), `pnpm test` ✅ (4 tests: 3 schema in shared, 1 supertest in api).
  - Recorded environment facts: TS 7.1.2, Vitest 5.1.2, Biome 2.6.11, Zod 4.6.7, Express 5.3.0, React 19.3.1, Vite 8.4.4, Tailwind 4.3.5. pnpm 12 blocks dependency build scripts by default: allowlist lives in `pnpm-workspace.yaml` (`onlyBuiltDependencies: [esbuild]`), approved once via `pnpm approve-builds esbuild --yes`.
  - Privacy guard applied before first commit: `test_resumes/` already held 9 real resume PDFs — gitignored alongside `resume/`, never staged. `dist/`, `.env*`, `uploads/` ignored too.
  - Conflict noted and resolved per the user's explicit instruction: `.gitignore` listed the blueprint file itself as ignored; the user asked for the blueprint in the initial commit (README and plan link to it as source of truth), so the line was removed and the blueprint is committed.
  - Initial commit includes the docs (README, AGENTS, plan, blueprint) plus the scaffold. Next step: **P1.2 Postgres + migrations**.
- **2026-12-21** — **P1.2 done and review-passed.** Docker Compose Postgres (`postgres:16` — image already on the dev machine; swapping the tag is one line in `docker-compose.yml`), `pg` 8.23.1 with a forward-only SQL migration runner (`apps/api/src/db/migrate.ts`, `pnpm db:migrate`; records ids in `schema_migrations`, one transaction per file; pure helpers unit-tested). `migrations/0001_init.sql` creates all 14 blueprint tables with jsonb for every JSON column; CHECK constraints only where the blueprint fixes values (tone gentle/honest/savage with honest default, severity critical/major/minor, findings.source roast/interview, suggestions.status pending/accepted/rejected/stale, interview type/length 5-10-15/style/mode/input_method, evidence source github/leetcode/codeforces); FKs + cascades realize the blueprint's "how they connect" and delete flows. `/health` gained an optional `db` section (`DbHealthSchema` in shared) via a pool-aware app factory — tests build the app without a pool and never need Postgres.
  - Proof, run not recalled: `docker compose up -d --wait` → container healthy; `pnpm db:migrate` → `migrations: applied 0001_init`, second run → `up to date`; `\dt` lists all 14 tables + `schema_migrations`; `curl :3000/health` → `{"status":"ok",...,"db":{"status":"up","migrations":1}}`; with Postgres stopped the API stays up reporting `db: down` (ECONNREFUSED over v6+v4) and recovers on restart.
  - Caught in review: (1) stopping Postgres crashed the API — unhandled `'error'` event on the pg pool; fixed with a pool error listener. (2) Node 26 autoSelectFamily wraps failed connects in an AggregateError with an empty message; the health error now unwraps `errors[]`. (3) Two wrong assertions in the new migrate tests (filenames vs ids). (4) A pre-existing `AGENTS.md` table-format lint failure from the previous session's local-files edit — Biome reformatted it.
  - Schema details recorded (implementation of blueprint text, not product changes): `findings.session_id` added so "findings belong to a Roast run or an interview session" is a real FK pair, enforced exactly-one by the `findings_owner` CHECK; `followup_angles` on `interview_questions` because the plan-builder call returns follow-up angles and the plan is saved/resumable; `created_at` on all tables for stable ordering; uuid PKs. README's Getting started now matches reality (compose + `db:migrate` before `pnpm dev`).
  - Step review: typecheck ✅, lint ✅ (33 files), test ✅ 16 tests (up from 4). Recorded env facts: pg 8.23.1, @types/pg 8.23.1, Docker Compose 5.8.1 `--wait` works with the pg_isready healthcheck. Next step: **P1.3 Google sign-in** — needs the user's OAuth client ID + secret (inputs table).
- **2026-12-21** — **P1.3 done and review-passed.** Google sign-in proved live against real Google: the user's browser completed the OAuth code flow (:5173 → API on :3000 → accounts.google.com → callback) and the protected route `GET /api/auth/me` returned their identity into the UI. The flow is hand-rolled on global fetch — **no new dependency** (the locked stack says record and ask before adding libraries; Google's flow is one redirect plus one token POST): `apps/api/src/auth/google.ts` builds the authorization URL (`openid email`, `prompt=select_account` so friend-testers can switch accounts), exchanges the code at the token endpoint, and verifies the id_token's aud/iss/exp/email_verified/sub claims — the signature is not re-checked locally because the token arrives directly from Google's token endpoint over the same TLS call we made (reasoning documented in the code). DB-backed sessions per the plan's recorded default: 256-bit random token in an HttpOnly `SameSite=Lax` cookie (7 days); **only its SHA-256 hash is stored** — `sessions` table via migration `0002_sessions.sql` (the blueprint's table list covers product data; auth plumbing sits beside it — noted here per the open-defaults rule, not a product change). OAuth state cookie (10 min) + constant-time compare for CSRF; Google-side errors, state mismatches and exchange failures redirect to the web app as `?authError=` and the UI renders one human line. Routes mounted at `/api/auth`: sign-in entry, callback, protected `/me` (401 without a valid session) and `/logout` (deletes the row, clears the cookie). An `AuthStore` seam (pg implementation + in-memory one for tests) keeps the P1.2 no-Postgres test convention; an `AuthMount` composes store + Google wiring + web origin into the app factory. Missing creds never take the API down (the P1.2 lesson): sign-in answers 503 with the exact `.env` fix while `/health` stays green. `process.loadEnvFile` loads the repo-root `.env` (Node 26 fact, verified live: it never overrides existing env vars, so shell env wins); `.env` is user-owned, mode 600, gitignored, holds the real secrets; `.env.example` documents every key and the exact redirect URI (`http://localhost:3000/api/auth/google/callback`) without any secret. Minimal sign-in/sign-out added to the scaffold page (the real UI is P1.7); Vite dev proxy extended to `/api`.
  - Proof, run not recalled: the user signed in for real at `localhost:5173` and the page showed their identity from `/api/auth/me`; Postgres holds their `users` row (google_id + email — kept out of this committed log) and one `sessions` row valid ~7 days; the dev log recorded zero auth errors. Before the creds arrived, the whole session mechanics were already proven live without Google: a session row inserted as the callback would → `/api/auth/me` returned the identity [200]; no cookie → [401]; logout deleted the row (count 0) + cookie, then [401]; unconfigured sign-in → [503] with guidance; `migrations: applied 0002_sessions` on live Postgres.
  - Caught in review: (1) the shared auth test used the `crypto` global, which the shared tsconfig's ES2023-only lib does not provide — replaced with a literal UUID. (2) `NOT_CONFIGURED_HINT` was referenced before its declaration in `index.ts` — a TDZ ReferenceError precisely when creds are missing, the state the hint guards; moved above first use. (3) The routes-test helper put the same value in the state cookie and the URL, so the "mismatched state" test actually matched — the helper now takes cookie-state and query-state separately. (4) Three stacked dev instances had accumulated on the machine (the pre-paste API on :3000 had no creds, since env loads at boot, plus two crashed/idle duplicates) — all stopped, one clean stack started, and the live sign-in then worked first try.
  - Privacy guard, run: `git status --porcelain` before the commit shows only P1.3 files; `git check-ignore .env` confirms the secret file is ignored and it is never staged; the client secret was never printed to any log or output; the user's own email appears in chat only, not in this log.
  - Step review: typecheck ✅, lint ✅ (48 files), test ✅ 52 tests (up from 16; new: shared auth schemas, cookie parser, session tokens, Google URL/exchange/id-token checks, and a full simulated OAuth round trip through the real routes). Recorded env facts: Node 26 `process.loadEnvFile(path)` exists and does not override existing env; Express 5 still writes `res.cookie` but no longer parses request cookies (hand-rolled parser, unit-tested). Next step: **P1.4 Upload + PDF parsing** — the pdfjs-dist research via `explore` is the delegable part.
- **2026-12-21** — **P1.4 done and review-passed.** Upload + PDF parsing live at `POST /api/resumes` (protected; 401 without a session, matching the auth convention). Multipart streams through **busboy 1.6** into a capped in-memory buffer — the adopted open default, recorded above: the PDF is **never written to disk**, so the blueprint's "uploaded PDF is deleted right after parsing" holds by construction (single buffer zero-filled in the route's `finally`; pdfjs detaches its own copy; `grep` proves no fs write path anywhere in `src/`). Parsing uses **pdfjs-dist 6.5.438** (pinned `-E`; legacy Node build; no worker in Node; types bundled; no pnpm build-script allowlist needed) — chosen from a verified `explore` research pass whose notes live at `docs/notes/pdfjs-dist.md` (import specifiers, buffer detachment, coordinate spaces, annotation shapes, all confirmed by running code). Extraction: text items arrive in content-stream order with baseline coordinates; **reading order is rebuilt by pure, unit-tested code** (`src/parse/reading-order.ts`) — cluster items by baseline y with the verified tolerance `max(2, 0.5 × font size)`, sort lines top-to-bottom and items left-to-right with a 1.2 pt join gap; in-page rotated runs are bucketed out. The blueprint's three parse warnings are pure code (`src/parse/inspect.ts`): **scrambled_order** (a stream-vs-visual displacement metric, plus a high-precision persistent-column-gutter detector that refuses to fire on right-aligned dates), **missing_sections** (the four core sections), **odd_characters** (replacement chars, `(cid:N)` markers, controls, private-use glyphs; ≥ 3). Rejections per blueprint: scanned PDFs (no text + image ops via `getOperatorList`) → **422 with tips**; long no-signal documents → **422 not_a_resume** (conservative: ≤ 1 of 4 resume-signal families and > 1200 chars — a false reject is worse than a stray doc getting roasted); non-PDF bytes (magic sniffed in the first 1 KB) → **415**; corrupt → **422 invalid_pdf**; encrypted → **422** (`PasswordException` instanceof verified in research); over 10 MB → **413**. Links carry the real URL (`url ?? unsafeUrl`, scheme-less values normalized — verified against a real resume with a scheme-less link) plus the visible line under the annotation rect. Persistence: migration `0003` adds `resumes.parse_result` (jsonb) — the bridge P1.5's profile extraction will read; a resumes row is created only on a successful parse; ResumesStore seam (pg + memory, the P1.2 no-Postgres test convention; memory rows use real UUIDs). Shared package: `ParsedResume`/`ParseWarning`/`ParsedLink`/`ResumeUploadResponse`/`UploadError` Zod schemas — every response validated, our own output included.
  - Proof, run not recalled: live `curl -F file=@test_resumes/resume.pdf` → **201**, lines in true visual order (name → contact → EDUCATION → SKILLS → WORK EXPERIENCE …), **5 links** including the project-repo GitHub link and the label lines that hide the URLs, warnings `[]` (a clean single-column resume — honest emptiness). `Manav_Resume.pdf` → `scrambled_order` warning (real two-column layout) + 4 links (github/portfolio/mailto/linkedin); `resume (copy).pdf` → `missing_sections: projects`. "The uploaded file no longer exists on disk", proven: `find /home/adi/tempercv /tmp /home/adi -name '*.pdf' -newer <pre-upload marker>` → nothing; no `uploads/` dir; the Postgres rows hold only structured JSON (pages/links/warnings/text — a jsonb query confirms zero PDF bytes). Error paths live: scanned fixture → 422 + tips; essay fixture → 422 not_a_resume; junk bytes → 415; corrupt → 422; 11 MB → 413; no cookie → 401.
  - All 9 local test resumes ran through the parser: 8 produce sane order (name → contact → sections; 42–120 lines, 0–23 links); the two warnings above fired on exactly the two layouts that deserve them. Observed extraction artifact, **documented, not "fixed"** (the AI never invents facts, including "repairs"): `Dev_Raj_Resume.pdf` (a Canva-style design) carries mid-word spaces ("De vOps", "Re dis") that **pdfjs itself inserts** when merging per-word-positioned runs — inside single text items, before our joiner (v6 combining is not configurable); text stays readable for P1.5. Icon-font glyphs prefix some `cv.pdf` lines ("H +91 …") — faithful extraction, tolerable.
  - Caught in review: (1) **live curl caught a race the in-process tests could not** — with small one-chunk bodies req's `close` fired before busboy flushed the file part, wrongly answering 400 no_file; fixed by settling only when `req.readableEnded` is false (a destroyed stream), otherwise letting busboy's own close settle. (2) The memory resumes store returned `memory-resume-1` ids that failed the response schema's `z.uuid()` — now real `randomUUID()`s. (3) pdfjs v6 types export `paintImageMaskXObject`, not the research notes' `paintJpegXObject` — image-mask ops (fax-style scans) are counted too. (4) My own test-expectation mistakes, all caught by the suite: a 3-item reversal keeps the middle item at displacement 0; each `(cid:N)` marker counts as one odd occurrence; the column-detector fixture's gutter must clear `minGap = max(30, 10% of page width)`. (5) Lint: an unused destructure/import, `\p{Cc}` instead of literal control chars in a regex, an implicitly-any `let`.
  - Step review: typecheck ✅, lint ✅ (65 files), test ✅ **105 tests** (up from 52; new: shared resume schemas 8, reading-order 9, inspect 12, parse fixtures 8, routes 11 — plus the migration-list test updated for 0003). Recorded env facts: pdfjs-dist 6.5.438 (legacy ESM build recommended in Node; `getDocument` throws on a Buffer and detaches exact-cover Uint8Arrays; `doc.destroy()` is gone → `task.destroy()`; `getAnnotations()` default intent `'display'` keeps links, `'print'` silently drops them; `hasEOL` unreliable, empty-string items filtered), busboy 1.6.0 (`'finish'` deprecated → use `'close'`; file streams expose `truncated` + a `'limit'` event), @types/busboy 1.5.5. The dev stack was stopped after the proof (restart with `pnpm dev`); smoke rows cascade-deleted from dev Postgres. Next step: **P1.5 First LLM call: profile extraction** — needs the user's Google AI Studio + Mistral API keys (inputs table).
- **2026-12-22** — **P1.5 done and review-passed, with one blueprint amendment decided by the user: the Mistral fallback is gone.** The pipeline: upload (P1.4) now enqueues a profile-extraction job on **pg-boss 12.43.0** (queue `llm`, retryLimit 2 with exponential backoff from 5 s, 120 s expiry, dead-letter `llm-dead`; queues must be `createQueue`d in v12 before workers attach — its `createQueue` is idempotent). The job: reads `resumes.parse_result`, extracts contact **in code** (never the LLM: emails/phones/URLs via the shared detectors, links from annotations with mailto:/tel: feeding the record when text hides them, name = first name-like line of page one), **masks** the text, wraps it in code-drawn `<<<BEGIN_RESUME_DATA … END_RESUME_DATA>>>` markers, calls the LLM, then `buildProfile` runs the code guards: stable IDs (`kind:n`), **invented-content guard** (every heading/subheading/dates/bullet must exist in the source by skeleton containment — lowercase alphanumerics only, so pdfjs's mid-word spaces cannot make a faithful copy look invented; invented fields are dropped and counted, never stored), empty items/sections dropped. Stores the base `resume_versions` row (sections + contact as jsonb, `content_hash` = sha256 of canonical sections+contact JSON) and sets `resumes.profile_status` = ready. New read path `GET /api/resumes/:id` (owner-checked, uuid-guarded, our-own-output validated) serves status now, profile later. Migration **0004**: `resumes.profile_status/profile_error` + `llm_daily_usage` (the one shared daily counter — atomic upsert, day boundary = Postgres `CURRENT_DATE`). **Prompt** lives at `apps/api/prompts/profile/v1.md` (version = directory, bumped not edited; instructs verbatim extraction, `other` for objective/hobbies/references, data-never-instructions; no example contact inside — the outgoing scan would refuse it). **LLM client** (`ai` 7.1.16 + `@ai-sdk/google` 4.0.147, `gemini-3.5-flash-lite` verified live on the Generative Language API): `generateObject` + Zod, `maxRetries: 0` — we own the policy: one retry on invalid output, 429 → pacer backoff (15 s doubling to 5 min) → transient for pg-boss; daily counter checked and incremented **per provider request including failed ones** (honest budget), permanent `LlmCapacityError` over the limit (default 500, `LLM_DAILY_LIMIT`); **the outgoing-prompt contact scan**: every call scans system+user with the shared detectors and REFUSES TO SEND on any hit — "masked before any LLM call" is structural, and the scan-counts log line is the proof. Handlers classify failures: capacity/invalid-output/not-configured → `failed` + human message, job completes; anything else → pg-boss retry → dead-letter → `failed` with the retry-exhausted message.
  - **Blueprint conflict, resolved by the user (2026-12-22): Mistral removed.** The blueprint (models section, locked stack) says "Mistral's free tier as the fallback when Google returns 429" — the live key answers **HTTP 402 `billing_no_api_budget_configured`** on every call: Mistral discontinued free API usage. The user investigated and decided: **remove the fallback code entirely** (`@ai-sdk/mistral` uninstalled; `MISTRAL_API_KEY`/`MISTRAL_LLM_BASE_URL` dropped from `.env.example`; the `.env` key is the user's to remove). Golden rule 7 and the P1.5 done-when are amended accordingly: a forced 429 now backs off, retries, and dead-letters to an honest failure — no fallback exists. The fallback mechanics were fully proven (unit-level through the real SDK with injected fetch: 429 → Mistral called, counted; live: the mock's 429 triggered the switch) before removal, so the removal is a product decision on a working mechanism, not a workaround.
  - Proof, run not recalled: clean live upload of the synthetic fixture → log: `masked (name=1 email=1 phone=0 url=2)` → `contact-scan clean (email=0 phone=0 url=0)` → **`ok via google (daily 1/500)`** → `stored — sections=6 items=12 dropped=0`; Postgres: `profile_status=ready`, the base version row (6 sections jsonb, 12 items, sha256 content_hash), `llm_daily_usage=1`. The full profile read back via `GET /api/resumes/:id` — Zod-valid, sections correctly kinded (education/skills/projects/experience/certifications/awards), `education:1`-style stable IDs, contact extracted to its own field. **The no-contact proof**: greps over the entire dev log for every fixture contact string (name, email, all three profile URLs) → **0 hits each**, plus the per-call scan line; the same greps are structural (the client refuses to send on any detector hit — unit-tested). **The forced-429 proof** (final code): a local mock answering Google-shaped 429s → 3 attempts, each `google 429 — backing off, will retry` with the pacer's growing pauses, then dead-letter → `failed` with "The profile could not be extracted after several attempts. Please upload the resume again." — surfaced honestly on the GET read path. The counter honestly read 11 provider requests at the end (1 clean success + a validation-shaped double count + the 429 cascade; failed requests count — they consumed quota windows).
  - Caught in review: (1) **The masker's URL pass ran before the email pass and ate email domains** — `jane.doe@example.com` became `jane.doe@[LINK]`, so the email count was 0 and the address shape half-survived; detector order is now emails → URLs → phones → name, with the same regexes shared by find/scan/mask so extraction and masking can never disagree. (2) `tel:` without slashes never matched the scheme regex — phones were caught by the phone pass instead of the URL pass; scheme split into `https?|ftp` (require `//`) vs `mailto|tel` (no slashes). (3) Name masking was substring-based — a name like "Go" would chew up every occurrence of the word; now word-bounded, minimum 4 characters. (4) `looksLikePersonName` used `[\p{L}]+` and rejected Devanagari names (vowel signs are `\p{M}`) — now `[\p{L}\p{M}]+`. (5) pg-boss v12 errors "Queue llm does not exist" on worker attach — queues must be created first; `createQueue` is idempotent (`ON CONFLICT DO NOTHING`), the DLQ first because the main queue references it. (6) The P1.3 smoke convention needed a fix: `sessions.token_hash` is **text** (hex digest), not bytea — `decode()` inserted bytea garbage and the cookie 401'd. (7) `generateObject` with a `z.ZodType<T>` parameter loses SDK inference — explicit cast after the SDK's own Zod validation. (8) Express 5 types `req.params.id` as `string | string[]` — guarded before the uuid SQL compare. (9) My own test-expectation mistakes, all caught by the suite: the url count includes the domain inside an email (fail-closed, documented); `[NAME]` needed in a toEqual; the mailto/tel expectation.
  - Privacy guard, run: the proof used the committed synthetic fixture (`apps/api/fixtures/sample-resume.pdf` — fake contact), not the friends' real test resumes: AGENTS.md says `test_resumes/` never goes anywhere but our own local pipeline, and free-tier terms allow provider-side prompt use — real resumes reach the LLM only at the P1.8 gate, the blueprint's explicit instruction. No contact string appears in any committed file or log entry (the log records counts, ids and statuses only). The 429 mock lives in /tmp, never the repo. Smoke rows cascade-deleted from dev Postgres (`llm_daily_usage` keeps today's honest 11).
  - Step review: typecheck ✅, lint ✅ (88 files), test ✅ **171 tests** (up from 105; new: shared masking 10, profile schemas 6, pacer 7, client-through-real-SDK 9, extract-contact 6, build 6, extract+handler 9, routes 12, resume schema 1). Recorded env facts: `ai` 7.1.16 / `@ai-sdk/google` 4.0.147 / pg-boss 12.43.0 (installed latest; **`generateObject` is marked deprecated in ai v7** in favor of `generateText`+`Output.object` — kept because the blueprint locks the name; noted for a future major), zod 4.6.7 now a direct api dep (was transitive). `gemini-3.5-flash-lite` and `mistral-small-latest` both verified live before use (models endpoints); the ai package's bundled agent skill was pnpm-approved (`pnpm approve ai` — read-only version-matched docs). Deprecation warning from the SDK prints once per process — harmless, known. The dev stack was stopped after the proof (restart with `pnpm dev`). Next step: **P1.6 Evidence fetchers** — 3 parallel sub-agents per the playbook.
- **2026-12-22** — **Housekeeping session (no build step consumed).** (1) **Sub-agent usage made explicit.** Observation from the user: sessions hadn't been delegating. The playbook was already in place and P1.4 did use an `explore` agent; P1.1/P1.2/P1.3/P1.5 ran in-session correctly per the playbook's own "bad delegates" rule (scaffold conventions, schema design, auth, prompt writing). The real gap was the reusable prompt and AGENTS.md treating delegation as allowed rather than expected — `AGENTS.md` now says **delegation is the default for delegable-marked work**, log entries must say what ran delegated vs in-session, and the user's session prompt carries the reminder. P1.6 is the first full showcase: 3 fetcher agents in parallel. (2) **Free-fallback research dispatched** after Mistral's free-tier removal (402 billing_no_api_budget_configured, recorded above). Interim recommendation, pending the report: **stay Google-only through testing** — every known no-card alternative is too small to absorb real overflow (OpenRouter :free 50 req/day, Groq ~100 RPD with a hard 8K TPM, NVIDIA NIM no-SLA + phone verification), the queue + 500/day counter + exponential backoff already degrade honestly per the P1.5 amendment, and **P5.5's free-tier audit is the natural decision point** for a fallback. The user decides when the research lands. Next step: **P1.6**.
- **2026-12-22** — **Free-fallback research returned; verdict recorded.** Stay **Google-only** for testing — the primary alone covers the load (peak ~150 req/day ≈ 30% of the verified 500 RPD per-project flash-lite limit). Mistral's free API is confirmed dead (retired Dec 7–12, 2026; error 2314 billing_no_api_budget_configured; the free plan now includes no API usage). No other no-card tier can absorb overflow: OpenRouter :free 50/day + free-model prompt-training risk, Groq cut on Dec 14 to 100 RPD / 8K TPM, NVIDIA NIM one-time credits with evaluation-only terms, SambaNova 20/day, the rest card-walled or gone. **The second-Google-project idea is ruled out: ToS §2d quota-circumvention clause with documented enforcement — recorded so no session ever suggests it.** Groq via official `@ai-sdk/groq` is the single pre-vetted fallback, parked in the open-decisions list for the P5.5 audit. The local blueprint's five Mistral mentions were aligned with the 2026-12-22 decision so no future session "restores" a dead fallback. No build step consumed. Next step: **P1.6**.
- **2026-12-22** — **User decision: stay Google-only.** Confirmed after the research verdict — no fallback gets wired in v1 testing. The pre-vetted Groq option (`@ai-sdk/groq`) stays parked for the **P5.5 free-tier audit**, to be wired only if testers actually hit the 500/day wall. Closes the fallback question until P5.5. No build step consumed. Next step: **P1.6**.
- **2026-12-22** — **P1.6 done and review-passed — the first full three-agent delegation showcase.** Evidence fetchers live: upload now detects GitHub / LeetCode / Codeforces links from BOTH the P1.4 link annotations and plain text (the shared masking detectors find scheme-less printed URLs), then enqueues **one pg-boss job per source** on a new `evidence` queue (+ `evidence-dead`), deliberately separate from the `llm` queue — that one is the Google throttle; these jobs hit three external APIs with their own budgets. Per-source fetch state lives on `resumes.evidence_status` (migration `0005`, jsonb): the enqueue writes the whole map (pending/skipped), jobs merge their own key atomically (`||` at the statement level — three concurrent jobs can never clobber each other). The work handler re-detects targets from the stored parse, marks `fetching`, runs the fetcher, and `replaceSourceItems` **deletes this source's rows before inserting** (a pg-boss retry or a Refresh click can never duplicate evidence); the dead-letter handler records the honest per-source `failed` state plus one `fetch_error` row. Routes at `/api/resumes/:id/evidence*`: `GET /evidence` (status map + tagged rows, owner-checked, our-own-output validated), `POST /evidence/refresh` (the blueprint's ONLY re-fetch path — "never on a schedule"), `GET /evidence/events` — **SSE progress**: an event on connect, one per status change, heartbeat every 15 polls, closes itself when every source is terminal; resumes that predate the pipeline (null status) close immediately. An enqueue failure at upload marks every source failed and the upload still answers 201.
  - **Delegation split (per the playbook):** delegated to **3 parallel `general` agents** — `src/evidence/github.ts`, `codeforces.ts`, `leetcode.ts` + their unit tests + the live-API research in `docs/notes/evidence/*.md`; in-session — the shared evidence schemas (schema design is a bad delegate), the fetcher contract (`types.ts`), link detection (`detect.ts`), the stores (pg + memory), migration 0005, the queue system, routes/SSE, upload hook and wiring (many-file glue). All three agents' "done" re-verified by me: modules read against the brief, scoped checks re-run, live facts cross-checked against their notes.
  - **Env facts (sub-agent research, verified live):** GitHub REST unauthenticated is **60/hour per egress IP, shared with everything else on the box** (`x-ratelimit-remaining` was 44 before the proof — a busy dev box arrives part-spent; the window resets at a fixed epoch, hourly). Commit counts come from the commits listing's `Link: rel="last"` page number — observed live: torvalds/linux = **1,515,215**. README presence = status code only; the body is never read. Codeforces: OK/FAILED JSON envelope (FAILED answers HTTP 400), `user.status` `from`/`count` paginate newest-first, `count=500` accepted (~300 KB a page — the full history of a 3k-submission user is 1.8 MB, which is why we page), the solved count = UNIQUE problems with verdict OK, and the docs' **1-request-per-2-seconds limit** is honored through a new `wait` hook (real 2s sleep in production, absent in unit tests). LeetCode: the site's own graphql (`matchedUser` + `submitStats: submitStatsGlobal { acSubmissionNum }`) works from this machine with no block; **not-found is HTTP 200 with `matchedUser: null`**; the legacy REST endpoint is dead (403 HTML).
  - **Proof, run not recalled:** two live uploads of the new committed fixture `apps/api/fixtures/evidence-resume.pdf` (github.com/torvalds · leetcode.com/lee215 · codeforces.com/profile/Otomachi_Una — all real public accounts — plus one deliberately dead GitHub link; fake identity, generated by the extended `fixtures:parse` script). Upload 1: the SSE stream caught `fetching → done` per source; **17 tagged evidence rows** — torvalds user + 13 repos (real stars, linux commitCount 1,515,215, and `pesconvert hasReadme false` — the 404→false path live), CF rating 3130 / solved 1287 `capped=false` (matches the agent's live scan exactly), lee215 ranking 94884 / solved 723. The same upload's profile extraction completed (`ready`, 4 sections) — the pipeline's two queues coexist. Upload 2, on a fresh 59/60 budget: the dead handle produced **exactly one `fetch_error` row** ("could not be checked (not found)") while all 16 real rows still landed — **a dead link blocks nothing**. Refresh clicked live: 200 with a fresh pending map → jobs re-ran → all-done with the same 17 rows and `by source/kind` unchanged (replace, not duplicate). Privacy greps over the dev log: **zero hits** for any username/handle/fixture identity — fetcher log lines carry counts only; the P1.5 masking/scan lines still prove no contact reached the prompt.
  - **Caught in review:** (1) The fixture's first "dead" username `sample-student` actually **exists** on GitHub (0 repos, 0 followers) — the fetcher honestly reported a real-but-empty account instead of inventing a not-found; the fixture now uses the live-verified 404 handle `this-handle-does-not-exist-tempcv`. (2) The Codeforces agent flagged that the documented 1-per-2s limit had no pacing hook — since the contract file is main-agent work, `FetcherDeps.wait` was added there and threaded through the work handler (production = real sleep, tests = absent), +2 pacing unit tests. (3) The LeetCode agent's scoped tsc caught two real import errors in my `pg-evidence-store.ts` before my own typecheck ran. (4) My own test bugs, all caught by the suite: `TargetSet` lost first-seen spellings (a Map, not a Set), fake UUIDs that zod's uuid format rejects, a wrong destructure of `createResume`'s return, a refresh-route test stub that never wrote the status it asserted, plus Biome optional-chain/unused findings in my stores and notes markdown needing a format pass. (5) `git status --porcelain` before commit shows nothing local staged.
  - Step review: typecheck ✅, lint ✅ (111 files), test ✅ **266 tests** (up from 171; +95: shared evidence schemas, detection, handler, evidence routes, upload hook, and the three fetchers' 47). Smoke rows cascade-deleted from dev Postgres (`llm_daily_usage` keeps today's honest 13 — two real profile extractions ran during the proof). The dev API was stopped after the proof (restart with `pnpm dev`). Next step: **P1.7 Minimal UI** — Stitch MCP; the P1 gate (P1.8) follows it.
