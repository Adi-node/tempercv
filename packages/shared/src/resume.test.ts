import { describe, expect, it } from 'vitest';
import {
  ParsedResumeSchema,
  ParseWarningSchema,
  ResumeUploadResponseSchema,
  UploadErrorCodeSchema,
  UploadErrorResponseSchema,
} from './resume';

const UUID = '0f0e8d9c-4b1a-4a2b-9c3d-2e4f5a6b7c8d';

const PARSED = {
  pages: [{ number: 1, lines: ['Sample Student', 'EDUCATION'] }],
  text: 'Sample Student\nEDUCATION',
  links: [
    {
      url: 'https://github.com/sample-student',
      text: 'github.com/sample-student',
      page: 1,
    },
  ],
  warnings: [{ kind: 'scrambled_order', message: 'Multi-column layout.' }],
};

describe('ParsedResumeSchema', () => {
  it('accepts a full parse result', () => {
    const parsed = ParsedResumeSchema.parse(PARSED);
    expect(parsed.pages[0].lines).toHaveLength(2);
    expect(parsed.links[0].url).toBe('https://github.com/sample-student');
    expect(parsed.warnings[0].kind).toBe('scrambled_order');
  });

  it('rejects no pages, a bad link URL and unknown warning kinds', () => {
    expect(() => ParsedResumeSchema.parse({ ...PARSED, pages: [] })).toThrow();
    expect(() =>
      ParsedResumeSchema.parse({
        ...PARSED,
        links: [{ url: 'not a url', text: null, page: 1 }],
      }),
    ).toThrow();
    expect(() =>
      ParsedResumeSchema.parse({
        ...PARSED,
        warnings: [{ kind: 'invented_warning', message: 'nope' }],
      }),
    ).toThrow();
  });

  it('rejects a link whose label is not a string or null', () => {
    expect(() =>
      ParsedResumeSchema.parse({
        ...PARSED,
        links: [{ url: 'https://x.example', text: 7, page: 1 }],
      }),
    ).toThrow();
  });
});

describe('ParseWarningSchema', () => {
  it('accepts exactly the three blueprint warning kinds', () => {
    for (const kind of [
      'scrambled_order',
      'missing_sections',
      'odd_characters',
    ] as const) {
      expect(ParseWarningSchema.parse({ kind, message: 'm' }).kind).toBe(kind);
    }
  });
});

describe('ResumeUploadResponseSchema', () => {
  it('accepts the resume row plus the parse and the profile status', () => {
    const parsed = ResumeUploadResponseSchema.parse({
      resume: {
        id: UUID,
        title: 'resume final v3',
        createdAt: new Date().toISOString(),
      },
      parse: PARSED,
      profileStatus: 'pending',
    });
    expect(parsed.resume.id).toBe(UUID);
    expect(parsed.profileStatus).toBe('pending');
  });

  it('rejects a non-uuid resume id and a non-ISO createdAt', () => {
    expect(() =>
      ResumeUploadResponseSchema.parse({
        resume: { id: 'no', title: 't', createdAt: 'yesterday' },
        parse: PARSED,
        profileStatus: 'pending',
      }),
    ).toThrow();
  });

  it('rejects an unknown profile status', () => {
    expect(() =>
      ResumeUploadResponseSchema.parse({
        resume: { id: UUID, title: 't', createdAt: new Date().toISOString() },
        parse: PARSED,
        profileStatus: 'extracting',
      }),
    ).toThrow();
  });
});

describe('UploadErrorCodeSchema / UploadErrorResponseSchema', () => {
  it('accepts the upload failure codes', () => {
    for (const code of [
      'no_file',
      'too_large',
      'not_pdf',
      'invalid_pdf',
      'password_protected',
      'scanned_pdf',
      'not_a_resume',
    ] as const) {
      expect(UploadErrorCodeSchema.parse(code)).toBe(code);
      expect(UploadErrorResponseSchema.parse({ code, message: 'm' }).code).toBe(
        code,
      );
    }
  });

  it('rejects anything else', () => {
    expect(() => UploadErrorCodeSchema.parse('server_on_fire')).toThrow();
    expect(() =>
      UploadErrorResponseSchema.parse({ code: 'ok', message: 'm' }),
    ).toThrow();
  });
});
