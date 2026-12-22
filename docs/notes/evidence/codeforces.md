# Codeforces API research notes — for build step P1.6 (evidence/codeforces.ts)

**Date:** 2026-12-22 · **Researched by:** Codeforces fetcher subagent
**Endpoint:** the official public API, `https://codeforces.com/api/{method}` — anonymous GETs, no key, no auth (docs: "All methods can be requested anonymously. This way only public data will be accessible via API." — verified with bare `curl`s) · Node 26 environment

Everything below was verified by _running calls_ (curl + node for the big JSON analysis). Every JSON snippet is a REAL response from 2026-12-22, trimmed only where marked. Nothing is written from memory.

---

## Q1 — The two endpoints and the envelope

| Call                                                      | Purpose                                       |
| --------------------------------------------------------- | --------------------------------------------- |
| `GET /api/user.info?handles={handle}`                     | rating, maxRating, rank, maxRank, epoch times |
| `GET /api/user.status?handle={handle}&from={n}&count={m}` | submissions → the unique-OK ("solved") count  |

Every method returns one JSON envelope (docs: "status is either 'OK' or 'FAILED'"):

- OK → HTTP 200, `{"status":"OK","result":...}`
- FAILED → HTTP 400 (for every failure we saw), `{"status":"FAILED","comment":"..."}` — **no `result` field**.

**Verbatim live `user.info?handles=Benq`** (2026-12-22, HTTP 200):

```json
{
  "status": "OK",
  "result": [
    {
      "lastName": "Qi",
      "country": "United States",
      "lastOnlineTimeSeconds": 1797808548,
      "city": "Princeton",
      "rating": 3676,
      "friendOfCount": 23722,
      "titlePhoto": "https://userpic.codeforces.org/312472/title/7cf0a442d4071e87.jpg",
      "handle": "Benq",
      "avatar": "https://userpic.codeforces.org/312472/avatar/5716ac69aea8159a.jpg",
      "firstName": "Benjamin",
      "contribution": 41,
      "organization": "MIT",
      "rank": "legendary grandmaster",
      "maxRating": 3857,
      "registrationTimeSeconds": 1435099979,
      "maxRank": "legendary grandmaster"
    }
  ]
}
```

**Error shapes, verbatim:**

| Case                                          | HTTP | Body                                                                                                  |
| --------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| `user.info`, handle missing                   | 400  | `{"status":"FAILED","comment":"handles: User with handle no-such-handle-tempcv-xyz not found"}`       |
| `user.status`, handle missing                 | 400  | `{"status":"FAILED","comment":"handle: User with handle no-such-tcv-1 not found"}`                    |
| `user.status`, 25-char handle (limit is 3–24) | 400  | `{"status":"FAILED","comment":"handle: Field should contain between 3 and 24 characters, inclusive"}` |

Note the comment prefixes differ per endpoint (`handles:` vs `handle:`), and `user.status` validates handle **length before existence**.

`user.info` also accepts a documented `checkHistoricHandles` parameter, **default true** — handle-change history is consulted, so an old handle a user has since renamed still resolves, and the returned `handle` is the user's CURRENT handle. The fetcher relies on the default (a stale resume handle still finds the profile) and stores the handle exactly as returned, per the pinned design.

---

## Q2 — `user.status` `from`/`count` semantics (all live-verified)

- **`from` is a 1-based index**; `count` is the page size. Docs agree: "from — 1-based index of the first submission to return. count — Number of returned submissions." Ordering: "sorted in decreasing order of submission id" (live: `creationTimeSeconds` descends in step with ids).
  - `from=1&count=3` → creationTimeSeconds 1796881805, 1796881767, 1796881060 …
  - `from=4&count=3` → continues 1796796525, 1796795279, 1796795272 … (no overlap, no gap).
- **`count=500` is accepted** and returns exactly 500 entries — measured: 300,942 bytes for Otomachi_Una's page 5.
- **A page crossing the end truncates**: Benq has 8613 submissions; `from=8610&count=10` → exactly 4 items (the four oldest), status still OK.
- **`from` past the end returns an empty array, not an error**: `from=8614&count=1` → `{"status":"OK","result":[]}`.
- **`from`/`count` are optional**: omitting them returns the WHOLE history in one response (see sizes below — this is why the fetcher always pages).

The fetcher stops on a short page (fewer than `count` items) or an empty page; when exactly 5000 are scanned it makes one `from=5001&count=1` probe — `result: []` proves the history ended exactly at the cap, so `solvedCapped` stays false and `solved` is the true total.

---

## Q3 — Response sizes (why pagination matters)

| Handle       | Submissions | OK verdicts | Unique OK problems | Full `user.status` size | user.info size |
| ------------ | ----------- | ----------- | ------------------ | ----------------------- | -------------- |
| Benq         | 8613        | 4650        | 3974               | 4,890,760 B (~4.9 MB)   | ~508 B         |
| tourist      | 5529        | 3387        | 3068               | 3,187,006 B (~3.2 MB)   | 508 B          |
| Otomachi_Una | 2955        | 1458        | 1287               | 1,762,349 B (~1.8 MB)   | ~508 B         |

A page of 500 is ~300 KB — the right compromise between request count (6–11 per handle) and per-response size.

---

## Q4 — Field names as really returned

**user.info** (docs "User" object + live): `handle`, `rating`, `maxRating`, `rank`, `maxRank`, `lastOnlineTimeSeconds`, `registrationTimeSeconds`, `friendOfCount`, `contribution`, `firstName`, `lastName`, `country`, `city`, `organization`, `avatar`, `titlePhoto` (+ `email`/`vkId`/`openId` only if the user shares contact info — never read by us). The fetcher reads the first eight, converts `*TimeSeconds` (unix seconds) → ISO, treats every omitted field as null.

**user.status entry** (live, verbatim trimmed):

```json
{
  "id": 401523551,
  "contestId": 106884,
  "creationTimeSeconds": 1796881805,
  "relativeTimeSeconds": 2147483647,
  "problem": {
    "contestId": 106884,
    "index": "J",
    "name": "Mouf And The Millennium Puzzle",
    "type": "PROGRAMMING",
    "tags": []
  },
  "author": {
    "contestId": 106884,
    "participantId": 251909450,
    "members": [{ "handle": "Benq" }],
    "participantType": "PRACTICE",
    "ghost": false
  },
  "programmingLanguage": "C++20 (GCC 13-64)",
  "verdict": "OK",
  "testset": "TESTS",
  "passedTestCount": 37,
  "timeConsumedMillis": 218,
  "memoryConsumedBytes": 0
}
```

Docs (Submission object): `verdict` is an enum — `FAILED, OK, PARTIAL, COMPILATION_ERROR, RUNTIME_ERROR, WRONG_ANSWER, TIME_LIMIT_EXCEEDED, MEMORY_LIMIT_EXCEEDED, IDLENESS_LIMIT_EXCEEDED, SECURITY_VIOLATED, CRASHED, INPUT_PREPARATION_CRASHED, CHALLENGED, SKIPPED, TESTING, REJECTED, SUBMITTED` — and "**Can be absent**" (in-progress submissions). Only `verdict === "OK"` counts toward solved.

Verdict mix observed across Benq's 8613 live submissions: OK 4650, WRONG_ANSWER 2112, TIME_LIMIT_EXCEEDED 809, RUNTIME_ERROR 467, PARTIAL 274, COMPILATION_ERROR 187, MEMORY_LIMIT_EXCEEDED 72, CHALLENGED 22, IDLENESS_LIMIT_EXCEEDED 10, SKIPPED 9, FAILED 1.

**Docs confirm the contestId absence** (Problem object): "contestId — Integer. **Can be absent.** Id of the contest, containing the problem." And live proof it happens — Benq's feed contains exactly one such problem:

```json
{
  "verdict": "OK",
  "problem": {
    "problemsetName": "acmsguru",
    "index": "112",
    "name": "a^b - b^a",
    "type": "PROGRAMMING",
    "tags": ["*special"]
  }
}
```

No `contestId` key at all (top-level `contestId` is absent on that submission too). This is why the solved count falls back to `problem.name` for the uniqueness key.

---

## Q5 — Quirks that shaped the implementation

1. **Re-solves are common.** Benq: 676 of his 4650 OK submissions re-solve an already-solved problem (e.g. `106884/J` appears three times in his newest three submissions: OK, OK, TIME_LIMIT_EXCEEDED). Unique-problem counting is not optional.
2. **Gym contests count.** `contestId ≥ 100000` (e.g. 106884 above) are gym/practice contests; their problems appear in `user.status` like any other. The pinned design counts them as solved — noted deliberately.
3. **acmsguru problems have no contestId** (Q4) → name-fallback key, verified with a real submission.
4. **Handle length is validated before existence** (`user.status`, 3–24 chars) → a too-long "handle" from a resume gets FAILED with a validation comment, not "not found". The fetcher maps any non-not-found FAILED comment to "unexpected response", which is honest for this case.
5. **`author.members` may list other handles** (team submissions; observed on ecnerwala's feed) — the fetcher never reads `author`.
6. **The same problem appears across verdicts** — counting must filter `verdict === 'OK'` per submission, not per problem.

---

## Q6 — Rate limit and auth (docs-quoted, live-not-tripped)

Official docs (apiHelp introduction, read 2026-12-22):

> "API may be requested at most 1 time per two seconds. If you send more requests, you will receive a response with 'FAILED' status and 'Call limit exceeded' comment."

In practice, bursts of 4 parallel verification requests did NOT trip it, and the enforcement mechanism is the FAILED envelope (not HTTP 429). The fetcher maps that comment to its own fetch_error wording ("rate limited"). It makes **no attempt to pace itself** — `FetcherDeps` (types.ts, contract file) has no sleep/throttle hook, and the pinned design does not ask for one. A capped handle makes ~12 back-to-back requests (10 pages + probe + info). If the orchestrator wants pacing, it belongs in `FetcherDeps` or the queue layer — flagged in the subagent report, not silently added here.

---

## Q7 — Chosen end-to-end fixture handle: **Otomachi_Una**

Chosen because it is a real, currently-active public figure whose history sits in the sweet spot: under the 5000-submission cap (so a live fetch finishes UNCAPPED and exercises multi-page pagination), large enough to prove pagination, and likely to remain active.

Live numbers (2026-12-22):

| Field                            | Value (live)                                  |
| -------------------------------- | --------------------------------------------- |
| handle                           | `Otomachi_Una`                                |
| rating / maxRating               | 3130 / 3413                                   |
| rank / maxRank                   | legendary grandmaster / legendary grandmaster |
| lastOnlineTimeSeconds            | 1792545379 → `2026-10-21T01:16:19.000Z`       |
| registrationTimeSeconds          | 1642562626 → `2022-01-19T03:23:46.000Z`       |
| submissions / OK / unique solved | 2955 / 1458 / 1287                            |

(Top-10 rated worldwide as of Dec 2026; profile: The Affiliated High School of SCNU, Guangzhou, China.)

If a **capped** fixture is wanted instead: `tourist` (5529 submissions, rating 3408, maxRating 4009, rank legendary grandmaster, maxRank "tourist", registered 2010-02-12) — a live fetch reports solved within the first 5000 with `solvedCapped: true`; `Benq` (8613, rating 3676, maxRating 3857) behaves the same.

⚠️ All live numbers drift as users compete — a committed e2e fixture should snapshot values or assert ranges, not exact equality, and re-verify before pinning.

---

## Q8 — What could NOT be checked live

- **An unrated handle** (user.info without `rating`/`maxRating`/`rank`/`maxRank`): could not locate one without scraping account lists. The API's objects page does NOT mark these fields "can be absent" (it does for name/country/city/organization), but the pinned design assumes omission, and the fetcher normalizes missing-or-null to null either way (`?? null`). The unit fixture (`UNRATED_INFO`) mirrors the omission.
- **Handle case-insensitivity** (`handles=benq` vs `Benq`): not probed. The fetcher passes handles case-sensitively exactly as detected on the resume, per the pinned design.
- **`Call limit exceeded`**: documented (Q6) but never tripped live — unit-tested with a canned FAILED envelope instead.
- **The 15 s timeout and bare HTTP 404**: CF answers failures with 400 + FAILED (a true 404 would be an HTML page, not the envelope); both paths exist in code and are unit-tested with the injected fetch.
- **Multiple handles in one `user.info` call** (`handles=A;B`, up to 10000): documented, deliberately unused — the pinned design is one call per handle so per-handle failures stay isolated.

---

## Appendix — implementation decisions in `apps/api/src/evidence/codeforces.ts`

| Decision                          | Value / rule                                                                                                                                           | Why                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| scan cap                          | `MAX_SUBMISSIONS_SCANNED = 5000` (exported)                                                                                                            | pinned design; an honest "at least" (`solvedCapped: true`) when the history continues past it                  |
| cap probe                         | one extra `from=5001&count=1` call only when exactly 5000 scanned                                                                                      | distinguishes "history ended at the cap" (capped=false, solved is the total) from "more exist" (Q2)            |
| page size                         | 500                                                                                                                                                    | live-verified acceptance, ~300 KB/page (Q3)                                                                    |
| per-request timeout               | 15 s via `AbortSignal.timeout`, composed with `deps.signal` via `AbortSignal.any` (guarded for undefined signal)                                       | pinned design; Node 26 has both                                                                                |
| failure taxonomy                  | not-found / rate-limited / unreachable / unexpected → one human sentence each; every message says "could not be checked"                               | pinned design + the documented rate-limit case (Q6); a failed fetch NEVER blocks, never throws                 |
| status failure after info success | the profile row still lands with `solved: null, solvedCapped: false`                                                                                   | pinned design ("the profile row still lands"), blueprint rule 7                                                |
| abort semantics                   | job abort = stop early; a handle aborted mid-scan is DROPPED, never landed with a partial count                                                        | "return what you have so far"; an undercount must never be stored as a fact                                    |
| output validation                 | every profile parses against `CodeforcesProfileDataSchema`, every error against `FetchErrorDataSchema` (both from `@tempercv/shared`) before returning | the module contract; a schema-violating API payload becomes an "unexpected response" fetch_error, never a fact |
| logging                           | ONE counts-only summary line: `codeforces: 1/2 handles ok — solved 120 (capped=false), errors 1`                                                       | house privacy convention — counts only, never handles                                                          |
| order                             | sequential, one handle at a time, results in target order, failures in place                                                                           | honors aborts between handles; the contract promises ordered output                                            |
