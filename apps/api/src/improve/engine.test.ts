import type { EvidenceItem, ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest } from '../llm/client';
import { suggestBullet } from './engine';

const BULLET = 'Parses resumes';
const SECTION: ProfileSection = {
  kind: 'projects',
  title: 'Projects',
  items: [
    {
      id: 'projects:1',
      heading: 'Resume Roaster',
      subheading: null,
      dates: '2024',
      bullets: [BULLET],
    },
  ],
};

const repo = (name: string, description: string): EvidenceItem => ({
  id: crypto.randomUUID(),
  source: 'github',
  kind: 'repo',
  fetchedAt: new Date(0).toISOString(),
  data: {
    name,
    owner: 'octo-student',
    htmlUrl: `https://github.com/octo-student/${name}`,
    description,
    stars: 7,
    primaryLanguage: 'Python',
    languages: [{ name: 'Python', share: 1 }],
    isFork: false,
    isArchived: false,
    pushedAt: null,
    lastCommit: null,
    commitCount: 31,
    hasReadme: true,
  },
});

describe('suggestBullet retry feedback', () => {
  it('says why, for a repeated placeholder and a sibling’s number', async () => {
    const users: string[] = [];
    const replies = [
      'Parses resumes [X%] faster and [X%] cheaper',
      'Parses 500 resumes',
      BULLET,
    ];
    const item = {
      ...SECTION.items[0],
      bullets: [BULLET, 'Ranked 500 resumes'],
    };
    const out = await suggestBullet(
      {
        llm: {
          async generate<T>(req: LlmCallRequest<T>): Promise<T> {
            const text = replies[users.push(req.user) - 1];
            return req.schema.parse({
              suggestedText: text,
              reason: 'r',
              factsUsed: [],
              questions: text.includes('[X%]')
                ? [{ placeholder: '[X%]', question: 'How much?' }]
                : [],
            });
          },
        },
      },
      {
        section: { ...SECTION, items: [item] },
        item,
        bullet: BULLET,
        name: null,
        evidence: [],
        parse: null,
        previous: [],
      },
    );
    expect(out.suggestedText).toBe(BULLET);
    expect(users[1]).toContain('[X%] more than once');
    expect(users[2]).toMatch(/NOT ALLOWED:\n500\n/);
  });
});

describe('suggestBullet facts (P3.3)', () => {
  it('sends only the repo the entry names, without the owner or dates', async () => {
    let user = '';
    await suggestBullet(
      {
        llm: {
          async generate<T>(req: LlmCallRequest<T>): Promise<T> {
            user = req.user;
            return req.schema.parse({
              suggestedText: BULLET,
              reason: 'Fine as it is.',
              factsUsed: [],
              questions: [],
            });
          },
        },
      },
      {
        section: SECTION,
        item: SECTION.items[0],
        bullet: BULLET,
        name: null,
        evidence: [
          repo('resume-roaster', 'Resume parser by octo-student'),
          repo('weather-bot', 'Sends the forecast'),
        ],
        parse: null,
        previous: [],
      },
    );
    expect(user).toContain('Repository: resume-roaster');
    expect(user).toContain('31 commits');
    expect(user).not.toContain('weather-bot');
    expect(user).not.toContain('octo-student');
    expect(user).not.toContain('2024');
  });
});
