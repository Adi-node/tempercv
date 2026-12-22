# LeetCode evidence fetcher notes — for build step P1.6

**Date:** 2026-12-22 · **Researched by:** LeetCode fetcher subagent
**Verified live from this machine:** curl 8.x against `https://leetcode.com/graphql` — no login, no API key, no OAuth. ~7 polite requests total (3 × `lee215` for the header experiments, 1 × not-found, 1 × `awice`, 1 × legacy endpoint).

Blueprint, FINAL: "LeetCode | Solved counts, rating | No official API. Unofficial endpoint, best effort." — and "LeetCode data is fragile — An unofficial endpoint can break or block — Treat it as best effort and never block a feature on it."

---

## The working endpoint (verified today)

`POST https://leetcode.com/graphql` with `Content-Type: application/json`. This is the same GraphQL endpoint the site's own profile pages use; it answers public profile queries without any session cookie.

The exact query that worked (byte-for-byte what the module sends — `apps/api/src/evidence/leetcode.ts`):

```graphql
query getUserProfile($username: String!) {
  matchedUser(username: $username) {
    username
    profile {
      ranking
      reputation
    }
    submitStats: submitStatsGlobal {
      acSubmissionNum {
        difficulty
        count
      }
    }
  }
}
```

Field-name facts, all observed live:

- `matchedUser(username: ...)` → null for a nonexistent user (see below), the user object otherwise.
- `submitStatsGlobal` is the **current** submit-stats field and in practice is aliased (`submitStats: submitStatsGlobal`) — that is the shape community tools use and the one verified here. The older un-aliased `submitStats` was the pre-global rename; if the query 400s someday, re-verify the alias first.
- Solved counts come as an array `acSubmissionNum: [{ difficulty, count }, …]` with exactly the four rows `"All" | "Easy" | "Medium" | "Hard"`.
- `profile { ranking reputation }` — `ranking` is the site's global ranking (an int, e.g. 94884 for lee215), `reputation` an int.

The curl that worked (copy-paste to re-verify):

```bash
curl -sS https://leetcode.com/graphql \
  -H 'Content-Type: application/json' \
  -H 'Referer: https://leetcode.com' \
  -H 'User-Agent: Mozilla/5.0 (X11; Linux x86_64) TemperCV/0.1' \
  --data '{"query":"query getUserProfile($username: String!) { matchedUser(username: $username) { username profile { ranking reputation } submitStats: submitStatsGlobal { acSubmissionNum { difficulty count } } } }","variables":{"username":"lee215"}}'
```

**Observed response (2026-12-22):**

```json
{
  "data": {
    "matchedUser": {
      "username": "lee215",
      "profile": { "ranking": 94884, "reputation": 232084 },
      "submitStats": {
        "acSubmissionNum": [
          { "difficulty": "All", "count": 723 },
          { "difficulty": "Easy", "count": 129 },
          { "difficulty": "Medium", "count": 436 },
          { "difficulty": "Hard", "count": 158 }
        ]
      }
    }
  }
}
```

## Verified usernames (public figures, live numbers)

Both are well-known, long-stable accounts — suitable for committed fixtures:

| Username                                      | Ranking | Reputation | All  | Easy | Medium | Hard |
| --------------------------------------------- | ------- | ---------- | ---- | ---- | ------ | ---- |
| `lee215` (Stefan Pochmann, LeetCode legend)   | 94 884  | 232 084    | 723  | 129  | 436    | 158  |
| `awice` (LeetCode problem setter, site staff) | 296     | 12 152     | 3268 | 804  | 1702   | 762  |

These exact values are baked into the unit-test canned JSON (`leetcode.test.ts`), so a fixture regression will be visible if the module's mapping drifts.

## Not-found is HTTP 200, not 404

A nonexistent username answers **HTTP 200** with a null `matchedUser` plus an errors array:

```json
{
  "errors": [
    {
      "message": "That user does not exist.",
      "locations": [{ "line": 1, "column": 44 }],
      "path": ["matchedUser"],
      "extensions": { "handled": true, "skip_sentry": true }
    }
  ],
  "data": { "matchedUser": null }
}
```

So the fetcher treats `data.matchedUser === null` (with a `data` object present) as the not-found case → `fetch_error` "(not found)". A body with **no `data` object at all** is treated as endpoint misbehavior ("unofficial endpoint unavailable"), not as not-found — we do not claim a user is missing when the endpoint merely answered garbage.

## Header experiments (from this machine, today)

| Request headers tried                           | Result                                |
| ----------------------------------------------- | ------------------------------------- |
| `Content-Type` + `Referer` + browser-like `UA`  | 200, valid JSON (used for the module) |
| `Content-Type` + browser-like `UA` (no Referer) | 200, valid JSON — identical body      |
| `Content-Type` + `Referer` (curl's default UA)  | 200, valid JSON — identical body      |

So on 2026-12-22 there was **no Cloudflare-style block from this machine** and neither the Referer nor the UA was strictly required. We still send both defensively: an October 2026 third-party guide (cors.dev) reports the Referer as required from browsers, and unofficial endpoints start rejecting bare fetchers without notice. Neither header costs anything.

## Legacy REST endpoint: dead, do not use

`GET https://leetcode.com/api/user_profile/lee215/` → **HTTP 403, `text/html`** (a block page, not JSON). Verified today. The graphql endpoint is the only live path; keep this in mind if a step ever suggests the "simple REST" variant.

## Failure semantics implemented (never blocks, per blueprint)

Every failure lands as ONE `fetch_error` item for THAT username; the remaining usernames still fetch:

| Endpoint behavior                                 | Item message                                             |
| ------------------------------------------------- | -------------------------------------------------------- |
| `matchedUser: null`                               | "…(not found)."                                          |
| HTTP ≠ 2xx (403 block etc.)                       | "…(unofficial endpoint unavailable)."                    |
| 200 but HTML instead of JSON                      | "…(unofficial endpoint unavailable)."                    |
| `fetch` rejects (network error / 15 s timeout)    | "…(LeetCode could not be reached)."                      |
| JSON that fails `LeetcodeProfileDataSchema` parse | "…(unexpected response)." — never coerced, never guessed |

Special case: if the pg-boss job `signal` aborts (checked before each username, and again if a request throws while aborted), the run stops and returns what it has so far — **no error row is invented** for the cancelled username.

## Node / typing facts

- `AbortSignal.any([...])` and `AbortSignal.timeout(ms)` both exist at runtime (Node 26) **and** in `@types/node@26.6.12` (`web-globals/abortcontroller.d.ts` declares both statics). The 15 s per-request timeout composes with `deps.signal` via `AbortSignal.any`, guarded for `deps.signal === undefined`.
- `AbortSignal.timeout` timers are unref'd — creating one per test call does not hang Vitest (verified: 14 tests, 221 ms).
- Requests are strictly sequential (one username at a time) — politeness to an unofficial endpoint that owes us nothing.

## Implementation notes / deviations

- **None from the pinned design.** The query, URL, headers, mapping, failure wording, 15 s `AbortSignal.any` composition, counts-only log line and abort semantics all follow the pinned spec. One judgment call the spec left open: a response body with no `data` object is classed "unavailable" rather than "not found" (we only assert not-found when the endpoint actually said `matchedUser: null`).
- The module validates EVERY output against the shared schemas before returning it: profiles via `LeetcodeProfileDataSchema.safeParse`, error rows via `FetchErrorDataSchema.parse` (`packages/shared/src/evidence.ts`).
- Tests use an injected `fetch` only — zero network in the test suite; the canned bodies are today's real observed responses.
