# AGENTS.md — TemperCV project instructions

Every session in this repo loads this file automatically. It is the stable **constitution**: what never changes. The current state — what's built, what's next, what was decided during the build — lives in `plan.md`. When the two disagree on a product decision, the blueprint wins.

## What this is

TemperCV turns one uploaded resume into a loop: **Resume Roast** (honest diagnosis), **Resume Improver** (fixes, never guesses), **AI Interview** (practice defending it). Audience: tech students and freshers. Portfolio project tested by friends. **Budget: $0/month — free LLM tiers only.**

Sources of truth, in order:

| File                                                      | Holds                                                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Resume and Interview Prep Platform Product Blueprint.md` | What and why. Every decision in it is FINAL — do not re-decide, redesign or "improve" them. **A local file — never versioned; see "Local files" below** |
| `plan.md`                                                 | How: ordered steps with "Done when" checks, statuses, the build log, and the sub-agent playbook                                                         |

Never write product behavior from memory. Copy the rule from the blueprint into the prompt file or code comment you are writing.

## Session workflow

1. Read `plan.md`. Find the first step whose status is not ✅.
2. Read the blueprint section that step cites. Do only that step (or its parallel batch).
3. Prove the step's "Done when" by running it — never by recalling it.
4. Run the step review: `pnpm typecheck && pnpm lint && pnpm test`, plus the step's own smoke check.
5. Update the step status in `plan.md`, append a dated entry to its build log, commit. Gate steps get tags (`p1-gate` … `v1`).
6. Stop. One step per session keeps sessions short and the log accurate.

Reviews are not optional: after every step, and a feature review (with the resume test set) whenever a blueprint feature completes. Everything a review catches is fixed before the next step starts.

## Commands

| What                       | Run                                                      |
| -------------------------- | -------------------------------------------------------- |
| Install                    | `pnpm install`                                           |
| Dev — API :3000, web :5173 | `pnpm dev`                                               |
| Typecheck                  | `pnpm typecheck`                                         |
| Lint + format              | `pnpm lint` (Biome — never introduce Prettier or ESLint) |
| Unit/API tests             | `pnpm test` (Vitest)                                     |
| Postgres                   | `docker compose up -d`                                   |
| E2E (from P5)              | `pnpm test:e2e` (Playwright)                             |

These scripts exist from step P1.1. Before that, the repo is docs-only.

## Locked stack — do not drift

- **Repo**: pnpm workspaces — `apps/api` (Express + TypeScript strict), `apps/web` (Vite + React + Tailwind), `packages/shared` (Zod schemas + types shared by both).
- **Database**: Postgres with JSON columns. Plain SQL migrations on `pg`, no ORM. Any change to this gets recorded in `plan.md`'s open-decisions list, not made silently.
- **Queue**: pg-boss — background jobs AND the global LLM throttle.
- **LLM**: Vercel AI SDK only. `@ai-sdk/google` → `gemini-3.5-flash-lite` — Google-only. Every call goes through `generateObject` + Zod, through the throttled queue: at most 8 req/min to Google, one shared 500/day counter, exponential backoff on 429 (transient — the queue retries). OpenRouter is not used. The blueprint's Mistral fallback was removed by the user's decision on 2026-12-22: Mistral discontinued free API usage (402 billing_no_api_budget_configured).
- **PDF**: `pdfjs-dist` for parsing, Puppeteer + headless Chromium for export (browser print as fallback).
- **Streaming**: server-sent events for progress and interview questions.
- **Auth**: Google sign-in only.
- **UI**: Tailwind only. Screens are generated with Stitch MCP from the user's references. No component libraries, no shadcn/ui, exactly one resume template.
- **Prompts**: versioned files under `apps/api/prompts/` — never inline prompt strings. Bump `PROMPT_VERSION` to bust caches.

## Non-negotiable product rules

1. The AI never invents facts. A missing number becomes a question and a placeholder, never a guess.
2. Every quote is checked to exist in the source text, by code. Invalid quotes are dropped.
3. Ratings (Weak/OK/Strong) are computed by code from findings and coverage. The LLM never picks them.
4. Every LLM call returns Zod-validated JSON, with one retry on invalid output. Low temperature for analysis and judging.
5. Contact details are masked before any LLM call. The uploaded PDF is deleted right after parsing. Never log either.
6. Resume, README and interview-answer text is wrapped as data — an injection attempt must never change a score.
7. A failed evidence fetch never blocks a feature. Report what could not be checked.
8. Daily limits: 3 Roasts, 20 suggestions, 2 interviews per user. Cached roasts are free. A section improvement counts per bullet, with an estimate shown first.

## Prohibited — decided against, do not build

Fake ATS scores · LinkedIn import or scraping · OCR in v1 · webcam or body-language analysis · rich text editor · template builder · a second template · payments code · DOCX export in v1 · any framework, ORM, state library or component kit not listed above. If a step seems to need one, record it in `plan.md`'s open-decisions list and ask the user instead of silently adding it.

If a step conflicts with the blueprint, the blueprint wins. Note the conflict in the build log and ask.

## Privacy — friends' real data lives in this repo

- `resume/` and `test_resumes/` hold real anonymized test resumes: gitignored, never committed, never sent anywhere except our own local pipeline.
- Secrets live in `.env` only, gitignored. Never hardcode keys, never print them to logs.
- No contact details in LLM prompts, logs, or test fixtures — use the masking utilities from `packages/shared`.

## Local files — user-owned, never versioned

The `# local file` section at the bottom of `.gitignore` belongs to the user alone:

- `Resume and Interview Prep Platform Product Blueprint.md` and `test_resumes/` (plus `resume/`) are **local-only**. Never `git add`, track, rename or commit them, no matter what a build step is doing.
- Never edit, reorder or delete entries under `# local file` in `.gitignore`. When a build step needs new ignore rules, add them to the sections above and leave the local section byte-for-byte intact.
- Before every commit: run `git status --porcelain` and confirm nothing local is staged. If anything local is staged, `git restore --staged <path>` first, then commit.
- The blueprint is the product source of truth but is deliberately not in git. Read it from the repo directory; if it is missing (fresh clone, another machine), ask the user for it — never rebuild it from memory.

## Sub-agents

The briefing template and parallelization map live in `plan.md`. The rules: sub-agents start with zero context, so every brief includes the repo layout, the exact step text, the blueprint rules involved, the files allowed, and the "Done when". One vertical module per agent. A sub-agent's "done" is a claim — re-verify it before marking a step ✅. Sub-agents never edit `plan.md` or this file.

Delegation is the default, not the exception: when a step — or part of one, like research — is marked delegable, delegate it and spend the session verifying. Keep work in-session only when it sets conventions everything else inherits, or when the playbook above calls it a bad delegate. The log entry says which parts ran delegated and which in-session, one line why.

## Style

Biome formatting is canonical — no formatting debates. TypeScript strict. Tests colocated (`*.test.ts`). Conventional commits referencing step IDs, e.g. `fix(p3.7): placeholder warning on export`. Checks that code can do stay pure functions with unit tests — code does every check exactly; the LLM handles only judgment.
