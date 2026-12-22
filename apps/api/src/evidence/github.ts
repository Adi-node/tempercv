/**
 * P1.6 — the GitHub evidence fetcher. The contract lives in ./types.ts;
 * the data schemas in packages/shared/src/evidence.ts; the live-verified
 * API shapes, statuses and rate-limit observations in
 * docs/notes/evidence/github.md.
 *
 * Blueprint rules this module obeys:
 * - "GitHub | Repos, languages, README presence, stars, last commit,
 *   commit counts | Official API, about 60 requests per hour without a
 *   token" — per username: one profile call, one repo-list page, then
 *   detail calls (languages, last commit + count, README presence) for
 *   only the first MAX_DETAIL_REPOS non-fork repos.
 * - "A failed evidence fetch never blocks a feature. The result says
 *   what could not be checked." — a failed username becomes ONE
 *   fetch_error item and the other usernames still fetch; a failed
 *   detail call leaves honest nulls in a repo row that still lands.
 * - "Fetched README text is treated as data, never as instructions" —
 *   only README PRESENCE is checked (a status code); the text is never
 *   read, let alone stored.
 * - "The AI never invents facts" — a field the API did not give is
 *   null, never zero, never a guess; API data that fails its
 *   shared-schema parse becomes a fetch_error ("unexpected response"),
 *   never a guessed row.
 *
 * Targets arrive already detected, deduped and lowercased; this module
 * never re-parses the resume (blueprint: evidence is fetched once at
 * upload).
 */

import {
  FetchErrorDataSchema,
  type GithubRepoData,
  GithubRepoDataSchema,
  type GithubUserData,
  GithubUserDataSchema,
} from '@tempercv/shared';
import type { EvidenceItemInput, FetchEvidence, FetcherDeps } from './types';

const API_ROOT = 'https://api.github.com';

/** Per-request cap; composed with the job's abort signal when given. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Detail calls go to at most this many non-fork repos per username. */
const MAX_DETAIL_REPOS = 10;

/** GitHub rejects requests without a User-Agent; ours identifies the tool. */
const REQUEST_HEADERS: Record<string, string> = {
  accept: 'application/vnd.github+json',
  'user-agent': 'TemperCV/0.1 (+https://github.com/tempercv)',
};

const NOT_FOUND_MESSAGE =
  'The GitHub profile could not be checked (not found).';
const RATE_LIMIT_MESSAGE =
  'The GitHub profile could not be checked (GitHub rate limit reached — try again later).';
const UNREACHABLE_MESSAGE =
  'The GitHub profile could not be checked (GitHub could not be reached).';
const UNEXPECTED_MESSAGE =
  'The GitHub profile could not be checked (unexpected response from GitHub).';

export const fetchGithubEvidence: FetchEvidence = async (targets, deps) => {
  // Empty input → empty output, no calls (FetcherEvidence contract).
  if (targets.length === 0) return [];

  const items: EvidenceItemInput[] = [];
  let usersOk = 0;
  let usersErrored = 0;
  let repoRows = 0;
  let detailRepos = 0;

  for (const username of targets) {
    // An aborted job stops checking; the usernames after it are simply
    // not checked, and what already landed is returned as-is.
    if (deps.signal?.aborted) break;
    const result = await fetchOneUser(username, deps);
    if (result.failed) {
      usersErrored += 1;
    } else {
      usersOk += 1;
      repoRows += result.repoRows;
      detailRepos += result.detailRepos;
    }
    items.push(...result.items);
  }

  // Counts only — never a username (house privacy convention).
  deps.log?.(
    `github: ${usersOk}/${targets.length} users ok — repos ${repoRows}, detail ${detailRepos}, errors ${usersErrored}`,
  );
  return items;
};

/** One username's whole contribution: its items, or a single fetch_error. */
interface UserResult {
  items: EvidenceItemInput[];
  failed: boolean;
  repoRows: number;
  detailRepos: number;
}

async function fetchOneUser(
  username: string,
  deps: FetcherDeps,
): Promise<UserResult> {
  const profile = await fetchProfile(username, deps);
  if ('error' in profile) return fetchErrorItem(username, profile.error);

  // A failed repo-list call is a per-username failure: ONE fetch_error
  // item replaces the (already fetched) profile — nothing is half-stored.
  const rows = await fetchRepoRows(username, deps);
  if ('error' in rows) return fetchErrorItem(username, rows.error);

  const collected = await detailAndCollect(profile.data, rows.data, deps);
  return {
    items: collected.items,
    failed: false,
    repoRows: collected.items.length - 1,
    detailRepos: collected.detailRepos,
  };
}

function fetchErrorItem(username: string, message: string): UserResult {
  return {
    items: [
      {
        kind: 'fetch_error',
        data: FetchErrorDataSchema.parse({
          source: 'github',
          target: username,
          message,
        }),
      },
    ],
    failed: true,
    repoRows: 0,
    detailRepos: 0,
  };
}

type ProfileResult = { error: string } | { data: GithubUserData };

async function fetchProfile(
  username: string,
  deps: FetcherDeps,
): Promise<ProfileResult> {
  const result = await getJson(userUrl(username), deps);
  if (!result.ok) return { error: failureMessage(result) };
  const profile = GithubUserDataSchema.safeParse(mapGithubUser(result.body));
  return profile.success
    ? { data: profile.data }
    : { error: UNEXPECTED_MESSAGE };
}

type RepoRowsResult = { error: string } | { data: GithubRepoData[] };

async function fetchRepoRows(
  username: string,
  deps: FetcherDeps,
): Promise<RepoRowsResult> {
  const result = await getJson(reposUrl(username), deps);
  if (!result.ok) return { error: failureMessage(result) };
  if (!Array.isArray(result.body)) return { error: UNEXPECTED_MESSAGE };

  // Rows validate up front: one unrepresentable row turns the whole
  // username into a fetch_error — never a guessed row, and no detail
  // calls are spent on data we would refuse to store.
  const rows: GithubRepoData[] = [];
  for (const raw of result.body) {
    const row = GithubRepoDataSchema.safeParse(mapRepoRow(raw));
    if (!row.success) return { error: UNEXPECTED_MESSAGE };
    rows.push(row.data);
  }
  return { data: rows };
}

async function detailAndCollect(
  profile: GithubUserData,
  rows: GithubRepoData[],
  deps: FetcherDeps,
): Promise<{ items: EvidenceItemInput[]; detailRepos: number }> {
  const items: EvidenceItemInput[] = [{ kind: 'user', data: profile }];
  let nonForksSeen = 0;
  let detailRepos = 0;

  for (const row of rows) {
    const wantsDetails = !row.isFork && nonForksSeen < MAX_DETAIL_REPOS;
    if (!row.isFork) nonForksSeen += 1;
    if (!wantsDetails) {
      // Forks and repos past the cap land with honest null details.
      items.push({ kind: 'repo', data: row });
      continue;
    }
    // An aborted job stops checking here; rows after this point are
    // simply not checked — never stored half-invented.
    if (deps.signal?.aborted) break;
    detailRepos += 1;
    items.push({ kind: 'repo', data: await withDetails(row, deps) });
  }
  return { items, detailRepos };
}

/**
 * Enriches one repo row with its three detail calls, all sequential
 * (deterministic order, gentle on the shared 60/hour budget). Every
 * call fails independently into honest nulls — the row always lands.
 */
async function withDetails(
  row: GithubRepoData,
  deps: FetcherDeps,
): Promise<GithubRepoData> {
  const base = repoDetailUrl(row);
  const languages = await fetchLanguages(`${base}/languages`, deps);
  const { lastCommit, commitCount } = await fetchLastCommit(
    `${base}/commits?per_page=1`,
    deps,
  );
  const hasReadme = await fetchHasReadme(`${base}/readme`, deps);

  const enriched: GithubRepoData = {
    ...row,
    languages,
    lastCommit,
    commitCount,
    hasReadme,
  };
  const check = GithubRepoDataSchema.safeParse(enriched);
  if (check.success) return check.data;

  // Detail data that cannot be represented honestly is dropped
  // wholesale, exactly like a failed detail call: the row still lands.
  return GithubRepoDataSchema.parse({
    ...row,
    languages: [],
    lastCommit: null,
    commitCount: null,
    hasReadme: null,
  });
}

async function fetchLanguages(
  url: string,
  deps: FetcherDeps,
): Promise<GithubRepoData['languages']> {
  const result = await getJson(url, deps);
  // A failed languages call is an honest empty list (schema rule), not
  // a guess at "no languages".
  return result.ok ? mapLanguages(result.body) : [];
}

async function fetchLastCommit(
  url: string,
  deps: FetcherDeps,
): Promise<Pick<GithubRepoData, 'lastCommit' | 'commitCount'>> {
  // A 409 (empty repository) fails like any other error here — both
  // fields null, per the pinned design.
  const result = await getJson(url, deps);
  if (!result.ok) return { lastCommit: null, commitCount: null };
  const first = Array.isArray(result.body) ? result.body[0] : undefined;
  return {
    lastCommit: first === undefined ? null : mapLastCommit(first),
    commitCount: commitCountFrom(result.link, first !== undefined),
  };
}

async function fetchHasReadme(
  url: string,
  deps: FetcherDeps,
): Promise<boolean | null> {
  // PRESENCE only — the README's body is never read (blueprint: data,
  // never instructions).
  let response: Response;
  try {
    response = await deps.fetch(url, {
      headers: REQUEST_HEADERS,
      signal: requestSignal(deps),
    });
  } catch {
    return null;
  }
  if (response.status === 200) return true;
  if (response.status === 404) return false;
  return null;
}

type ApiFailure = {
  ok: false;
  cause: 'http' | 'network' | 'invalid-json';
  status: number;
};
type ApiSuccess = { ok: true; body: unknown; link: string | null };
type ApiResult = ApiFailure | ApiSuccess;

/**
 * One GET, parsed as JSON. Platform failures (network error, 4xx/5xx,
 * unparseable body) return as data — never thrown. Only the fetch hop
 * and the body parse are guarded; everything after is plain code whose
 * bugs must propagate.
 */
async function getJson(url: string, deps: FetcherDeps): Promise<ApiResult> {
  let response: Response;
  try {
    response = await deps.fetch(url, {
      headers: REQUEST_HEADERS,
      signal: requestSignal(deps),
    });
  } catch {
    return { ok: false, cause: 'network', status: 0 };
  }
  if (!response.ok) {
    return { ok: false, cause: 'http', status: response.status };
  }
  try {
    return {
      ok: true,
      body: await response.json(),
      link: response.headers.get('link'),
    };
  } catch {
    return { ok: false, cause: 'invalid-json', status: response.status };
  }
}

function failureMessage(failure: ApiFailure): string {
  if (failure.cause === 'invalid-json') return UNEXPECTED_MESSAGE;
  if (failure.cause === 'network') return UNREACHABLE_MESSAGE;
  if (failure.status === 404) return NOT_FOUND_MESSAGE;
  // 403 is GitHub's primary rate-limit status; 429 its secondary one.
  if (failure.status === 403 || failure.status === 429) {
    return RATE_LIMIT_MESSAGE;
  }
  return UNREACHABLE_MESSAGE;
}

function requestSignal(deps: FetcherDeps): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
}

function userUrl(username: string): string {
  return `${API_ROOT}/users/${encodeURIComponent(username)}`;
}

function reposUrl(username: string): string {
  return `${userUrl(username)}/repos?type=owner&sort=pushed&per_page=100`;
}

function repoDetailUrl(row: GithubRepoData): string {
  return `${API_ROOT}/repos/${encodeURIComponent(row.owner)}/${encodeURIComponent(row.name)}`;
}

/**
 * The commits listing's Link header carries the total: with per_page=1,
 * the rel="last" entry's page number IS the commit count. No Link header
 * with a commit on the page → exactly that one commit. Anything else →
 * null, never a guess.
 */
function commitCountFrom(
  link: string | null,
  hasFirstCommit: boolean,
): number | null {
  if (link === null) return hasFirstCommit ? 1 : null;
  const match = /<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link);
  const page = match?.[1];
  return page === undefined ? null : Number.parseInt(page, 10);
}

/** Reads one property off unknown API data without ever throwing. */
function field(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) return undefined;
  return (obj as Record<string, unknown>)[key];
}

function asText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Field names verified live (see the notes file) — unknown fields ignored. */
function mapGithubUser(body: unknown): unknown {
  return {
    type: field(body, 'type'),
    login: field(body, 'login'),
    name: field(body, 'name') ?? null,
    bio: field(body, 'bio') ?? null,
    publicRepos: field(body, 'public_repos'),
    followers: field(body, 'followers'),
    createdAt: field(body, 'created_at') ?? null,
    htmlUrl: field(body, 'html_url'),
  };
}

function mapRepoRow(raw: unknown): unknown {
  return {
    name: field(raw, 'name'),
    owner: field(field(raw, 'owner'), 'login'),
    htmlUrl: field(raw, 'html_url'),
    description: field(raw, 'description') ?? null,
    stars: field(raw, 'stargazers_count'),
    primaryLanguage: field(raw, 'language') ?? null,
    languages: [],
    isFork: field(raw, 'fork'),
    isArchived: field(raw, 'archived'),
    pushedAt: field(raw, 'pushed_at') ?? null,
    lastCommit: null,
    commitCount: null,
    hasReadme: null,
  };
}

/**
 * A languages response is a flat map { language: bytes }. Top 5 by
 * bytes; share = bytes / total bytes, clamped to ≤ 1; empty map → [].
 */
function mapLanguages(body: unknown): GithubRepoData['languages'] {
  if (typeof body !== 'object' || body === null) return [];
  const entries = Object.entries(body).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isFinite(entry[1]),
  );
  const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
  if (totalBytes <= 0) return [];
  return entries
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([name, bytes]) => ({ name, share: Math.min(bytes / totalBytes, 1) }));
}

/** One row of a commits listing — sha at top level, rest under .commit. */
function mapLastCommit(
  raw: unknown,
): NonNullable<GithubRepoData['lastCommit']> {
  const commit = field(raw, 'commit');
  return {
    date: asText(field(field(commit, 'author'), 'date')),
    sha: asText(field(raw, 'sha')),
    message: asText(field(commit, 'message')),
  };
}
