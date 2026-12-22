import { describe, expect, it } from 'vitest';
import { pickTopFindings } from './report';
import type { StoredRoastRun } from './runs-store';
import { toRoastRunResponse } from './view';

const RESUME_ID = '0b6f6c34-1a2b-4c5d-8e9f-001122334455';
const RUN_ID = '1c7f7d45-2b3c-4d6e-9f0a-112233445566';
const OTHER_RUN_ID = '2d8e8e56-3c4d-4e7f-8a0b-223344556677';

function storedRun(overrides: Partial<StoredRoastRun> = {}): StoredRoastRun {
  return {
    id: RUN_ID,
    versionId: '3e9f9f67-4d5e-4f8a-9b1c-334455667788',
    status: 'complete',
    inputHash: 'h',
    promptVersion: 'roast/education@v1',
    ratings: {
      impact: 'ok',
      clarity: 'strong',
      relevance: 'strong',
      structure: 'weak',
    },
    verdict: 'The resume reads clearly, but missing dates hold it back.',
    strengths: ['No typos were flagged'],
    toneTexts: {
      savage: {
        verdict: 'It reads fine. It also has no dates.',
        strengths: ['No typos. Congratulations.'],
      },
    },
    findings: [
      {
        id: RESUME_ID,
        category: 'missing_information',
        severity: 'major',
        quote: 'Intern — Resume Roaster',
        itemRef: 'experience:1',
        neutralReason: 'The internship entry has no dates.',
        fixDirection: "Add the internship's start and end months.",
        toneTexts: {
          savage: {
            reason: 'An internship with no dates. Did it even happen?',
            fixDirection: 'Months in, months out. Recruiters ask.',
          },
        },
      },
      {
        id: OTHER_RUN_ID,
        category: 'content',
        severity: 'minor',
        quote: '',
        itemRef: null,
        neutralReason: 'The project bullet has no measurable outcome.',
        fixDirection: 'Add a concrete metric, scale, or result.',
        toneTexts: {},
      },
    ],
    ...overrides,
  };
}

describe('pickTopFindings (P2.8 read path)', () => {
  it('picks the most severe first, ties keeping input order, at most three', () => {
    const findings = [
      { id: 'a', severity: 'minor' as const },
      { id: 'b', severity: 'major' as const },
      { id: 'c', severity: 'minor' as const },
      { id: 'd', severity: 'critical' as const },
      { id: 'e', severity: 'major' as const },
    ];
    expect(pickTopFindings(findings).map((f) => f.id)).toEqual(['d', 'b', 'e']);
  });

  it('returns everything when fewer than three exist', () => {
    expect(
      pickTopFindings([{ id: 'a', severity: 'minor' as const }]),
    ).toHaveLength(1);
    expect(pickTopFindings([])).toEqual([]);
  });

  it('matches the engine stage-5 semantics exactly (the same pick)', () => {
    // The engine's own test fixtures computed the same list through
    // buildRoastReport; the read-path pick must agree with it by
    // construction: severity rank, then input order.
    const findings = [
      { id: '1', severity: 'major' as const },
      { id: '2', severity: 'major' as const },
      { id: '3', severity: 'minor' as const },
    ];
    expect(pickTopFindings(findings).map((f) => f.id)).toEqual(['1', '2', '3']);
  });
});

describe('toRoastRunResponse', () => {
  it('maps a complete run to the full report, neutral wording plus stored tones', () => {
    const response = toRoastRunResponse({
      resumeId: RESUME_ID,
      run: storedRun(),
    });
    expect(response.run.id).toBe(RUN_ID);
    expect(response.run.status).toBe('complete');
    expect(response.report?.verdict).toContain('missing dates');
    // Tone texts travel BESIDE the neutral wording, never replacing it.
    expect(response.report?.toneTexts.savage?.verdict).toContain('no dates');
    expect(response.report?.findings[0].reason).toContain('no dates');
    expect(response.report?.findings[0].toneTexts.savage?.reason).toContain(
      'Did it even happen',
    );
    // The structural finding keeps its empty quote — "no line".
    expect(response.report?.findings[1].quote).toBe('');
    expect(response.report?.findings[1].toneTexts).toEqual({});
  });

  it('computes topFindingIds by severity at read time', () => {
    const response = toRoastRunResponse({
      resumeId: RESUME_ID,
      run: storedRun(),
    });
    // major before minor, ids into the same findings list.
    expect(response.report?.topFindingIds).toEqual([RESUME_ID, OTHER_RUN_ID]);
  });

  it('carries the cached flag only when told to', () => {
    const cached = toRoastRunResponse({
      resumeId: RESUME_ID,
      run: storedRun(),
      cached: true,
    });
    expect(cached.run.cached).toBe(true);
    const plain = toRoastRunResponse({ resumeId: RESUME_ID, run: storedRun() });
    expect(plain.run.cached).toBeUndefined();
  });

  it('maps a running run with its live progress and no report', () => {
    const response = toRoastRunResponse({
      resumeId: RESUME_ID,
      run: storedRun({
        status: 'running',
        ratings: null,
        verdict: null,
        strengths: null,
        findings: [],
        toneTexts: {},
      }),
      progress: {
        stage: 'sections',
        message: 'Analyzing each section of your resume…',
        sectionsTotal: 4,
        sectionsDone: [0],
      },
    });
    expect(response.report).toBeUndefined();
    expect(response.progress?.sectionsDone).toEqual([0]);
  });

  it('maps a failed run with no report and no progress', () => {
    const response = toRoastRunResponse({
      resumeId: RESUME_ID,
      run: storedRun({
        status: 'failed',
        ratings: null,
        verdict: null,
        strengths: null,
        findings: [],
        toneTexts: {},
      }),
    });
    expect(response.run.status).toBe('failed');
    expect(response.report).toBeUndefined();
    expect(response.progress).toBeUndefined();
  });

  it('refuses a drifted row loudly — our own output is validated', () => {
    expect(() =>
      toRoastRunResponse({
        resumeId: RESUME_ID,
        run: storedRun({ ratings: { impact: 'brutal' } as never }),
      }),
    ).toThrow();
  });
});
