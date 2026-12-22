import { describe, expect, it } from 'vitest';
import {
  GOOGLE_WINDOW,
  nextDelayMs,
  type PacerDeps,
  ProviderPacer,
} from './pacer';

describe('nextDelayMs (the pure pacing decision)', () => {
  const win = { capacity: 2, windowMs: 60_000 };

  it('allows a call while the window has capacity', () => {
    expect(nextDelayMs(1_000, [], win, 0)).toBe(0);
    expect(nextDelayMs(1_000, [500], win, 0)).toBe(0);
  });

  it('waits until the oldest call leaves the window when full', () => {
    // Two calls at t=0 and t=10s fill capacity 2; a third waits for the
    // first to age out.
    expect(nextDelayMs(20_000, [0, 10_000], win, 0)).toBe(40_000);
  });

  it('ignores calls older than the window', () => {
    expect(nextDelayMs(70_000, [0, 10_000], win, 0)).toBe(0);
  });

  it('respects an active 429 pause over the window math', () => {
    expect(nextDelayMs(20_000, [], win, 90_000)).toBe(70_000);
  });
});

/** Fake clock: sleep() just advances time; nothing really waits. */
function fakeDeps(): PacerDeps & { now: () => number } {
  let now = 1_000_000;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

describe('ProviderPacer (blueprint: 8/min Google)', () => {
  it('lets capacity worth of calls through, then spaces the next one', async () => {
    const deps = fakeDeps();
    const pacer = new ProviderPacer(
      GOOGLE_WINDOW,
      { baseMs: 1, maxMs: 2 },
      deps,
    );

    for (let i = 0; i < 8; i += 1) {
      await pacer.acquire();
    }
    const before = deps.now();
    await pacer.acquire(); // 9th inside the minute: waits for the oldest
    expect(deps.now() - before).toBeGreaterThanOrEqual(
      GOOGLE_WINDOW.windowMs - 1,
    );
  });

  it('spaces back-to-back calls about a second apart at a 60/min window', async () => {
    const deps = fakeDeps();
    const pacer = new ProviderPacer(
      { capacity: 60, windowMs: 60_000 },
      { baseMs: 1, maxMs: 2 },
      deps,
    );

    // Fill a full minute's capacity instantly; the next call must wait
    // roughly a second for the oldest to age out one-by-one.
    for (let i = 0; i < 60; i += 1) {
      await pacer.acquire();
    }
    const before = deps.now();
    await pacer.acquire();
    expect(deps.now() - before).toBeGreaterThanOrEqual(59_000);
  });

  it('pause()s after 429s, doubling while they continue', () => {
    const deps = fakeDeps();
    const pacer = new ProviderPacer(
      GOOGLE_WINDOW,
      { baseMs: 15_000, maxMs: 5 * 60_000 },
      deps,
    );

    pacer.note429();
    const afterFirst = deps.now() + 15_000;
    expect(
      nextDelayMs(deps.now(), [], GOOGLE_WINDOW, afterFirst) + deps.now(),
    ).toBe(afterFirst);

    pacer.note429(); // 2nd consecutive: 30s
    pacer.note429(); // 3rd consecutive: 60s
    const now = deps.now();
    expect(nextDelayMs(now, [], GOOGLE_WINDOW, now + 60_000)).toBe(60_000);

    pacer.noteSuccess(); // a success resets the exponential ladder
    pacer.note429();
    expect(
      nextDelayMs(deps.now(), [], GOOGLE_WINDOW, deps.now() + 15_000),
    ).toBe(15_000);
  });
});
