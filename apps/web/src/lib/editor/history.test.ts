import { describe, expect, it } from 'vitest';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redo,
  undo,
} from './history';

describe('history', () => {
  it('undoes and redoes', () => {
    let h = pushHistory(createHistory('a'), 'b');
    expect(canUndo(h)).toBe(true);
    h = undo(h);
    expect(h.present).toBe('a');
    expect(canRedo(h)).toBe(true);
    expect(redo(h).present).toBe('b');
  });

  it('is a no-op at the ends and for an identical reference', () => {
    const h = createHistory({ n: 1 });
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
    expect(pushHistory(h, h.present)).toBe(h);
  });

  it('merges same-key pushes within the window, measured from the last push', () => {
    let h = createHistory('');
    h = pushHistory(h, 'a', 'k', 0);
    h = pushHistory(h, 'ab', 'k', 900);
    h = pushHistory(h, 'abc', 'k', 1800);
    expect(h.past).toEqual(['']);
    h = pushHistory(h, 'abcd', 'k', 2801);
    expect(h.past).toEqual(['', 'abc']);
    h = pushHistory(h, 'x', 'other', 2802);
    expect(h.past).toEqual(['', 'abc', 'abcd']);
  });

  it('never merges keyless pushes', () => {
    let h = pushHistory(createHistory(0), 1, undefined, 0);
    h = pushHistory(h, 2, undefined, 1);
    expect(h.past).toEqual([0, 1]);
  });

  it('clears redo on push and never merges after undo or redo', () => {
    let h = pushHistory(createHistory('a'), 'b', 'k', 0);
    h = pushHistory(h, 'c', 'j', 1);
    const undone = pushHistory(undo(h), 'd', 'k', 2);
    expect(undone.past).toEqual(['a', 'b']);
    expect(canRedo(undone)).toBe(false);
    const redone = pushHistory(redo(undo(h)), 'e', 'j', 3);
    expect(redone.past).toEqual(['a', 'b', 'c']);
  });

  it('caps the past at 100', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 150; i++) {
      h = pushHistory(h, i);
    }
    expect(h.past).toHaveLength(100);
    expect(h.past[0]).toBe(50);
  });
});
