import { z } from 'zod';

/**
 * P1.6 — the evidence layer: what the three external platforms contribute,
 * fetched once at upload and refreshed only when the user clicks Refresh
 * (blueprint: "Evidence is fetched once at upload. Later refreshes happen
 * only when the user clicks Refresh evidence, never on a schedule").
 *
 * Blueprint (shared foundation, "What the evidence layer reads"):
 * | GitHub     | Repos, languages, README presence, stars, last commit, commit counts |
 * | Codeforces | Rating, solved problems                                              |
 * | LeetCode   | Solved counts, rating — "No official API. Unofficial endpoint, best effort"
 *
 * Every field an API did not or could not provide is NULL — never a guess
 * (golden rule 1), and the null IS the honest "could not be checked"
 * (blueprint: "A failed evidence fetch never blocks a feature. The result
 * says what could not be checked.").
 */

/** The three sources the schema world allows (matches evidence_items CHECK). */
export const EvidenceSourceSchema = z.enum([
  'github',
  'leetcode',
  'codeforces',
]);
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

/**
 * Where one source's fetch stands on a resume (resumes.evidence_status).
 * 'skipped' = no links for that source were detected — nothing to check.
 */
export const EvidenceStateSchema = z.enum([
  'pending',
  'fetching',
  'done',
  'failed',
  'skipped',
]);
export type EvidenceState = z.infer<typeof EvidenceStateSchema>;

export const EvidenceSourceStatusSchema = z.object({
  state: EvidenceStateSchema,
  /** One human sentence when a fetch could not happen; null otherwise. */
  message: z.string().nullable(),
});
export type EvidenceSourceStatus = z.infer<typeof EvidenceSourceStatusSchema>;

/** The per-source status map stored on the resumes row as jsonb. */
export const EvidenceStatusSchema = z.object({
  github: EvidenceSourceStatusSchema,
  leetcode: EvidenceSourceStatusSchema,
  codeforces: EvidenceSourceStatusSchema,
});
export type EvidenceStatus = z.infer<typeof EvidenceStatusSchema>;

/** The item kinds each source writes into evidence_items. */
export const EVIDENCE_KINDS = {
  github: ['user', 'repo', 'fetch_error'],
  codeforces: ['profile', 'fetch_error'],
  leetcode: ['profile', 'fetch_error'],
} as const;

/**
 * GitHub — one 'user' row per detected username. Numbers come straight
 * from the official API; text fields null when the profile omits them.
 */
export const GithubUserDataSchema = z.object({
  /** The API's own account type string. */
  type: z.enum(['User', 'Organization']),
  login: z.string().min(1),
  name: z.string().nullable(),
  bio: z.string().nullable(),
  publicRepos: z.number().int().nonnegative(),
  followers: z.number().int().nonnegative(),
  /** ISO timestamp; null when the API omits it. */
  createdAt: z.iso.datetime().nullable(),
  htmlUrl: z.url(),
});
export type GithubUserData = z.infer<typeof GithubUserDataSchema>;

/**
 * GitHub — one 'repo' row per public repo of the user. Fields that need
 * their own API call (languages, last commit, commit count, README
 * presence) are null when that call failed: the row still lands with what
 * could be checked.
 */
export const GithubRepoDataSchema = z.object({
  name: z.string().min(1),
  owner: z.string().min(1),
  htmlUrl: z.url(),
  description: z.string().nullable(),
  stars: z.number().int().nonnegative(),
  primaryLanguage: z.string().nullable(),
  /** Top languages by share of byte counts, share in [0, 1]. */
  languages: z.array(
    z.object({
      name: z.string().min(1),
      share: z.number().min(0).max(1),
    }),
  ),
  isFork: z.boolean(),
  isArchived: z.boolean(),
  /** Last push to any branch; ISO, null when unknown. */
  pushedAt: z.iso.datetime().nullable(),
  lastCommit: z
    .object({
      date: z.iso.datetime().nullable(),
      sha: z.string().nullable(),
      message: z.string().nullable(),
    })
    .nullable(),
  /** From the commits listing's last Link page; null when not readable. */
  commitCount: z.number().int().nonnegative().nullable(),
  /** README presence only — its text is never fetched. */
  hasReadme: z.boolean().nullable(),
});
export type GithubRepoData = z.infer<typeof GithubRepoDataSchema>;

/**
 * Codeforces — one 'profile' row per detected handle. Rating fields are
 * null for unrated handles. `solved` counts UNIQUE problems with an OK
 * verdict; `solvedCapped` true means the submission scan hit its cap, so
 * `solved` is an honest "at least", not the total.
 */
export const CodeforcesProfileDataSchema = z.object({
  handle: z.string().min(1),
  rating: z.number().int().nullable(),
  maxRating: z.number().int().nullable(),
  rank: z.string().nullable(),
  maxRank: z.string().nullable(),
  solved: z.number().int().nonnegative().nullable(),
  solvedCapped: z.boolean(),
  lastOnline: z.iso.datetime().nullable(),
  registered: z.iso.datetime().nullable(),
});
export type CodeforcesProfileData = z.infer<typeof CodeforcesProfileDataSchema>;

/** LeetCode — one 'profile' row per detected username, best effort. */
export const LeetcodeProfileDataSchema = z.object({
  username: z.string().min(1),
  /** The site ranking; null when unrated or the endpoint omits it. */
  ranking: z.number().int().nullable(),
  reputation: z.number().int().nullable(),
  solvedTotal: z.number().int().nonnegative().nullable(),
  solvedEasy: z.number().int().nonnegative().nullable(),
  solvedMedium: z.number().int().nonnegative().nullable(),
  solvedHard: z.number().int().nonnegative().nullable(),
});
export type LeetcodeProfileData = z.infer<typeof LeetcodeProfileDataSchema>;

/**
 * The "could not be checked" row — a dead link, a 404, a rate-limited or
 * unreachable platform. It is stored evidence, tagged with its source, so
 * the failure is reported and never blocks anything.
 */
export const FetchErrorDataSchema = z.object({
  source: EvidenceSourceSchema,
  /** The username/handle that could not be checked, when known. */
  target: z.string().nullable(),
  /** One human sentence: what could not be checked and why. */
  message: z.string(),
});
export type FetchErrorData = z.infer<typeof FetchErrorDataSchema>;

/**
 * The schema guarding one evidence item's data blob at WRITE time. null
 * for an unknown source/kind pair — the writer must refuse it.
 */
export function evidenceDataSchemaFor(
  source: EvidenceSource,
  kind: string,
): z.ZodType | null {
  if (kind === 'fetch_error') {
    return FetchErrorDataSchema;
  }
  switch (source) {
    case 'github':
      if (kind === 'user') {
        return GithubUserDataSchema;
      }
      if (kind === 'repo') {
        return GithubRepoDataSchema;
      }
      return null;
    case 'codeforces':
      return kind === 'profile' ? CodeforcesProfileDataSchema : null;
    case 'leetcode':
      return kind === 'profile' ? LeetcodeProfileDataSchema : null;
  }
}

/** One evidence_items row as its owner reads it (GET evidence read path). */
export const EvidenceItemSchema = z.object({
  id: z.uuid(),
  source: EvidenceSourceSchema,
  kind: z.string().min(1),
  /**
   * Validated at write time against the matching per-source schema
   * (evidenceDataSchemaFor) — reads trust that and pass the blob along.
   */
  data: z.unknown(),
  fetchedAt: z.iso.datetime(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

/** GET /api/resumes/:id/evidence — the evidence view's one call. */
export const EvidenceResponseSchema = z.object({
  resume: z.object({ id: z.uuid() }),
  /** Null when this resume predates the evidence pipeline. */
  evidenceStatus: EvidenceStatusSchema.nullable(),
  items: z.array(EvidenceItemSchema),
});
export type EvidenceResponse = z.infer<typeof EvidenceResponseSchema>;

/**
 * POST /api/resumes/:id/evidence/refresh — the answer carries the fresh
 * initial status map (the fetch itself streams on the events endpoint).
 */
export const EvidenceStatusResponseSchema = z.object({
  resume: z.object({ id: z.uuid() }),
  evidenceStatus: EvidenceStatusSchema.nullable(),
});
export type EvidenceStatusResponse = z.infer<
  typeof EvidenceStatusResponseSchema
>;
