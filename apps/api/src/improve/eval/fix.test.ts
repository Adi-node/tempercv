import {
  type ParsedResume,
  ParsedResumeSchema,
  type ProfileSection,
  type ReportFinding,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import type { LlmCallRequest, LlmClient } from '../../llm/client';
import type { parseResumePdf } from '../../parse/parse-resume';
import { createWorld, meterClient, roast } from '../../roast/eval/pipeline';
import { fixFindings } from './fix';

/**
 * The whole flow on a synthetic resume with a fake model: a real roast run
 * over in-memory stores, then every finding fixed. The "PDF" is the HTML.
 */

const VAGUE = 'Worked on a REST API in Node.js';
const HOBBY = 'Enjoys chess and long walks';
const DECLINED = 'Helped the team with many backend tasks';

const SECTIONS: ProfileSection[] = [
  {
    kind: 'experience',
    title: 'Experience',
    items: [
      {
        id: 'experience:1',
        heading: 'Backend Intern',
        subheading: 'Acme',
        dates: null,
        bullets: [VAGUE, DECLINED, 'i acheived good test coverage here'],
      },
    ],
  },
  {
    kind: 'projects',
    title: 'Projects',
    items: [
      {
        id: 'projects:1',
        heading: 'Inventory tracker',
        subheading: null,
        dates: null,
        bullets: ['Tracks stock for a college shop using SQL'],
      },
    ],
  },
  {
    kind: 'other',
    title: 'Hobbies',
    items: [
      {
        id: 'other:1',
        heading: null,
        subheading: null,
        dates: null,
        bullets: [HOBBY],
      },
    ],
  },
];

const found = (quote: string, category: string) => ({
  quote,
  category,
  severity: 'major',
  reason: `${category} problem`,
  fixDirection: `Fix the ${category}.`,
});

function fakeLlm(): LlmClient {
  return {
    async generate<T>(req: LlmCallRequest<T>): Promise<T> {
      const reply = (value: unknown) => req.schema.parse(value);
      if (req.kind === 'roast.experience') {
        return reply({
          findings: [found(VAGUE, 'content'), found(DECLINED, 'content')],
        });
      }
      if (req.kind === 'roast.projects') {
        return reply({
          findings: [
            {
              ...found('Inventory tracker', 'missing_information'),
              reason: 'There is no project link.',
            },
          ],
        });
      }
      if (req.kind === 'roast.other') {
        return reply({ findings: [found(HOBBY, 'unnecessary_content')] });
      }
      if (req.kind === 'improve.bullet') {
        const bullet =
          /BULLET TO REWRITE:\n(.*)/.exec(req.user)?.[1] ?? 'missing';
        return reply({
          suggestedText:
            bullet === VAGUE
              ? 'Built a REST API in Node.js serving [X users]'
              : bullet,
          reason: 'r',
          factsUsed: [],
          questions:
            bullet === VAGUE
              ? [{ placeholder: '[X users]', question: 'How many?' }]
              : [],
        });
      }
      return reply({ verdict: 'Fine.', strengths: [] });
    },
  };
}

const renderPdf = async (html: string) => new TextEncoder().encode(html);

const parsePdf: typeof parseResumePdf = async (bytes) => {
  const html = new TextDecoder().decode(bytes);
  const lines = html
    .slice(html.indexOf('<body>'))
    .replace(/<[^>]*>/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  return ParsedResumeSchema.parse({
    pages: [{ number: 1, lines }],
    text: lines.join('\n'),
    links: [...html.matchAll(/<a href="([^"]+)">/g)].map((m) => ({
      page: 1,
      url: m[1],
      text: lines.find((l) => l.includes('Inventory tracker')) ?? null,
    })),
    warnings: [],
  });
};

describe('fixFindings', () => {
  it('fixes, records each outcome and exports before and after', async () => {
    const meter = meterClient(fakeLlm());
    const world = createWorld(meter.client);
    const lines = SECTIONS.flatMap((s) => [
      s.title,
      ...s.items.flatMap((i) => i.bullets),
    ]);
    const parse: ParsedResume = ParsedResumeSchema.parse({
      pages: [{ number: 1, lines }],
      text: lines.join('\n'),
      links: [],
      warnings: [],
    });
    const resume = await world.resumes.createResume('u', 'cv', parse);
    const version = await world.versions.createBaseVersion(
      resume.id,
      {
        sections: SECTIONS,
        contact: { name: null, email: null, phone: null, links: [] },
        warnings: [],
      },
      'hash',
    );
    await world.resumes.setProfileStatus(resume.id, 'ready', null);
    const { run, findings } = await roast(world, meter, 'u', resume.id, null);
    const base = await world.versions.getBaseVersion(resume.id);
    if (!version || !base) throw new Error('no version');

    const result = await fixFindings({
      world,
      llm: meter.client,
      resumeId: resume.id,
      version: base,
      parse,
      run,
      findings,
      renderPdf,
      parsePdf,
      capacityHit: () => false,
    });

    const of = (match: (f: ReportFinding) => boolean) =>
      result.records.find((r) => match(r.finding));
    expect(of((f) => f.quote === VAGUE)).toMatchObject({
      outcome: 'fixed',
      ai: 'rewrite',
      action: 'ai_rewrite',
    });
    expect(of((f) => f.quote === DECLINED)).toMatchObject({
      outcome: 'no_change',
      ai: 'no_change',
    });
    expect(of((f) => f.quote === HOBBY)).toMatchObject({
      outcome: 'fixed_by_hand',
      action: 'delete_bullet',
    });
    expect(of((f) => f.check === 'text.typos')).toMatchObject({
      outcome: 'fixed_by_hand',
      action: 'edit_bullet',
    });
    expect(of((f) => f.check === 'text.date_consistency')).toMatchObject({
      outcome: 'fixed',
      action: 'type_stand_in_dates',
    });
    expect(
      of(
        (f) =>
          f.check === 'structure.missing_sections' &&
          f.category !== 'formatting',
      ),
    ).toMatchObject({ outcome: 'fixed_by_hand', action: 'add_section' });
    expect(result.records.map((r) => r.outcome)).not.toContain('no_fix_path');
    expect(of((f) => f.quote === 'Inventory tracker')).toMatchObject({
      outcome: 'fixed_by_hand',
      action: 'type_stand_in_link',
    });
    expect(result.invented).toBe(0);
    expect(result.accepted).toBe(1);
    expect(result.before).toMatchObject({
      parseBack: 'passed',
      placeholders: 0,
    });
    expect(result.after).toMatchObject({
      parseBack: 'passed',
      placeholders: 1,
    });
  });
});
