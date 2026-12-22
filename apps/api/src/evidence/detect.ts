import {
  findContactDetails,
  type ParsedLink,
  type ParsedResume,
} from '@tempercv/shared';

/**
 * P1.6 — evidence link detection, pure code. Blueprint (shared
 * foundation): "Links to GitHub, LeetCode and Codeforces are detected and
 * fetched in the background." Two places carry URLs:
 *   1. the P1.4 link annotations (already absolute, normalized) — a
 *      label such as "GitHub" hides the real URL there;
 *   2. plain text — resumes also print the URL itself, and the shared
 *      masking detectors already find bare domains like github.com/user.
 *
 * Output is per-source username/handle lists, deduped in first-seen
 * order, capped per source: the fetchers' API budgets are shared across
 * the machine (GitHub: ~60 requests/hour unauthenticated).
 */

export interface EvidenceTargets {
  /** Usernames (profile links and repo owners), lowercase, deduped. */
  github: string[];
  /** Usernames as printed, deduped case-insensitively. */
  leetcode: string[];
  /** Handles as printed (Codeforces handles are case-sensitive). */
  codeforces: string[];
}

/** The per-source cap: a fresher resume carries 1–2, spam must not eat the shared API budget. */
export const MAX_TARGETS_PER_SOURCE = 5;

/**
 * Top-level GitHub paths that are site chrome, not usernames (best
 * effort — anything that slips through 404s into an honest "could not be
 * checked" row).
 */
const GITHUB_RESERVED = new Set([
  'about',
  'apps',
  'careers',
  'codespaces',
  'collections',
  'contact',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'nonprofits',
  'notifications',
  'orgs',
  'presentations',
  'pricing',
  'projects',
  'pulls',
  'readme',
  'readmes',
  'security',
  'services',
  'sessions',
  'settings',
  'shop',
  'site',
  'sponsors',
  'topics',
  'trending',
]);

/** Top-level LeetCode paths that are site chrome, not usernames. */
const LEETCODE_RESERVED = new Set([
  'about',
  'accounts',
  'api',
  'articles',
  'assessment',
  'contest',
  'contests',
  'cookie-policy',
  'daily',
  'discuss',
  'donate',
  'events',
  'explore',
  'feedback',
  'graphql',
  'help',
  'ide',
  'interview',
  'jobs',
  'list',
  'lists',
  'login',
  'missions',
  'notes',
  'playground',
  'premium',
  'privacy',
  'problemset',
  'problems',
  'profile',
  'register',
  'reset-password',
  'scratch',
  'solutions',
  'status',
  'store',
  'studyplan',
  'studyplans',
  'subscribe',
  'tag',
  'tags',
  'terms',
  'u',
  'verify-email',
]);

/**
 * Normalize one URL candidate. Annotation URLs arrive absolute; text
 * hits can be scheme-less ('github.com/user', trailing punctuation from
 * sentence endings) — the same shape P1.4 normalized for annotations.
 * Returns null for anything that is not a parseable http(s) URL.
 */
function normalizeUrl(raw: string): URL | null {
  let candidate = raw
    .trim()
    // Sentence punctuation the bare-domain regex can swallow.
    .replace(/[)\]}.,;:!?'"\u2019\u201d>]+$/u, '');
  if (candidate === '') {
    return null;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The deduped, capped target list per source, keeping first spellings. */
class TargetSet {
  private readonly seen = new Map<string, string>();

  constructor(
    private readonly caseInsensitive: boolean,
    private readonly cap: number,
  ) {}

  add(raw: string): void {
    const key = this.caseInsensitive ? raw.toLowerCase() : raw;
    if (this.seen.has(key) || this.seen.size >= this.cap) {
      return;
    }
    this.seen.set(key, raw);
  }

  values(): string[] {
    return [...this.seen.values()];
  }
}

function classify(
  url: URL,
  github: TargetSet,
  leetcode: TargetSet,
  codeforces: TargetSet,
): void {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter((s) => s.length > 0);

  if (host === 'github.com' || host === 'www.github.com') {
    // github.com/<user> or github.com/<user>/<repo> — the owner's
    // profile fetch covers their repos, so both shapes yield the
    // username.
    if (
      (segments.length === 1 || segments.length === 2) &&
      !GITHUB_RESERVED.has(segments[0].toLowerCase())
    ) {
      github.add(segments[0].toLowerCase());
    }
    return;
  }

  if (host === 'leetcode.com' || host === 'www.leetcode.com') {
    if (segments.length === 1) {
      const username = segments[0];
      if (!LEETCODE_RESERVED.has(username.toLowerCase())) {
        leetcode.add(username);
      }
    } else if (
      segments.length === 2 &&
      segments[0].toLowerCase() === 'u' &&
      !LEETCODE_RESERVED.has(segments[1].toLowerCase())
    ) {
      // The canonical modern profile shape (verified live, 2026-12):
      // leetcode.com/u/<handle> — legacy single-segment links still work.
      leetcode.add(segments[1]);
    }
    return;
  }

  if (host === 'codeforces.com' || host === 'www.codeforces.com') {
    // The one canonical profile URL shape.
    if (segments.length === 2 && segments[0].toLowerCase() === 'profile') {
      codeforces.add(segments[1]);
    }
  }
}

/**
 * Detect the three platforms' targets from a parse result: annotation
 * links first (the user made them clickable — highest signal), then the
 * text itself. Order is first-seen, so the cap keeps the likeliest
 * targets.
 */
export function detectEvidenceTargets(parsed: ParsedResume): EvidenceTargets {
  const github = new TargetSet(false, MAX_TARGETS_PER_SOURCE);
  const leetcode = new TargetSet(true, MAX_TARGETS_PER_SOURCE);
  const codeforces = new TargetSet(false, MAX_TARGETS_PER_SOURCE);

  const visit = (urlText: string): void => {
    const url = normalizeUrl(urlText);
    if (url) {
      classify(url, github, leetcode, codeforces);
    }
  };

  const links: ParsedLink[] = parsed.links ?? [];
  for (const link of links) {
    visit(link.url);
  }
  for (const found of findContactDetails(parsed.text ?? '').urls) {
    visit(found);
  }

  return {
    github: github.values(),
    leetcode: leetcode.values(),
    codeforces: codeforces.values(),
  };
}
