import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  matchLinkText,
  ParseUploadError,
  parseResumePdf,
} from './parse-resume';
import { normalizeUrl } from './pdf';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'fixtures',
);

function fixture(name: string): Buffer {
  return readFileSync(join(FIXTURES, name));
}

describe('parseResumePdf on the sample resume fixture', () => {
  // The fixture's content stream emits PROJECTS first, EDUCATION second,
  // the name nearly last — the parse must return visual order.
  it('returns lines in visual reading order despite the scrambled stream', async () => {
    const parsed = await parseResumePdf(fixture('sample-resume.pdf'));

    expect(parsed.pages).toHaveLength(1);
    expect(parsed.pages[0].lines[0]).toBe('Sample Student');
    expect(parsed.pages[0].lines[1]).toContain('github.com/sample-student');
    // Section headers come out in page order, not stream order.
    const headerPositions = [
      'EDUCATION',
      'SKILLS',
      'PROJECTS',
      'EXPERIENCE',
      'CERTIFICATIONS',
      'AWARDS',
    ].map((h) => parsed.pages[0].lines.indexOf(h));
    expect(headerPositions.every((p) => p >= 0)).toBe(true);
    expect([...headerPositions].sort((a, b) => a - b)).toEqual(headerPositions);
  });

  it('extracts link annotations with their visible line, including a scheme-less URI', async () => {
    const parsed = await parseResumePdf(fixture('sample-resume.pdf'));

    const urls = parsed.links.map((l) => l.url);
    expect(urls).toContain('https://github.com/sample-student');
    expect(urls).toContain('https://linkedin.com/in/sample-student');
    // pdfjs only fills unsafeUrl for scheme-less /URI values — the
    // normalizer must still produce an absolute URL.
    expect(urls).toContain('https://leetcode.com/sample-student');

    const github = parsed.links.find((l) =>
      l.url.includes('github.com/sample-student'),
    );
    expect(github?.text).toContain('github.com/sample-student');
    expect(github?.text).toContain('sample@example.com');
    expect(github?.page).toBe(1);
  });

  it('reports the honest warnings and only those', async () => {
    const parsed = await parseResumePdf(fixture('sample-resume.pdf'));

    const kinds = parsed.warnings.map((w) => w.kind);
    // The stream order genuinely disagrees with reading order.
    expect(kinds).toContain('scrambled_order');
    // All four core sections exist; no odd characters; no false positives.
    expect(kinds).not.toContain('missing_sections');
    expect(kinds).not.toContain('odd_characters');
    for (const warning of parsed.warnings) {
      expect(warning.message.length).toBeGreaterThan(20);
    }
  });

  it('keeps the full text in sync with the joined lines', async () => {
    const parsed = await parseResumePdf(fixture('sample-resume.pdf'));
    expect(parsed.text).toBe(parsed.pages[0].lines.join('\n'));
  });
});

describe('parseResumePdf rejections', () => {
  it('rejects an image-only PDF as scanned, with tips', async () => {
    await expect(parseResumePdf(fixture('scanned.pdf'))).rejects.toMatchObject({
      code: 'scanned_pdf',
      httpStatus: 422,
    });
  });

  // P1.8 review: a scan with a small REAL text layer (30–99 chars) is
  // still a scan — it must get the tips, not the generic invalid_pdf.
  it('rejects a scanned PDF with a small real text layer as scanned, with tips', async () => {
    await expect(
      parseResumePdf(fixture('scanned-footer.pdf')),
    ).rejects.toMatchObject({
      code: 'scanned_pdf',
      httpStatus: 422,
    });
  });

  it('rejects a long non-resume document', async () => {
    await expect(parseResumePdf(fixture('essay.pdf'))).rejects.toMatchObject({
      code: 'not_a_resume',
      httpStatus: 422,
    });
  });

  it('rejects a corrupt PDF structure', async () => {
    const junk = Buffer.concat([
      Buffer.from('%PDF-1.7\n', 'latin1'),
      Buffer.alloc(200, 0x61),
    ]);
    await expect(parseResumePdf(junk)).rejects.toMatchObject({
      code: 'invalid_pdf',
      httpStatus: 422,
    });
  });
});

describe('matchLinkText', () => {
  const lines = [
    {
      y: 700,
      left: 72,
      right: 400,
      text: 'sample@example.com | github.com/sample-student',
      items: [
        { x: 72, y: 700, width: 150, fontSize: 11, streamIdx: 0 },
        { x: 230, y: 700, width: 170, fontSize: 11, streamIdx: 1 },
      ],
    },
    {
      y: 600,
      left: 72,
      right: 300,
      text: 'SKILLS',
      items: [{ x: 72, y: 600, width: 40, fontSize: 12, streamIdx: 2 }],
    },
  ];

  it('finds the line under a link rect (baseline inside, x overlapping)', () => {
    expect(matchLinkText([190, 690, 330, 710], lines)).toBe(
      'sample@example.com | github.com/sample-student',
    );
  });

  it('returns null when no line matches the rect', () => {
    expect(matchLinkText([100, 100, 200, 120], lines)).toBeNull();
  });
});

describe('error shape', () => {
  it('carries a machine code, a human message and a status', async () => {
    try {
      await parseResumePdf(fixture('essay.pdf'));
      expect.unreachable('essay must be rejected');
    } catch (err) {
      expect(err).toBeInstanceOf(ParseUploadError);
      const e = err as ParseUploadError;
      expect(e.code).toBe('not_a_resume');
      expect(e.message).toMatch(/resume/i);
      expect(e.httpStatus).toBe(422);
    }
  });
});

describe('normalizeUrl', () => {
  // P1.8 review: the scheme allowlist is OUR validation — a crafted PDF
  // annotation carrying javascript: or data: must never reach a stored
  // link, whatever the browser framework would do with it later.
  it('keeps the schemes this product uses, verbatim', () => {
    expect(normalizeUrl('https://github.com/user')).toBe(
      'https://github.com/user',
    );
    expect(normalizeUrl('http://example.com')).toBe('http://example.com');
    expect(normalizeUrl('mailto:dev@example.com')).toBe(
      'mailto:dev@example.com',
    );
    expect(normalizeUrl('tel:+919876543210')).toBe('tel:+919876543210');
  });

  it('prepends https:// to scheme-less values', () => {
    expect(normalizeUrl('github.com/user')).toBe('https://github.com/user');
  });

  it('drops executable and exotic schemes', () => {
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('data:text/html,hi')).toBeNull();
    expect(normalizeUrl('ftp://files.example.com')).toBeNull();
    expect(normalizeUrl('vbscript:msgbox')).toBeNull();
  });

  it('drops values that are not parseable URLs at all', () => {
    expect(normalizeUrl('https://')).toBeNull();
    expect(normalizeUrl('mailto:')).toBeNull();
  });
});
