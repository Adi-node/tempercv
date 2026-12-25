import {
  bulletForFinding,
  type EditorVersionResponse,
  findingsBySection,
  locateBullet,
  type ProfileSection,
  ProfileSectionKindSchema,
  type TailorResponse,
} from '@tempercv/shared';
import { useEffect, useRef, useState } from 'react';
import { saveVersion } from '../../api';
import {
  type Autosaver,
  createAutosaver,
  type SaveStatus,
} from '../../lib/editor/autosave';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redo,
  undo,
} from '../../lib/editor/history';
import { addSection, SECTION_TITLES, setBullet } from '../../lib/editor/ops';
import { useSuggestion } from '../../lib/editor/use-suggestion';
import ExportPanel from './ExportPanel';
import FindingBadges from './FindingBadges';
import Preview from './Preview';
import SectionCard, { type Edit } from './SectionCard';
import SuggestionCard from './SuggestionCard';
import Workflows from './Workflows';

const STATUS_TEXT: Record<SaveStatus, string> = {
  dirty: 'Unsaved changes…',
  saving: 'Saving…',
  saved: 'All changes saved',
  error: 'Not saved — the server could not be reached.',
  conflict:
    'Not saved — this version was changed somewhere else. Reload the page.',
};

const TOOL =
  'inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-label-md font-medium text-on-surface hover:bg-surface-container disabled:opacity-40';

interface VersionEditorProps {
  resumeId: string;
  data: EditorVersionResponse;
  /** Set by this component: save what is pending, true when nothing is left. */
  flushRef: { current: () => Promise<boolean> };
  /** The roast finding the user came to fix, if any. */
  focusFindingId: string | null;
  onTailored: (result: TailorResponse) => void;
}

/** P3.1 — one version open: cards, live preview, undo/redo, autosave. */
export default function VersionEditor({
  resumeId,
  data,
  flushRef,
  focusFindingId,
  onTailored,
}: VersionEditorProps) {
  const [history, setHistory] = useState(() => createHistory(data.sections));
  const [status, setStatus] = useState<SaveStatus>('saved');
  const historyRef = useRef(history);
  const saverRef = useRef<Autosaver<ProfileSection[]> | null>(null);
  const hashRef = useRef(data.version.contentHash);

  useEffect(() => {
    const saver = createAutosaver<ProfileSection[]>({
      onStatus: setStatus,
      save: async (sections) => {
        const out = await saveVersion(resumeId, data.version.id, {
          sections,
          baseHash: hashRef.current,
        });
        if (out.result === 'saved') {
          hashRef.current = out.contentHash;
        }
        return out.result;
      },
    });
    saverRef.current = saver;
    flushRef.current = () => saver.flush();
    const warn = (event: BeforeUnloadEvent): void => {
      if (saver.hasUnsaved()) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      flushRef.current = async () => true;
      void saver.flush().then(() => {
        saver.dispose();
      });
    };
  }, [resumeId, data.version.id, flushRef]);

  /** The one way history moves: whatever changes the text is saved. */
  const move = (next: typeof history): void => {
    const changed = next.present !== historyRef.current.present;
    historyRef.current = next;
    setHistory(next);
    if (changed) saverRef.current?.change(next.present);
  };
  const edit: Edit = (change, mergeKey) => {
    const current = historyRef.current;
    move(pushHistory(current, change(current.present), mergeKey));
  };

  // On the window, not the editor: a button that disables itself after a
  // click drops focus to the page, and the shortcut must still work there.
  const moveRef = useRef(move);
  moveRef.current = move;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      // The app's history replaces the browser's per-field one.
      event.preventDefault();
      const step = key === 'y' || event.shiftKey ? redo : undo;
      moveRef.current(step(historyRef.current));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const sections = history.present;
  const badges = findingsBySection(
    sections,
    data.findings,
    data.contact.links.flatMap((l) => (l.label === null ? [] : [l.label])),
  );
  const improver = useSuggestion({
    resumeId,
    versionId: data.version.id,
    sections,
    save: () => flushRef.current(),
    apply: (itemId, original, text) =>
      edit((all) => {
        const at = locateBullet(all, itemId, original);
        return at ? setBullet(all, at.section, at.item, at.bullet, text) : all;
      }),
  });
  // A hidden section shows no bullets, so its suggestions come up here.
  const hiddenTargets = improver.suggestions.filter((s) => {
    const at = locateBullet(sections, s.targetRef, s.originalText);
    return at !== null && sections[at.section].hidden === true;
  });

  // "Fix this in the Improver" jumps to that bullet.
  const focused = data.findings.find((f) => f.id === focusFindingId);
  const target = focused ? bulletForFinding(sections, focused) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: jump once, when the version opens; typing must not pull focus back.
  useEffect(() => {
    if (!target) return;
    const box = [...document.querySelectorAll('textarea')].find(
      (t) => t.value === target.bullet,
    );
    box?.scrollIntoView({ block: 'center' });
    box?.focus({ preventScroll: true });
  }, [focusFindingId]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={TOOL}
          disabled={!canUndo(history)}
          onClick={() => move(undo(historyRef.current))}
        >
          <span className="material-symbols-outlined text-[16px]">undo</span>
          Undo
        </button>
        <button
          type="button"
          className={TOOL}
          disabled={!canRedo(history)}
          onClick={() => move(redo(historyRef.current))}
        >
          <span className="material-symbols-outlined text-[16px]">redo</span>
          Redo
        </button>
        <span role="status" className="text-body-sm text-on-surface-variant">
          {STATUS_TEXT[status]}
        </span>
        {status === 'error' && (
          <button
            type="button"
            className={TOOL}
            onClick={() => saverRef.current?.retry()}
          >
            Retry
          </button>
        )}
        <span className="text-body-sm text-on-surface-variant">
          Ctrl+B makes the selected words bold.
        </span>
      </div>

      <ExportPanel
        resumeId={resumeId}
        versionId={data.version.id}
        contact={data.contact}
        sections={sections}
        save={() => flushRef.current()}
      />

      {focused && (
        <div className="flex flex-col gap-1 rounded-lg border border-primary bg-primary-fixed/60 p-3 text-body-sm text-on-surface">
          {focused.quote !== '' && <p>“{focused.quote}”</p>}
          <p>{focused.reason}</p>
          {target ? (
            <button
              type="button"
              className="self-start text-label-md font-medium text-primary hover:underline disabled:opacity-40"
              disabled={
                improver.busy !== null || improver.suggestions.length > 0
              }
              onClick={() =>
                void improver.improve(target.itemId, target.bullet, focused.id)
              }
            >
              Fix this bullet with AI
            </button>
          ) : (
            <p className="text-on-surface-variant">
              This is not about a single bullet (or the line has changed), so
              edit it by hand below.
            </p>
          )}
        </div>
      )}

      <Workflows
        resumeId={resumeId}
        versionId={data.version.id}
        sections={sections}
        edit={edit}
        save={() => flushRef.current()}
        refreshCount={improver.reload}
        onTailored={onTailored}
      />

      {improver.limit !== null && (
        <p className="text-body-sm text-on-surface-variant">
          AI suggestions today: {improver.used} of {improver.limit}.
        </p>
      )}
      {improver.error !== null && (
        <p role="alert" className="text-body-sm text-error">
          {improver.error}
        </p>
      )}
      {improver.outdated && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          You edited a bullet, so its suggestion is out of date.
        </p>
      )}
      {improver.note !== null && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          {improver.note}
        </p>
      )}
      {hiddenTargets.map((s) => (
        <SuggestionCard key={s.id} suggestion={s} improver={improver} />
      ))}

      {badges.outdated > 0 && (
        <p className="text-body-sm text-on-surface-variant">
          {badges.outdated} finding{badges.outdated === 1 ? '' : 's'} from the
          last roast point at text that has since changed.
        </p>
      )}
      {badges.general.length > 0 && (
        <div className="flex flex-wrap items-start gap-2">
          <span className="text-label-md font-medium text-on-surface">
            Whole resume:
          </span>
          <FindingBadges findings={badges.general} />
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          {sections.map((section, index) => (
            <SectionCard
              // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id of their own; every field in the card is controlled.
              key={index}
              section={section}
              index={index}
              count={sections.length}
              findings={badges.sections[index] ?? []}
              edit={edit}
              improver={improver}
              name={data.contact.name}
            />
          ))}
          {sections.length === 0 && (
            <p className="text-body-md text-on-surface-variant">
              Every section is deleted. Undo brings them back.
            </p>
          )}
          <label className="flex items-center gap-2 text-body-sm text-on-surface">
            Add a section
            <select
              className={TOOL}
              value=""
              onChange={(e) => {
                const kind = ProfileSectionKindSchema.parse(e.target.value);
                edit((all) => addSection(all, kind));
              }}
            >
              <option value="" disabled>
                Choose…
              </option>
              {ProfileSectionKindSchema.options.map((kind) => (
                <option key={kind} value={kind}>
                  {SECTION_TITLES[kind]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="lg:sticky lg:top-4">
          <Preview contact={data.contact} sections={sections} />
        </div>
      </div>
    </div>
  );
}
