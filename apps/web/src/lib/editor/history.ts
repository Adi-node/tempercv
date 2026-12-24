/** P3.1 — immutable undo/redo over any value. */

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
  /** The mergeKey and time of the last push; cleared by undo/redo. */
  readonly lastPush: { readonly key: string; readonly at: number } | null;
}

const MERGE_WINDOW_MS = 1000;
const MAX_PAST = 100;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], lastPush: null };
}

/**
 * Pushes with the same mergeKey within 1000 ms of each other (typing in one
 * field) collapse into one undo step.
 */
export function pushHistory<T>(
  h: History<T>,
  next: T,
  mergeKey?: string,
  now: number = Date.now(),
): History<T> {
  if (next === h.present) {
    return h;
  }
  const merge =
    mergeKey !== undefined &&
    h.lastPush?.key === mergeKey &&
    now - h.lastPush.at <= MERGE_WINDOW_MS;
  return {
    past: merge ? h.past : [...h.past, h.present].slice(-MAX_PAST),
    present: next,
    future: [],
    lastPush: mergeKey === undefined ? null : { key: mergeKey, at: now },
  };
}

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) {
    return h;
  }
  return {
    past: h.past.slice(0, -1),
    present: h.past[h.past.length - 1] as T,
    future: [h.present, ...h.future],
    lastPush: null,
  };
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) {
    return h;
  }
  return {
    past: [...h.past, h.present],
    present: h.future[0] as T,
    future: h.future.slice(1),
    lastPush: null,
  };
}

export function canUndo<T>(h: History<T>): boolean {
  return h.past.length > 0;
}

export function canRedo<T>(h: History<T>): boolean {
  return h.future.length > 0;
}
