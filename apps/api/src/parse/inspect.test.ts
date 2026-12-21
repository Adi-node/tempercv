import { describe, expect, it } from 'vitest';
import {
  countOddCharacters,
  hasColumnLayout,
  isLongText,
  missingSections,
  type PageLayout,
  resumeSignalFamilies,
  SCRAMBLE_RATIO_LIMIT,
  scrambledFraction,
  TEXTLESS_TOTAL_CHARS,
} from './inspect';
import { orderPageLines, type PageItem } from './reading-order';

/** A visual "line" built straight from x/width/fontSize triples. */
function line(
  parts: Array<[x: number, width: number]>,
): PageLayout['lines'][number] {
  return {
    y: 700,
    left: parts[0][0],
    right: parts[parts.length - 1][0] + parts[parts.length - 1][1],
    text: 'synthetic',
    items: parts.map(([x, width], i) => ({
      x,
      y: 700,
      width,
      fontSize: 11,
      streamIdx: i,
    })),
  };
}

describe('scrambledFraction', () => {
  it('stays silent for an in-order page', () => {
    const displacement = Array.from({ length: 40 }, (_, i) =>
      i % 7 === 0 ? 1 : 0,
    );
    const layout: PageLayout = {
      lines: [],
      pageWidth: 612,
      displacement,
      itemCount: 40,
    };
    expect(scrambledFraction([layout])).toBe(0);
  });

  it('fires past the limit when the visual sort moved real blocks', () => {
    // 10 of 40 items moved far — 25%.
    const displacement = Array.from({ length: 40 }, (_, i) =>
      i < 10 ? 20 : 0,
    );
    const layout: PageLayout = {
      lines: [],
      pageWidth: 612,
      displacement,
      itemCount: 40,
    };
    expect(scrambledFraction([layout])).toBe(0.25);
    expect(0.25).toBeGreaterThan(SCRAMBLE_RATIO_LIMIT);
  });

  it('ignores pages below the 20-item noise floor', () => {
    const layout: PageLayout = {
      lines: [],
      pageWidth: 612,
      displacement: [9, 9, 9],
      itemCount: 3,
    };
    expect(scrambledFraction([layout])).toBe(0);
  });
});

describe('hasColumnLayout', () => {
  const PAGE_WIDTH = 612;
  // minGap = max(30, 0.1 * 612) = 61.2; minSide = 0.18 * 612 = 110.2.

  it('detects a persistent sidebar layout with content on both sides', () => {
    // 10 lines, each: left column text 72..232, gutter, right text 300..540.
    const lines = Array.from({ length: 10 }, () =>
      line([
        [72, 160],
        [300, 240],
      ]),
    );
    expect(hasColumnLayout({ lines, pageWidth: PAGE_WIDTH })).toBe(true);
  });

  it('does not fire for right-aligned dates on a single-column resume', () => {
    // Every line: long text 72..460, tiny right column 500..540 (40pt) —
    // both the gap and the right side stay under the column thresholds.
    const lines = Array.from({ length: 12 }, () =>
      line([
        [72, 388],
        [500, 40],
      ]),
    );
    expect(hasColumnLayout({ lines, pageWidth: PAGE_WIDTH })).toBe(false);
  });

  it('does not fire for a plain single column', () => {
    const lines = Array.from({ length: 10 }, () => line([[72, 460]]));
    expect(hasColumnLayout({ lines, pageWidth: PAGE_WIDTH })).toBe(false);
  });

  it('does not fire for two scattered gutter positions (no persistent column)', () => {
    // Five lines with a gutter around x=266, five around x=421 — every gap
    // and both sides qualify individually, but no single column boundary
    // explains them all.
    const gutterA: Array<[number, number]> = [
      [72, 160],
      [300, 240],
    ];
    const gutterB: Array<[number, number]> = [
      [72, 300],
      [470, 140],
    ];
    const lines = Array.from({ length: 10 }, (_, i) =>
      line(i % 2 === 0 ? gutterA : gutterB),
    );
    expect(hasColumnLayout({ lines, pageWidth: PAGE_WIDTH })).toBe(false);
  });
});

describe('countOddCharacters', () => {
  it('counts replacement chars, cid markers, controls and private-use glyphs', () => {
    expect(countOddCharacters(['ok', 'fine'])).toBe(0);
    expect(countOddCharacters(['a\uFFFD', '(cid:34)', 'b'])).toBe(2);
    expect(countOddCharacters(['\u0000\u000Bx\u007F'])).toBe(3);
    expect(countOddCharacters(['\uF0B7 bullet', 'tail\uE000'])).toBe(2);
    expect(countOddCharacters(['tab\tok\nok'])).toBe(0);
  });
});

describe('missingSections', () => {
  it('finds the four core sections in a typical resume text', () => {
    const text = [
      'EDUCATION B.Tech, Sample Institute',
      'SKILLS Python, React',
      'PROJECTS Resume Roaster',
      'EXPERIENCE Intern at Sample Corp',
    ].join('\n');
    expect(missingSections(text)).toEqual([]);
  });

  it('reports experience missing for a fresher with no jobs listed', () => {
    const text = 'EDUCATION B.Tech\nSKILLS Python\nPROJECTS Quiz app';
    expect(missingSections(text)).toEqual(['experience']);
  });

  it('does not let the word "be" stand in for B.E.', () => {
    expect(missingSections('to be or not to be')).toContain('education');
  });
});

describe('resumeSignalFamilies', () => {
  it('scores a resume with several distinct families', () => {
    const resume = [
      'Sample Student',
      'EDUCATION B.Tech, Sample Institute',
      'github.com/sample-student',
      'email: sample@example.com',
    ].join('\n');
    expect(resumeSignalFamilies(resume)).toBeGreaterThanOrEqual(3);
  });

  it('scores prose with no resume wording at or near zero', () => {
    const prose = [
      'The harbor wakes before the sun does.',
      'Cranes stand over the berths like patient herons.',
      'Tariffs are argued over in low voices near the customs shed.',
    ].join('\n');
    expect(resumeSignalFamilies(prose)).toBeLessThanOrEqual(1);
  });
});

describe('thresholds', () => {
  it('exposes the documented constants', () => {
    expect(TEXTLESS_TOTAL_CHARS).toBe(100);
    expect(SCRAMBLE_RATIO_LIMIT).toBe(0.15);
    expect(isLongText(1201)).toBe(true);
    expect(isLongText(1200)).toBe(false);
  });
});

describe('orderPageLines + inspect integration', () => {
  it('a scrambled stream yields high displacement, an in-order one zero', () => {
    const mk = (ys: number[]): PageItem[] =>
      ys.map((y, i) => ({
        str: `line ${i}`,
        x: 72,
        y,
        width: 40,
        fontSize: 11,
        streamIdx: i,
        rotated: false,
      }));

    const inOrder = orderPageLines(mk([700, 680, 660, 640, 620, 600]));
    expect(inOrder.displacement.every((d) => d === 0)).toBe(true);

    const reversed = orderPageLines(mk([600, 620, 640, 660, 680, 700]));
    expect(reversed.displacement.some((d) => d > 2)).toBe(true);
  });
});
