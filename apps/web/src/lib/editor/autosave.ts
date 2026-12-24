/** P3.1 — debounced autosave with at most one save in flight. */

export type SaveResult = 'saved' | 'conflict' | 'error';
export type SaveStatus = 'dirty' | 'saving' | 'saved' | 'conflict' | 'error';

export interface Autosaver<T> {
  change(value: T): void;
  /** Saves now; true when nothing is left unsaved. */
  flush(): Promise<boolean>;
  retry(): void;
  hasUnsaved(): boolean;
  dispose(): void;
}

export function createAutosaver<T>({
  save,
  onStatus,
  delayMs = 800,
}: {
  save: (value: T) => Promise<SaveResult>;
  onStatus: (status: SaveStatus) => void;
  delayMs?: number;
}): Autosaver<T> {
  /** The latest value not yet handed to a successful save. */
  let pending: { value: T } | null = null;
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let conflicted = false;
  let disposed = false;

  function report(status: SaveStatus): void {
    if (!disposed) {
      onStatus(status);
    }
  }

  function clearTimer(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule(): void {
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      // With a save in flight, its completion picks the value up.
      if (inFlight === null) {
        void start();
      }
    }, delayMs);
  }

  function start(): Promise<void> {
    if (pending === null || conflicted) {
      return Promise.resolve();
    }
    const sent = pending;
    pending = null;
    report('saving');
    const run = (async () => {
      let result: SaveResult;
      try {
        result = await save(sent.value);
      } catch {
        result = 'error';
      }
      inFlight = null;
      if (result === 'saved') {
        if (pending === null) {
          report('saved');
        } else {
          report('dirty');
          // A running debounce timer will send it; otherwise it is due now.
          if (timer === undefined && !disposed) {
            void start();
          }
        }
        return;
      }
      // Keep the value: the newer one if there is one, else the failed one.
      pending ??= sent;
      if (result === 'conflict') {
        conflicted = true;
        clearTimer();
      }
      report(result);
    })();
    inFlight = run;
    return run;
  }

  return {
    change(value) {
      if (disposed) {
        return;
      }
      pending = { value };
      if (conflicted) {
        return;
      }
      report('dirty');
      schedule();
    },

    async flush() {
      // A completing save may start the next one itself, so wait until
      // nothing is in flight; stop at the first failure.
      for (;;) {
        clearTimer();
        if (inFlight !== null) {
          await inFlight;
          continue;
        }
        if (pending === null || conflicted) {
          break;
        }
        const sent: { value: T } = pending;
        await start();
        if (pending === sent) {
          break;
        }
      }
      return pending === null && inFlight === null && !conflicted;
    },

    retry() {
      if (disposed || inFlight !== null) {
        return;
      }
      clearTimer();
      void start();
    },

    hasUnsaved() {
      return pending !== null || inFlight !== null;
    },

    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
