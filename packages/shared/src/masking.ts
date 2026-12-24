/**
 * P1.5 — contact masking: the blueprint's "Contact details … masked before
 * any LLM call" as pure, tested code.
 *
 * Two layers, both exported for tests and fixtures (AGENTS.md: "No contact
 * details in LLM prompts, logs, or test fixtures — use the masking
 * utilities from packages/shared"):
 *   - `maskContactDetails`: replaces every detectable contact pattern
 *     (emails first, then URLs, then phones) plus the known person name
 *     with placeholders.
 *   - `scanForContactDetails`: counts the same patterns — the LLM client
 *     runs it over every OUTGOING prompt and refuses to send if anything
 *     matches, so "no contact field ever reached a prompt" is enforced by
 *     code, not by hope. The scan result (counts only) is the log line
 *     that proves it.
 *
 * Detector order matters and is deliberate: emails before URLs (a bare
 * "example.com" regex would otherwise eat the domain out of an email
 * address), URLs before phones (a digit run inside a URL path is not a
 * phone). Over-masking is safe; under-masking is not — a phone candidate
 * therefore needs 10–13 digits, which no "2021-2025" or "v1.2.3" is.
 */

/** One masked placeholder per kind — none of them match any detector. */
export const CONTACT_PLACEHOLDERS = {
  url: '[LINK]',
  email: '[EMAIL]',
  phone: '[PHONE]',
  name: '[NAME]',
} as const;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/**
 * Phone candidate: an optional + then 8+ chars of digits, spaces,
 * parentheses, dots and dashes. Filtered again by digit count.
 */
const PHONE_CANDIDATE_RE = /\+?\d[\d\s().-]{6,}\d/g;

function digitsOf(candidate: string): number {
  let n = 0;
  for (const ch of candidate) {
    if (ch >= '0' && ch <= '9') {
      n += 1;
    }
  }
  return n;
}

/** A real-looking phone: 10–13 digits, never a year pair or version. */
export function looksLikePhone(candidate: string): boolean {
  const digits = digitsOf(candidate);
  return digits >= 10 && digits <= 13;
}

/**
 * URLs: any scheme link — web schemes require `//`, while `mailto:` and
 * `tel:` carry no slashes at all — any www. token, any bare domain with a
 * common TLD (the domain name must be 2+ characters so degree names like
 * "B.Com" are not URLs), plus dev.to. Known profile hosts (github.com,
 * linkedin.com, …) are covered by the bare-domain rule.
 */
const SCHEME_URL_RE = /\b(?:https?|ftp):\/\/\S+|\b(?:mailto|tel):\S+/gi;
const WWW_URL_RE = /\bwww\.\S+/gi;
const GENERIC_DOMAIN_RE =
  /\b[a-z0-9][a-z0-9-]*[a-z0-9]\.(?:com|net|org|io|dev|in|me|ai|co|edu)(?:\/[^\s]*)?/gi;
const DEV_TO_RE = /\bdev\.to(?:\/[^\s]*)?/gi;

/**
 * Technology names shaped like domains. Exempt only when the whole token is
 * exactly the name: a path, subdomain, port or @ around it keeps it masked.
 */
const TECH_DOMAIN_NAMES: ReadonlySet<string> = new Set([
  'socket.io',
  'asp.net',
  'ado.net',
  'vb.net',
  'ml.net',
  'draw.io',
]);

function isNotTechName(match: string, offset: number, text: string): boolean {
  if (!TECH_DOMAIN_NAMES.has(match.toLowerCase())) {
    return true;
  }
  const before = text.slice(Math.max(0, offset - 1), offset);
  const after = text.slice(offset + match.length, offset + match.length + 2);
  const alone =
    /^(?:$|[\s([{,;:|"'•])$/.test(before) &&
    /^(?:$|[\s)\]},;|"'?!]|[.:](?:\s|$))/.test(after);
  return !alone;
}

type Accept = (match: string, offset: number, text: string) => boolean;
type Rule = RegExp | [RegExp, Accept];

const URL_RULES: Rule[] = [
  SCHEME_URL_RE,
  WWW_URL_RE,
  [GENERIC_DOMAIN_RE, isNotTechName],
  DEV_TO_RE,
];

export interface ContactScan {
  urls: number;
  emails: number;
  phones: number;
}

/** Count contact patterns in text — the outgoing-prompt audit. */
export function scanForContactDetails(text: string): ContactScan {
  const found = findContactDetails(text);
  return {
    urls: found.urls.length,
    emails: found.emails.length,
    phones: found.phones.length,
  };
}

export interface ContactFound {
  urls: string[];
  emails: string[];
  phones: string[];
}

/**
 * Find contact patterns in text, with the SAME detectors the masker uses
 * (they share the regex constants, so what is found is what gets masked).
 * The profile extractor (P1.5) uses this to pull contact out of the parse
 * text — code-side, never by the LLM. The url count is fail-closed: a
 * bare-domain detector also sees the domain inside an email address, so
 * text holding an email can report url hits too — harmless for an audit
 * that refuses on any nonzero count.
 */
export function findContactDetails(text: string): ContactFound {
  return {
    emails: collect(text, [EMAIL_RE]),
    urls: collect(text, URL_RULES),
    phones: collect(text, [[PHONE_CANDIDATE_RE, looksLikePhone]]),
  };
}

function collect(text: string, rules: Rule[]): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    const re = Array.isArray(rule) ? rule[0] : rule;
    const accept = Array.isArray(rule) ? rule[1] : undefined;
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (!accept || accept(m[0], m.index, text)) {
        out.push(m[0]);
      }
    }
  }
  return out;
}

export interface MaskCounts {
  url: number;
  email: number;
  phone: number;
  name: number;
}

/**
 * Mask every contact pattern in `text`. Order: emails, then URLs, then
 * phones (see the module comment), then the known `name` from code-side
 * contact extraction — word-bounded and only when it is a real multi-char
 * name, so a short name like "Jo" can never chew up ordinary words.
 * Placeholders never re-match any detector, so masking is idempotent.
 */
export function maskContactDetails(
  text: string,
  name: string | null | undefined,
): { text: string; masked: MaskCounts } {
  const masked: MaskCounts = { url: 0, email: 0, phone: 0, name: 0 };

  let out = replaceAllWith(
    text,
    [EMAIL_RE],
    CONTACT_PLACEHOLDERS.email,
    (n) => {
      masked.email += n;
    },
  );

  out = replaceAllWith(out, URL_RULES, CONTACT_PLACEHOLDERS.url, (n) => {
    masked.url += n;
  });

  out = replaceAllWith(
    out,
    [[PHONE_CANDIDATE_RE, looksLikePhone]],
    CONTACT_PLACEHOLDERS.phone,
    (n) => {
      masked.phone += n;
    },
  );

  const cleanName = name?.trim() ?? '';
  if (cleanName.length >= 4) {
    // Word-bounded, any letter case and any spacing: a header in CAPITALS
    // and a footer in Title Case are the same name. Unicode bounds, since
    // \b does not see non-Latin letters.
    const words = cleanName.split(/\s+/).map(escapeRegExp).join('\\s+');
    const nameRe = new RegExp(
      `(?<![\\p{L}\\p{M}\\p{N}_])${words}(?![\\p{L}\\p{M}\\p{N}_])`,
      'giu',
    );
    out = out.replace(nameRe, () => {
      masked.name += 1;
      return CONTACT_PLACEHOLDERS.name;
    });
  }

  return { text: out, masked };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceAllWith(
  text: string,
  rules: Rule[],
  placeholder: string,
  onCount: (n: number) => void,
): string {
  let out = text;
  for (const rule of rules) {
    const re = Array.isArray(rule) ? rule[0] : rule;
    const accept = Array.isArray(rule) ? rule[1] : undefined;
    let n = 0;
    // None of the rules capture groups, so the args are (match, offset, text).
    out = out.replace(re, (match: string, offset: number, whole: string) => {
      if (accept && !accept(match, offset, whole)) {
        return match;
      }
      n += 1;
      return placeholder;
    });
    onCount(n);
  }
  return out;
}
