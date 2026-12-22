import {
  CodeforcesProfileDataSchema,
  FetchErrorDataSchema,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { fetchCodeforcesEvidence, MAX_SUBMISSIONS_SCANNED } from './codeforces';

/**
 * Drives the REAL fetcher with an injected fetch: URL building, pagination,
 * envelope/error mapping, unique-problem counting, the scan cap and abort
 * handling all run for real; only the HTTP hop is fake. Zero network.
 *
 * Every canned body copies the REAL field names and shapes observed live
 * on 2026-12-22 (docs/notes/evidence/codeforces.md) — the user.info
 * objects for "Benq" and "tourist" are verbatim live responses of public
 * figures, and the submissions mirror the real 106884/J + 106884/C +
 * acmsguru entries from Benq's status feed. Only the generated pages for
 * the cap tests use synthetic values under the real field names.
 */

interface FetchCall {
  url: string;
}

/** A route either answers with a Response or an HTTP status (HTML body). */
type Route = (url: URL) => Response | number;

function fakeCfApi(route: Route): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push({ url: String(input) });
    const answer = route(url);
    if (typeof answer === 'number') {
      return new Response('<html>Codeforces is having a moment</html>', {
        status: answer,
        headers: { 'content-type': 'text/html' },
      });
    }
    return answer;
  };
  return { fetch, calls };
}

/** The envelope every Codeforces call uses (verified live). */
function cfOk(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ status: 'OK', result }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function cfFailed(comment: string, status = 400): Response {
  return new Response(JSON.stringify({ status: 'FAILED', comment }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Verbatim live user.info result for the public handle "Benq". */
const BENQ_INFO = {
  lastName: 'Qi',
  country: 'United States',
  lastOnlineTimeSeconds: 1797808548,
  city: 'Princeton',
  rating: 3676,
  friendOfCount: 23722,
  titlePhoto:
    'https://userpic.codeforces.org/312472/title/7cf0a442d4071e87.jpg',
  handle: 'Benq',
  avatar: 'https://userpic.codeforces.org/312472/avatar/5716ac69aea8159a.jpg',
  firstName: 'Benjamin',
  contribution: 41,
  organization: 'MIT',
  rank: 'legendary grandmaster',
  maxRating: 3857,
  registrationTimeSeconds: 1435099979,
  maxRank: 'legendary grandmaster',
};

/** Verbatim live user.info result for the public handle "tourist". */
const TOURIST_INFO = {
  lastName: 'Korotkevich',
  country: 'Belarus',
  lastOnlineTimeSeconds: 1797918878,
  city: 'Gomel',
  rating: 3408,
  friendOfCount: 92325,
  titlePhoto: 'https://userpic.codeforces.org/422/title/50a270ed4a722867.jpg',
  handle: 'tourist',
  avatar: 'https://userpic.codeforces.org/422/avatar/2b5dbe87f0d859a2.jpg',
  firstName: 'Gennady',
  contribution: 110,
  organization: 'ITMO University',
  rank: 'legendary grandmaster',
  maxRating: 4009,
  registrationTimeSeconds: 1265987288,
  maxRank: 'tourist',
};

/**
 * A user.info result for an unrated handle: same shape as BENQ_INFO, but
 * the API omits rating/maxRating/rank/maxRank entirely (that is how the
 * API speaks for users who never competed in a rated contest).
 */
const UNRATED_INFO = {
  handle: 'NewUser2026',
  country: 'India',
  lastOnlineTimeSeconds: 1797808548,
  friendOfCount: 0,
  registrationTimeSeconds: 1734835200,
  organization: 'Some College',
};

/** A problem as user.status really carries it; contestId omitted when null. */
function problem(
  contestId: number | null,
  index: string,
  name: string,
): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    index,
    name,
    type: 'PROGRAMMING',
    tags: ['implementation'],
  };
  if (contestId !== null) entry.contestId = contestId;
  return entry;
}

/** The live acmsguru problem: problemsetName/index/name, NO contestId. */
const ACMSGURU_PROBLEM = {
  problemsetName: 'acmsguru',
  index: '112',
  name: 'a^b - b^a',
  type: 'PROGRAMMING',
  tags: ['*special'],
};

/** A submission, mirroring the real field set of Benq's live feed. */
function sub(
  id: number,
  verdict: string,
  problemEntry: Record<string, unknown>,
): Record<string, unknown> {
  const submission: Record<string, unknown> = {
    id,
    creationTimeSeconds: 1796881805,
    relativeTimeSeconds: 2147483647,
    problem: problemEntry,
    author: {
      members: [{ handle: 'Benq' }],
      participantType: 'PRACTICE',
      ghost: false,
    },
    programmingLanguage: 'C++20 (GCC 13-64)',
    verdict,
    testset: 'TESTS',
    passedTestCount: 37,
    timeConsumedMillis: 218,
    memoryConsumedBytes: 0,
  };
  if ('contestId' in problemEntry) {
    submission.contestId = problemEntry.contestId;
    (submission.author as Record<string, unknown>).contestId =
      problemEntry.contestId;
  }
  return submission;
}

/** The real first entries of Benq's live status feed (2026-12-22). */
const BENQ_LIVE_SUBS = [
  sub(401523551, 'OK', problem(106884, 'J', 'Mouf And The Millennium Puzzle')),
  sub(401523506, 'OK', problem(106884, 'J', 'Mouf And The Millennium Puzzle')),
  sub(
    401522450,
    'TIME_LIMIT_EXCEEDED',
    problem(106884, 'J', 'Mouf And The Millennium Puzzle'),
  ),
  sub(401396063, 'OK', problem(106884, 'C', 'Crossmath Tree')),
  sub(1, 'OK', ACMSGURU_PROBLEM),
  sub(2, 'OK', ACMSGURU_PROBLEM),
];

/** Reads back the from/count of every user.status call, for assertions. */
function statusParams(
  calls: FetchCall[],
): Array<{ from: number; count: number }> {
  return calls
    .filter((call) => call.url.includes('/api/user.status'))
    .map((call) => {
      const url = new URL(call.url);
      return {
        from: Number(url.searchParams.get('from')),
        count: Number(url.searchParams.get('count')),
      };
    });
}

describe('fetchCodeforcesEvidence', () => {
  it('returns an empty list, calls nothing and logs nothing for no handles', async () => {
    const { fetch, calls } = fakeCfApi(() => cfOk([]));
    const lines: string[] = [];

    const items = await fetchCodeforcesEvidence([], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(items).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it('counts unique solved problems across multiple status pages', async () => {
    // A user with 501 submissions: the first 250 are unique solves, the
    // rest are wrong answers — so page 1 (500 entries) is full and page 2
    // (1 entry) ends the history.
    const TOTAL = 501;
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      const from = Number(url.searchParams.get('from'));
      const count = Number(url.searchParams.get('count'));
      const page = [];
      for (let i = from; i < from + count && i <= TOTAL; i++) {
        page.push(
          sub(
            i,
            i <= 250 ? 'OK' : 'WRONG_ANSWER',
            problem(1000 + i, 'X', `Problem ${i}`),
          ),
        );
      }
      return cfOk(page);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('profile');
    // The output parses against the shared schema — the module's contract.
    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile).toEqual({
      handle: 'Benq',
      rating: 3676,
      maxRating: 3857,
      rank: 'legendary grandmaster',
      maxRank: 'legendary grandmaster',
      solved: 250,
      solvedCapped: false,
      // lastOnlineTimeSeconds 1797808548 / registrationTimeSeconds
      // 1435099979, converted from epoch seconds to ISO.
      lastOnline: '2026-12-20T23:15:48.000Z',
      registered: '2015-06-23T22:52:59.000Z',
    });
    expect(statusParams(calls)).toEqual([
      { from: 1, count: 500 },
      { from: 501, count: 500 },
    ]);
  });

  it('maps an unrated handle to null rating fields', async () => {
    const { fetch } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([UNRATED_INFO]);
      return cfOk([]);
    });

    const items = await fetchCodeforcesEvidence(['NewUser2026'], { fetch });

    expect(items).toHaveLength(1);
    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile.rating).toBeNull();
    expect(profile.maxRating).toBeNull();
    expect(profile.rank).toBeNull();
    expect(profile.maxRank).toBeNull();
    // Empty submission history: 0 solved is the true count, not a guess.
    expect(profile.solved).toBe(0);
    expect(profile.solvedCapped).toBe(false);
    expect(profile.registered).toBe('2024-12-22T02:40:00.000Z');
  });

  it('counts a re-solved problem once and falls back to the name when contestId is missing', async () => {
    const { fetch } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      return cfOk(BENQ_LIVE_SUBS);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    // 106884/J solved twice + one TLE → one problem; 106884/C; the
    // acmsguru problem (no contestId) keyed by name, solved twice → one.
    expect(profile.solved).toBe(3);
    expect(profile.solvedCapped).toBe(false);
  });

  it('turns a not-found handle into a fetch_error while the other handle still fetches', async () => {
    const MISSING = 'no-such-handle-tempcv-xyz';
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') {
        if (url.searchParams.get('handles') === MISSING) {
          return cfFailed(`handles: User with handle ${MISSING} not found`);
        }
        return cfOk([BENQ_INFO]);
      }
      return cfOk(BENQ_LIVE_SUBS.slice(0, 4));
    });
    const lines: string[] = [];

    const items = await fetchCodeforcesEvidence(['Benq', MISSING], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(items).toHaveLength(2);
    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile.handle).toBe('Benq');
    expect(items[1].kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[1].data)).toEqual({
      source: 'codeforces',
      target: MISSING,
      message: 'The Codeforces profile could not be checked (not found).',
    });
    // The missing handle never reaches user.status.
    expect(calls).toHaveLength(3);
    expect(calls[2].url).toContain('/api/user.info');
    // One counts-only summary line — never a handle (privacy convention).
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      'codeforces: 1/2 handles ok — solved 2 (capped=false), errors 1',
    );
  });

  it('still lands the profile with solved null when user.status fails after user.info succeeded', async () => {
    const { fetch } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      return 503; // Codeforces down mid-scan
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('profile');
    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile.handle).toBe('Benq');
    expect(profile.rating).toBe(3676);
    expect(profile.solved).toBeNull();
    expect(profile.solvedCapped).toBe(false);
  });

  it('still lands the profile when user.status answers FAILED not found', async () => {
    const { fetch } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      return cfFailed('handle: User with handle Benq not found');
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('profile');
    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile.solved).toBeNull();
    expect(profile.solvedCapped).toBe(false);
  });

  it('marks the scan capped when more submissions exist past the cap', async () => {
    expect(MAX_SUBMISSIONS_SCANNED).toBe(5000);
    const TOTAL = 6000; // more than the cap
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      const from = Number(url.searchParams.get('from'));
      const count = Number(url.searchParams.get('count'));
      const page = [];
      for (let i = from; i < from + count && i <= TOTAL; i++) {
        page.push(sub(i, 'OK', problem(1000 + i, 'X', `Problem ${i}`)));
      }
      return cfOk(page);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    // An honest "at least": everything found within the cap.
    expect(profile.solved).toBe(5000);
    expect(profile.solvedCapped).toBe(true);
    // Ten full pages, then the from=5001&count=1 probe that proved the
    // history continues.
    expect(statusParams(calls)).toEqual([
      { from: 1, count: 500 },
      { from: 501, count: 500 },
      { from: 1001, count: 500 },
      { from: 1501, count: 500 },
      { from: 2001, count: 500 },
      { from: 2501, count: 500 },
      { from: 3001, count: 500 },
      { from: 3501, count: 500 },
      { from: 4001, count: 500 },
      { from: 4501, count: 500 },
      { from: 5001, count: 1 },
    ]);
  });

  it('reports solvedCapped false when the history ends exactly at the cap', async () => {
    const TOTAL = 5000; // exactly the cap
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      const from = Number(url.searchParams.get('from'));
      const count = Number(url.searchParams.get('count'));
      const page = [];
      for (let i = from; i < from + count && i <= TOTAL; i++) {
        page.push(sub(i, 'OK', problem(1000 + i, 'X', `Problem ${i}`)));
      }
      return cfOk(page);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    const profile = CodeforcesProfileDataSchema.parse(items[0].data);
    expect(profile.solved).toBe(5000);
    expect(profile.solvedCapped).toBe(false);
    // The probe past the cap answered []: the scan covered the whole
    // history, so solved is the total, not an "at least".
    const pages = statusParams(calls);
    expect(pages).toHaveLength(11);
    expect(pages[10]).toEqual({ from: 5001, count: 1 });
  });

  it('maps the documented rate-limit failure to its own fetch_error message', async () => {
    // Official docs: over 1 request per 2 seconds answers FAILED with
    // comment "Call limit exceeded" — a real possibility for our paged
    // scans, so it gets its own honest wording.
    const { fetch } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') {
        return cfFailed('Call limit exceeded');
      }
      return cfOk([]);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0].data)).toEqual({
      source: 'codeforces',
      target: 'Benq',
      message: 'The Codeforces profile could not be checked (rate limited).',
    });
  });

  it('maps a network error to a fetch_error and keeps fetching the other handles', async () => {
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.searchParams.get('handles') === 'Benq') {
        throw new TypeError('fetch failed');
      }
      if (url.pathname === '/api/user.info') return cfOk([TOURIST_INFO]);
      return cfOk([]); // tourist: empty submission history
    });
    const lines: string[] = [];

    const items = await fetchCodeforcesEvidence(['Benq', 'tourist'], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(items).toHaveLength(2);
    expect(items[0].kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0].data)).toEqual({
      source: 'codeforces',
      target: 'Benq',
      message: 'The Codeforces profile could not be reached.',
    });
    const profile = CodeforcesProfileDataSchema.parse(items[1].data);
    expect(profile.handle).toBe('tourist');
    expect(profile.solved).toBe(0);
    expect(lines[0]).toBe(
      'codeforces: 1/2 handles ok — solved 0 (capped=false), errors 1',
    );
    expect(calls).toHaveLength(3);
  });

  it('maps schema-violating and unparseable API data to fetch_errors, never to facts', async () => {
    const { fetch } = fakeCfApi((url) => {
      const handles = url.searchParams.get('handles');
      if (url.pathname === '/api/user.info') {
        if (handles === 'Benq') {
          // A rating that is not a number violates the shared schema.
          return cfOk([{ ...BENQ_INFO, rating: '3676' }]);
        }
        if (handles === 'badjson') {
          return new Response('not json at all', {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          });
        }
        return cfOk([TOURIST_INFO]);
      }
      return cfOk([]);
    });

    const items = await fetchCodeforcesEvidence(
      ['Benq', 'tourist', 'badjson'],
      { fetch },
    );

    expect(items).toHaveLength(3);
    expect(items[0].kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0].data).message).toBe(
      'The Codeforces profile could not be checked (unexpected response).',
    );
    expect(CodeforcesProfileDataSchema.parse(items[1].data).handle).toBe(
      'tourist',
    );
    expect(items[2].kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[2].data).message).toBe(
      'The Codeforces profile could not be checked (unexpected response).',
    );
  });

  it('makes no calls when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetch, calls } = fakeCfApi(() => cfOk([BENQ_INFO]));

    const items = await fetchCodeforcesEvidence(['Benq'], {
      fetch,
      signal: controller.signal,
    });

    expect(items).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('stops mid-run on abort and returns what landed so far', async () => {
    const controller = new AbortController();
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.searchParams.get('handles') === 'Benq') return cfOk([BENQ_INFO]);
      if (url.searchParams.get('handles') === 'tourist') {
        // The pg-boss job expires while the second handle is in flight.
        controller.abort();
        return cfOk([TOURIST_INFO]);
      }
      return cfOk([]); // Benq: empty submission history
    });

    const items = await fetchCodeforcesEvidence(['Benq', 'tourist'], {
      fetch,
      signal: controller.signal,
    });

    // Benq's complete row lands; tourist is dropped, not errored.
    expect(items).toHaveLength(1);
    expect(CodeforcesProfileDataSchema.parse(items[0].data).handle).toBe(
      'Benq',
    );
    expect(calls).toHaveLength(3); // Benq info + Benq status + tourist info
    expect(calls[2].url).toContain('/api/user.info');
  });

  it('drops a handle aborted mid-scan instead of landing a partial solved count', async () => {
    const controller = new AbortController();
    const TOTAL = 1000;
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      const from = Number(url.searchParams.get('from'));
      if (from === 501) controller.abort(); // expiry during page 2
      const count = Number(url.searchParams.get('count'));
      const page = [];
      for (let i = from; i < from + count && i <= TOTAL; i++) {
        page.push(sub(i, 'OK', problem(1000 + i, 'X', `Problem ${i}`)));
      }
      return cfOk(page);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], {
      fetch,
      signal: controller.signal,
    });

    // No row lands for a partially scanned history — an undercount must
    // never be stored as a fact.
    expect(items).toEqual([]);
    expect(statusParams(calls)).toEqual([
      { from: 1, count: 500 },
      { from: 501, count: 500 },
    ]);
  });

  it('paces calls 2 s apart when deps.wait is provided, and never before the first call', async () => {
    // Two status pages: user.info + page 1 + short page 2 = 3 calls.
    const waits: number[] = [];
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      const from = Number(url.searchParams.get('from'));
      const count = Number(url.searchParams.get('count'));
      const TOTAL = 600;
      const page = [];
      for (let i = from; i < from + count && i <= TOTAL; i++) {
        page.push(sub(i, 'OK', problem(1000 + i, 'X', `Problem ${i}`)));
      }
      return cfOk(page);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], {
      fetch,
      wait: async (ms) => {
        waits.push(ms);
      },
    });

    expect(items).toHaveLength(1);
    expect(calls).toHaveLength(3);
    // The documented gap fired exactly between the calls, never before
    // the first (official docs: at most 1 request per two seconds).
    expect(waits).toEqual([2000, 2000]);
  });

  it('makes no waits at all when deps.wait is absent (unit-test speed)', async () => {
    const { fetch, calls } = fakeCfApi((url) => {
      if (url.pathname === '/api/user.info') return cfOk([BENQ_INFO]);
      return cfOk([]);
    });

    const items = await fetchCodeforcesEvidence(['Benq'], { fetch });

    expect(items).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
});
