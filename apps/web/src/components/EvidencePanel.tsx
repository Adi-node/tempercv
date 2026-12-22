import type {
  CodeforcesProfileData,
  EvidenceItem,
  EvidenceSource,
  EvidenceState,
  EvidenceStatus,
  FetchErrorData,
  GithubRepoData,
  GithubUserData,
  LeetcodeProfileData,
} from '@tempercv/shared';
import {
  evidenceStateLabel,
  formatCount,
  formatRelativeTime,
  languageColor,
} from '../lib/format';

interface EvidencePanelProps {
  /** The live per-source status map, driven by the SSE stream. */
  status: EvidenceStatus | null;
  /** The finished, tagged rows — loaded once every source is terminal. */
  items: EvidenceItem[];
  /** True between a Refresh click and the re-fetch reaching terminal. */
  refreshing: boolean;
  onRefresh: () => void;
}

const SOURCE_LABELS: Record<EvidenceSource, string> = {
  github: 'GitHub',
  leetcode: 'LeetCode',
  codeforces: 'Codeforces',
};

function sourceChip(source: EvidenceSource): string {
  return SOURCE_LABELS[source];
}

/** A small pulsing dot next to the platform chip while work is moving. */
function isWorking(state: EvidenceState): boolean {
  return state === 'pending' || state === 'fetching';
}

/**
 * P1.7 — the evidence view, from the Stitch screen's right column.
 * Every row is tagged with its source, numbers print verbatim from the
 * APIs, and a field the fetch could not provide simply does not render
 * — the row keeps what was checked, per the blueprint's "a failed
 * evidence fetch never blocks a feature".
 */
export default function EvidencePanel({
  status,
  items,
  refreshing,
  onRefresh,
}: EvidencePanelProps) {
  const sources: EvidenceSource[] = ['github', 'leetcode', 'codeforces'];
  const allSkipped =
    status !== null && sources.every((s) => status[s].state === 'skipped');

  return (
    <aside className="flex flex-col gap-5 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
      <h2 className="border-b border-outline-variant pb-4 text-headline-sm font-semibold text-on-surface">
        Evidence
      </h2>

      <div className="flex flex-col gap-2.5">
        {sources.map((source) =>
          status === null ? (
            <div
              key={source}
              className="flex items-center justify-between gap-2 py-1.5"
            >
              <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 text-label-md font-medium text-on-surface">
                {sourceChip(source)}
              </span>
              <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 text-label-md font-medium text-on-surface-variant">
                Nothing to check
              </span>
            </div>
          ) : (
            <div
              key={source}
              className="flex items-center justify-between gap-2 py-1.5"
            >
              <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 text-label-md font-medium text-on-surface">
                {sourceChip(source)}
              </span>
              {isWorking(status[source].state) ? (
                <span className="flex items-center gap-2 text-body-sm text-primary">
                  <span className="inline-flex h-2 w-2 animate-pulse-dot rounded-full bg-primary" />
                  <span>{evidenceStateLabel(status[source].state)}</span>
                </span>
              ) : (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-label-md font-medium ${
                    status[source].state === 'done'
                      ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
                      : 'border border-outline-variant bg-surface-container text-on-surface-variant'
                  }`}
                >
                  {evidenceStateLabel(status[source].state)}
                </span>
              )}
            </div>
          ),
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-y border-outline-variant py-3.5">
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-label-lg font-medium text-on-surface-variant transition-colors duration-150 hover:bg-surface-container hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="material-symbols-outlined text-[18px]">refresh</span>
          <span>{refreshing ? 'Refreshing…' : 'Refresh evidence'}</span>
        </button>
        <p className="text-center text-body-sm text-on-surface-variant">
          Fetched once at upload. Refresh only when you click.
        </p>
      </div>

      {items.length === 0 ? (
        <p className="text-body-sm text-on-surface-variant">
          {allSkipped
            ? 'No GitHub, LeetCode or Codeforces links were found in the resume.'
            : 'Checking your public profiles… rows appear as each check finishes.'}
        </p>
      ) : (
        <div className="flex flex-col divide-y divide-outline-variant">
          {items.map((item) => (
            <EvidenceRow key={item.id} item={item} />
          ))}
        </div>
      )}
    </aside>
  );
}

function EvidenceRow({ item }: { item: EvidenceItem }) {
  if (item.kind === 'fetch_error') {
    const data = item.data as FetchErrorData;
    return (
      <div className="flex items-start gap-2 py-3 text-on-surface-variant">
        <span className="material-symbols-outlined mt-0.5 shrink-0 text-[16px]">
          error
        </span>
        <p className="text-body-sm">
          {data.target !== null && (
            <span className="font-mono">{data.target} </span>
          )}
          {data.message}
        </p>
      </div>
    );
  }

  if (item.source === 'github' && item.kind === 'user') {
    const data = item.data as GithubUserData;
    return (
      <div className="flex flex-col gap-1 py-3">
        <div className="flex items-center justify-between gap-2">
          <a
            href={data.htmlUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="font-mono text-label-lg font-medium text-on-surface hover:text-primary"
          >
            @{data.login}
          </a>
          <span className="rounded-full bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant">
            {sourceChip(item.source)}
          </span>
        </div>
        <p className="font-mono text-body-sm tabular-nums text-on-surface-variant">
          {formatCount(data.publicRepos)} public repos ·{' '}
          {formatCount(data.followers)} followers
        </p>
      </div>
    );
  }

  if (item.source === 'github' && item.kind === 'repo') {
    const data = item.data as GithubRepoData;
    const dot = languageColor(data.primaryLanguage);
    const lastCommitIso =
      data.lastCommit !== null
        ? (data.lastCommit.date ?? data.pushedAt)
        : data.pushedAt;
    return (
      <div className="flex flex-col gap-1.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <a
            href={data.htmlUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="font-mono text-label-lg font-medium text-on-surface hover:text-primary"
          >
            {data.name}
          </a>
          {data.hasReadme === true && (
            <span className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-label-sm font-medium text-on-tertiary-fixed-variant">
              README
            </span>
          )}
          {data.hasReadme === false && (
            <span className="rounded-full border border-outline-variant bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant">
              no README
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-on-surface-variant">
          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
            <span className="material-symbols-outlined text-[15px] text-primary">
              star
            </span>
            {formatCount(data.stars)}
          </span>
          {dot !== null && (
            <>
              <span className="text-outline-variant">·</span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: dot }}
                />
                {data.primaryLanguage}
              </span>
            </>
          )}
          {data.commitCount !== null && (
            <>
              <span className="text-outline-variant">·</span>
              <span className="font-mono tabular-nums">
                {formatCount(data.commitCount)} commits
              </span>
            </>
          )}
          {lastCommitIso !== null && (
            <>
              <span className="text-outline-variant">·</span>
              <span>
                last commit {formatRelativeTime(lastCommitIso, new Date())}
              </span>
            </>
          )}
        </div>
      </div>
    );
  }

  if (item.source === 'codeforces' && item.kind === 'profile') {
    const data = item.data as CodeforcesProfileData;
    return (
      <div className="flex flex-col gap-1 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-label-lg font-medium text-on-surface">
            {data.handle}
          </span>
          <span className="rounded-full bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant">
            {sourceChip(item.source)}
          </span>
        </div>
        <p className="font-mono text-body-sm tabular-nums text-on-surface-variant">
          {data.rating !== null
            ? `Rating ${formatCount(data.rating)}${data.rank !== null ? ` · ${data.rank}` : ''}`
            : 'unrated so far'}
          {data.solved !== null && (
            <>
              {' '}
              · {data.solvedCapped ? 'at least ' : ''}
              {formatCount(data.solved)} solved
            </>
          )}
        </p>
      </div>
    );
  }

  if (item.source === 'leetcode' && item.kind === 'profile') {
    const data = item.data as LeetcodeProfileData;
    const parts: string[] = [];
    if (data.solvedEasy !== null)
      parts.push(`${formatCount(data.solvedEasy)} easy`);
    if (data.solvedMedium !== null)
      parts.push(`${formatCount(data.solvedMedium)} medium`);
    if (data.solvedHard !== null)
      parts.push(`${formatCount(data.solvedHard)} hard`);
    return (
      <div className="flex flex-col gap-1 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-label-lg font-medium text-on-surface">
            {data.username}
          </span>
          <span className="rounded-full bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant">
            {sourceChip(item.source)}
          </span>
        </div>
        <p className="font-mono text-body-sm tabular-nums text-on-surface-variant">
          {data.solvedTotal !== null
            ? `${formatCount(data.solvedTotal)} solved${parts.length > 0 ? ` — ${parts.join(' · ')}` : ''}`
            : 'solved counts unavailable'}
          {data.ranking !== null && <> · rank {formatCount(data.ranking)}</>}
        </p>
      </div>
    );
  }

  // A source/kind pair the API validated but this UI does not render —
  // say so honestly instead of silently dropping the row.
  return (
    <div className="flex items-start gap-2 py-3 text-on-surface-variant">
      <span className="material-symbols-outlined mt-0.5 shrink-0 text-[16px]">
        info
      </span>
      <p className="text-body-sm">
        A {sourceChip(item.source)} row of kind “{item.kind}” was fetched but is
        not shown in this view yet.
      </p>
    </div>
  );
}
