/**
 * P1.6 — the evidence fetcher contract. Three pure modules implement this
 * (github.ts, codeforces.ts, leetcode.ts), each fully unit-tested against
 * an injected `fetch` — no network in tests, no new dependencies.
 *
 * Blueprint rules every fetcher obeys:
 * - "Links to GitHub, LeetCode and Codeforces are detected and fetched in
 *   the background" — the fetcher receives already-detected targets
 *   (usernames/handles) from detect.ts; it never re-parses the resume.
 * - "The fetched facts become the evidence layer, each tagged with its
 *   source" — items carry their source via the store, and every `data`
 *   blob is parsed against its shared schema BEFORE it leaves the
 *   fetcher (see evidenceDataSchemaFor in packages/shared).
 * - "A failed evidence fetch never blocks a feature. The result says what
 *   could not be checked." — a per-target failure (404, rate limit, 5xx,
 *   timeout) becomes a fetch_error item for THAT target; the other
 *   targets still fetch. Whole-job throws are reserved for the handler's
 *   own infrastructure (the store), never for a platform saying no.
 * - "Fetched README text is treated as data, never as instructions" —
 *   README PRESENCE is a boolean; the text is never fetched at all.
 * - Numbers are never invented: a field the platform did not give is
 *   null in the schema, not zero, not a guess.
 */

/** Everything a fetcher needs; `fetch` is injected so tests stub it. */
export interface FetcherDeps {
  fetch: typeof fetch;
  log?: (line: string) => void;
  /** Aborted when the pg-boss job expires or the worker stops. */
  signal?: AbortSignal;
  /**
   * Pacing hook, in milliseconds. Absent (unit tests) means "no
   * pacing"; production passes a real setTimeout-backed sleep. A fetcher
   * calls it when its platform documents a request-rate limit — e.g.
   * Codeforces: "API may be requested at most 1 time per two seconds"
   * (official docs, quoted in docs/notes/evidence/codeforces.md).
   */
  wait?: (ms: number) => Promise<void>;
}

/**
 * One evidence row to store: kind ('user' | 'repo' | 'profile' |
 * 'fetch_error') plus its already-schema-validated data blob.
 */
export interface EvidenceItemInput {
  kind: string;
  data: unknown;
}

/**
 * The shared signature all three fetchers implement. `targets` are
 * usernames (GitHub, LeetCode) or handles (Codeforces), deduped by
 * detect.ts. An empty input returns an empty list. Results are ordered
 * target-by-target; per-target failures appear as fetch_error items in
 * place, never skipping the targets around them.
 */
export type FetchEvidence = (
  targets: string[],
  deps: FetcherDeps,
) => Promise<EvidenceItemInput[]>;
