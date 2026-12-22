import {
  FetchErrorDataSchema,
  GithubRepoDataSchema,
  GithubUserDataSchema,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { fetchGithubEvidence } from './github';

/**
 * All HTTP is faked (house style: apps/api/src/llm/client.test.ts) — zero
 * network in tests. Every canned body below uses the REAL field names
 * observed live against api.github.com on 2026-12-22 (see
 * docs/notes/evidence/github.md for the recorded responses).
 */

const API = 'https://api.github.com';
const USER_URL = `${API}/users/octocat`;
const REPOS_URL = `${API}/users/octocat/repos?type=owner&sort=pushed&per_page=100`;

/** Live-observed user fields (torvalds) plus ignored extras, octocat values. */
const GH_USER = {
  login: 'octocat',
  type: 'User',
  name: 'The Octocat',
  bio: null,
  public_repos: 8,
  followers: 9616,
  created_at: '2011-01-25T18:44:36Z',
  html_url: 'https://github.com/octocat',
  // Present in the real response; the fetcher must ignore them:
  id: 583231,
  node_id: 'MDQ6VXNlcjExMDEwNzU=',
  avatar_url: 'https://avatars.githubusercontent.com/u/583231?v=4',
  site_admin: false,
  company: '@github',
  following: 20,
  updated_at: '2026-11-01T20:12:14Z',
};

/** Live-observed repo-list fields (owner.login, stargazers_count, …). */
function ghRepo(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1997012,
    name: 'hello-world',
    full_name: 'octocat/hello-world',
    owner: { login: 'octocat', id: 583231, type: 'User' },
    html_url: 'https://github.com/octocat/hello-world',
    description: 'My first repository on GitHub!',
    fork: false,
    archived: false,
    created_at: '2011-01-26T19:06:43Z',
    pushed_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-20T10:00:00Z',
    stargazers_count: 2000,
    watchers_count: 2000,
    language: 'JavaScript',
    ...overrides,
  };
}

/** Live-observed commits?per_page=1 row: sha top-level, rest under .commit. */
const GH_COMMIT = {
  sha: 'c912c0c963de8cfd561de2f7711a06eb3a623f6c',
  url: `${API}/repos/octocat/hello-world/commits/c912c0c`,
  html_url: 'https://github.com/octocat/hello-world/commit/c912c0c',
  commit: {
    author: { name: 'The Octocat', date: '2026-12-22T01:16:03Z' },
    committer: { name: 'The Octocat', date: '2026-12-22T01:16:03Z' },
    message: 'Merge pull request #1 from octocat/feature-branch',
    tree: { sha: 'b012c0c963de8cfd561de2f7711a06eb3a623f6c' },
  },
};

/** The exact Link header observed live on torvalds/linux commits. */
const REAL_LAST_COMMIT_LINK =
  '<https://api.github.com/repositories/2325298/commits?per_page=1&page=2>; rel="next", ' +
  '<https://api.github.com/repositories/2325298/commits?per_page=1&page=1515215>; rel="last"';

/** Six languages, 1085 total bytes — Shell is 6th and must be dropped. */
const GH_LANGUAGES = {
  TypeScript: 600,
  JavaScript: 300,
  Python: 100,
  Ruby: 50,
  Go: 25,
  Shell: 10,
};

/** The exact 404 body observed live for a missing user. */
const GH_NOT_FOUND = {
  message: 'Not Found',
  documentation_url: 'https://docs.github.com/rest',
  status: '404',
};

interface Routed {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface FetchCall {
  url: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

/**
 * A fetch that routes by URL. A thrown handler emulates a network error;
 * a pre-aborted signal is refused like real fetch does.
 */
function makeFetch(handler: (url: string) => Routed): {
  fetch: typeof globalThis.fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      headers: new Headers(init?.headers),
      signal: init?.signal,
    });
    if (init?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const routed = handler(url);
    return new Response(
      routed.body === undefined ? null : JSON.stringify(routed.body),
      { status: routed.status ?? 200, headers: routed.headers },
    );
  };
  return { fetch, calls };
}

const NOT_FOUND_MESSAGE =
  'The GitHub profile could not be checked (not found).';

describe('fetchGithubEvidence', () => {
  it('empty targets → empty items, zero calls, no log', async () => {
    const { fetch, calls } = makeFetch(() => ({ body: GH_USER }));
    const lines: string[] = [];
    const items = await fetchGithubEvidence([], {
      fetch,
      log: (line) => lines.push(line),
    });
    expect(items).toEqual([]);
    expect(calls).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('happy path: exact request paths and order, required headers, schema-valid items', async () => {
    const repos = [
      ghRepo(),
      ghRepo({
        name: 'another-repo',
        description: null,
        language: 'TypeScript',
        stargazers_count: 7,
      }),
    ];
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/repos/octocat/hello-world/languages'))
        return { body: GH_LANGUAGES };
      if (url.endsWith('/repos/octocat/hello-world/commits?per_page=1'))
        return { body: [GH_COMMIT], headers: { link: REAL_LAST_COMMIT_LINK } };
      if (url.endsWith('/repos/octocat/hello-world/readme'))
        return { status: 200 };
      if (url.endsWith('/repos/octocat/another-repo/languages'))
        return { body: {} }; // an empty language map is an honest []
      if (url.endsWith('/repos/octocat/another-repo/commits?per_page=1'))
        return { body: [GH_COMMIT] }; // no Link header
      if (url.endsWith('/repos/octocat/another-repo/readme'))
        return { status: 404 };
      throw new Error(`unexpected url: ${url}`);
    });
    const lines: string[] = [];
    const items = await fetchGithubEvidence(['octocat'], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(calls.map((c) => c.url)).toEqual([
      USER_URL,
      REPOS_URL,
      `${API}/repos/octocat/hello-world/languages`,
      `${API}/repos/octocat/hello-world/commits?per_page=1`,
      `${API}/repos/octocat/hello-world/readme`,
      `${API}/repos/octocat/another-repo/languages`,
      `${API}/repos/octocat/another-repo/commits?per_page=1`,
      `${API}/repos/octocat/another-repo/readme`,
    ]);
    expect(calls[0]?.headers.get('accept')).toBe('application/vnd.github+json');
    expect(calls[0]?.headers.get('user-agent')).toBe(
      'TemperCV/0.1 (+https://github.com/tempercv)',
    );

    expect(items.map((item) => item.kind)).toEqual(['user', 'repo', 'repo']);
    // Every item re-validates against the shared schemas.
    expect(GithubUserDataSchema.safeParse(items[0]?.data).success).toBe(true);
    expect(GithubRepoDataSchema.safeParse(items[1]?.data).success).toBe(true);
    expect(GithubRepoDataSchema.safeParse(items[2]?.data).success).toBe(true);

    expect(GithubUserDataSchema.parse(items[0]?.data)).toEqual({
      type: 'User',
      login: 'octocat',
      name: 'The Octocat',
      bio: null,
      publicRepos: 8,
      followers: 9616,
      createdAt: '2011-01-25T18:44:36Z',
      htmlUrl: 'https://github.com/octocat',
    });

    expect(GithubRepoDataSchema.parse(items[1]?.data)).toEqual({
      name: 'hello-world',
      owner: 'octocat',
      htmlUrl: 'https://github.com/octocat/hello-world',
      description: 'My first repository on GitHub!',
      stars: 2000,
      primaryLanguage: 'JavaScript',
      languages: [
        { name: 'TypeScript', share: 600 / 1085 },
        { name: 'JavaScript', share: 300 / 1085 },
        { name: 'Python', share: 100 / 1085 },
        { name: 'Ruby', share: 50 / 1085 },
        { name: 'Go', share: 25 / 1085 },
      ],
      isFork: false,
      isArchived: false,
      pushedAt: '2026-12-20T10:00:00Z',
      lastCommit: {
        date: '2026-12-22T01:16:03Z',
        sha: 'c912c0c963de8cfd561de2f7711a06eb3a623f6c',
        message: 'Merge pull request #1 from octocat/feature-branch',
      },
      commitCount: 1515215, // parsed from the live-observed Link header
      hasReadme: true,
    });

    const second = GithubRepoDataSchema.parse(items[2]?.data);
    expect(second.name).toBe('another-repo');
    expect(second.stars).toBe(7);
    expect(second.languages).toEqual([]); // empty map → []
    expect(second.lastCommit?.sha).toBe(GH_COMMIT.sha);
    expect(second.commitCount).toBe(1); // no Link header → the one commit
    expect(second.hasReadme).toBe(false); // 404 → false, not null

    expect(lines).toEqual([
      'github: 1/1 users ok — repos 2, detail 2, errors 0',
    ]);
  });

  it('a 404 user becomes one fetch_error and stops there (no repos call)', async () => {
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { status: 404, body: GH_NOT_FOUND };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0]?.data)).toEqual({
      source: 'github',
      target: 'octocat',
      message: NOT_FOUND_MESSAGE,
    });
    expect(calls.map((c) => c.url)).toEqual([USER_URL]);
  });

  it('a 403 becomes one fetch_error with the rate-limit message', async () => {
    const { fetch } = makeFetch((url) => {
      if (url === USER_URL)
        return {
          status: 403,
          body: {
            message: 'API rate limit exceeded for 1.2.3.4.',
            documentation_url:
              'https://docs.github.com/rest/overview/resources-in-the-rest-api#rate-limiting',
          },
        };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    const data = FetchErrorDataSchema.parse(items[0]?.data);
    expect(data.target).toBe('octocat');
    expect(data.message).toBe(
      'The GitHub profile could not be checked (GitHub rate limit reached — try again later).',
    );
  });

  it('a thrown fetch (network down) becomes one fetch_error, unreachable wording', async () => {
    const { fetch } = makeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    const data = FetchErrorDataSchema.parse(items[0]?.data);
    expect(data.message).toBe(
      'The GitHub profile could not be checked (GitHub could not be reached).',
    );
  });

  it('forks get rows but no detail calls', async () => {
    const repos = [ghRepo({ name: 'forked-lib', fork: true }), ghRepo()];
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/repos/octocat/hello-world/languages'))
        return { body: GH_LANGUAGES };
      if (url.endsWith('/repos/octocat/hello-world/commits?per_page=1'))
        return { body: [GH_COMMIT], headers: { link: REAL_LAST_COMMIT_LINK } };
      if (url.endsWith('/repos/octocat/hello-world/readme'))
        return { status: 200 };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    // The fork consumed no detail budget; hello-world still got its three.
    expect(calls.map((c) => c.url)).toEqual([
      USER_URL,
      REPOS_URL,
      `${API}/repos/octocat/hello-world/languages`,
      `${API}/repos/octocat/hello-world/commits?per_page=1`,
      `${API}/repos/octocat/hello-world/readme`,
    ]);

    const forkRow = GithubRepoDataSchema.parse(items[1]?.data);
    expect(forkRow.isFork).toBe(true);
    expect(forkRow.languages).toEqual([]);
    expect(forkRow.lastCommit).toBeNull();
    expect(forkRow.commitCount).toBeNull();
    expect(forkRow.hasReadme).toBeNull();

    const ownRow = GithubRepoDataSchema.parse(items[2]?.data);
    expect(ownRow.isFork).toBe(false);
    expect(ownRow.commitCount).toBe(1515215);
  });

  it('detail calls stop after ten non-fork repos; the rest land with nulls', async () => {
    const repos = Array.from({ length: 11 }, (_, i) =>
      ghRepo({ name: `repo-${String(i + 1).padStart(2, '0')}` }),
    );
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/languages')) return { body: GH_LANGUAGES };
      if (url.endsWith('/commits?per_page=1'))
        return { body: [GH_COMMIT], headers: { link: REAL_LAST_COMMIT_LINK } };
      if (url.endsWith('/readme')) return { status: 200 };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    // 2 list calls + 10 × 3 detail calls — nothing for repo-11.
    expect(calls).toHaveLength(32);
    expect(calls.some((c) => c.url.includes('/repos/octocat/repo-11/'))).toBe(
      false,
    );

    expect(items).toHaveLength(12);
    const eleventh = GithubRepoDataSchema.parse(items[11]?.data);
    expect(eleventh.name).toBe('repo-11');
    expect(eleventh.languages).toEqual([]);
    expect(eleventh.lastCommit).toBeNull();
    expect(eleventh.commitCount).toBeNull();
    expect(eleventh.hasReadme).toBeNull();
  });

  it('a 409 commits call (empty repository) leaves lastCommit and commitCount null', async () => {
    const repos = [ghRepo()];
    const { fetch } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/languages')) return { body: GH_LANGUAGES };
      // Only the status matters here; the fetcher never reads this body.
      if (url.endsWith('/commits?per_page=1'))
        return { status: 409, body: { message: 'Git Repository is empty.' } };
      if (url.endsWith('/readme')) return { status: 200 };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    // The row still lands; only that call's fields are null.
    expect(items.map((item) => item.kind)).toEqual(['user', 'repo']);
    const row = GithubRepoDataSchema.parse(items[1]?.data);
    expect(row.lastCommit).toBeNull();
    expect(row.commitCount).toBeNull();
    expect(row.languages).toEqual([
      { name: 'TypeScript', share: 600 / 1085 },
      { name: 'JavaScript', share: 300 / 1085 },
      { name: 'Python', share: 100 / 1085 },
      { name: 'Ruby', share: 50 / 1085 },
      { name: 'Go', share: 25 / 1085 },
    ]);
    expect(row.hasReadme).toBe(true);
  });

  it('a commits response without a Link header counts as exactly one commit', async () => {
    const repos = [ghRepo()];
    const { fetch } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/languages')) return { body: GH_LANGUAGES };
      if (url.endsWith('/commits?per_page=1')) return { body: [GH_COMMIT] };
      if (url.endsWith('/readme')) return { status: 200 };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    const row = GithubRepoDataSchema.parse(items[1]?.data);
    expect(row.commitCount).toBe(1);
    expect(row.lastCommit?.sha).toBe(GH_COMMIT.sha);
  });

  it('detail data that cannot be represented is dropped; the row still lands', async () => {
    const repos = [ghRepo()];
    const weirdCommit = {
      ...GH_COMMIT,
      commit: {
        ...GH_COMMIT.commit,
        author: { ...GH_COMMIT.commit.author, date: 'yesterday' },
      },
    };
    const { fetch } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: repos };
      if (url.endsWith('/languages')) return { body: GH_LANGUAGES };
      if (url.endsWith('/commits?per_page=1'))
        return {
          body: [weirdCommit],
          headers: { link: REAL_LAST_COMMIT_LINK },
        };
      if (url.endsWith('/readme')) return { status: 200 };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items.map((item) => item.kind)).toEqual(['user', 'repo']);
    const row = GithubRepoDataSchema.parse(items[1]?.data);
    // All-or-nothing, like a failed detail call: list fields intact,
    // detail fields honestly unset.
    expect(row.name).toBe('hello-world');
    expect(row.languages).toEqual([]);
    expect(row.lastCommit).toBeNull();
    expect(row.commitCount).toBeNull();
    expect(row.hasReadme).toBeNull();
  });

  it('two usernames: one failing leaves the other intact, in target order', async () => {
    const OCTODOG_USER_URL = `${API}/users/octodog`;
    const { fetch } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: [ghRepo()] };
      if (url.endsWith('/repos/octocat/hello-world/languages'))
        return { body: GH_LANGUAGES };
      if (url.endsWith('/repos/octocat/hello-world/commits?per_page=1'))
        return { body: [GH_COMMIT], headers: { link: REAL_LAST_COMMIT_LINK } };
      if (url.endsWith('/repos/octocat/hello-world/readme'))
        return { status: 200 };
      if (url === OCTODOG_USER_URL) return { status: 404, body: GH_NOT_FOUND };
      throw new Error(`unexpected url: ${url}`);
    });
    const lines: string[] = [];
    const items = await fetchGithubEvidence(['octocat', 'octodog'], {
      fetch,
      log: (line) => lines.push(line),
    });

    expect(items.map((item) => item.kind)).toEqual([
      'user',
      'repo',
      'fetch_error',
    ]);
    expect(GithubUserDataSchema.parse(items[0]?.data).login).toBe('octocat');
    expect(FetchErrorDataSchema.parse(items[2]?.data)).toEqual({
      source: 'github',
      target: 'octodog',
      message: NOT_FOUND_MESSAGE,
    });
    // Counts only — no username ever appears in a log line.
    expect(lines).toEqual([
      'github: 1/2 users ok — repos 1, detail 1, errors 1',
    ]);
  });

  it('an already-aborted signal makes no calls and returns nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetch, calls } = makeFetch(() => ({ body: GH_USER }));
    const lines: string[] = [];
    const items = await fetchGithubEvidence(['octocat', 'octodog'], {
      fetch,
      signal: controller.signal,
      log: (line) => lines.push(line),
    });

    expect(items).toEqual([]);
    expect(calls).toEqual([]);
    expect(lines).toEqual([
      'github: 0/2 users ok — repos 0, detail 0, errors 0',
    ]);
  });

  it('an abort mid-fetch stops later usernames; what landed stays', async () => {
    const controller = new AbortController();
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: [ghRepo()] };
      if (url.endsWith('/repos/octocat/hello-world/languages'))
        return { body: GH_LANGUAGES };
      if (url.endsWith('/repos/octocat/hello-world/commits?per_page=1'))
        return { body: [GH_COMMIT], headers: { link: REAL_LAST_COMMIT_LINK } };
      if (url.endsWith('/repos/octocat/hello-world/readme')) {
        controller.abort(); // the job ends right after this response
        return { status: 200 };
      }
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat', 'octodog'], {
      fetch,
      signal: controller.signal,
    });

    // octocat finished whole; octodog was never touched.
    expect(calls).toHaveLength(5);
    expect(calls.some((c) => c.url.includes('octodog'))).toBe(false);
    expect(items.map((item) => item.kind)).toEqual(['user', 'repo']);
    const row = GithubRepoDataSchema.parse(items[1]?.data);
    expect(row.hasReadme).toBe(true); // the in-flight response was delivered
    expect(row.commitCount).toBe(1515215);
  });

  it('user data outside the schema becomes one fetch_error, never a guessed row', async () => {
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: { ...GH_USER, type: 'Bot' } };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0]?.data).message).toBe(
      'The GitHub profile could not be checked (unexpected response from GitHub).',
    );
    expect(calls).toHaveLength(1); // the repos call is never spent
  });

  it('a repo-list body that is not an array becomes one fetch_error', async () => {
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { status: 200, body: { odd: true } };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0]?.data).message).toMatch(
      /unexpected response/u,
    );
    expect(calls).toHaveLength(2);
  });

  it('one unrepresentable repo row turns the username into one fetch_error', async () => {
    const badRow = ghRepo();
    delete badRow.stargazers_count;
    const { fetch, calls } = makeFetch((url) => {
      if (url === USER_URL) return { body: GH_USER };
      if (url === REPOS_URL) return { body: [badRow] };
      throw new Error(`unexpected url: ${url}`);
    });
    const items = await fetchGithubEvidence(['octocat'], { fetch });

    // ONE item for the username — no half-stored profile, no guessed row,
    // and no detail calls spent on data we would refuse to store.
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('fetch_error');
    expect(FetchErrorDataSchema.parse(items[0]?.data).message).toMatch(
      /unexpected response/u,
    );
    expect(calls).toHaveLength(2);
  });
});
