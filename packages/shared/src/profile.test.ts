import { describe, expect, it } from 'vitest';
import {
  ContactSchema,
  ProfileItemSchema,
  ProfileLlmOutputSchema,
  ProfileStatusSchema,
  ResumeProfileResponseSchema,
  ResumeProfileSchema,
} from './profile';

const VALID_PROFILE = {
  sections: [
    {
      kind: 'education',
      title: 'EDUCATION',
      items: [
        {
          id: 'education:1',
          heading: 'B.Tech, Computer Science',
          subheading: 'Sample Institute of Technology',
          dates: '2024-2028',
          bullets: ['Coursework: data structures, operating systems.'],
        },
      ],
    },
    {
      kind: 'other',
      title: 'OBJECTIVE',
      items: [
        {
          id: 'other:1',
          heading: null,
          subheading: null,
          dates: null,
          bullets: ['Seeking an internship.'],
        },
      ],
    },
  ],
  contact: {
    name: 'Sample Student',
    email: 'sample@example.com',
    phone: null,
    links: [
      {
        label: 'github.com/sample-student',
        url: 'https://github.com/sample-student',
      },
    ],
  },
  warnings: [
    {
      kind: 'scrambled_order' as const,
      message: 'The text order looked scrambled.',
    },
  ],
};

describe('ResumeProfileSchema', () => {
  it('accepts the full shape, including other-kind sections', () => {
    const profile = ResumeProfileSchema.parse(VALID_PROFILE);
    expect(profile.sections).toHaveLength(2);
    expect(profile.sections[1].kind).toBe('other');
    expect(profile.contact.email).toBe('sample@example.com');
    expect(profile.warnings[0].kind).toBe('scrambled_order');
  });

  it('rejects an unknown section kind and an empty item id', () => {
    expect(() =>
      ResumeProfileSchema.parse({
        ...VALID_PROFILE,
        sections: [{ ...VALID_PROFILE.sections[0], kind: 'hobbies' }],
      }),
    ).toThrow();
    expect(() =>
      ProfileItemSchema.parse({
        id: '',
        heading: null,
        subheading: null,
        dates: null,
        bullets: [],
      }),
    ).toThrow();
  });

  it('rejects a contact link without a valid URL', () => {
    expect(() =>
      ContactSchema.parse({
        name: null,
        email: null,
        phone: null,
        links: [{ label: null, url: 'not a url' }],
      }),
    ).toThrow();
  });
});

describe('ProfileLlmOutputSchema', () => {
  it('accepts raw LLM output: no ids yet, empty fields allowed', () => {
    const out = ProfileLlmOutputSchema.parse({
      sections: [
        {
          kind: 'skills',
          title: 'SKILLS',
          items: [
            {
              heading: null,
              subheading: null,
              dates: null,
              bullets: ['Python'],
            },
          ],
        },
        {
          kind: 'projects',
          title: '',
          items: [
            { heading: null, subheading: null, dates: null, bullets: [] },
          ],
        },
      ],
    });
    expect(out.sections[1].title).toBe('');
    expect(out.sections[1].items[0].bullets).toHaveLength(0);
  });

  it('rejects a section with a kind outside the enum', () => {
    expect(() =>
      ProfileLlmOutputSchema.parse({
        sections: [
          {
            kind: 'summary',
            title: 'SUMMARY',
            items: [
              { heading: null, subheading: null, dates: null, bullets: [] },
            ],
          },
        ],
      }),
    ).toThrow();
  });
});

describe('ResumeProfileResponseSchema (the GET /api/resumes/:id payload)', () => {
  it('accepts the ready state with the full profile', () => {
    const body = ResumeProfileResponseSchema.parse({
      resume: {
        id: '0d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d',
        title: 'sample resume',
        profileStatus: 'ready',
        profileError: null,
      },
      versionId: '1d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d',
      profile: VALID_PROFILE,
    });
    expect(body.profile?.sections).toHaveLength(2);
  });

  it('accepts the pending state with a null profile and version', () => {
    const body = ResumeProfileResponseSchema.parse({
      resume: {
        id: '0d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d',
        title: 'sample resume',
        profileStatus: 'pending',
        profileError: null,
      },
      versionId: null,
      profile: null,
    });
    expect(body.profile).toBeNull();
  });

  it('accepts the failed state with the human error message', () => {
    const body = ResumeProfileResponseSchema.parse({
      resume: {
        id: '0d0e5f8e-6c24-4d34-9e5a-3e5e0a1b2c3d',
        title: 'sample resume',
        profileStatus: 'failed',
        profileError: 'AI capacity reached for today — try again tomorrow.',
      },
      versionId: null,
      profile: null,
    });
    expect(ProfileStatusSchema.parse(body.resume.profileStatus)).toBe('failed');
  });
});
