# TemperCV

**Roast it. Fix it. Defend it.**

Upload your resume once. Get an honest diagnosis of what's wrong, fix it section by section with AI that never guesses, then practice defending it in a mock interview — all built from the same resume and its real evidence.

> **Status: pre-build.** The product is fully designed and every decision is locked; the code is being built phase by phase, tracked step by step in [plan.md](plan.md). Nothing is usable yet — the roadmap below is where it's going.

Built for tech students and freshers. A portfolio project, tested by friends, running on **$0/month** free tiers.

## What it does

| Feature             | What you get                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Resume Roast**    | A fast, honest diagnosis: one-line verdict, four category ratings, top 3 problems, and findings that point at exact lines — in Gentle, Honest or Savage tone. It never rewrites anything |
| **Resume Improver** | A lean section-by-section editor. AI rewrites only from facts it can prove, asks a question when a number is missing, and exports an ATS-safe PDF that passes its own parse-back test    |
| **AI Interview**    | A mock interview built from your resume and its evidence. It follows up on weak answers, and ends with a report and a list of resume gaps that flow back into the Improver               |

One uploaded PDF becomes a shared **Resume Profile** plus an **evidence layer** fetched from the GitHub, LeetCode and Codeforces links on your resume — all three features read the same data.

## Principles

- **No invented facts.** Missing numbers become questions and placeholders, never guesses. Every suggestion lists the facts it used; code rejects anything outside them.
- **Honest ATS help.** Parse safety and keyword match against a real job description — never a made-up "ATS score".
- **Code checks what code can check.** Every quote must exist in the source text. Ratings are computed from findings, not chosen by the LLM.
- **Privacy by default.** The uploaded PDF is deleted right after parsing, contact details are masked before any AI call, and one click deletes all your data. Free-tier AI providers may use prompt content to improve their products — the app discloses this before you upload.
- **$0 to run.** Free LLM tiers behind a throttled queue; fair daily limits keep it that way.

## Roadmap

| Phase                  | Builds                                                     | Gate                                                              |
| ---------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------- |
| P1 Skeleton & pipeline | Repo, database, upload, parsing to profile, evidence fetch | Upload a real PDF, see the profile + GitHub evidence in the UI    |
| P2 Roast               | Rule checks, section analysis, findings, ratings, tones    | The test set produces verified quotes and zero invented lines     |
| P3 Improver            | Editor, fact-checked suggestions, PDF export, parse-back   | Every finding fixable end to end; export passes parse-back        |
| P4 Interview           | Plan, conversation loop, judging, report, gap findings     | A standard interview completes with a report and working deletion |
| P5 Hardening & launch  | Voice, limits, delete-all, e2e tests, deploy               | A fresh friend completes all three features on the deployed URL   |

Live step-by-step status lives in [`plan.md`](plan.md).

## Tech stack

Node.js + Express + TypeScript · Postgres with JSON columns + pg-boss · Vercel AI SDK (`gemini-3.5-flash-lite`, Google-only — the blueprint's Mistral fallback was removed 2026-12-22 after Mistral discontinued free API usage) · `pdfjs-dist` · Puppeteer · React + Vite + Tailwind CSS · server-sent events · Google sign-in · Biome + Vitest (Playwright from P5)

Monorepo layout (since build step P1.1):

```text
apps/api          Express API, versioned prompt files, job queue
apps/web          React SPA
packages/shared   Zod schemas and types shared by both
```

## Getting started

The database layer is in (P1.2) — Google sign-in and AI keys arrive with later steps:

```bash
pnpm install
docker compose up -d    # local Postgres on :5432
pnpm db:migrate         # apply the SQL migrations
pnpm dev                # API on :3000, web on :5173
```

`.env` keys land with build steps P1.3 and P1.5; defaults match `docker-compose.yml` (see `.env.example`).

## Documentation

- Product blueprint — the author's local design document (deliberately kept out of this repo)
- [Build plan & logbook](plan.md) — ordered steps, statuses, and the build log
- [AGENTS.md](AGENTS.md) — instructions for AI coding agents working in this repo

## For testers

Your resume never leaves the pipeline described above: the PDF is deleted after parsing, contact details are masked before any AI call, evidence comes only from public links you put on your own resume, and you can delete everything — one interview, all interviews, or the lot — at any time. Feedback and bug reports: open an issue.
