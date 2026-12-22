import type { ParsedResume } from '@tempercv/shared';
import {
  type Contact,
  type ContactLink,
  findContactDetails,
} from '@tempercv/shared';

/**
 * P1.5 — contact extraction, in CODE, from the parse result (blueprint:
 * "Contact details: Name, email, phone, links. Stored separately and
 * masked before any LLM call" — if the LLM never sees contact, it cannot
 * extract it, so this is code's job).
 *
 * Pure and best-effort: emails/phones by the shared detectors (the same
 * ones the masker uses), links from the PDF's link annotations (the real
 * URLs behind labels), and the name from the top of page one. A missed
 * detail only means it gets masked as a pattern later, never that it
 * leaks: the masker masks every DETECTABLE pattern, not just this record.
 */

/** Section-ish words a name line must not be. */
const NON_NAME_WORDS = new Set([
  'education',
  'project',
  'projects',
  'skill',
  'skills',
  'experience',
  'work',
  'award',
  'awards',
  'certification',
  'certifications',
  'objective',
  'summary',
  'profile',
  'hobbies',
  'interests',
  'references',
  'contact',
  'resume',
  'curriculum',
  'vitae',
]);

/** Best-effort person-name check for the first lines of page one. */
export function looksLikePersonName(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 2 || trimmed.length > 60) {
    return false;
  }
  // No digits, no contact patterns, no sentence punctuation.
  if (/\d|@|:|\/|http|\.com/i.test(trimmed)) {
    return false;
  }
  const words = trimmed.split(/\s+/);
  if (words.length < 1 || words.length > 4) {
    return false;
  }
  return words.every((w) => {
    const bare = w.replace(/[.'’-]/g, '');
    if (bare.length === 0) {
      return false;
    }
    // Letters plus combining marks, any script — Hindi and Arabic names
    // carry vowel signs that are \p{M}, not \p{L}.
    if (!/^[\p{L}\p{M}]+$/u.test(bare)) {
      return false;
    }
    return !NON_NAME_WORDS.has(bare.toLowerCase());
  });
}

/**
 * The name: the first line of page one that reads like a person name.
 * Falls back to null — a masked header is safe, a wrong name is merely
 * stored where the user can see and fix it (the profile view, P1.7).
 */
function extractName(parse: ParsedResume): string | null {
  for (const line of parse.pages[0].lines.slice(0, 3)) {
    if (looksLikePersonName(line)) {
      return line.trim();
    }
    // Modern headers run "Name | Title | links" on one line (seen on a
    // real gate resume, P1.8): the whole line can never read like a
    // name, but its pipe segments can — an undetected name is an
    // unmasked name, which the blueprint's masking rule cannot allow.
    if (line.includes('|')) {
      for (const segment of line.split('|')) {
        const candidate = segment.trim();
        if (looksLikePersonName(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/**
 * Build the Contact record. `mailto:` annotations feed the email and
 * `tel:` the phone when the text scan missed them (icon links carry no
 * visible text); every other link annotation keeps its real URL with the
 * visible line as the label (labels often hide the URL — P1.4).
 */
/**
 * Decode one mailto:/tel: annotation value. A crafted PDF can carry a
 * malformed percent-sequence (`mailto:%`) — decodeURIComponent would
 * throw a URIError inside the profile job and kill it permanently, so a
 * bad annotation is simply skipped (best-effort, like the rest of this
 * module). An empty address is skipped too.
 */
function decodeAnnotationValue(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value);
    return decoded === '' ? null : decoded;
  } catch {
    return null;
  }
}

export function extractContact(parse: ParsedResume): Contact {
  const found = findContactDetails(parse.text);
  // Explicitly string | null: a failed annotation decode keeps these
  // null, and the schema's contact fields are nullable.
  let email: string | null = found.emails[0] ?? null;
  let phone: string | null = found.phones[0] ?? null;

  const links: ContactLink[] = [];
  for (const link of parse.links) {
    if (link.url.startsWith('mailto:') && !email) {
      // Null (malformed) keeps email null — a later good annotation or
      // the text scan above can still fill it.
      email = decodeAnnotationValue(link.url.slice('mailto:'.length));
      continue;
    }
    if (link.url.startsWith('tel:') && !phone) {
      phone = decodeAnnotationValue(link.url.slice('tel:'.length));
      continue;
    }
    if (link.url.startsWith('mailto:') || link.url.startsWith('tel:')) {
      continue; // already captured from the text scan above
    }
    links.push({ label: link.text, url: link.url });
  }

  return {
    name: extractName(parse),
    email,
    phone,
    links,
  };
}
