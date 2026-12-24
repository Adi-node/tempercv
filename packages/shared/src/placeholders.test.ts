import { describe, expect, it } from 'vitest';
import { fillPlaceholders, findPlaceholders } from './placeholders';

describe('findPlaceholders', () => {
  it('finds distinct slots in order of appearance', () => {
    expect(
      findPlaceholders('[X ms] for [X users], [X%], [X] and [X ms]'),
    ).toEqual(['[X ms]', '[X users]', '[X%]', '[X]']);
  });

  it('ignores other bracketed text', () => {
    expect(
      findPlaceholders(
        '[Xcode] [LINK] [EMAIL] [PHONE] [NAME] [x users] [X [y]]',
      ),
    ).toEqual([]);
    expect(findPlaceholders(`[X ${'a'.repeat(60)}]`)).toEqual([]);
  });
});

describe('fillPlaceholders', () => {
  const fill = (slot: string, answer: string) =>
    fillPlaceholders(slot, { [slot]: answer });

  it.each([
    ['[X users]', '200', '200 users'],
    ['[X%]', '40', '40%'],
    ['[X]', ' 12 ', '12'],
    ['[X users]', '200 users', '200 users'],
    ['[X users]', '1 user', '1 user'],
    ['[X%]', '40%', '40%'],
    ['[X%]', '40 percent', '40 percent'],
    ['[X ms]', '120ms', '120ms'],
    ['[X ms latency]', '200 ms', '200 ms latency'],
    ['[X daily users]', '200 users', '200 users'],
    ['[X+ users]', '200', '200+ users'],
    ['[X users]', '$&', '$& users'],
  ])('%s + %j → %j', (slot, answer, expected) => {
    expect(fill(slot, answer)).toBe(expected);
  });

  it('fills every occurrence and leaves unanswered slots', () => {
    expect(
      fillPlaceholders('[X%] then [X%] for [X users] and [X]', {
        '[X%]': '5',
        '[X users]': '  ',
      }),
    ).toBe('5% then 5% for [X users] and [X]');
  });
});
