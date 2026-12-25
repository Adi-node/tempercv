import type {
  EvidenceItem,
  EvidenceStatus,
  EvidenceStatusResponse,
  ResumeProfileResponse,
} from '@tempercv/shared';
import { roastSections } from '@tempercv/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getEvidence, getResumeProfile, refreshEvidence } from '../api';
import { allEvidenceTerminal } from '../lib/format';
import EvidencePanel from './EvidencePanel';
import Editor from './editor/Editor';
import ProfileCard from './ProfileCard';
import RoastPanel from './RoastPanel';

interface ResumeViewProps {
  resumeId: string;
  /** From the upload response; the read path carries no title while pending. */
  initialTitle: string;
  onUploadAnother: () => void;
}

/** The profile read path is polled at this cadence while extraction runs. */
const PROFILE_POLL_MS = 2000;

/**
 * P1.7 — the resume view, from the Stitch screen "TemperCV — Resume
 * View". Two async streams converge here, exactly as the blueprint
 * describes the foundation: "An LLM turns the text into the Resume
 * Profile" (polled on the read path) and "Links … are detected and
 * fetched in the background, with progress shown to the user" (the
 * SSE status stream). Both report honestly: a failure renders its
 * message and blocks nothing.
 */
export default function ResumeView({
  resumeId,
  initialTitle,
  onUploadAnother,
}: ResumeViewProps) {
  const [profile, setProfile] = useState<ResumeProfileResponse | null>(null);
  const [profileGone, setProfileGone] = useState(false);
  const [evidenceStatus, setEvidenceStatus] = useState<EvidenceStatus | null>(
    null,
  );
  const [items, setItems] = useState<EvidenceItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  // Bumped by the Refresh button to tear down and reopen the SSE stream.
  const [streamEpoch, setStreamEpoch] = useState(0);
  // True once the current stream reached its terminal status map.
  const rowsLoadedFor = useRef<string | null>(null);
  // P2.8 — the view toggle: the profile (P1.7) or the roast panel.
  const [view, setView] = useState<'profile' | 'roast' | 'edit'>('profile');
  // "Fix this in the Improver": the finding the editor opens on.
  const [fixFinding, setFixFinding] = useState<string | null>(null);
  // Bumped on leaving the editor so the profile is read again.
  const [profileEpoch, setProfileEpoch] = useState(0);

  /**
   * Profile polling: read GET /api/resumes/:id until the status leaves
   * 'pending'. 'ready' renders the card; 'failed' renders the API's own
   * human sentence — never a gloss.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: profileEpoch is the signal to read the profile again after editing.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async (): Promise<void> => {
      let data: ResumeProfileResponse | null;
      try {
        data = await getResumeProfile(resumeId);
      } catch {
        if (!cancelled) {
          timer = setTimeout(poll, PROFILE_POLL_MS);
        }
        return;
      }
      if (cancelled) {
        return;
      }
      if (data === null) {
        setProfileGone(true);
        return;
      }
      setProfile(data);
      if (data.resume.profileStatus === 'pending') {
        timer = setTimeout(poll, PROFILE_POLL_MS);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [resumeId, profileEpoch]);

  /** Fetch the finished rows once, keyed by the status map that earned them. */
  const loadRows = useCallback(
    async (status: EvidenceStatus | null): Promise<void> => {
      const key = JSON.stringify(status);
      if (rowsLoadedFor.current === key) {
        return;
      }
      rowsLoadedFor.current = key;
      try {
        const data = await getEvidence(resumeId);
        if (data !== null) {
          setItems(data.items);
        }
      } catch {
        // Keep whatever rows are on screen; the Refresh button retries.
      }
    },
    [resumeId],
  );

  /**
   * The evidence SSE stream. The server sends one status event per
   * change and ends the stream when every source is terminal; the
   * client mirrors that (allEvidenceTerminal) by closing its side and
   * fetching the finished rows. If the connection drops mid-fetch the
   * browser's EventSource auto-reconnects and the server re-sends the
   * current map — progress resumes by itself.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: streamEpoch is the Refresh button's signal to tear this stream down and open a new one; the effect body deliberately reads nothing from it.
  useEffect(() => {
    let closed = false;
    const source = new EventSource(`/api/resumes/${resumeId}/evidence/events`);

    source.addEventListener('status', (event) => {
      const payload = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as EvidenceStatusResponse;
      if (payload.evidenceStatus !== null) {
        setEvidenceStatus(payload.evidenceStatus);
      }
      if (allEvidenceTerminal(payload.evidenceStatus)) {
        closed = true;
        source.close();
        void loadRows(payload.evidenceStatus);
      }
    });

    source.onerror = () => {
      // Reconnect is automatic while pending; nothing to decide here.
      // A stream that ended while terminal is closed above already.
      if (closed) {
        source.close();
      }
    };

    return () => {
      source.close();
    };
  }, [resumeId, streamEpoch, loadRows]);

  /** The blueprint's ONLY re-fetch path: the user clicked Refresh. */
  const onRefresh = useCallback((): void => {
    void (async () => {
      const fresh = await refreshEvidence(resumeId);
      if (fresh === null) {
        // Honest, non-blocking: the old rows stay on screen.
        setEvidenceStatus((prev) => ({
          github: prev?.github ?? {
            state: 'failed',
            message: 'The evidence check could not be started.',
          },
          leetcode: prev?.leetcode ?? {
            state: 'failed',
            message: 'The evidence check could not be started.',
          },
          codeforces: prev?.codeforces ?? {
            state: 'failed',
            message: 'The evidence check could not be started.',
          },
        }));
        return;
      }
      setItems([]);
      rowsLoadedFor.current = null;
      setRefreshing(true);
      if (fresh.evidenceStatus !== null) {
        setEvidenceStatus(fresh.evidenceStatus);
      }
      // Reopen the progress stream for the fresh fetch.
      setStreamEpoch((epoch) => epoch + 1);
    })();
  }, [resumeId]);

  /** A refresh cycle ends when the new status map goes terminal. */
  useEffect(() => {
    if (refreshing && allEvidenceTerminal(evidenceStatus)) {
      setRefreshing(false);
    }
  }, [refreshing, evidenceStatus]);

  const status = profile?.resume.profileStatus ?? 'pending';
  const title = profile?.resume.title ?? initialTitle;

  if (view === 'edit') {
    return (
      <Editor
        resumeId={resumeId}
        focusFindingId={fixFinding}
        onBack={() => {
          setFixFinding(null);
          setProfileEpoch((epoch) => epoch + 1);
          setView('profile');
        }}
      />
    );
  }

  if (view === 'roast') {
    // The button below is disabled until the profile is ready, so this
    // view opens with real sections; the fallback keeps it honest if
    // the profile read has not landed yet.
    return (
      <RoastPanel
        resumeId={resumeId}
        sections={roastSections(profile?.profile?.sections ?? [])}
        onBack={() => {
          setView('profile');
        }}
        onFix={(findingId) => {
          setFixFinding(findingId);
          setView('edit');
        }}
      />
    );
  }

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 pt-8 pb-12 md:px-8">
      <div className="flex flex-col gap-4 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-headline-lg font-semibold text-on-surface">
            {title}
          </h1>
          <span className="text-body-sm text-on-surface-variant">
            Uploaded just now
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => {
              setView('roast');
            }}
            disabled={status !== 'ready'}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-label-lg font-medium text-on-primary transition-colors duration-150 hover:bg-on-primary-fixed-variant disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="material-symbols-outlined text-[18px]">
              local_fire_department
            </span>
            <span>Roast this resume</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setView('edit');
            }}
            disabled={status !== 'ready'}
            className="inline-flex items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2 text-label-lg font-medium text-on-surface transition-colors duration-150 hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="material-symbols-outlined text-[18px] text-on-surface-variant">
              edit
            </span>
            <span>Edit resume</span>
          </button>
          <button
            type="button"
            onClick={onUploadAnother}
            className="inline-flex items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2 text-label-lg font-medium text-on-surface transition-colors duration-150 hover:bg-surface-container"
          >
            <span className="material-symbols-outlined text-[18px] text-on-surface-variant">
              upload_file
            </span>
            <span>Upload another</span>
          </button>
        </div>
      </div>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-3">
        {profileGone ? (
          <div className="flex items-center gap-3">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-error" />
            <span className="text-label-lg font-medium text-on-surface">
              This resume could not be found.
            </span>
          </div>
        ) : status === 'pending' ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex h-2.5 w-2.5 animate-pulse-dot rounded-full bg-primary" />
            <span className="text-label-lg font-medium text-on-surface">
              Building your profile…
            </span>
            <span className="hidden text-body-sm text-on-surface-variant sm:inline">
              The AI reads your masked resume text and structures it.
            </span>
          </div>
        ) : status === 'ready' ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-tertiary" />
            <span className="text-label-lg font-medium text-on-surface">
              Profile ready.
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-2.5 w-2.5 rounded-full bg-error" />
              <span className="text-label-lg font-medium text-on-surface">
                The profile could not be built.
              </span>
            </div>
            {profile !== null && profile.resume.profileError !== null && (
              <p className="text-body-sm text-on-surface-variant">
                {profile.resume.profileError}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 xl:col-span-8">
          {profile !== null && profile.profile !== null ? (
            <ProfileCard
              contact={profile.profile.contact}
              sections={profile.profile.sections}
              warnings={profile.profile.warnings}
            />
          ) : (
            <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-outline-variant bg-surface-container-lowest p-10 text-body-md text-on-surface-variant">
              {status === 'pending'
                ? 'Your sections will appear here as soon as the profile is built.'
                : 'The structured profile is unavailable — the sections cannot be shown.'}
            </div>
          )}
        </div>
        <div className="lg:col-span-5 xl:col-span-4">
          <EvidencePanel
            status={evidenceStatus}
            items={items}
            refreshing={refreshing}
            onRefresh={onRefresh}
          />
        </div>
      </div>
    </main>
  );
}
