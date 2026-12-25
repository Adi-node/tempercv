import {
  locateBullet,
  type ProfileSection,
  type Suggestion,
  type SuggestionStateResponse,
} from '@tempercv/shared';
import { useCallback, useEffect, useState } from 'react';
import {
  acceptSuggestion,
  actOnSuggestion,
  createSuggestion,
  getSuggestionState,
  improveSection,
} from '../../api';

interface Options {
  resumeId: string;
  versionId: string;
  /** What the editor shows right now. */
  sections: ProfileSection[];
  /** Save what is pending; false when the server could not take it. */
  save: () => Promise<boolean>;
  /** Put the accepted text into the bullet (through undo and autosave). */
  apply: (itemId: string, original: string, text: string) => void;
}

/** What is being written: one bullet, or a whole section with its count. */
export type Busy =
  | { itemId: string; bullet: string }
  | { section: number; done: number; total: number };

/**
 * P3.3 + P3.4 — the open suggestions of this version (one bullet's, or a
 * section's list), what is in flight, and the last failure in the server's
 * own words.
 */
export function useSuggestion(options: Options) {
  const { resumeId, versionId, sections, save, apply } = options;
  const [state, setState] = useState<SuggestionStateResponse | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);

  const suggestions = state?.suggestions ?? [];

  const reload = useCallback(async (): Promise<void> => {
    setState(await getSuggestionState(resumeId, versionId));
  }, [resumeId, versionId]);

  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  const drop = (id: string): void => {
    setState(
      (s) =>
        s && { ...s, suggestions: s.suggestions.filter((x) => x.id !== id) },
    );
  };

  // "If the user edits a bullet while a suggestion is pending, the
  // suggestion is marked stale."
  useEffect(() => {
    if (busy) return;
    const gone = (state?.suggestions ?? []).filter(
      (s) => !locateBullet(sections, s.targetRef, s.originalText),
    );
    if (gone.length === 0) return;
    setState(
      (s) =>
        s && {
          ...s,
          suggestions: s.suggestions.filter((x) => !gone.includes(x)),
        },
    );
    setOutdated(true);
    for (const { id } of gone) {
      // The autosave may have closed it first; that answer changes nothing.
      actOnSuggestion(resumeId, versionId, id, 'stale').catch(() => {});
    }
  }, [sections, state, busy, resumeId, versionId]);

  const run = async (
    target: Busy,
    work: () => Promise<void>,
  ): Promise<void> => {
    setBusy(target);
    setError(null);
    setNote(null);
    setOutdated(false);
    try {
      if (!(await save())) {
        throw new Error('Save your changes before asking the AI.');
      }
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload().catch(() => {});
    } finally {
      setBusy(null);
    }
  };

  const at = (s: Suggestion): Busy => ({
    itemId: s.targetRef,
    bullet: s.originalText,
  });

  return {
    suggestions,
    used: state?.used ?? 0,
    limit: state?.limit ?? null,
    busy,
    error,
    note,
    outdated,
    /** With a finding id this is "fix a finding". */
    improve: (
      itemId: string,
      bullet: string,
      findingId?: string,
    ): Promise<void> =>
      run({ itemId, bullet }, async () => {
        setState(
          await createSuggestion(resumeId, versionId, {
            itemId,
            bullet,
            findingId,
          }),
        );
      }),
    /** Read the day's count again after a call made outside this hook. */
    reload: (): Promise<void> => reload().catch(() => {}),
    improveSection: (index: number, title: string): Promise<void> =>
      run({ section: index, done: 0, total: 0 }, async () => {
        const out = await improveSection(
          resumeId,
          versionId,
          { section: index, title },
          (done, total) => setBusy({ section: index, done, total }),
        );
        setState(out.state);
        setNote(out.note);
      }),
    act: async (
      suggestion: Suggestion,
      action: 'another' | 'reject',
    ): Promise<void> => {
      await run(at(suggestion), async () => {
        setState(
          await actOnSuggestion(resumeId, versionId, suggestion.id, action),
        );
      });
    },
    accept: async (
      suggestion: Suggestion,
      answers: Record<string, string>,
    ): Promise<void> => {
      await run(at(suggestion), async () => {
        const { text } = await acceptSuggestion(
          resumeId,
          versionId,
          suggestion.id,
          answers,
        );
        // Close it first, so changing the bullet does not read as stale.
        drop(suggestion.id);
        apply(suggestion.targetRef, suggestion.originalText, text);
      });
    },
    rejectAll: async (ids: string[]): Promise<void> => {
      await run({ itemId: '', bullet: '' }, async () => {
        for (const id of ids) {
          setState(await actOnSuggestion(resumeId, versionId, id, 'reject'));
        }
      });
    },
  };
}

export type Improver = ReturnType<typeof useSuggestion>;
