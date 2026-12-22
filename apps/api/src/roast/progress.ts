import type { RoastProgressStage } from '@tempercv/shared';

/**
 * P2.8 — the live-run registry. The roast engine runs in-process
 * (P2.7's decision), so THIS process is the only place a run can be
 * alive: a runId present in the tracker has an engine attached, and a
 * 'running' row absent from the tracker is a run whose process died
 * under it (a dev restart, a crash). That absence is exact — no
 * timestamps, no guessing — under the single-process deployment the
 * blueprint's VPS plan uses.
 *
 * The tracker deliberately holds no finding text, no resume text, no
 * contact: stage names, counts and one human line per stage.
 */

/** What one live stage records. Counts only, never resume content. */
export interface RoastProgressState {
  stage: RoastProgressStage;
  message: string;
  sectionsTotal?: number;
  sectionsDone?: number[];
}

export interface RoastProgressTracker {
  set(runId: string, state: RoastProgressState): void;
  get(runId: string): RoastProgressState | null;
  has(runId: string): boolean;
  delete(runId: string): void;
}

export function createRoastProgressTracker(): RoastProgressTracker {
  const live = new Map<string, RoastProgressState>();
  return {
    set(runId, state) {
      live.set(runId, state);
    },
    get(runId) {
      return live.get(runId) ?? null;
    },
    has(runId) {
      return live.has(runId);
    },
    delete(runId) {
      live.delete(runId);
    },
  };
}
