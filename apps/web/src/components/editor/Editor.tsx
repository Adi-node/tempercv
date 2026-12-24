import type { EditorVersionResponse, VersionSummary } from '@tempercv/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyVersion, getVersion, listVersions } from '../../api';
import VersionEditor from './VersionEditor';

interface EditorProps {
  resumeId: string;
  onBack: () => void;
}

const BUTTON =
  'inline-flex items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2 text-label-lg font-medium text-on-surface hover:bg-surface-container';

/**
 * P3.1 — the editor screen. "A resume has one base version plus tailored
 * versions": pick one, or copy the base. Nothing is left behind unsaved
 * without the user saying so.
 */
export default function Editor({ resumeId, onBack }: EditorProps) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [data, setData] = useState<EditorVersionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);

  const report = useCallback((err: unknown): void => {
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  useEffect(() => {
    listVersions(resumeId)
      .then((list) => {
        setVersions(list);
        setSelected(list[0]?.id ?? null);
      })
      .catch(report);
  }, [resumeId, report]);

  useEffect(() => {
    if (selected === null) return;
    let cancelled = false;
    setData(null);
    getVersion(resumeId, selected)
      .then((version) => {
        if (!cancelled) setData(version);
      })
      .catch(report);
    return () => {
      cancelled = true;
    };
  }, [resumeId, selected, report]);

  const leave = async (then: () => void): Promise<void> => {
    if (
      (await flushRef.current()) ||
      window.confirm('Some changes are not saved. Leave and lose them?')
    ) {
      then();
    }
  };

  const onCopy = (): void => {
    void leave(() => {
      copyVersion(resumeId)
        .then((copy) => {
          setVersions((list) => [...list, copy]);
          setSelected(copy.id);
        })
        .catch(report);
    });
  };

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 pt-8 pb-12 md:px-8">
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <h1 className="mr-auto text-headline-md font-semibold text-on-surface">
          Edit resume
        </h1>
        <label className="flex items-center gap-2 text-body-sm text-on-surface-variant">
          Version
          <select
            className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-2 text-body-md text-on-surface"
            value={selected ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              void leave(() => setSelected(id));
            }}
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={BUTTON} onClick={onCopy}>
          Copy base version
        </button>
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            void leave(onBack);
          }}
        >
          Back to profile
        </button>
      </div>

      {error !== null ? (
        <p role="alert" className="text-body-md text-error">
          {error}
        </p>
      ) : data === null ? (
        <p className="text-body-md text-on-surface-variant">
          Loading this version…
        </p>
      ) : (
        <VersionEditor
          key={data.version.id}
          resumeId={resumeId}
          data={data}
          flushRef={flushRef}
        />
      )}
    </main>
  );
}
