import type { BulletSuggestionOutput, ProfileSection } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest } from '../llm/client';
import { acceptRevision } from './consistency';
import { suggestBullet, UnverifiedSuggestionError } from './engine';
import { writeHeadline } from './headline';

const SECTION: ProfileSection = {
  kind: 'projects',
  title: 'Projects',
  items: [
    {
      id: 'projects:1',
      heading: 'Notes App',
      subheading: null,
      dates: null,
      bullets: ['Worked on the login page', 'Built the dashboard'],
    },
  ],
};

/** An LLM that answers with these texts in turn, repeating the last. */
function fakeLlm(...texts: string[]) {
  const users: string[] = [];
  return {
    users,
    llm: {
      async generate<T>(req: LlmCallRequest<T>): Promise<T> {
        users.push(req.user);
        const text = texts[Math.min(users.length, texts.length) - 1];
        return req.schema.parse({
          text,
          suggestedText: text,
          reason: 'Clearer.',
          factsUsed: [],
          questions: [],
        });
      },
    },
  };
}

function rewrite(
  bullet: string,
  llm: ReturnType<typeof fakeLlm>['llm'],
): Promise<BulletSuggestionOutput> {
  const item = {
    ...SECTION.items[0],
    bullets: [bullet, 'Built the dashboard'],
  };
  return suggestBullet(
    { llm },
    {
      section: { ...SECTION, items: [item] },
      item,
      bullet,
      name: null,
      evidence: [],
      parse: null,
      previous: [],
    },
  );
}

describe('style guard on a bullet rewrite (P3.6)', () => {
  it('regenerates a banned word the rewrite brings in, then refuses', async () => {
    const fake = fakeLlm('Spearheaded the login page');
    await expect(
      rewrite('Worked on the login page', fake.llm),
    ).rejects.toBeInstanceOf(UnverifiedSuggestionError);
    expect(fake.users).toHaveLength(3);
    expect(fake.users[1]).toContain('NOT ALLOWED:\nspearhead');
  });

  it('asks for a new opening verb, and shows the rewrite if none comes', async () => {
    const fake = fakeLlm('Built the login page');
    const out = await rewrite('Worked on the login page', fake.llm);
    expect(out.suggestedText).toBe('Built the login page');
    expect(fake.users).toHaveLength(3);
    expect(fake.users[1]).toContain('VARY THE START:\nBuilt');
  });

  it("does not refuse over the student's own buzzword", async () => {
    const fake = fakeLlm('Wrote a robust login page');
    const out = await rewrite('Made a robust login page', fake.llm);
    expect(out.suggestedText).toBe('Wrote a robust login page');
    expect(fake.users).toHaveLength(3);
  });

  it('keeps the student wording when only an article moved', async () => {
    const fake = fakeLlm('Worked on a login page.');
    const out = await rewrite('Worked on the login page', fake.llm);
    expect(out.suggestedText).toBe('Worked on the login page');
    expect(out.reason).toBe('Your wording already works.');
    expect(fake.users).toHaveLength(1);
  });
});

describe('style guard elsewhere (P3.6)', () => {
  it('refuses a consistency change that adds a banned word', () => {
    const candidate = {
      original: 'Made the login page',
      suggestedText: 'Built the login page',
      facts: ['Made the login page'],
      questions: [],
    };
    expect(acceptRevision(candidate, 'Spearheaded the login page')).toBe(false);
  });

  it('regenerates a headline that grades the student', async () => {
    const fake = fakeLlm('Skilled student', 'Projects: Notes App');
    const out = await writeHeadline(
      { llm: fake.llm },
      { kind: 'headline', sections: [SECTION], name: null, previous: [] },
    );
    expect(out.text).toBe('Projects: Notes App');
    expect(fake.users[1]).toContain('Skilled');
  });
});
