import {
  type HeadlineKind,
  type HeadlineResponse,
  isSummaryTitle,
  type ProfileSection,
  type SkillsCleanupSection,
  type TailorResponse,
} from '@tempercv/shared';
import { useState } from 'react';
import { getSkillsCleanup, tailorResume, writeHeadline } from '../../api';
import { applyCleanup, setSummary } from '../../lib/editor/ops';
import type { Edit } from './SectionCard';

const BOX =
  'flex flex-col gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-body-sm text-on-surface';
const BUTTON =
  'rounded-lg border border-outline-variant px-3 py-1.5 text-label-md font-medium text-on-surface hover:bg-surface-container disabled:opacity-40';
const LINK =
  'text-label-md font-medium text-primary hover:underline disabled:opacity-40';

interface WorkflowsProps {
  resumeId: string;
  versionId: string;
  sections: ProfileSection[];
  edit: Edit;
  /** Save what is pending; false when the server could not take it. */
  save: () => Promise<boolean>;
  /** Read today's suggestion count again. */
  refreshCount: () => Promise<void>;
  onTailored: (result: TailorResponse) => void;
}

type Draft = HeadlineResponse & { kind: HeadlineKind; previous: string[] };

/**
 * P3.5 — skills cleanup, headline or summary, tailor for a job. Nothing
 * changes the resume until the user says so; tailoring makes a new version.
 */
export default function Workflows({
  resumeId,
  versionId,
  sections,
  edit,
  save,
  refreshCount,
  onTailored,
}: WorkflowsProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleanup, setCleanup] = useState<SkillsCleanupSection[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState(false);
  const [jdText, setJdText] = useState('');

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      if (!(await save())) {
        throw new Error('Save your changes before asking for this.');
      }
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      await refreshCount();
    }
  };

  const write = (kind: HeadlineKind, previous: string[]) =>
    run('headline', async () => {
      const out = await writeHeadline(resumeId, versionId, { kind, previous });
      setDraft({ ...out, kind, previous });
    });

  return (
    <section aria-label="More tools" className={BOX}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={busy !== null}
          onClick={() =>
            void run('skills', async () => {
              const out = await getSkillsCleanup(resumeId, versionId);
              setCleanup(out.sections);
            })
          }
        >
          Clean up skills
        </button>
        {(['summary', 'headline'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            className={BUTTON}
            disabled={busy !== null}
            onClick={() => void write(kind, [])}
          >
            Write a {kind}
          </button>
        ))}
        <button
          type="button"
          className={BUTTON}
          disabled={busy !== null}
          onClick={() => setAsking((v) => !v)}
        >
          Tailor for a job
        </button>
      </div>

      {busy !== null && <p role="status">Working…</p>}
      {error !== null && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}

      {cleanup !== null && cleanup.length === 0 && (
        <p role="status">Your skills need no cleanup.</p>
      )}
      {cleanup?.map((c) => {
        const current =
          JSON.stringify(sections[c.section]) === JSON.stringify(c.before);
        return (
          <div
            key={c.section}
            className="flex flex-col gap-2 border-outline-variant border-t pt-3"
          >
            <strong>{c.before.title}</strong>
            {c.changes.length > 0 && (
              <>
                <ul className="list-disc pl-5">
                  {c.changes.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
                <div className="rounded-lg bg-surface-container p-3">
                  {c.after.items.map((item) => (
                    <div key={item.id}>
                      {item.heading !== null && <p>{item.heading}</p>}
                      {item.subheading !== null && <p>{item.subheading}</p>}
                      {item.bullets.map((b) => (
                        <p key={b}>{b}</p>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
            {c.unproven.length > 0 && (
              <p>
                <strong>Do you actually know this?</strong> No project, role or
                repository shows: {c.unproven.join(', ')}. Keep only what you
                can explain in an interview.
              </p>
            )}
            {c.changes.length > 0 && (
              <div className="flex gap-3">
                <button
                  type="button"
                  className={LINK}
                  disabled={!current}
                  title={current ? undefined : 'This section has changed'}
                  onClick={() => {
                    edit((all) =>
                      applyCleanup(all, c.section, c.before, c.after),
                    );
                    setCleanup(null);
                  }}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className={LINK}
                  onClick={() => setCleanup(null)}
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        );
      })}

      {draft !== null && (
        <div className="flex flex-col gap-2 border-outline-variant border-t pt-3">
          <p className="text-body-md">{draft.text}</p>
          {sections
            .filter((s) => isSummaryTitle(s.title))
            .slice(0, 1)
            .map((s) => (
              <p key={s.title} className="text-on-surface-variant">
                Accepting replaces your “{s.title}” section:{' '}
                {s.items.flatMap((i) => [i.heading, ...i.bullets]).join(' ')}
              </p>
            ))}
          {draft.factsUsed.length > 0 && (
            <details>
              <summary className="cursor-pointer">Facts used</summary>
              <ul className="list-disc pl-5">
                {draft.factsUsed.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex gap-3">
            <button
              type="button"
              className={LINK}
              disabled={busy !== null}
              onClick={() => {
                edit((all) => setSummary(all, draft.text));
                setDraft(null);
              }}
            >
              Accept
            </button>
            <button
              type="button"
              className={LINK}
              disabled={busy !== null}
              onClick={() => setDraft(null)}
            >
              Reject
            </button>
            <button
              type="button"
              className={LINK}
              disabled={busy !== null}
              onClick={() =>
                void write(
                  draft.kind,
                  [...draft.previous, draft.text].slice(-5),
                )
              }
            >
              Try another
            </button>
          </div>
        </div>
      )}

      {asking && (
        <div className="flex flex-col gap-2 border-outline-variant border-t pt-3">
          <textarea
            aria-label="Job description"
            placeholder="Paste the job description"
            rows={6}
            maxLength={20_000}
            className="w-full rounded border border-outline-variant px-2 py-1 text-body-md"
            value={jdText}
            onChange={(e) => setJdText(e.target.value)}
          />
          <p>
            This makes a new version with your most relevant projects and
            bullets first. The explanation uses 1 of today's suggestions.
          </p>
          <button
            type="button"
            className={`${BUTTON} self-start`}
            disabled={busy !== null || jdText.trim() === ''}
            onClick={() =>
              void run('tailor', async () => {
                onTailored(await tailorResume(resumeId, versionId, jdText));
              })
            }
          >
            Make tailored version
          </button>
        </div>
      )}
    </section>
  );
}
