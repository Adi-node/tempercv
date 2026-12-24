import type {
  ProfileSection,
  RoastFindingResponse,
  RoastProgress,
  RoastProgressEvent,
  RoastReportResponse,
  Tone,
} from '@tempercv/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getRoastRun, setRoastTone, startRoast } from '../api';
import {
  categoryLabel,
  findingWording,
  matchQuoteLine,
  ratingBadge,
  roastPaneLines,
  roastPaneModel,
  roastStages,
  runWording,
  severityChip,
  toneAvailable,
} from '../lib/roast';
import UncheckedSources from './UncheckedSources';

/**
 * P2.8 — the Roast panel, from the Stitch screens "TemperCV — Roast
 * Setup", "Roast Progress" and "Roast Report" (project "TemperCV P2
 * Roast UI", the P1 design system). One state machine, three looks:
 *
 *   setup    — tone + optional JD ("Optionally paste a job
 *              description and choose a tone").
 *   running  — the SSE stage stream ("Watch progress stream in:
 *              formatting, GitHub, then each section").
 *   report   — verdict, four code-computed ratings, top 3 problems,
 *              what is working, the full findings — a click
 *              highlights the exact line, and the Improver link is an
 *              honest stub (P3 builds the jump).
 *
 * Tone changes wording only: the stored rewrites ship beside the
 * neutral text, the picker never re-runs the analysis, and a missing
 * rewrite falls back to the honest wording with a note.
 */

type PanelState =
  | { kind: 'setup' }
  | { kind: 'startError'; message: string }
  | {
      kind: 'running';
      runId: string;
      progress: RoastProgress | null;
      tone: Tone;
    }
  | {
      kind: 'failed';
      message: string;
      /** restart = POST a fresh roast; reload = the report fetch failed. */
      retry: 'restart' | 'reload';
      runId: string | null;
      tone: Tone;
    }
  | {
      kind: 'report';
      runId: string;
      report: RoastReportResponse;
      tone: Tone;
      cached: boolean;
    };

interface RoastPanelProps {
  resumeId: string;
  sections: ProfileSection[];
  onBack: () => void;
}

const TONES: Array<{ value: Tone; label: string; hint: string }> = [
  {
    value: 'gentle',
    label: 'Gentle',
    hint: 'Kind but clear. Problems, softly said.',
  },
  {
    value: 'honest',
    label: 'Honest',
    hint: 'The unvarnished truth. The default.',
  },
  { value: 'savage', label: 'Savage', hint: 'Brutally frank. Still useful.' },
];

export default function RoastPanel({
  resumeId,
  sections,
  onBack,
}: RoastPanelProps) {
  const [state, setState] = useState<PanelState>({ kind: 'setup' });
  const [formTone, setFormTone] = useState<Tone>('honest');
  const [jdText, setJdText] = useState('');
  const [toneBusy, setToneBusy] = useState(false);
  const [toneError, setToneError] = useState<string | null>(null);
  const [selectedFinding, setSelectedFinding] = useState<string | null>(null);
  const [improverNote, setImproverNote] = useState(false);

  const paneModel = useMemo(() => roastPaneModel(sections), [sections]);
  const paneLines = useMemo(() => roastPaneLines(paneModel), [paneModel]);
  const sectionTitles = useMemo(() => sections.map((s) => s.title), [sections]);

  /** Start (or join) the roast; a cached run renders its report at once. */
  const starting = useRef(false);
  const onStart = useCallback((): void => {
    // One click, one request: a double click must not start two.
    if (starting.current) return;
    starting.current = true;
    void (async () => {
      const result = await startRoast(resumeId, {
        tone: formTone,
        jdText: jdText.trim() === '' ? null : jdText.trim(),
      });
      starting.current = false;
      if (!result.ok) {
        setState({ kind: 'startError', message: result.message });
        return;
      }
      const { run, progress, report } = result.data;
      if (run.status === 'complete' && report) {
        setSelectedFinding(null);
        setState({
          kind: 'report',
          runId: run.id,
          report,
          tone: formTone,
          cached: run.cached === true,
        });
        return;
      }
      if (run.status === 'running') {
        setState({
          kind: 'running',
          runId: run.id,
          progress: progress ?? null,
          tone: formTone,
        });
        return;
      }
      // No route returns a failed run at start, but honesty costs one line.
      setState({
        kind: 'failed',
        message: 'The roast could not be started. Please try again.',
        retry: 'restart',
        runId: null,
        tone: formTone,
      });
    })();
  }, [resumeId, formTone, jdText]);

  /** Load one run's report (after the stream ends, or a retry). */
  const loadReport = useCallback(
    async (runId: string, tone: Tone): Promise<void> => {
      try {
        const run = await getRoastRun(resumeId, runId);
        if (run?.report) {
          setSelectedFinding(null);
          setState({
            kind: 'report',
            runId,
            report: run.report,
            tone,
            cached: false,
          });
          return;
        }
        setState({
          kind: 'failed',
          message: 'The roast run could not be found.',
          retry: 'restart',
          runId: null,
          tone,
        });
      } catch {
        setState({
          kind: 'failed',
          message: 'The roast finished, but its report could not be loaded.',
          retry: 'reload',
          runId,
          tone,
        });
      }
    },
    [resumeId],
  );

  /**
   * The progress stream. The server sends one event per stage change
   * and closes on the run's terminal state; the client mirrors that.
   * A dropped connection auto-reconnects and progress resumes by
   * itself (the same contract as the evidence stream).
   */
  const runningRunId = state.kind === 'running' ? state.runId : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream's identity is (resumeId, runId); `tone` is fixed for the whole run and read once at open, and state updates below never need to reopen it.
  useEffect(() => {
    if (runningRunId === null) {
      return;
    }
    // The tone is fixed for the whole run; capture it once at stream
    // open (the deps below deliberately never include it).
    const openedWith: Tone = state.kind === 'running' ? state.tone : 'honest';
    const source = new EventSource(
      `/api/resumes/${resumeId}/roast/${runningRunId}/events`,
    );

    source.addEventListener('progress', (event) => {
      const payload = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as RoastProgressEvent;
      if (payload.run.status === 'running' && payload.progress !== undefined) {
        setState((prev) =>
          prev.kind === 'running'
            ? { ...prev, progress: payload.progress ?? null }
            : prev,
        );
        return;
      }
      if (payload.run.status === 'complete') {
        // The engine still holds the run while the requested tone's
        // rewrite lands — keep streaming; the bare complete event (no
        // progress detail) is the true end.
        if (payload.progress !== undefined) {
          setState((prev) =>
            prev.kind === 'running'
              ? { ...prev, progress: payload.progress ?? null }
              : prev,
          );
          return;
        }
        source.close();
        void loadReport(runningRunId, openedWith);
        return;
      }
      // failed — the engine's honest line (or the interrupted one).
      source.close();
      setState({
        kind: 'failed',
        message: payload.message,
        retry: 'restart',
        runId: null,
        tone: openedWith,
      });
    });

    source.onerror = () => {
      // Reconnect is automatic while the run is alive; a stream the
      // server already closed (handled above) needs nothing here.
    };

    return () => {
      source.close();
    };
  }, [resumeId, runningRunId, loadReport]);

  /** The report's tone switch — wording only, the analysis stays. */
  const onTonePick = useCallback(
    (next: Tone): void => {
      // Picking the current tone again retries a rewrite that failed.
      if (
        state.kind !== 'report' ||
        toneBusy ||
        (next === state.tone &&
          (next === 'honest' || toneAvailable(state.report, next)))
      ) {
        return;
      }
      setToneError(null);
      if (next === 'honest') {
        setState({ ...state, tone: 'honest' });
        return;
      }
      void (async () => {
        setToneBusy(true);
        const result = await setRoastTone(resumeId, state.runId, next);
        setToneBusy(false);
        if (result.ok && result.data.report) {
          setState({
            ...state,
            report: result.data.report,
            tone: next,
          });
          return;
        }
        setToneError(
          result.ok
            ? 'The tone rewrite could not be read — the honest wording stands.'
            : result.message,
        );
      })();
    },
    [state, resumeId, toneBusy],
  );

  if (state.kind === 'setup' || state.kind === 'startError') {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12 md:py-16">
        <section className="flex flex-col items-center gap-2 text-center">
          <p className="text-label-md font-medium tracking-[0.06em] text-primary">
            RESUME ROAST
          </p>
          <h1 className="text-headline-lg font-semibold text-on-surface">
            Roast your resume
          </h1>
          <p className="max-w-xl text-body-lg text-on-surface-variant">
            An honest diagnosis, line by line. The roast never rewrites — fixes
            live in the Improver.
          </p>
        </section>

        <section className="flex flex-col gap-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
          <h2 className="text-headline-sm font-semibold text-on-surface">
            Choose your tone
          </h2>
          <div className="flex flex-wrap gap-3">
            {TONES.map(({ value, label, hint }) => {
              const selected = value === formTone;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setFormTone(value);
                  }}
                  className={`inline-flex items-center gap-2 rounded-full border px-4 py-2.5 text-left text-body-md font-medium transition-colors duration-150 ${
                    selected
                      ? 'border-primary bg-primary-fixed text-on-surface'
                      : 'border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span
                    className={`material-symbols-outlined text-[18px] text-primary ${selected ? '' : 'hidden'}`}
                  >
                    check
                  </span>
                  <span>
                    {label} — {hint}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
          <label
            htmlFor="roast-jd"
            className="text-headline-sm font-semibold text-on-surface"
          >
            Job description (optional)
          </label>
          <textarea
            id="roast-jd"
            rows={5}
            value={jdText}
            onChange={(e) => {
              setJdText(e.target.value);
            }}
            placeholder="Paste the job posting to roast against it…"
            className="w-full resize-y rounded-lg border border-outline-variant bg-surface p-3.5 text-body-md text-on-surface transition-colors duration-150 placeholder:text-outline focus:border-primary focus:outline-none"
          />
          <div className="flex items-start gap-2 text-body-sm text-on-surface-variant">
            <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px]">
              info
            </span>
            <p>
              Adds keyword gaps and lines that do not help for this job. A
              keyword match is not an ATS score.
            </p>
          </div>
        </section>

        <section className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={onStart}
            className="rounded-lg bg-primary px-6 py-3 text-label-lg font-medium text-on-primary transition-colors duration-150 hover:bg-on-primary-fixed-variant"
          >
            Start the roast
          </button>
          <p className="text-body-sm text-on-surface-variant">
            3 roasts per day — cached results are always free.
          </p>
        </section>

        {state.kind === 'startError' && (
          <p className="text-body-md text-error">{state.message}</p>
        )}

        <div className="flex items-center gap-2 text-body-sm text-on-surface-variant">
          <span className="material-symbols-outlined shrink-0 text-[18px]">
            lock
          </span>
          <p>Contact details are masked before anything leaves this app.</p>
        </div>

        <button
          type="button"
          onClick={onBack}
          className="self-start text-body-md font-medium text-on-surface-variant transition-colors duration-150 hover:text-on-surface"
        >
          ← Back to your profile
        </button>
      </main>
    );
  }

  if (state.kind === 'running' || state.kind === 'failed') {
    const rows = roastStages(
      sectionTitles,
      state.kind === 'running' ? state.progress : null,
      state.tone,
    );
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12 md:py-16">
        <section className="flex flex-col items-center gap-2 text-center">
          <p className="text-label-md font-medium tracking-[0.06em] text-primary">
            RESUME ROAST
          </p>
          <h1 className="text-headline-lg font-semibold text-on-surface">
            {state.kind === 'running'
              ? 'Roasting your resume…'
              : 'The roast stopped.'}
          </h1>
          <p className="max-w-xl text-body-lg text-on-surface-variant">
            {state.kind === 'running'
              ? 'Runs in stages — usually done in under a minute.'
              : state.message}
          </p>
        </section>

        {state.kind === 'running' && (
          <>
            <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
              <ul className="divide-y divide-outline-variant/40">
                {rows.map((row) => (
                  <li
                    key={row.key}
                    className="flex items-center justify-between py-3.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex items-center gap-3.5">
                      {row.state === 'done' ? (
                        <span className="material-symbols-outlined text-[20px] text-primary">
                          check_circle
                        </span>
                      ) : row.state === 'active' ? (
                        <span className="flex h-5 w-5 items-center justify-center">
                          <span className="h-2.5 w-2.5 animate-pulse-dot rounded-full bg-primary" />
                        </span>
                      ) : (
                        <span className="material-symbols-outlined text-[20px] text-outline-variant">
                          radio_button_unchecked
                        </span>
                      )}
                      <span
                        className={`text-body-md font-medium ${
                          row.state === 'active'
                            ? 'text-primary'
                            : row.state === 'done'
                              ? 'text-on-surface'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        {row.label}
                      </span>
                    </div>
                    <span
                      className={`text-label-md font-medium ${
                        row.state === 'active' ? 'text-primary' : 'text-outline'
                      }`}
                    >
                      {row.state === 'active'
                        ? 'Working…'
                        : row.state === 'done'
                          ? 'Done'
                          : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <div className="flex items-start gap-2 px-1 text-body-sm text-on-surface-variant">
              <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px]">
                info
              </span>
              <p>
                All sections run together under one shared free-tier budget — a
                busy minute simply waits. Nothing is lost.
              </p>
            </div>
            <button
              type="button"
              disabled
              className="self-start rounded-lg border border-outline-variant px-5 py-2.5 text-label-lg font-medium text-outline"
            >
              Roast in progress…
            </button>
          </>
        )}

        {state.kind === 'failed' && (
          <section className="flex flex-col items-start gap-4">
            <button
              type="button"
              onClick={
                state.retry === 'reload' && state.runId !== null
                  ? () => {
                      void loadReport(state.runId as string, state.tone);
                    }
                  : () => {
                      setState({ kind: 'setup' });
                    }
              }
              className="rounded-lg bg-primary px-6 py-3 text-label-lg font-medium text-on-primary transition-colors duration-150 hover:bg-on-primary-fixed-variant"
            >
              {state.retry === 'reload'
                ? 'Load the report'
                : 'Start the roast again'}
            </button>
            <button
              type="button"
              onClick={onBack}
              className="self-start text-body-md font-medium text-on-surface-variant transition-colors duration-150 hover:text-on-surface"
            >
              ← Back to your profile
            </button>
          </section>
        )}
      </main>
    );
  }

  // state.kind === 'report'
  const { report, tone, cached } = state;
  const wording = runWording(report, tone);
  const topFindings = report.topFindingIds
    .map((id) => report.findings.find((f) => f.id === id))
    .filter((f): f is RoastFindingResponse => f !== undefined);
  const selected =
    report.findings.find((f) => f.id === selectedFinding) ?? null;
  const highlightIndex =
    selected !== null ? matchQuoteLine(selected.quote, paneLines) : -1;
  let flatIndex = -1;

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 pt-8 pb-12 md:px-8">
      <div className="mb-6 flex flex-col gap-4">
        <UncheckedSources resumeId={resumeId} />
        <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-col gap-1.5">
            <p className="text-label-md font-medium tracking-[0.06em] text-on-surface-variant">
              RESUME ROAST
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-headline-md font-semibold text-on-surface">
                The roast is ready
              </h1>
              {cached && (
                <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 text-label-md font-medium text-on-surface-variant">
                  Cached — free
                </span>
              )}
            </div>
          </div>
          <div className="inline-flex items-center self-start rounded-full border border-outline-variant bg-surface-container p-1">
            {TONES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={value === tone}
                disabled={toneBusy}
                onClick={() => {
                  onTonePick(value);
                }}
                className={`rounded-full px-3.5 py-1.5 text-label-md font-medium transition-colors duration-150 ${
                  value === tone
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-variant hover:text-on-surface'
                } ${toneBusy ? 'cursor-not-allowed opacity-60' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="text-body-sm text-on-surface-variant">
          Tone changes the wording — never the analysis.
          {toneBusy && ' Rewording…'}
        </p>
        {toneError !== null && (
          <p className="text-body-sm text-error">{toneError}</p>
        )}
        {tone !== 'honest' && !toneAvailable(report, tone) && (
          <p className="text-body-sm text-on-surface-variant">
            The {tone} rewrite could not be stored — the honest wording stands.
          </p>
        )}
      </div>

      <div className="flex flex-col items-start gap-6 lg:flex-row lg:gap-8">
        <div className="flex w-full flex-col gap-8 lg:w-[58%]">
          <section className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
            <p className="text-label-md font-medium tracking-[0.04em] text-on-surface-variant">
              VERDICT
            </p>
            <p className="text-body-lg text-on-surface">{wording.verdict}</p>
          </section>

          <section className="flex flex-col gap-2.5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ['Impact', report.ratings.impact],
                  ['Clarity', report.ratings.clarity],
                  ['Relevance', report.ratings.relevance],
                  ['Structure', report.ratings.structure],
                ] as Array<[string, RoastReportResponse['ratings']['impact']]>
              ).map(([name, level]) => {
                const badge = ratingBadge(level);
                return (
                  <div
                    key={name}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
                  >
                    <span className="text-label-md font-medium tracking-[0.01em] text-on-surface-variant">
                      {name}
                    </span>
                    <span
                      className={`inline-flex items-center self-start rounded-full px-2.5 py-0.5 text-label-md font-medium ${badge.classes}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="text-body-sm text-on-surface-variant">
              Computed from the findings by code — the AI never picks them.
            </p>
          </section>

          {topFindings.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-headline-sm font-semibold text-on-surface">
                Top 3 problems
              </h2>
              <div className="divide-y divide-outline-variant/40 rounded-xl border border-outline-variant bg-surface-container-lowest">
                {topFindings.map((finding) => {
                  const chip = severityChip(finding.severity);
                  const text = findingWording(finding, tone);
                  return (
                    <button
                      key={finding.id}
                      type="button"
                      onClick={() => {
                        setSelectedFinding(finding.id);
                      }}
                      className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors duration-150 hover:bg-surface-container-low/60"
                    >
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-label-md font-medium ${chip.classes}`}
                      >
                        {chip.label}
                      </span>
                      <span className="text-body-md text-on-surface">
                        {text.reason}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-3 rounded-xl border border-tertiary-fixed bg-tertiary-fixed/40 p-6">
            <p className="text-label-md font-medium tracking-[0.04em] text-on-tertiary-fixed-variant">
              WHAT IS WORKING
            </p>
            {wording.strengths.length === 0 ? (
              <p className="text-body-md text-on-surface">
                No separate strengths were listed for this report.
              </p>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {wording.strengths.map((strength) => (
                  <li
                    key={strength}
                    className="flex items-start gap-2.5 text-body-md text-on-surface"
                  >
                    <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px] text-on-tertiary-fixed-variant">
                      check_circle
                    </span>
                    <span>{strength}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-body-sm text-on-surface-variant">
              What the report does not flag — the honest absences.
            </p>
          </section>

          <section className="flex flex-col gap-4">
            <h2 className="text-headline-sm font-semibold text-on-surface">
              All findings
            </h2>
            {report.findings.length === 0 ? (
              <div className="rounded-xl border border-tertiary-fixed bg-tertiary-fixed/40 p-6 text-body-md text-on-surface">
                Nothing is wrong. The report is empty because nothing was
                flagged — the honest answer for a clean resume.
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {report.findings.map((finding) => {
                  const chip = severityChip(finding.severity);
                  const text = findingWording(finding, tone);
                  const isSelected = finding.id === selectedFinding;
                  return (
                    // The card body is a real button ("Click a finding to
                    // highlight its line"); the Improver link sits OUTSIDE
                    // it — no nested interactive elements, ever.
                    <article
                      key={finding.id}
                      className={`flex flex-col gap-4 rounded-xl border p-6 transition-colors duration-150 ${
                        isSelected
                          ? 'border-primary bg-primary-fixed/60'
                          : 'border-outline-variant bg-surface-container-lowest'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFinding(finding.id);
                        }}
                        className={`flex flex-col gap-4 rounded-lg text-left transition-colors duration-150 ${
                          isSelected ? '' : 'hover:bg-surface-container-low/60'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-label-md font-medium ${chip.classes}`}
                          >
                            {chip.label}
                          </span>
                          <span className="text-label-md font-medium tracking-[0.01em] text-on-surface-variant">
                            {categoryLabel(finding.category)}
                          </span>
                        </div>
                        <p className="text-body-md text-on-surface">
                          {text.reason}
                        </p>
                        {finding.quote !== '' && (
                          <div className="rounded-lg border-l-[3px] border-primary bg-surface-container-low px-3.5 py-2.5 text-body-sm font-medium text-on-surface">
                            {finding.quote}
                          </div>
                        )}
                        {finding.quote === '' && (
                          <p className="text-body-sm text-on-surface-variant">
                            No single line — this finding is about the resume as
                            a whole.
                          </p>
                        )}
                      </button>
                      <div className="flex flex-col justify-between gap-3 pt-1 sm:flex-row sm:items-center">
                        <div className="flex items-center gap-2 text-body-sm text-on-surface-variant">
                          <span className="material-symbols-outlined shrink-0 text-[18px]">
                            build
                          </span>
                          <span>{text.fixDirection}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setImproverNote(true);
                          }}
                          className="self-end whitespace-nowrap text-body-sm font-medium text-primary transition-colors duration-150 hover:text-on-primary-fixed-variant sm:self-auto"
                        >
                          Fix this in the Improver →
                        </button>
                      </div>
                    </article>
                  );
                })}
                {improverNote && (
                  <p className="rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-3 text-body-sm text-on-surface-variant">
                    The Improver opens in Phase 3 — from there, this finding
                    jumps straight to its bullet.
                  </p>
                )}
              </div>
            )}
          </section>
        </div>

        <aside className="flex w-full flex-col gap-3 lg:sticky lg:top-24 lg:w-[42%]">
          <div className="flex flex-col gap-5 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
            <div className="flex flex-col gap-1 border-b border-surface-container pb-4">
              <h2 className="text-headline-sm font-semibold text-on-surface">
                Your resume
              </h2>
              <p className="text-body-sm text-on-surface-variant">
                Click a finding to see its line here.
              </p>
            </div>
            <div className="flex flex-col gap-5">
              {paneModel.map((section) => (
                <div
                  key={`${section.title}-${section.lines[0]}`}
                  className="flex flex-col gap-1.5"
                >
                  {section.lines.map((line) => {
                    flatIndex += 1;
                    const highlighted = flatIndex === highlightIndex;
                    return (
                      <p
                        key={`${section.title}-${flatIndex}-${line}`}
                        className={
                          highlighted
                            ? 'rounded-r-md border-l-[3px] border-primary bg-primary-fixed px-2.5 py-1.5 text-body-md font-medium text-on-surface'
                            : 'px-2.5 py-1 text-body-md text-on-surface'
                        }
                      >
                        {line}
                      </p>
                    );
                  })}
                </div>
              ))}
            </div>
            {selected !== null &&
              highlightIndex === -1 &&
              selected.quote !== '' && (
                <p className="text-body-sm text-on-surface-variant">
                  This finding&apos;s line could not be located in the stored
                  resume — nothing is highlighted.
                </p>
              )}
          </div>
          <p className="px-1 text-body-sm text-on-surface-variant">
            The Improver (next up) fixes these findings one bullet at a time.
          </p>
          <button
            type="button"
            onClick={onBack}
            className="self-start px-1 text-body-md font-medium text-on-surface-variant transition-colors duration-150 hover:text-on-surface"
          >
            ← Back to your profile
          </button>
        </aside>
      </div>
    </main>
  );
}
