import { describe, expect, it } from 'vitest';
import { parseBold, toggleBold } from './bold';

const plain = (text: string) => ({ text, bold: false });
const bold = (text: string) => ({ text, bold: true });

describe('parseBold', () => {
  it('splits bold runs from plain text', () => {
    expect(parseBold('Built **an API** in **Go**')).toEqual([
      plain('Built '),
      bold('an API'),
      plain(' in '),
      bold('Go'),
    ]);
    expect(parseBold('')).toEqual([]);
  });

  it('keeps unmatched or empty markers literal', () => {
    for (const text of ['a ** b', '****', '** **', '2 ** 3 ** 4', '*one*']) {
      expect(parseBold(text)).toEqual([plain(text)]);
    }
    expect(parseBold('**a** and **b')).toEqual([bold('a'), plain(' and **b')]);
  });
});

describe('toggleBold', () => {
  it('wraps a selection and unwraps it again', () => {
    const on = toggleBold('use Redis now', 4, 9);
    expect(on).toEqual({
      text: 'use **Redis** now',
      selectionStart: 6,
      selectionEnd: 11,
    });
    expect(toggleBold(on.text, on.selectionStart, on.selectionEnd)).toEqual({
      text: 'use Redis now',
      selectionStart: 4,
      selectionEnd: 9,
    });
  });

  it('unwraps when the selection includes the markers', () => {
    expect(toggleBold('a **b** c', 2, 7)).toEqual({
      text: 'a b c',
      selectionStart: 2,
      selectionEnd: 3,
    });
  });

  it('leaves surrounding spaces outside the markers', () => {
    expect(toggleBold('use Redis now', 3, 10).text).toBe('use **Redis** now');
  });

  it('does nothing for an empty or blank selection', () => {
    expect(toggleBold('abc', 1, 1).text).toBe('abc');
    expect(toggleBold('a  b', 1, 3).text).toBe('a  b');
  });
});
