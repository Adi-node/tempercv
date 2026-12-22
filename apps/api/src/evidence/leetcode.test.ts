import { LeetcodeProfileDataSchema } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { fetchLeetcodeEvidence } from './leetcode';

/**
 * Zero network: `fetch` is injected and scripted, house style. Every
 * canned body below is the REAL response shape observed live against
 * leetcode.com/graphql on 2026-12-22 (recorded in
 * docs/notes/evidence/leetcode.md) — the numbers for 'lee215' and
 * 'awice' are that day's actual public profile data.
 */

/** Byte-exact twin of the module's query — a drift here must fail. */
const PROFILE_QUERY = `query getUserProfile($username: String!) {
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
}`;

/** Live 2026-12-22: lee215, ranking 94884, reputation 232084. */
const LEE215_BODY = JSON.stringify({
  data: {
    matchedUser: {
      username: 'lee215',
      profile: { ranking: 94884, reputation: 232084 },
      submitStats: {
        acSubmissionNum: [
          { difficulty: 'All', count: 723 },
          { difficulty: 'Easy', count: 129 },
          { difficulty: 'Medium', count: 436 },
          { difficulty: 'Hard', count: 158 },
        ],
      },
    },
  },
});

/** Live 2026-12-22: awice, ranking 296, reputation 12152. */
const AWICE_BODY = JSON.stringify({
  data: {
    matchedUser: {
      username: 'awice',
      profile: { ranking: 296, reputation: 12152 },
      submitStats: {
        acSubmissionNum: [
          { difficulty: 'All', count: 3268 },
          { difficulty: 'Easy', count: 804 },
          { difficulty: 'Medium', count: 1702 },
          { difficulty: 'Hard', count: 762 },
        ],
      },
    },
  },
});

/** Live not-found shape: HTTP 200, matchedUser null, errors alongside. */
const NOT_FOUND_BODY = JSON.stringify({
  errors: [
    {
      message: 'That user does not exist.',
      locations: [{ line: 1, column: 44 }],
      path: ['matchedUser'],
      extensions: { handled: true, skip_sentry: true },
    },
  ],
  data: { matchedUser: null },
});

interface RecordedCall {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: string;
}

/** A string route is a 200 JSON body; a Response passes through; an Error rejects. */
type Route = string | Response | Error;

function fakeFetch(routes: Route[]): {
  fetch: typeof globalThis.fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  let idx = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body === undefined ? undefined : String(init.body),
    });
    const route = routes[Math.min(idx, routes.length - 1)];
    idx += 1;
    if (route instanceof Error) throw route;
    if (typeof route === 'string') {
      return new Response(route, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return route;
  };
  return { fetch, calls };
}

describe('fetchLeetcodeEvidence', () => {
  it('posts the verified graphql query to the exact URL and maps the profile', async () => {
    const { fetch, calls } = fakeFetch([LEE215_BODY]);

    const items = await fetchLeetcodeEvidence(['lee215'], { fetch });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://leetcode.com/graphql');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].headers.referer).toBe('https://leetcode.com');
    expect(calls[0].headers['user-agent']).toBe(
      'Mozilla/5.0 (X11; Linux x86_64) TemperCV/0.1',
    );
    expect(JSON.parse(calls[0].body ?? '')).toEqual({
      query: PROFILE_QUERY,
      variables: { username: 'lee215' },
    });
    expect(items).toEqual([
      {
        kind: 'profile',
        data: {
          username: 'lee215',
          ranking: 94884,
          reputation: 232084,
          solvedTotal: 723,
          solvedEasy: 129,
          solvedMedium: 436,
          solvedHard: 158,
        },
      },
    ]);
    // The blob really is shared-schema-valid, not just deep-equal lucky.
    expect(LeetcodeProfileDataSchema.safeParse(items[0].data).success).toBe(
      true,
    );
  });

  it('returns [] for no targets and makes no calls', async () => {
    const { fetch, calls } = fakeFetch([]);

    const items = await fetchLeetcodeEvidence([], { fetch });

    expect(items).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('matchedUser null (user not found) becomes a not-found fetch_error', async () => {
    const { fetch, calls } = fakeFetch([NOT_FOUND_BODY]);

    const items = await fetchLeetcodeEvidence(['no-such-user-42'], { fetch });

    expect(calls).toHaveLength(1);
    expect(items).toEqual([
      {
        kind: 'fetch_error',
        data: {
          source: 'leetcode',
          target: 'no-such-user-42',
          message: 'The LeetCode profile could not be checked (not found).',
        },
      },
    ]);
  });

  it('a 403 HTML block becomes an endpoint-unavailable fetch_error', async () => {
    const { fetch } = fakeFetch([
      new Response('<html><body>Blocked</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      }),
    ]);

    const items = await fetchLeetcodeEvidence(['lee215'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('fetch_error');
    const data = items[0].data as { target: string; message: string };
    expect(data.target).toBe('lee215');
    expect(data.message).toBe(
      'The LeetCode profile could not be checked (unofficial endpoint unavailable).',
    );
  });

  it('a 200 HTML page instead of JSON is endpoint-unavailable too', async () => {
    const { fetch } = fakeFetch([
      new Response('<html>challenge</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    ]);

    const items = await fetchLeetcodeEvidence(['lee215'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('fetch_error');
    expect((items[0].data as { message: string }).message).toBe(
      'The LeetCode profile could not be checked (unofficial endpoint unavailable).',
    );
  });

  it('a rejected fetch (network / timeout) becomes could-not-be-reached', async () => {
    const { fetch } = fakeFetch([new TypeError('fetch failed')]);

    const items = await fetchLeetcodeEvidence(['lee215'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('fetch_error');
    expect((items[0].data as { message: string }).message).toBe(
      'The LeetCode profile could not be checked (LeetCode could not be reached).',
    );
  });

  it('keeps nulls for fields the endpoint omits — never zero, never a guess', async () => {
    const partial = JSON.stringify({
      data: {
        matchedUser: {
          username: 'sparrow',
          profile: {},
          submitStats: { acSubmissionNum: [{ difficulty: 'Easy', count: 5 }] },
        },
      },
    });
    const { fetch } = fakeFetch([partial]);

    const items = await fetchLeetcodeEvidence(['sparrow'], { fetch });

    expect(items).toEqual([
      {
        kind: 'profile',
        data: {
          username: 'sparrow',
          ranking: null,
          reputation: null,
          solvedTotal: null,
          solvedEasy: 5,
          solvedMedium: null,
          solvedHard: null,
        },
      },
    ]);
  });

  it('schema-invalid platform data becomes an unexpected-response fetch_error', async () => {
    const garbage = JSON.stringify({
      data: { matchedUser: { profile: { ranking: 'not-a-number' } } },
    });
    const { fetch } = fakeFetch([garbage]);

    const items = await fetchLeetcodeEvidence(['lee215'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('fetch_error');
    expect((items[0].data as { message: string }).message).toBe(
      'The LeetCode profile could not be checked (unexpected response).',
    );
  });

  it('a failing first username never blocks the second', async () => {
    const { fetch, calls } = fakeFetch([NOT_FOUND_BODY, AWICE_BODY]);

    const items = await fetchLeetcodeEvidence(['no-such-user-42', 'awice'], {
      fetch,
    });

    expect(calls).toHaveLength(2);
    expect(items[0].kind).toBe('fetch_error');
    expect(items[1]).toEqual({
      kind: 'profile',
      data: {
        username: 'awice',
        ranking: 296,
        reputation: 12152,
        solvedTotal: 3268,
        solvedEasy: 804,
        solvedMedium: 1702,
        solvedHard: 762,
      },
    });
  });

  it('a failing second username never blocks the first', async () => {
    const { fetch, calls } = fakeFetch([AWICE_BODY, NOT_FOUND_BODY]);

    const items = await fetchLeetcodeEvidence(['awice', 'no-such-user-42'], {
      fetch,
    });

    expect(calls).toHaveLength(2);
    expect(items[0].kind).toBe('profile');
    expect(items[1].kind).toBe('fetch_error');
    expect((items[1].data as { target: string }).target).toBe(
      'no-such-user-42',
    );
  });

  it('makes no calls at all when the signal is already aborted', async () => {
    const { fetch, calls } = fakeFetch([LEE215_BODY, AWICE_BODY]);
    const controller = new AbortController();
    controller.abort();

    const items = await fetchLeetcodeEvidence(['lee215', 'awice'], {
      fetch,
      signal: controller.signal,
    });

    expect(calls).toHaveLength(0);
    expect(items).toEqual([]);
  });

  it('stops between usernames when the signal aborts mid-run', async () => {
    const controller = new AbortController();
    const inner = fakeFetch([LEE215_BODY]);
    const calls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push(String(input));
      const response = await inner.fetch(input, init);
      if (calls.length === 1) controller.abort(); // after the first target
      return response;
    };

    const items = await fetchLeetcodeEvidence(['lee215', 'awice'], {
      fetch,
      signal: controller.signal,
    });

    expect(calls).toHaveLength(1);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('profile');
  });

  it('an abort while a request is in flight stops the run without inventing an error row', async () => {
    const controller = new AbortController();
    const inner = fakeFetch([LEE215_BODY]);
    const calls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push(String(input));
      if (calls.length === 2) {
        controller.abort(); // the job dies while target 2 is in flight
        throw new Error('This operation was aborted');
      }
      return inner.fetch(input, init);
    };

    const items = await fetchLeetcodeEvidence(['lee215', 'awice'], {
      fetch,
      signal: controller.signal,
    });

    expect(calls).toHaveLength(2);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('profile');
  });

  it('logs counts only — never a username', async () => {
    const { fetch } = fakeFetch([LEE215_BODY, NOT_FOUND_BODY]);
    const lines: string[] = [];

    const items = await fetchLeetcodeEvidence(['lee215', 'no-such-user-42'], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(items).toHaveLength(2);
    expect(lines).toEqual(['leetcode: 1/2 profiles ok — errors 1']);
    // The privacy invariant, checked directly:
    expect(lines.some((l) => l.includes('lee215'))).toBe(false);
    expect(lines.some((l) => l.includes('no-such-user-42'))).toBe(false);
  });
});
