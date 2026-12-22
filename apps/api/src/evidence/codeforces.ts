import {
  CodeforcesProfileDataSchema,
  FetchErrorDataSchema,
} from '@tempercv/shared';
import type { EvidenceItemInput, FetchEvidence, FetcherDeps } from './types';

/**
 * P1.6 — the Codeforces evidence fetcher (blueprint: "Codeforces | Rating,
 * solved problems | Official public API").
 *
 * Blueprint rules this module obeys:
 * - "A failed evidence fetch never blocks a feature. The result says what
 *   could not be checked." A per-handle failure (not found, unreachable,
 *   unusable payload) becomes ONE fetch_error item for THAT handle; the
 *   other handles still fetch. Nothing here throws for a platform saying
 *   no — genuine programming errors still propagate.
 * - The AI never invents facts: a field the API did not give is null in
 *   the shared schema — never zero, never a guess. Every data blob is
 *   parsed against its shared schema BEFORE it leaves this module.
 *
 * Every API shape below was verified live against
 * https://codeforces.com/api on 2026-12-22 (notes:
 * docs/notes/evidence/codeforces.md); field names are copied from real
 * responses, not from memory. Log lines carry counts only — never
 * handles (house privacy convention).
 */

/** One user.info entry — the fields we read; the rest (avatar, city…) is ignored. */
interface CfUserInfo {
  handle: string;
  rating?: number;
  maxRating?: number;
  rank?: string;
  maxRank?: string;
  lastOnlineTimeSeconds?: number;
  registrationTimeSeconds?: number;
}

/** One user.status entry — only the fields the solved count needs. */
interface CfSubmission {
  verdict?: string;
  problem?: { contestId?: number; index?: string; name?: string };
}

/**
 * The submission scan cap, documented for the whole pipeline: at most this
 * many submissions are read per handle (user.status pages, newest first).
 * If the cap is reached and the history continues past it, `solvedCapped`
 * is true and `solved` is an honest "at least", never presented as the
 * total. Live scale for calibration: tourist has 5,529 submissions (would
 * cap), Otomachi_Una 2,955 (would not).
 */
export const MAX_SUBMISSIONS_SCANNED = 5000;

/** Per-request timeout; composed with deps.signal via AbortSignal.any. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * user.status page size. Verified live: `count=500` returns exactly 500
 * entries (~300 KB); a page crossing the end returns only the remainder;
 * `from` past the end returns `[]` with status "OK".
 */
const STATUS_PAGE_SIZE = 500;

const USER_INFO_URL = 'https://codeforces.com/api/user.info';
const USER_STATUS_URL = 'https://codeforces.com/api/user.status';

/**
 * Official docs: "API may be requested at most 1 time per two seconds.
 * If you send more requests, you will receive a response with 'FAILED'
 * status and 'Call limit exceeded' comment." The handler injects a real
 * `wait`; unit tests omit it (no pacing, fast tests). A rate-limit
 * FAILED still lands honestly as a fetch_error row — this pacing just
 * keeps us from tripping a limit we can read.
 */
const REQUEST_GAP_MS = 2000;

/** Why one handle could not be checked; maps to one human sentence. */
type PlatformFailure =
  | { kind: 'not-found' }
  | { kind: 'rate-limited' }
  | { kind: 'unreachable' }
  | { kind: 'unexpected' };

type ApiOutcome<T> =
  | { type: 'ok'; result: T[] }
  | { type: 'failure'; failure: PlatformFailure }
  | { type: 'aborted' };

type SolvedScanOutcome =
  | { type: 'scan'; solved: number; solvedCapped: boolean }
  | { type: 'failure'; failure: PlatformFailure }
  | { type: 'aborted' };

/** Marker for "the payload was not the shape verified live". */
class UnexpectedShapeError extends Error {}

function failureMessage(failure: PlatformFailure): string {
  switch (failure.kind) {
    case 'not-found':
      return 'The Codeforces profile could not be checked (not found).';
    case 'rate-limited':
      return 'The Codeforces profile could not be checked (rate limited).';
    case 'unreachable':
      return 'The Codeforces profile could not be reached.';
    case 'unexpected':
      return 'The Codeforces profile could not be checked (unexpected response).';
  }
}

/** The "could not be checked" row, schema-validated before it leaves. */
function errorItem(
  target: string,
  failure: PlatformFailure,
): EvidenceItemInput {
  return {
    kind: 'fetch_error',
    data: FetchErrorDataSchema.parse({
      source: 'codeforces',
      target,
      message: failureMessage(failure),
    }),
  };
}

/** 15 s per request, cut short when the job's own signal aborts. */
function composeRequestSignal(deps: FetcherDeps): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
}

/**
 * The envelope every Codeforces API call uses (verified live):
 * `{ "status": "OK", "result": [...] }` / `{ "status": "FAILED",
 * "comment": "..." }`. null when the body is not that envelope at all
 * (an HTML error page, a bare 404, …).
 */
function asEnvelope(
  body: unknown,
): { status: 'OK' | 'FAILED'; result: unknown; comment: unknown } | null {
  if (typeof body !== 'object' || body === null) return null;
  const raw = body as { status?: unknown; result?: unknown; comment?: unknown };
  if (raw.status !== 'OK' && raw.status !== 'FAILED') return null;
  return { status: raw.status, result: raw.result, comment: raw.comment };
}

function isUserInfo(entry: unknown): entry is CfUserInfo {
  if (typeof entry !== 'object' || entry === null) return false;
  const { handle } = entry as { handle?: unknown };
  return typeof handle === 'string' && handle.length > 0;
}

function isSubmission(entry: unknown): entry is CfSubmission {
  return typeof entry === 'object' && entry !== null;
}

/**
 * One GET against the Codeforces API, mapped to the failure taxonomy:
 * FAILED "… not found" (live comments: "handles: User with handle X not
 * found" for user.info, "handle: User with handle X not found" for
 * user.status) and a bare 404 → not-found; FAILED "Call limit exceeded"
 * → rate-limited; a thrown fetch (network or our own timeout) →
 * unreachable; anything else unusable → unexpected. The job's own abort
 * is reported as 'aborted' so the caller stops early instead of
 * recording an error.
 */
async function callApi<T>(
  url: string,
  deps: FetcherDeps,
  isEntry: (entry: unknown) => entry is T,
): Promise<ApiOutcome<T>> {
  let response: Response;
  try {
    response = await deps.fetch(url, { signal: composeRequestSignal(deps) });
  } catch {
    if (deps.signal?.aborted) return { type: 'aborted' };
    return { type: 'failure', failure: { kind: 'unreachable' } };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { type: 'failure', failure: { kind: 'unexpected' } };
  }
  const envelope = asEnvelope(body);
  if (envelope === null) {
    return {
      type: 'failure',
      failure: { kind: response.status === 404 ? 'not-found' : 'unexpected' },
    };
  }
  if (envelope.status === 'FAILED') {
    if (typeof envelope.comment === 'string') {
      // Live comments: "handles: User with handle X not found" for
      // user.info, "handle: User with handle X not found" for user.status.
      if (/not found/iu.test(envelope.comment)) {
        return { type: 'failure', failure: { kind: 'not-found' } };
      }
      // Official docs: "API may be requested at most 1 time per two
      // seconds. If you send more requests, you will receive a response
      // with 'FAILED' status and 'Call limit exceeded' comment."
      if (/call limit exceeded/iu.test(envelope.comment)) {
        return { type: 'failure', failure: { kind: 'rate-limited' } };
      }
    }
    return { type: 'failure', failure: { kind: 'unexpected' } };
  }
  if (!Array.isArray(envelope.result)) {
    return { type: 'failure', failure: { kind: 'unexpected' } };
  }
  if (!envelope.result.every(isEntry)) {
    return { type: 'failure', failure: { kind: 'unexpected' } };
  }
  return { type: 'ok', result: envelope.result };
}

/**
 * A problem's identity: contestId + index ("106884/J"), falling back to the
 * problem name when the API gives no contestId (live example: acmsguru
 * problem "a^b - b^a" carries problemsetName/index/name but no contestId).
 */
function problemKey(submission: CfSubmission): string {
  const problem = submission.problem;
  if (problem === undefined) {
    throw new UnexpectedShapeError('submission without a problem');
  }
  const { contestId, index, name } = problem;
  if (typeof contestId === 'number' && typeof index === 'string') {
    return `${contestId}/${index}`;
  }
  if (typeof name === 'string' && name.length > 0) {
    return `name:${name}`;
  }
  throw new UnexpectedShapeError('OK submission without a problem identity');
}

/** Epoch seconds → ISO string; null when the API omitted the field. */
function epochSecondsToIso(seconds: unknown): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null;
  try {
    return new Date(seconds * 1000).toISOString();
  } catch {
    return null; // out-of-range epoch: could not be converted, never a guess
  }
}

/**
 * Walks user.status newest-first in pages, counting UNIQUE problems with
 * verdict "OK" until the history ends or the scan cap is reached. A short
 * page is the end (live-verified truncation); a full page at exactly the
 * cap gets one tiny probe — solvedCapped=true only when more submissions
 * really exist, so a 5,000-submission history is still reported whole. A
 * failed probe falls back to capped=true: understating certainty ("at
 * least") is safe, overstating is not.
 */
async function scanSolved(
  handle: string,
  deps: FetcherDeps,
  pace: () => Promise<void>,
): Promise<SolvedScanOutcome> {
  const solvedKeys = new Set<string>();
  let scanned = 0;
  while (scanned < MAX_SUBMISSIONS_SCANNED) {
    if (deps.signal?.aborted) return { type: 'aborted' };
    await pace();
    const count = Math.min(STATUS_PAGE_SIZE, MAX_SUBMISSIONS_SCANNED - scanned);
    const outcome = await callApi<CfSubmission>(
      `${USER_STATUS_URL}?handle=${encodeURIComponent(handle)}&from=${scanned + 1}&count=${count}`,
      deps,
      isSubmission,
    );
    if (outcome.type !== 'ok') return outcome;
    const page = outcome.result;
    if (page.length > count) {
      return { type: 'failure', failure: { kind: 'unexpected' } };
    }
    if (page.length === 0) {
      return { type: 'scan', solved: solvedKeys.size, solvedCapped: false };
    }
    try {
      for (const submission of page) {
        if (submission.verdict === 'OK') {
          solvedKeys.add(problemKey(submission));
        }
      }
    } catch (error) {
      if (error instanceof UnexpectedShapeError) {
        return { type: 'failure', failure: { kind: 'unexpected' } };
      }
      throw error; // a genuine programming error propagates
    }
    scanned += page.length;
    if (page.length < count) {
      return { type: 'scan', solved: solvedKeys.size, solvedCapped: false };
    }
  }
  if (deps.signal?.aborted) return { type: 'aborted' };
  await pace();
  const probe = await callApi<CfSubmission>(
    `${USER_STATUS_URL}?handle=${encodeURIComponent(handle)}&from=${MAX_SUBMISSIONS_SCANNED + 1}&count=1`,
    deps,
    isSubmission,
  );
  if (probe.type === 'aborted') return { type: 'aborted' };
  const historyContinues = probe.type === 'ok' ? probe.result.length > 0 : true;
  return {
    type: 'scan',
    solved: solvedKeys.size,
    solvedCapped: historyContinues,
  };
}

interface HandleResult {
  item: EvidenceItemInput;
  /** The row's solved numbers, for the counts-only log line. */
  solved: number | null;
  solvedCapped: boolean;
}

/**
 * One handle → one row: the profile when user.info answers, else a
 * fetch_error. null means the job's signal aborted mid-handle — the
 * caller stops early and returns only what already landed (a partially
 * scanned history is dropped, never stored as an undercount).
 */
async function fetchHandle(
  handle: string,
  deps: FetcherDeps,
  pace: () => Promise<void>,
): Promise<HandleResult | null> {
  await pace();
  const info = await callApi<CfUserInfo>(
    `${USER_INFO_URL}?handles=${encodeURIComponent(handle)}`,
    deps,
    isUserInfo,
  );
  if (info.type !== 'ok') {
    if (info.type === 'aborted') return null;
    return {
      item: errorItem(handle, info.failure),
      solved: null,
      solvedCapped: false,
    };
  }
  if (deps.signal?.aborted) return null;
  if (info.result.length !== 1) {
    // One handle must yield exactly one profile entry.
    return {
      item: errorItem(handle, { kind: 'unexpected' }),
      solved: null,
      solvedCapped: false,
    };
  }
  const user = info.result[0];

  const scan = await scanSolved(handle, deps, pace);
  if (scan.type === 'aborted') return null;
  // A failed status scan never blocks the row (blueprint rule 7): the
  // profile still lands with solved null — solved is what could not be
  // checked.
  const solved = scan.type === 'scan' ? scan.solved : null;
  const solvedCapped = scan.type === 'scan' ? scan.solvedCapped : false;

  const parsed = CodeforcesProfileDataSchema.safeParse({
    handle: user.handle,
    rating: user.rating ?? null,
    maxRating: user.maxRating ?? null,
    rank: user.rank ?? null,
    maxRank: user.maxRank ?? null,
    solved,
    solvedCapped,
    lastOnline: epochSecondsToIso(user.lastOnlineTimeSeconds),
    registered: epochSecondsToIso(user.registrationTimeSeconds),
  });
  if (!parsed.success) {
    // API data that fails its shared-schema parse never lands as a fact.
    return {
      item: errorItem(handle, { kind: 'unexpected' }),
      solved: null,
      solvedCapped: false,
    };
  }
  return { item: { kind: 'profile', data: parsed.data }, solved, solvedCapped };
}

/**
 * Fetches Codeforces evidence for already-detected, deduped handles,
 * case-sensitive exactly as they appeared on the resume. Empty input →
 * empty output, no calls. Targets are fetched one by one so an abort
 * between them is honored; per-target failures appear as fetch_error
 * items in place, never skipping the targets around them.
 */
export const fetchCodeforcesEvidence: FetchEvidence = async (targets, deps) => {
  if (targets.length === 0) return [];
  const items: EvidenceItemInput[] = [];
  let okCount = 0;
  let solvedSum = 0;
  let cappedAny = false;
  let errorCount = 0;
  // One pacer per run: the FIRST call goes out immediately, every later
  // call waits the documented gap (a no-op in unit tests, where deps.wait
  // is absent).
  let callsMade = 0;
  const pace = async (): Promise<void> => {
    if (callsMade > 0) {
      await deps.wait?.(REQUEST_GAP_MS);
    }
    callsMade += 1;
  };
  for (const handle of targets) {
    // Aborted job (pg-boss expiry): stop early, keep what we have so far.
    if (deps.signal?.aborted) break;
    const result = await fetchHandle(handle, deps, pace);
    if (result === null) break;
    items.push(result.item);
    if (result.item.kind === 'profile') {
      okCount += 1;
      if (result.solved !== null) solvedSum += result.solved;
      cappedAny = cappedAny || result.solvedCapped;
    } else {
      errorCount += 1;
    }
  }
  deps.log?.(
    `codeforces: ${okCount}/${targets.length} handles ok — solved ${solvedSum} (capped=${cappedAny}), errors ${errorCount}`,
  );
  return items;
};
