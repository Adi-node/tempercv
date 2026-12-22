import { describe, expect, it } from 'vitest';
import {
  CodeforcesProfileDataSchema,
  EVIDENCE_KINDS,
  EvidenceItemSchema,
  EvidenceResponseSchema,
  EvidenceSourceSchema,
  EvidenceStatusResponseSchema,
  EvidenceStatusSchema,
  evidenceDataSchemaFor,
  FetchErrorDataSchema,
  GithubRepoDataSchema,
  GithubUserDataSchema,
  LeetcodeProfileDataSchema,
} from './evidence';

const githubUser = {
  type: 'User',
  login: 'sample-student',
  name: 'Sample Student',
  bio: 'Learning in public.',
  publicRepos: 4,
  followers: 12,
  createdAt: '2026-01-02T03:04:05Z',
  htmlUrl: 'https://github.com/sample-student',
};

const githubRepo = {
  name: 'resume-roaster',
  owner: 'sample-student',
  htmlUrl: 'https://github.com/sample-student/resume-roaster',
  description: 'Parses resumes.',
  stars: 3,
  primaryLanguage: 'TypeScript',
  languages: [
    { name: 'TypeScript', share: 0.9 },
    { name: 'Python', share: 0.1 },
  ],
  isFork: false,
  isArchived: false,
  pushedAt: '2026-12-01T10:00:00Z',
  lastCommit: {
    date: '2026-12-01T10:00:00Z',
    sha: 'abc123',
    message: 'Fix reading order',
  },
  commitCount: 42,
  hasReadme: true,
};

const codeforcesProfile = {
  handle: 'sample-student',
  rating: 1450,
  maxRating: 1500,
  rank: 'specialist',
  maxRank: 'specialist',
  solved: 120,
  solvedCapped: false,
  lastOnline: '2026-12-20T10:00:00Z',
  registered: '2024-05-01T00:00:00Z',
};

const leetcodeProfile = {
  username: 'sample-student',
  ranking: 250000,
  reputation: 5,
  solvedTotal: 150,
  solvedEasy: 80,
  solvedMedium: 60,
  solvedHard: 10,
};

const fetchError = {
  source: 'github' as const,
  target: 'sample-student',
  message: 'The GitHub profile could not be checked (not found).',
};

describe('EvidenceSourceSchema', () => {
  it('matches the evidence_items CHECK constraint', () => {
    expect(EvidenceSourceSchema.options).toEqual([
      'github',
      'leetcode',
      'codeforces',
    ]);
  });
});

describe('per-source data schemas', () => {
  it('accepts a full GitHub user row', () => {
    expect(GithubUserDataSchema.parse(githubUser)).toEqual(githubUser);
  });

  it('accepts a full GitHub repo row', () => {
    expect(GithubRepoDataSchema.parse(githubRepo)).toEqual(githubRepo);
  });

  it('keeps a GitHub repo honest when detail calls failed', () => {
    const parsed = GithubRepoDataSchema.parse({
      ...githubRepo,
      description: null,
      primaryLanguage: null,
      languages: [],
      pushedAt: null,
      lastCommit: null,
      commitCount: null,
      hasReadme: null,
    });
    expect(parsed.commitCount).toBeNull();
    expect(parsed.hasReadme).toBeNull();
    expect(parsed.languages).toEqual([]);
  });

  it('accepts an unrated Codeforces handle with a capped scan', () => {
    const parsed = CodeforcesProfileDataSchema.parse({
      ...codeforcesProfile,
      rating: null,
      maxRating: null,
      rank: null,
      maxRank: null,
      solved: 5000,
      solvedCapped: true,
    });
    expect(parsed.rating).toBeNull();
    expect(parsed.solvedCapped).toBe(true);
  });

  it('accepts a best-effort LeetCode row with nulls', () => {
    const parsed = LeetcodeProfileDataSchema.parse({
      ...leetcodeProfile,
      ranking: null,
      reputation: null,
      solvedMedium: null,
      solvedHard: null,
    });
    expect(parsed.ranking).toBeNull();
    expect(parsed.solvedEasy).toBe(80);
  });

  it('accepts the could-not-be-checked row', () => {
    expect(FetchErrorDataSchema.parse(fetchError)).toEqual(fetchError);
  });
});

describe('evidenceDataSchemaFor', () => {
  it('dispatches every declared kind to its schema', () => {
    expect(evidenceDataSchemaFor('github', 'user')).toBe(GithubUserDataSchema);
    expect(evidenceDataSchemaFor('github', 'repo')).toBe(GithubRepoDataSchema);
    expect(evidenceDataSchemaFor('codeforces', 'profile')).toBe(
      CodeforcesProfileDataSchema,
    );
    expect(evidenceDataSchemaFor('leetcode', 'profile')).toBe(
      LeetcodeProfileDataSchema,
    );
    for (const source of EvidenceSourceSchema.options) {
      expect(evidenceDataSchemaFor(source, 'fetch_error')).toBe(
        FetchErrorDataSchema,
      );
    }
  });

  it('refuses kinds the source does not declare', () => {
    expect(evidenceDataSchemaFor('github', 'profile')).toBeNull();
    expect(evidenceDataSchemaFor('leetcode', 'repo')).toBeNull();
    expect(evidenceDataSchemaFor('codeforces', 'user')).toBeNull();
    expect(evidenceDataSchemaFor('github', 'made-up')).toBeNull();
  });

  it('agrees with the declared EVIDENCE_KINDS per source', () => {
    for (const source of EvidenceSourceSchema.options) {
      for (const kind of EVIDENCE_KINDS[source]) {
        expect(evidenceDataSchemaFor(source, kind)).not.toBeNull();
      }
    }
  });

  it('actually validates the data it dispatches to', () => {
    const schema = evidenceDataSchemaFor('github', 'user');
    expect(schema?.safeParse(githubUser).success).toBe(true);
    expect(schema?.safeParse({ login: 1 }).success).toBe(false);
  });
});

describe('EvidenceStatusSchema', () => {
  it('requires all three sources, message nullable per source', () => {
    const status = EvidenceStatusSchema.parse({
      github: { state: 'done', message: null },
      leetcode: {
        state: 'failed',
        message: 'The profile could not be checked.',
      },
      codeforces: { state: 'skipped', message: null },
    });
    expect(status.leetcode.state).toBe('failed');
    expect(() =>
      EvidenceStatusSchema.parse({ github: status.github }),
    ).toThrow();
  });
});

describe('evidence read-path schemas', () => {
  it('accepts the full evidence response with items', () => {
    const parsed = EvidenceResponseSchema.parse({
      resume: { id: '123e4567-e89b-12d3-a456-426614174000' },
      evidenceStatus: {
        github: { state: 'done', message: null },
        leetcode: { state: 'done', message: null },
        codeforces: { state: 'done', message: null },
      },
      items: [
        {
          id: '123e4567-e89b-12d3-a456-426614174000',
          source: 'github',
          kind: 'user',
          data: githubUser,
          fetchedAt: '2026-12-22T10:00:00Z',
        },
        {
          id: '123e4567-e89b-12d3-a456-426614174001',
          source: 'github',
          kind: 'fetch_error',
          data: fetchError,
          fetchedAt: '2026-12-22T10:00:00Z',
        },
      ],
    });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].data).toEqual(githubUser);
  });

  it('allows a null status for resumes that predate the pipeline', () => {
    const parsed = EvidenceResponseSchema.parse({
      resume: { id: '123e4567-e89b-12d3-a456-426614174000' },
      evidenceStatus: null,
      items: [],
    });
    expect(parsed.evidenceStatus).toBeNull();
  });

  it('shapes the refresh response', () => {
    const parsed = EvidenceStatusResponseSchema.parse({
      resume: { id: '123e4567-e89b-12d3-a456-426614174000' },
      evidenceStatus: {
        github: { state: 'pending', message: null },
        leetcode: { state: 'skipped', message: null },
        codeforces: { state: 'pending', message: null },
      },
    });
    expect(parsed.evidenceStatus?.github.state).toBe('pending');
  });

  it('shapes one evidence item row', () => {
    const parsed = EvidenceItemSchema.parse({
      id: '123e4567-e89b-12d3-a456-426614174000',
      source: 'codeforces',
      kind: 'profile',
      data: codeforcesProfile,
      fetchedAt: '2026-12-22T10:00:00Z',
    });
    expect(parsed.kind).toBe('profile');
  });
});
