import {
  FetchErrorDataSchema,
  LeetcodeProfileDataSchema,
} from '@tempercv/shared';
import type { EvidenceItemInput, FetchEvidence, FetcherDeps } from './types';

/**
 * P1.6 — the LeetCode evidence fetcher.
 *
 * Blueprint: "LeetCode | Solved counts, rating | No official API.
 * Unofficial endpoint, best effort." And the fragility rule: "LeetCode
 * data is fragile — An unofficial endpoint can break or block — Treat
 * it as best effort and never block a feature on it." So this module
 * talks to the same UNOFFICIAL GraphQL endpoint the site itself uses
 * (live-verified 2026-12-22, exact curl + response shapes in
 * docs/notes/evidence/leetcode.md). It can start blocking us any day:
 * every platform failure below lands as a 'fetch_error' item for THAT
 * username — "A failed evidence fetch never blocks a feature. The
 * result says what could not be checked." — and the other usernames
 * still fetch. Only genuine programming errors propagate as throws.
 *
 * Golden rule 1: "The AI never invents facts." A field the endpoint did
 * not give is null in the shared schema — never zero, never a guess.
 */

const GRAPHQL_URL = 'https://leetcode.com/graphql';
/** Politeness ceiling for one username; composed with the job signal. */
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * A browser-like UA: not strictly required on 2026-12-22 (see notes),
 * but unofficial endpoints start 403ing bare fetchers without notice,
 * so we send one defensively. Same for the Referer header below.
 */
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) TemperCV/0.1';

/**
 * Live-verified 2026-12-22 against leetcode.com/graphql (no login):
 * `submitStatsGlobal` must be aliased to `submitStats` this way, and
 * the solved-count rows come as acSubmissionNum { difficulty count }
 * with difficulties All / Easy / Medium / Hard. A missing user answers
 * HTTP 200 with data.matchedUser === null. If this query ever 400s,
 * re-verify live before touching it — do not edit from memory.
 */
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

/** One human sentence per failure kind, per the blueprint's wording. */
const NOT_FOUND = 'The LeetCode profile could not be checked (not found).';
const UNAVAILABLE =
  'The LeetCode profile could not be checked (unofficial endpoint unavailable).';
const UNREACHABLE =
  'The LeetCode profile could not be checked (LeetCode could not be reached).';
const UNEXPECTED =
  'The LeetCode profile could not be checked (unexpected response).';

export const fetchLeetcodeEvidence: FetchEvidence = async (targets, deps) => {
  const items: EvidenceItemInput[] = [];
  let profiles = 0;
  let errors = 0;

  for (const username of targets) {
    // The pg-boss job expired or the worker stopped: keep what we have.
    if (deps.signal?.aborted) break;

    const item = await fetchProfileItem(username, deps);
    // The signal aborted mid-flight: stop without inventing an error row.
    if (item === null) break;

    items.push(item);
    if (item.kind === 'profile') profiles += 1;
    else errors += 1;
  }

  // House privacy convention: counts only, never usernames.
  deps.log?.(
    `leetcode: ${profiles}/${targets.length} profiles ok — errors ${errors}`,
  );
  return items;
};

/**
 * One username → one evidence item, sequentially (one request at a time
 * — politeness to an unofficial endpoint). null means the job signal
 * aborted while the request was in flight: the run stops and nothing is
 * recorded for this username. Platform errors never throw here.
 */
async function fetchProfileItem(
  username: string,
  deps: FetcherDeps,
): Promise<EvidenceItemInput | null> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = deps.signal
    ? AbortSignal.any([deps.signal, timeout])
    : timeout;

  let response: Response;
  try {
    response = await deps.fetch(GRAPHQL_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        referer: 'https://leetcode.com',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        query: PROFILE_QUERY,
        variables: { username },
      }),
      signal,
    });
  } catch {
    // Network error, or the 15 s timeout fired on this username.
    // A job cancellation is neither — it stops the whole run instead.
    if (deps.signal?.aborted) return null;
    return errorItem(username, UNREACHABLE);
  }

  // A blocked bare fetcher usually gets a 403 HTML page, not JSON.
  if (!response.ok) return errorItem(username, UNAVAILABLE);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return errorItem(username, UNAVAILABLE); // HTML instead of JSON
  }

  const root = asRecord(body);
  if (root === null) return errorItem(username, UNAVAILABLE);
  const data = asRecord(root.data);
  if (data === null) return errorItem(username, UNAVAILABLE);

  // The endpoint's own "not found" answer: HTTP 200, matchedUser null.
  const matchedUser = data.matchedUser;
  if (matchedUser === null || matchedUser === undefined) {
    return errorItem(username, NOT_FOUND);
  }

  const parsed = LeetcodeProfileDataSchema.safeParse(
    toProfileCandidate(matchedUser),
  );
  // The endpoint answered with something the shared schema rejects —
  // report it, never coerce ("never invents facts").
  if (!parsed.success) return errorItem(username, UNEXPECTED);
  return { kind: 'profile', data: parsed.data };
}

/**
 * Maps the endpoint's matchedUser JSON onto the shared schema's shape.
 * Every field the endpoint omitted is null. Zod is the judge: values
 * that are not schema-valid surface as UNEXPECTED, not as guesses.
 */
function toProfileCandidate(matchedUser: unknown): unknown {
  const mu = asRecord(matchedUser) ?? {};
  const profile = asRecord(mu.profile) ?? {};
  const submitStats = asRecord(mu.submitStats) ?? {};
  const rows = submitStats.acSubmissionNum;
  return {
    username: mu.username,
    ranking: profile.ranking ?? null,
    reputation: profile.reputation ?? null,
    solvedTotal: solvedCount(rows, 'All'),
    solvedEasy: solvedCount(rows, 'Easy'),
    solvedMedium: solvedCount(rows, 'Medium'),
    solvedHard: solvedCount(rows, 'Hard'),
  };
}

/** The count of one acSubmissionNum difficulty row; null when absent. */
function solvedCount(rows: unknown, difficulty: string): unknown {
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    const record = asRecord(row);
    if (record !== null && record.difficulty === difficulty) {
      return record.count ?? null;
    }
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The "could not be checked" row, schema-parsed like every other
 * output before it leaves the fetcher (the contract requires it).
 */
function errorItem(username: string, message: string): EvidenceItemInput {
  return {
    kind: 'fetch_error',
    data: FetchErrorDataSchema.parse({
      source: 'leetcode',
      target: username,
      message,
    }),
  };
}
