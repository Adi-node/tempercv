import { existsSync } from 'node:fs';
import {
  ParseBackSchema,
  type ParsedResume,
  type ProfileSection,
  renderResumeHtml,
} from '@tempercv/shared';
import { describe, expect, it, vi } from 'vitest';
import { ParseUploadError, parseResumePdf } from '../parse/parse-resume';
import { checkParseBack } from './parse-back';
import { createPdfRenderer } from './pdf';

const pdf = new Uint8Array([1, 2, 3]);

const html = (...headings: string[]): string =>
  headings.map((h) => `<section><h2>${h}</h2></section>`).join('\n');

/** A parser that "reads" these pages. */
const reads =
  (...pages: string[][]) =>
  async (): Promise<ParsedResume> => ({
    pages: pages.map((lines, i) => ({ number: i + 1, lines })),
    text: pages.flat().join('\n'),
    links: [],
    warnings: [],
  });

async function check(markup: string, lines: string[]) {
  const result = await checkParseBack(pdf, markup, reads(lines));
  return ParseBackSchema.parse(result);
}

describe('checkParseBack', () => {
  it('passes when every heading has its own line', async () => {
    const parse = reads(['Asha', 'EDUCATION', 'B.Tech'], ['SKILLS', 'Go']);
    expect(
      await checkParseBack(pdf, html('Education', 'Skills'), parse),
    ).toEqual({
      status: 'passed',
      total: 2,
      found: 2,
      missing: [],
      message: null,
    });
  });

  it('names the missing headings as printed, without cascading', async () => {
    const result = await check(html('Education', 'Projects', 'Skills'), [
      'EDUCATION',
      'SKILLS',
    ]);
    expect(result).toMatchObject({
      status: 'failed',
      total: 3,
      found: 2,
      missing: ['Projects'],
    });
  });

  it('is not misled by a later line that repeats an earlier heading', async () => {
    const result = await check(html('Projects', 'Skills', 'Awards'), [
      'SKILLS',
      'AWARDS',
      'Projects',
    ]);
    expect(result.missing).toEqual(['Projects']);
  });

  it('does not count a heading inside a longer line', async () => {
    const result = await check(html('Projects'), [
      'Led two projects',
      'Projects portal',
    ]);
    expect(result.missing).toEqual(['Projects']);
  });

  it('strips inline tags and unescapes entities once', async () => {
    const markup = html(
      '<strong>Awards</strong> &amp; &lt;Honours&gt;',
      '&quot;Open&quot; &#39;source&#39; &amp;lt;',
    );
    expect((await check(markup, [])).missing).toEqual([
      'Awards & <Honours>',
      '"Open" \'source\' &lt;',
    ]);
  });

  it('tolerates ligatures, letter spacing, case and soft hyphens', async () => {
    const markup = html('Certificates & Offices', 'Work Experience', 'Straße');
    const result = await check(markup, [
      'CERTI\uFB01CATES&O\uFB00ICES',
      'W O R K   E X P E R\u00ADI E N C E',
      'STRASSE',
    ]);
    expect(result.status).toBe('passed');
  });

  it('joins a heading wrapped over up to three lines, but not four', async () => {
    const markup = html('one two three four');
    expect((await check(markup, ['ONE TWO', 'THREE', 'FOUR'])).status).toBe(
      'passed',
    );
    expect((await check(markup, ['ONE', 'TWO', 'THREE', 'FOUR'])).status).toBe(
      'failed',
    );
  });

  it('needs one line for each of two equal headings', async () => {
    const markup = html('Projects', 'Projects');
    expect(await check(markup, ['PROJECTS'])).toMatchObject({
      found: 1,
      missing: ['Projects'],
    });
    expect((await check(markup, ['PROJECTS', 'x', 'PROJECTS'])).found).toBe(2);
  });

  it('copes with headings that have no letters or digits', async () => {
    const result = await check(html('***', '', ' ', 'Skills'), [
      'SKILLS',
      'text',
    ]);
    expect(result).toMatchObject({ total: 2, found: 1, missing: ['***'] });
  });

  it('reports a file the parser rejects, with its message', async () => {
    const result = await checkParseBack(pdf, html('Skills'), async () => {
      throw new ParseUploadError('invalid_pdf', 'Not readable.', 422);
    });
    expect(ParseBackSchema.parse(result)).toEqual({
      status: 'failed',
      total: 1,
      found: 0,
      missing: ['Skills'],
      message: 'Not readable.',
    });
  });

  it('says unchecked for any other error, and logs nothing', async () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map((name) =>
      vi.spyOn(console, name),
    );
    const result = await checkParseBack(pdf, html('Skills'), async () => {
      throw new Error('boom');
    });
    expect(ParseBackSchema.parse(result)).toEqual({
      status: 'unchecked',
      total: 1,
      found: 0,
      missing: [],
      message: null,
    });
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

const chromium = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

const section = (
  title: string,
  bullets: string[],
  extra: Partial<ProfileSection> = {},
): ProfileSection => ({
  kind: 'other',
  title,
  items: [
    {
      id: title,
      heading: 'Sample entry',
      subheading: null,
      dates: '2025',
      bullets,
    },
  ],
  ...extra,
});

describe('checkParseBack round trip', () => {
  it.skipIf(!existsSync(chromium))(
    'finds every printed heading in a real PDF',
    { timeout: 60_000 },
    async () => {
      const long =
        'Volunteering, community organising and extracurricular responsibilities ' +
        'undertaken during undergraduate studies';
      const markup = renderResumeHtml(
        [
          section('Education', ['B.Tech in Computer Science']),
          section('Skills & Certifications', ['TypeScript, Postgres']),
          section('Office Staff Profile', ['Filed offline findings']),
          section('Secret drafts', ['Not printed'], { hidden: true }),
          section(long, ['Ran a coding club']),
          section('Projects', ['Built a project tracker']),
        ],
        {
          name: 'Test Person',
          email: null,
          phone: null,
          links: [],
        },
      );
      const bytes = await createPdfRenderer()(markup);
      const size = bytes.byteLength;

      expect(await checkParseBack(bytes, markup)).toEqual({
        status: 'passed',
        total: 5,
        found: 5,
        missing: [],
        message: null,
      });
      expect(bytes.byteLength).toBe(size);

      // The long title really did wrap, so the joining above was exercised.
      const lines = (await parseResumePdf(bytes)).pages.flatMap((p) => p.lines);
      expect(lines).not.toContain(long.toUpperCase());

      // A heading the PDF does not hold is reported.
      const extra = `${markup}<h2>Publications</h2>`;
      expect((await checkParseBack(bytes, extra)).missing).toEqual([
        'Publications',
      ]);
    },
  );
});
