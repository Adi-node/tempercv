import { describe, expect, it } from 'vitest';
import { parseBold } from './bold';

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
