import {
  maskContactDetails,
  type ParsedResume,
  type ProfileItem,
  type ProfileSection,
  type RoastFinding,
} from '@tempercv/shared';

/**
 * A section call reads visible text only, so a title that is itself a
 * hyperlink looks like a project with no link. Code holds the PDF's link
 * annotations ("a label such as 'GitHub' hides the real URL"), so code
 * settles it: a "no link" claim about a linked item is dropped.
 */

const LINK_WORD = '(?:links?|repository|repositories|repo|demo|url)';
const ABSENT = '(?:no|not|lacks?|lacking|missing|without|absent|omits?)';
const MISSING_LINK_RE = new RegExp(
  `\\b${ABSENT}\\b[^.]{0,60}\\b${LINK_WORD}\\b|\\b${LINK_WORD}\\b[^.]{0,40}\\b(?:missing|absent|not (?:provided|included|given|present))\\b`,
  'i',
);

export function claimsMissingLink(reason: string): boolean {
  return MISSING_LINK_RE.test(reason);
}

const normalize = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Shorter fields ("API", a year) sit inside too many unrelated lines. */
const MIN_MATCH = 6;

function fieldsOf(item: ProfileItem): string[] {
  return [item.heading, item.subheading, ...item.bullets].flatMap((f) =>
    f === null ? [] : [normalize(f)],
  );
}

/** The lines carrying a web link, masked the way stored fields are. */
function linkedLines(parse: ParsedResume, name: string | null): string[] {
  return parse.links
    .filter((l) => !/^(?:mailto|tel):/i.test(l.url))
    .map((l) => normalize(maskContactDetails(l.text ?? '', name).text))
    .filter((line) => line.length >= MIN_MATCH);
}

function isLinked(item: ProfileItem, lines: string[]): boolean {
  return fieldsOf(item).some(
    (field) =>
      field.length >= MIN_MATCH &&
      lines.some((line) => line.includes(field) || field.includes(line)),
  );
}

/**
 * Items with a link anywhere in their own block — from their heading to
 * the next heading or section title. Catches a "GitHub" label below the
 * bullets, which is in no stored field.
 */
function linkedByBlock(
  sections: ProfileSection[],
  parse: ParsedResume,
  name: string | null,
  linked: string[],
): Set<ProfileItem> {
  const lines = parse.pages
    .flatMap((p) => p.lines)
    .map((l) => normalize(maskContactDetails(l, name).text));
  const at = (text: string | null): number =>
    text === null || normalize(text).length < 3
      ? -1
      : lines.findIndex((l) => l.includes(normalize(text)));
  const titles = sections.map((s) => at(s.title));
  const items = sections.flatMap((s) =>
    s.items.map((item) => ({ item, start: at(item.heading) })),
  );
  const starts = [...titles, ...items.map((i) => i.start)].filter(
    (i) => i >= 0,
  );
  const found = new Set<ProfileItem>();
  for (const { item, start } of items) {
    if (start < 0) continue;
    const end = Math.min(lines.length, ...starts.filter((i) => i > start));
    if (lines.slice(start, end).some((l) => linked.includes(l))) {
      found.add(item);
    }
  }
  return found;
}

export function dropFalseLinkClaims(
  findings: RoastFinding[],
  section: ProfileSection,
  parse: ParsedResume,
  name: string | null,
  /** Every section, so a block ends where the next one begins. */
  sections: ProfileSection[] = [section],
): RoastFinding[] {
  // Short labels ("Demo") count for blocks, not for field matching.
  const labels = parse.links
    .filter((l) => !/^(?:mailto|tel):/i.test(l.url))
    .map((l) => normalize(maskContactDetails(l.text ?? '', name).text))
    .filter((l) => l !== '');
  if (labels.length === 0) return findings;
  const lines = linkedLines(parse, name);
  const inBlock = linkedByBlock(sections, parse, name, labels);
  const linked = section.items.filter(
    (item) => inBlock.has(item) || isLinked(item, lines),
  );
  return findings.filter((f) => {
    if (!claimsMissingLink(f.neutralReason)) return true;
    // No item to pin it on: it is false only if every item has a link.
    if (f.itemRef === null) return linked.length < section.items.length;
    return !linked.some((item) => item.id === f.itemRef);
  });
}
