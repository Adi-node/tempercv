import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutosaver, type SaveResult, type SaveStatus } from './autosave';

function setup() {
  const calls: { value: string; done: (result: SaveResult) => void }[] = [];
  const fail: ((error: Error) => void)[] = [];
  const statuses: SaveStatus[] = [];
  const saver = createAutosaver<string>({
    save: (value) =>
      new Promise((resolve, reject) => {
        calls.push({ value, done: resolve });
        fail.push(reject);
      }),
    onStatus: (status) => statuses.push(status),
  });
  const sent = () => calls.map((c) => c.value);
  const finish = async (result: SaveResult) => {
    calls.at(-1)?.done(result);
    await vi.advanceTimersByTimeAsync(0);
  };
  const wait = (ms = 800) => vi.advanceTimersByTimeAsync(ms);
  return { saver, fail, statuses, sent, finish, wait };
}

describe('createAutosaver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces and saves only the latest value', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait(500);
    t.saver.change('ab');
    await t.wait(799);
    expect(t.sent()).toEqual([]);
    await t.wait(1);
    expect(t.sent()).toEqual(['ab']);
    await t.finish('saved');
    expect(t.statuses).toEqual(['dirty', 'dirty', 'saving', 'saved']);
    expect(t.saver.hasUnsaved()).toBe(false);
  });

  it('never overlaps saves and sends a mid-save change afterwards', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    t.saver.change('b');
    await t.wait();
    expect(t.sent()).toEqual(['a']);
    await t.finish('saved');
    expect(t.sent()).toEqual(['a', 'b']);
    await t.finish('saved');
    expect(t.statuses.at(-1)).toBe('saved');
  });

  it('keeps the debounce for a change still being typed', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    t.saver.change('b');
    await t.finish('saved');
    expect(t.sent()).toEqual(['a']);
    expect(t.statuses.at(-1)).toBe('dirty');
    await t.wait();
    expect(t.sent()).toEqual(['a', 'b']);
  });

  it('keeps the value on error without looping, until retry', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    await t.finish('error');
    await t.wait(10_000);
    expect(t.sent()).toEqual(['a']);
    expect(t.statuses.at(-1)).toBe('error');
    expect(t.saver.hasUnsaved()).toBe(true);
    t.saver.retry();
    expect(t.sent()).toEqual(['a', 'a']);
    await t.finish('saved');
    expect(t.saver.hasUnsaved()).toBe(false);
  });

  it('treats a rejected save as an error and saves on the next change', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    t.fail[0]?.(new Error('offline'));
    await t.wait(0);
    expect(t.statuses.at(-1)).toBe('error');
    t.saver.change('b');
    await t.wait();
    expect(t.sent()).toEqual(['a', 'b']);
  });

  it('stops for good on a conflict', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    t.saver.change('b');
    await t.finish('conflict');
    t.saver.change('c');
    t.saver.retry();
    await t.wait(10_000);
    expect(await t.saver.flush()).toBe(false);
    expect(t.sent()).toEqual(['a']);
    expect(t.statuses.at(-1)).toBe('conflict');
    expect(t.saver.hasUnsaved()).toBe(true);
  });

  it('flushes at once, waiting for the save in flight', async () => {
    const t = setup();
    t.saver.change('a');
    await t.wait();
    t.saver.change('b');
    const flushed = t.saver.flush();
    expect(t.sent()).toEqual(['a']);
    await t.finish('saved');
    expect(t.sent()).toEqual(['a', 'b']);
    await t.finish('saved');
    expect(await flushed).toBe(true);
    await t.wait(10_000);
    expect(t.sent()).toEqual(['a', 'b']);
  });

  it('reports a failed flush and resolves true when nothing is pending', async () => {
    const t = setup();
    expect(await t.saver.flush()).toBe(true);
    t.saver.change('a');
    const flushed = t.saver.flush();
    await t.finish('error');
    expect(await flushed).toBe(false);
    expect(t.sent()).toEqual(['a']);
  });

  it('does nothing after dispose', async () => {
    const t = setup();
    t.saver.change('a');
    t.saver.dispose();
    t.saver.change('b');
    await t.wait(10_000);
    expect(t.sent()).toEqual([]);
    expect(t.statuses).toEqual(['dirty']);
  });
});
