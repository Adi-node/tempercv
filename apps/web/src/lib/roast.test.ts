import type {
  ProfileSection,
  RoastFindingResponse,
  RoastReportResponse,
} from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  categoryLabel,
  collapseWs,
  findingWording,
  matchQuoteLine,
  ratingBadge,
  roastPaneLines,
  roastPaneModel,
  roastStages,
  runWording,
  severityChip,
} from './roast';

const SECTIONS: ProfileSection[] = [
  {
    kind: 'experience',
    title: 'EXPERIENCE',
    items: [
      {
        id: 'experience:1',
        heading: 'Intern — Resume Roaster',
        subheading: null,
        dates: null,
        bullets: ['Built Resume Roaster, a tool that parses resumes'],
      },
    ],
  },
  {
    kind: 'skills',
    title: 'SKILLS',
    items: [
      {
        id: 'skills:1',
        heading: null,
        subheading: null,
        dates: null,
        bullets: ['Python, TypeScript, React'],
      },
    ],
  },
];

const FINDING: RoastFindingResponse = {
  id: '0b6f6c34-1a2b-4c5d-8e9f-001122334455',
  severity: 'major',
  category: 'missing_information',
  quote: 'Intern — Resume Roaster',
  itemRef: 'experience:1',
  reason: 'The internship entry has no dates.',
  fixDirection: "Add the internship's start and end months.",
  toneTexts: {
    savage: {
      reason: 'An internship with no dates. Did it even happen?',
      fixDirection: 'Months in, months out. Recruiters ask.',
    },
  },
};

const REPORT: RoastReportResponse = {
  ratings: {
    impact: 'ok',
    clarity: 'strong',
    relevance: 'strong',
    structure: 'weak',
  },
  verdict: 'The resume reads clearly, but missing dates hold it back.',
  strengths: ['No typos were flagged'],
  findings: [FINDING],
  topFindingIds: [FINDING.id],
  toneTexts: {
    savage: {
      verdict: 'It reads fine. It also has no dates.',
      strengths: ['No typos. Congratulations.'],
    },
  },
};

describe('collapseWs and matchQuoteLine', () => {
  it('collapses whitespace runs like the engine does', () => {
    expect(collapseWs('  a   b\n\tc ')).toBe('a b c');
  });

  it('finds the line holding the quote — the title line counts too', () => {
    const model = roastPaneModel(SECTIONS);
    const lines = roastPaneLines(model);
    expect(lines).toEqual([
      'EXPERIENCE',
      'Intern — Resume Roaster',
      'Built Resume Roaster, a tool that parses resumes',
      'SKILLS',
      'Python, TypeScript, React',
    ]);
    expect(matchQuoteLine('Intern — Resume Roaster', lines)).toBe(1);
    expect(matchQuoteLine('SKILLS', lines)).toBe(3);
  });

  it('forgives whitespace drift, exactly like the engine check', () => {
    const lines = ['Built   Resume Roaster, a  tool that parses resumes'];
    expect(matchQuoteLine('Built Resume Roaster', lines)).toBe(0);
  });

  it('answers -1 for a structural finding and for a missing quote', () => {
    const lines = roastPaneLines(roastPaneModel(SECTIONS));
    expect(matchQuoteLine('', lines)).toBe(-1);
    expect(matchQuoteLine('This line is not in the resume', lines)).toBe(-1);
  });
});

describe('findingWording and runWording', () => {
  it('serves the neutral wording for honest and as the fallback', () => {
    expect(findingWording(FINDING, 'honest').reason).toContain('no dates');
    // gentle has no stored rewrite for this finding — neutral stands.
    expect(findingWording(FINDING, 'gentle').reason).toContain('no dates');
    expect(runWording(REPORT, 'gentle').verdict).toContain('missing dates');
  });

  it('serves the stored rewrite for savage without touching the neutral', () => {
    const savage = findingWording(FINDING, 'savage');
    expect(savage.reason).toContain('Did it even happen');
    expect(FINDING.reason).toContain('no dates');
    expect(runWording(REPORT, 'savage').strengths).toEqual([
      'No typos. Congratulations.',
    ]);
  });
});

describe('display chips and labels', () => {
  it('maps severities to honest chip styles', () => {
    expect(severityChip('critical').classes).toContain('bg-error');
    expect(severityChip('major').classes).toContain('bg-primary');
    expect(severityChip('minor').classes).toContain('outline-variant');
    expect(severityChip('minor').label).toBe('Minor');
  });

  it('maps ratings to honest badges', () => {
    expect(ratingBadge('strong').classes).toContain('bg-primary');
    expect(ratingBadge('ok').classes).toContain('outline-variant');
    expect(ratingBadge('weak').classes).toContain('bg-error');
  });

  it('humanizes the category key', () => {
    expect(categoryLabel('missing_information')).toBe('missing information');
    expect(categoryLabel('unnecessary_content')).toBe('unnecessary content');
  });
});

describe('roastStages (the progress view model)', () => {
  const titles = ['EXPERIENCE', 'SKILLS'];

  it('shows all pending before the first event', () => {
    const rows = roastStages(titles, null, 'honest');
    expect(rows.map((r) => r.state)).toEqual(rows.map(() => 'pending'));
    expect(rows.map((r) => r.label)).toEqual([
      'Reading formatting & structure',
      'Checking GitHub & coding profiles',
      'Analyzing EXPERIENCE',
      'Analyzing SKILLS',
      'Writing the verdict',
    ]);
  });

  it('marks stages done in stream order and the in-flight section active', () => {
    const rows = roastStages(
      titles,
      { stage: 'sections', message: '…', sectionsTotal: 2, sectionsDone: [1] },
      'honest',
    );
    expect(rows.map((r) => r.state)).toEqual([
      'done', // formatting
      'done', // evidence
      'active', // EXPERIENCE still running
      'done', // SKILLS finished first — the pacer decides, honestly
      'pending', // verdict
    ]);
  });

  it('adds the rewording stage only when a rewrite tone was asked for', () => {
    const honest = roastStages(
      titles,
      { stage: 'verdict', message: '…' },
      'honest',
    );
    expect(honest.map((r) => r.key)).not.toContain('tone');
    const savage = roastStages(
      titles,
      { stage: 'verdict', message: '…' },
      'savage',
    );
    expect(savage[savage.length - 1]).toEqual({
      key: 'tone',
      label: 'Rewording in savage tone',
      state: 'pending',
    });
  });

  it('marks everything done when the run finishes', () => {
    const rows = roastStages(
      titles,
      { stage: 'done', message: '…', sectionsTotal: 2, sectionsDone: [0, 1] },
      'savage',
    );
    expect(rows.every((r) => r.state === 'done')).toBe(true);
  });
});
