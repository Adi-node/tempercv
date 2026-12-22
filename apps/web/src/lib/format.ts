import type {
  EvidenceSource,
  EvidenceState,
  EvidenceStatus,
} from '@tempercv/shared';

/**
 * P1.7 — pure display helpers for the minimal UI. No React, no DOM:
 * everything here is unit-testable formatting and state-to-label logic,
 * mirroring the decisions the API already made (the client never
 * re-decides anything the server owns).
 */

const TERMINAL_EVIDENCE_STATES = new Set<EvidenceState>([
  'done',
  'failed',
  'skipped',
]);

/**
 * True when every evidence source has reached a terminal state — the
 * client-side mirror of the API's SSE close condition (evidence/routes.ts
 * allSourcesTerminal). When this flips true the UI closes its EventSource
 * and fetches the finished rows. A null status map (a resume from before
 * the pipeline) is terminal too: nothing will ever stream.
 */
export function allEvidenceTerminal(status: EvidenceStatus | null): boolean {
  if (!status) {
    return true;
  }
  return (Object.keys(status) as EvidenceSource[]).every((source) =>
    TERMINAL_EVIDENCE_STATES.has(status[source].state),
  );
}

/** One human line per evidence state, matching the API's own wording. */
export function evidenceStateLabel(state: EvidenceState): string {
  switch (state) {
    case 'pending':
      return 'Waiting to fetch…';
    case 'fetching':
      return 'Fetching…';
    case 'done':
      return 'Done';
    case 'failed':
      return 'Could not check';
    case 'skipped':
      return 'No link found, skipped';
  }
}

/** Grouped digits for counts (stars, commits, followers…). */
export function formatCount(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

/**
 * Relative time for "last commit 2 days ago" style captions. Clamped at
 * zero so a small clock skew can never produce "in the future".
 */
export function formatRelativeTime(iso: string, now: Date): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) {
    return 'unknown';
  }
  const seconds = Math.max(0, Math.round((now.getTime() - at) / 1000));
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${days} day${days === 1 ? '' : 's'} ago`;
  }
  const months = Math.round(days / 30);
  if (months < 12) {
    return `${months} month${months === 1 ? '' : 's'} ago`;
  }
  const years = Math.round(days / 365);
  return `${years} year${years === 1 ? '' : 's'} ago`;
}

/**
 * GitHub's own Linguist colors for the languages freshers actually use,
 * with the theme's outline brown as the neutral dot for anything else.
 * Display-only: a missing language renders no dot at all.
 */
const LANGUAGE_COLORS: Record<string, string> = {
  C: '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  CSS: '#563d7c',
  Dart: '#00b4ab',
  Go: '#00add8',
  HTML: '#e34c26',
  Java: '#b07219',
  JavaScript: '#f1e05a',
  Kotlin: '#a97bff',
  'Jupyter Notebook': '#da5b0b',
  PHP: '#4f5d95',
  Python: '#3572a5',
  Ruby: '#701516',
  Rust: '#dea584',
  Shell: '#89e051',
  Swift: '#ffac45',
  TypeScript: '#3178c6',
};

export function languageColor(language: string | null): string | null {
  if (!language) {
    return null;
  }
  return LANGUAGE_COLORS[language] ?? '#8e7166';
}

/** The hostname of a resume/profile link, for chips that show where they go. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
