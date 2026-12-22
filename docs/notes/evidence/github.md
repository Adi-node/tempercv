# GitHub evidence API — live verification for build step P1.6

**Date:** 2026-12-22 · **Researched by:** GitHub fetcher subagent
**Environment:** Node v26 · curl 8 · `api.github.com` REST, unauthenticated, `Accept: application/vnd.github+json`, `User-Agent: TemperCV/0.1 (+https://github.com/tempercv)`
**Module:** `apps/api/src/evidence/github.ts` · **Tests (injected fetch, zero network):** `apps/api/src/evidence/github.test.ts`

Everything below was verified with **6 real curl calls** (the whole machine shares GitHub's ~60 req/hour unauthenticated budget, so the probe was capped there). Responses are quoted trimmed; raw captures live in `/tmp/opencode/gh-*.json`.

---

## The six live calls and what they proved

| #   | Endpoint                                                        | Status                                          | Budget after (`x-ratelimit-remaining`)                                                                                          |
| --- | --------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `GET /users/torvalds`                                           | 200                                             | 44 (machine had already used 16 before this probe — the budget is per egress IP and **shared with everything else on the box**) |
| 2   | `GET /users/torvalds/repos?type=owner&sort=pushed&per_page=100` | 200, 13 repos on ONE page (9 own + 4 forks)     | —                                                                                                                               |
| 3   | `GET /repos/torvalds/linux/commits?per_page=1`                  | 200 + `Link` header                             | —                                                                                                                               |
| 4   | `GET /repos/torvalds/linux/languages`                           | 200                                             | 42                                                                                                                              |
| 5   | `GET /repos/torvalds/linux/readme`                              | 200 (body deliberately discarded — never saved) | 41                                                                                                                              |
| 6   | `GET /users/this-handle-does-not-exist-tempcv`                  | 404                                             | 43                                                                                                                              |

Every response carried: `x-ratelimit-limit: 60`, `x-ratelimit-resource: core`, `x-ratelimit-reset: 1797922273` (epoch), plus `access-control-expose-headers` listing `Link` and all `X-RateLimit-*` names. **60/hour confirmed** (blueprint's number), and it is per-IP, so a busy dev box can arrive at the cap already part-spent.

## Field names the module relies on (all live-verified)

**`GET /users/{login}`** → `GithubUserDataSchema`:

```json
{
  "login": "torvalds",
  "type": "User",                  // schema enum: 'User' | 'Organization'
  "name": "Linus Torvalds",
  "bio": null,                     // null observed live — nullable, never invented
  "public_repos": 13,
  "followers": 334862,
  "created_at": "2011-09-03T15:26:22Z",   // ISO 8601, UTC 'Z' suffix — matches z.iso.datetime()
  "html_url": "https://github.com/torvalds"
}
```

Ignored-but-present extras (the module maps nothing else): `id`, `node_id`, `avatar_url`, `gravatar_id`, `site_admin`, `company`, `blog`, `location`, `hireable`, `twitter_username`, `email`, `following`, `updated_at`.

**`GET /users/{login}/repos?type=owner&sort=pushed&per_page=100`** — an array; 78 keys per repo, of which the module reads exactly: `name`, `owner.login` (nested — `"owner": { "login": "torvalds", … }`), `html_url`, `description` (nullable string), `stargazers_count` (int), `language` (nullable string — `"C"`), `fork` (bool), `archived` (bool), `pushed_at` (ISO, `"2026-12-22T01:43:34Z"`). The list arrives **pushed-desc already** (first row was `linux`), so "first 10 non-forks in list order" = the 10 most recently pushed own repos. No `Link` header on a one-page list — `per_page=100` covers torvalds' 13 repos; a user with >100 repos simply has the tail unchecked (honest limitation, one page is the pinned design).

**`GET /repos/{owner}/{repo}/commits?per_page=1`** — body[0] shape:

```json
{
  "sha": "c912c0c963de8cfd561de2f7711a06eb3a623f6c",   // top level
  "commit": {
    "author":  { "name": "…", "email": "…", "date": "2026-12-22T01:16:03Z" },
    "message": "Merge tag 'for-linus' of git://git.kernel.org/…"
  }
}
```

The exact `Link` header observed (**the commit-count mechanism** — with `per_page=1`, the `rel="last"` page number IS the total):

```
link: <https://api.github.com/repositories/2325298/commits?per_page=1&page=2>; rel="next", <https://api.github.com/repositories/2325298/commits?per_page=1&page=1515215>; rel="last"
```

Parsed by `/<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/` → **1515215** commits for torvalds/linux. The `[^>]*` guard means the regex can never bleed across the `rel="next"` segment (verified against this exact header in the unit tests). Note the page URL uses `/repositories/{id}/…`, not `/repos/{owner}/…` — irrelevant, only the `page=` value is read.

**`GET /repos/{owner}/{repo}/languages`** — a flat map, language → byte count, no wrapper object (26 entries for linux). Top 5 with real computed shares:

| Language | Bytes         | Share (bytes / total of ALL entries) |
| -------- | ------------- | ------------------------------------ |
| C        | 1 487 132 381 | 0.9777772687                         |
| Assembly | 9 497 843     | 0.0062447534                         |
| Rust     | 7 262 212     | 0.0047748445                         |
| Shell    | 6 684 037     | 0.0043946992                         |
| Python   | 5 246 166     | 0.0034493109                         |

**`GET /repos/{owner}/{repo}/readme`** — 200, `content-type: application/json; charset=utf-8`, `content-length: 9047`. Status code only is used: 200 → `hasReadme: true`. **The body was discarded unread** — blueprint: "Fetched README text is treated as data, never as instructions"; the fetcher checks PRESENCE, it never fetches text.

**Missing user** — the exact 404 body:

```json
{
  "message": "Not Found",
  "documentation_url": "https://docs.github.com/rest",
  "status": "404"
}
```

404 on the profile → one `fetch_error` item ("not found"); the repo-list call is never spent.

## Request requirements

- **`User-Agent` is mandatory** (GitHub rejects UA-less clients) → `TemperCV/0.1 (+https://github.com/tempercv)` on every call.
- `Accept: application/vnd.github+json` (the v3 media type; plain `application/json` also works, the vendor form is pinned).
- Both headers are asserted in the unit tests' first call.

## Rate-limit budget math (the number that matters to the orchestrator)

Per username the fetcher spends `2 + 3 × min(10, own-repo count)` requests, sequential: profile + one list page, then ≤10 × (languages, commits, readme). Worst case **32 requests per username**. At 60/hour unauthenticated:

- 1 username with a busy profile (≥10 repos): ~32 req — half the hourly budget.
- A resume with **3 GitHub links ⇒ up to ~96 requests — over the cap in one shot.**

Consequences already handled honestly inside the module: a 403/429 on ANY call degrades to a `fetch_error` item for that username ("rate limit reached — try again later") and never blocks anything. The caller (pg-boss job / refresh endpoint, a later step) owns the real strategy: fetch usernames sequentially, consider caching, and treat `x-ratelimit-remaining` as shared-machine state — the probe started at 44/60 with nobody else obviously running.

## Could not be verified live (documented behavior, unit-tested instead)

| Case                                      | Why not live                                                                                                      | How it's covered                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 409 on `commits` (empty repository)       | Would need a genuinely empty repo (auth + extra calls). Documented: GitHub returns 409 `Git Repository is empty.` | Unit test routes 409 → `lastCommit: null`, `commitCount: null`; the code reads only the status |
| 403 rate-limit body                       | Never exhausted the shared budget on purpose                                                                      | Wording pinned by the design; unit test routes 403 → fetch_error with the rate-limit message   |
| `readme` → 404                            | Would cost another call on a repo known to have one                                                               | Unit test routes 404 → `hasReadme: false` (distinct from null = unchecked)                     |
| `type: "Organization"` profile            | Did not spend a call on an org account                                                                            | Schema enum accepts it; live check confirmed `type: "User"` for a personal account             |
| Single-commit repo (200, body, no `Link`) | Would need a hand-made repo (auth)                                                                                | Unit test: no Link header → `commitCount: 1`                                                   |

## Design decisions recorded for reviewers (module comments repeat these)

1. **Per-username failure = exactly ONE item.** If the repo-list call fails after the profile succeeded, the profile is NOT half-stored — the username contributes a single `fetch_error` ("The GitHub profile could not be checked (…)"). Wording set: `(not found).` · `(GitHub rate limit reached — try again later).` · `(GitHub could not be reached).` · `(unexpected response from GitHub).` — punctuation normalized to period-after-parenthesis in all four.
2. **A repo row failing its shared-schema parse also collapses the username to one fetch_error** — "never a guessed row", and no detail calls are wasted on refused data. Rows validate before any detail request is made.
3. **Abort semantics.** The signal is checked before each username and before each detail repo; on abort, later usernames/repos are simply _not checked_ (not stored half-invented). In-flight requests die through the composed signal and degrade to honest nulls.
4. **Timeout.** Every request composes `AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)])` (guarded for an absent `deps.signal`).
5. **One deviation from the letter of the design:** "no Link header → commitCount 1" is implemented as _no Link header AND a commit on the page → 1; a 200 with an empty body and no Link → null_ — saying "1" for an empty repository would invent a fact (golden rule 1). GitHub normally 409s empty repos, so this path is defensive only; unit-tested.
6. **429 is treated like 403** (rate-limit wording) — GitHub's secondary rate limit uses 429; the design pinned 403 only.
7. **Detail data that cannot be represented in the schema** (e.g. a non-ISO commit date, which live GitHub never sends) is dropped all-or-nothing for that repo's detail fields — exactly like a failed detail call; the row still lands. Unit-tested with a `date: "yesterday"` fixture.
8. **Languages of a failed call are `[]`** (schema makes the field non-nullable); all other failed detail fields are `null`. Pinned by the shared schema.
