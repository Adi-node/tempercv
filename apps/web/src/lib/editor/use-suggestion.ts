import {
  locateBullet,
  type ProfileSection,
  type SuggestionStateResponse,
} from '@tempercv/shared';
import { useCallback, useEffect, useState } from 'react';
import {
  acceptSuggestion,
  actOnSuggestion,
  createSuggestion,
  getSuggestionState,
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

/**
 * P3.3 — "One suggestion at a time": the open suggestion of this version,
 * what is in flight, and the last failure in the server's own words.
 */
export function useSuggestion(options: Options) {
  const { resumeId, versionId, sections, save, apply } = options;
  const [state, setState] = useState<SuggestionStateResponse | null>(null);
  const [busy, setBusy] = useState<{ itemId: string; bullet: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);

  const suggestion = state?.suggestion ?? null;

  const reload = useCallback(async (): Promise<void> => {
    setState(await getSuggestionState(resumeId, versionId));
  }, [resumeId, versionId]);

  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  // "If the user edits a bullet while a suggestion is pending, the
  // suggestion is marked stale."
  useEffect(() => {
    if (
      !suggestion ||
      busy ||
      locateBullet(sections, suggestion.targetRef, suggestion.originalText)
    ) {
      return;
    }
    setState((s) => s && { ...s, suggestion: null });
    setOutdated(true);
    // The autosave may have closed it first; that answer changes nothing.
    actOnSuggestion(resumeId, versionId, suggestion.id, 'stale').catch(
      () => {},
    );
  }, [sections, suggestion, busy, resumeId, versionId]);

  const run = async (
    target: { itemId: string; bullet: string },
    work: () => Promise<void>,
  ): Promise<void> => {
    setBusy(target);
    setError(null);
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

  const current = suggestion && {
    itemId: suggestion.targetRef,
    bullet: suggestion.originalText,
  };

  return {
    suggestion,
    used: state?.used ?? 0,
    limit: state?.limit ?? null,
    busy,
    error,
    outdated,
    improve: (itemId: string, bullet: string): Promise<void> =>
      run({ itemId, bullet }, async () => {
        setState(
          await createSuggestion(resumeId, versionId, { itemId, bullet }),
        );
      }),
    act: async (action: 'another' | 'reject'): Promise<void> => {
      if (!suggestion || !current) return;
      await run(current, async () => {
        setState(
          await actOnSuggestion(resumeId, versionId, suggestion.id, action),
        );
      });
    },
    accept: async (answers: Record<string, string>): Promise<void> => {
      if (!suggestion || !current) return;
      await run(current, async () => {
        const { text } = await acceptSuggestion(
          resumeId,
          versionId,
          suggestion.id,
          answers,
        );
        // Close it first, so changing the bullet does not read as stale.
        setState((s) => s && { ...s, suggestion: null });
        apply(suggestion.targetRef, suggestion.originalText, text);
      });
    },
  };
}

export type Improver = ReturnType<typeof useSuggestion>;
