import { describe, expect, it } from 'vitest';
import { lineTolerance, orderPageLines, type PageItem } from './reading-order';

/**
 * Pure reading-order tests. Item coordinates are in PDF user space
 * (origin bottom-left, y increases UP the page), matching pdfjs.
 */

function item(
  str: string,
  x: number,
  y: number,
  fontSize = 11,
  width = str.length * 6,
  streamIdx: number,
): PageItem {
  return { str, x, y, width, fontSize, streamIdx, rotated: false };
}

describe('orderPageLines', () => {
  it('clusters items on the same baseline into one line', () => {
    const order = orderPageLines([
      item('Hello ', 72, 700, 11, 33, 0),
      item('world', 106, 700, 11, 30, 1),
    ]);

    expect(order.lines).toHaveLength(1);
    expect(order.lines[0].text).toBe('Hello world');
    expect(order.itemCount).toBe(2);
  });

  it('joins zero-gap fragments without a space and wide gaps with one', () => {
    // "Kuma" + "r" emitted as touching fragments — one word, no gap.
    const touching = orderPageLines([
      item('Kuma', 72, 700, 11, 24, 0),
      item('r', 96, 700, 11, 6, 1),
    ]);
    expect(touching.lines[0].text).toBe('Kumar');

    // A visible tab gap stays a single space.
    const tabbed = orderPageLines([
      item('EDUCATION', 72, 700, 11, 54, 0),
      item('B.Tech', 200, 700, 11, 36, 1),
    ]);
    expect(tabbed.lines[0].text).toBe('EDUCATION B.Tech');
  });

  it('orders lines top-to-bottom and items left-to-right, whatever the stream order', () => {
    // Stream emits the bottom line first, the right item first within a line.
    const order = orderPageLines([
      item('bottom', 72, 400, 11, 36, 0),
      item('second', 72, 600, 11, 36, 1),
      item('right', 200, 700, 11, 30, 2),
      item('left', 72, 700, 11, 24, 3),
    ]);

    expect(order.lines.map((l) => l.text)).toEqual([
      'left right',
      'second',
      'bottom',
    ]);
  });

  it('keeps 20pt-pitched lines apart', () => {
    const order = orderPageLines([
      item('one', 72, 700, 11, 18, 0),
      item('two', 72, 680, 11, 18, 1),
    ]);

    expect(order.lines).toHaveLength(2);
  });

  it('merges a text-rise superscript into its line (the verified tolerance)', () => {
    const order = orderPageLines([
      item('E = mc', 72, 640, 12, 42, 0),
      // 6pt rise, same 12pt font: within max(2, 0.5 * 12).
      item('2', 116, 646, 12, 6, 1),
    ]);

    expect(order.lines).toHaveLength(1);
    expect(order.lines[0].text).toBe('E = mc 2');
  });

  it('reports displacement only for items the visual sort actually moved', () => {
    // Stream order already equals reading order: nothing moves.
    const clean = orderPageLines([
      item('a', 72, 700, 11, 6, 0),
      item('b', 72, 680, 11, 6, 1),
      item('c', 72, 660, 11, 6, 2),
    ]);
    expect(clean.displacement.every((d) => d === 0)).toBe(true);

    // Same three lines emitted bottom-first: the outer items move by 2;
    // the middle item keeps its rank (displacement is indexed by streamIdx:
    // c, b, a).
    const scrambled = orderPageLines([
      item('c', 72, 660, 11, 6, 0),
      item('b', 72, 680, 11, 6, 1),
      item('a', 72, 700, 11, 6, 2),
    ]);
    expect(scrambled.displacement).toEqual([2, 0, 2]);
  });

  it('buckets rotated runs out of the horizontal lines', () => {
    const order = orderPageLines([
      item('normal', 72, 700, 11, 42, 0),
      {
        str: 'SIDEWAYS',
        x: 580,
        y: 100,
        width: 56,
        fontSize: 12,
        streamIdx: 1,
        rotated: true,
      },
    ]);

    expect(order.lines).toHaveLength(2);
    expect(order.lines[0].text).toBe('normal');
    // Rotated lines come after the horizontal block.
    expect(order.lines[1].text).toBe('SIDEWAYS');
  });

  it('drops no items: every streamIdx gets a displacement entry', () => {
    const items = [
      item('a', 72, 700, 11, 6, 0),
      item('b', 90, 700, 11, 6, 1),
      item('c', 72, 680, 11, 6, 2),
    ];
    const order = orderPageLines(items);

    expect(order.displacement).toHaveLength(3);
    expect(order.itemCount).toBe(3);
  });
});

describe('lineTolerance', () => {
  it('follows the verified recipe: max(2, half the font size)', () => {
    expect(lineTolerance({ fontSize: 12 })).toBe(6);
    expect(lineTolerance({ fontSize: 2 })).toBe(2);
    expect(lineTolerance({ fontSize: 24 })).toBe(12);
  });
});
