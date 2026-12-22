/**
 * P1.6 — honest background-fetch failure messages. Evidence never blocks a
 * feature (blueprint): every one of these ends in "could not be checked"
 * being REPORTED, not thrown at the user.
 */

/** A source's job could not even be queued (worker offline). */
export const EVIDENCE_QUEUEING_FAILED_MESSAGE =
  'The evidence check could not be started — the background worker is offline. Try Refresh evidence later.';

/** A source's job exhausted its pg-boss retries (dead-letter). */
export const EVIDENCE_RETRY_EXHAUSTED_MESSAGE =
  'This platform could not be checked after several attempts. Try Refresh evidence later.';
