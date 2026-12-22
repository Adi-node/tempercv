import type { ProfileLlmOutput } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { buildProfile, profileContentHash, skeleton } from './build';

const SOURCE = [
  'EDUCATION',
  'B.Tech, Computer Science - Sample Institute, 2024-2028',
  'Coursework: data structures, operating systems.',
  'PROJECTS',
  'Resume Roaster - parses resumes with position data.',
  'De vOps pipeline for the Inventory Tracker.', // pdfjs mid-word space
].join('\n');

const CONTACT = {
  name: 'Sample Student',
  email: null,
  phone: null,
  links: [],
};

describe('skeleton', () => {
  it('ignores whitespace and punctuation, so pdfjs artifacts cannot fake an invention', () => {
    expect(skeleton('De vOps')).toBe('devops');
    expect(skeleton('Resume Roaster — parses!')).toBe('resumeroasterparses');
  });
});

describe('buildProfile', () => {
  it('assigns stable kind-scoped ids and attaches contact + warnings', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'education',
          title: 'EDUCATION',
          items: [
            {
              heading: 'B.Tech, Computer Science',
              subheading: 'Sample Institute',
              dates: '2024-2028',
              bullets: ['Coursework: data structures, operating systems.'],
            },
          ],
        },
        {
          kind: 'projects',
          title: 'PROJECTS',
          items: [
            {
              heading: 'Resume Roaster',
              subheading: null,
              dates: null,
              bullets: ['parses resumes with position data.'],
            },
          ],
        },
      ],
    };

    const { profile, dropped } = buildProfile(
      llm,
      CONTACT,
      [{ kind: 'scrambled_order', message: 'Layout looked scrambled.' }],
      SOURCE,
    );

    expect(dropped).toBe(0);
    expect(profile.sections).toHaveLength(2);
    expect(profile.sections[0].items[0].id).toBe('education:1');
    expect(profile.sections[1].items[0].id).toBe('projects:1');
    expect(profile.contact).toEqual(CONTACT);
    expect(profile.warnings[0].kind).toBe('scrambled_order');
  });

  it('drops invented bullets, headings and subheadings — never stores them', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'projects',
          title: 'PROJECTS',
          items: [
            {
              heading: 'Resume Roaster',
              subheading: 'A magical AI that I invented',
              dates: null,
              bullets: [
                'parses resumes with position data.',
                'Reduced latency by 300% and saved the company $2M.',
              ],
            },
          ],
        },
      ],
    };

    const { profile, dropped } = buildProfile(llm, CONTACT, [], SOURCE);

    expect(dropped).toBe(2); // the invented bullet + the invented subheading
    const item = profile.sections[0].items[0];
    expect(item.subheading).toBeNull();
    expect(item.bullets).toEqual(['parses resumes with position data.']);
  });

  it('keeps whitespace-variant copies faithful (pdfjs mid-word spaces)', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'projects',
          title: 'PROJECTS',
          items: [
            {
              heading: 'DevOps pipeline for the Inventory Tracker.', // "fixed"
              subheading: null,
              dates: null,
              bullets: [],
            },
          ],
        },
      ],
    };

    const { profile, dropped } = buildProfile(llm, CONTACT, [], SOURCE);

    // The model closed pdfjs's mid-word space; the skeleton check sees the
    // same characters — faithful, kept.
    expect(dropped).toBe(0);
    expect(profile.sections[0].items[0].heading).toBe(
      'DevOps pipeline for the Inventory Tracker.',
    );
  });

  it('drops empty items and sections left after cleanup', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'skills',
          title: '   ',
          items: [
            { heading: null, subheading: null, dates: null, bullets: [] },
          ],
        },
        {
          kind: 'education',
          title: 'EDUCATION',
          items: [
            {
              heading: null,
              subheading: null,
              dates: '2024-2028',
              bullets: [],
            },
          ],
        },
      ],
    };

    const { profile } = buildProfile(llm, CONTACT, [], SOURCE);

    expect(profile.sections).toHaveLength(1);
    expect(profile.sections[0].kind).toBe('education');
  });

  it('fills a missing section title with the capitalized kind', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'other',
          title: '',
          items: [
            {
              heading: null,
              subheading: null,
              dates: null,
              bullets: ['Coursework: data structures, operating systems.'],
            },
          ],
        },
      ],
    };

    const { profile } = buildProfile(llm, CONTACT, [], SOURCE);
    expect(profile.sections[0].title).toBe('Other');
  });

  // P1.8 review: the prompt defines the title as "the section's own
  // heading as written in the resume" — an invented one is an invented
  // fact, so it is dropped and the code-drawn kind label is used instead.
  it('replaces an invented section title with the capitalized kind and counts the drop', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'skills',
          title: 'My Arsenal of Technologies', // not in SOURCE
          items: [
            {
              heading: null,
              subheading: null,
              dates: null,
              bullets: ['Coursework: data structures, operating systems.'],
            },
          ],
        },
      ],
    };

    const { profile, dropped } = buildProfile(llm, CONTACT, [], SOURCE);
    expect(profile.sections[0].title).toBe('Skills');
    expect(dropped).toBe(1);
  });

  it('keeps a real section title verbatim', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'education',
          title: 'EDUCATION',
          items: [
            {
              heading: 'B.Tech, Computer Science',
              subheading: null,
              dates: null,
              bullets: [],
            },
          ],
        },
      ],
    };

    const { profile, dropped } = buildProfile(llm, CONTACT, [], SOURCE);
    expect(profile.sections[0].title).toBe('EDUCATION');
    expect(dropped).toBe(0);
  });

  it('gives a stable content hash for identical profiles', () => {
    const llm: ProfileLlmOutput = {
      sections: [
        {
          kind: 'education',
          title: 'EDUCATION',
          items: [
            {
              heading: 'B.Tech, Computer Science',
              subheading: null,
              dates: null,
              bullets: [],
            },
          ],
        },
      ],
    };
    const warnings = [{ kind: 'scrambled_order' as const, message: 'w' }];

    const a = buildProfile(llm, CONTACT, warnings, SOURCE).profile;
    const b = buildProfile(llm, CONTACT, warnings, SOURCE).profile;
    expect(profileContentHash(a)).toBe(profileContentHash(b));
    // Warnings describe the parse, not the content: same hash without them.
    const c = buildProfile(llm, CONTACT, [], SOURCE).profile;
    expect(profileContentHash(c)).toBe(profileContentHash(a));
  });
});
