import { z } from 'zod';
import { FindingSeveritySchema } from './finding';
import { CONTACT_PLACEHOLDERS, maskContactDetails } from './masking';
import {
  ContactSchema,
  type ProfileItem,
  type ProfileSection,
  ProfileSectionSchema,
  profileSectionLines,
} from './profile';

/**
 * P3.1 — the Improver's editor core.
 *
 * Blueprint (Feature 2): "Section cards that can be reordered, hidden or
 * deleted, next to a live preview." / "Undo and redo, autosave and a
 * one-page warning." / "Bullets are plain text with simple bold markers.
 * There is no rich text editor." / "Open a resume version. The profile is
 * already parsed, and Roast findings show as badges on each section." /
 * "Each version stores a full copy of its sections. A resume has one base
 * version plus tailored versions."
 */

export const VersionSummarySchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  isBase: z.boolean(),
});
export type VersionSummary = z.infer<typeof VersionSummarySchema>;

export const VersionListResponseSchema = z.object({
  versions: z.array(VersionSummarySchema),
});
export type VersionListResponse = z.infer<typeof VersionListResponseSchema>;

/** A roast finding as the editor's badges need it (neutral wording). */
export const EditorFindingSchema = z.object({
  id: z.uuid(),
  severity: FindingSeveritySchema,
  quote: z.string(),
  itemRef: z.string().nullable(),
  reason: z.string().min(1),
});
export type EditorFinding = z.infer<typeof EditorFindingSchema>;

export const EditorVersionResponseSchema = z.object({
  version: VersionSummarySchema.extend({
    /** Echoed back on save so a stale tab cannot silently overwrite. */
    contentHash: z.string().min(1),
  }),
  sections: z.array(ProfileSectionSchema),
  /** For the preview header only. Never sent to an LLM. */
  contact: ContactSchema,
  findings: z.array(EditorFindingSchema),
});
export type EditorVersionResponse = z.infer<typeof EditorVersionResponseSchema>;

export const SaveVersionRequestSchema = z.object({
  sections: z.array(ProfileSectionSchema),
  baseHash: z.string().min(1),
});
export type SaveVersionRequest = z.infer<typeof SaveVersionRequestSchema>;

export const SaveVersionResponseSchema = z.object({
  contentHash: z.string().min(1),
});
export type SaveVersionResponse = z.infer<typeof SaveVersionResponseSchema>;

const stripBold = (text: string): string =>
  text.replace(/\*\*(?=\S)(.*?\S)\*\*/g, '$1');

const mapText = (
  section: ProfileSection,
  map: (text: string) => string,
): ProfileSection => {
  const field = (value: string | null): string | null => {
    const out = value === null ? '' : map(value);
    return out.trim() === '' ? null : out;
  };
  // Spreads keep the stored key order: the roast cache hashes this JSON.
  const out: ProfileSection = {
    ...section,
    title: map(section.title),
    items: section.items.map((item): ProfileItem => {
      const next: ProfileItem = {
        ...item,
        heading: field(item.heading),
        subheading: field(item.subheading),
        dates: field(item.dates),
        bullets: item.bullets.map(map).filter((b) => b.trim() !== ''),
      };
      // Link URLs carry usernames: never part of what a roast or LLM reads.
      delete next.links;
      return next;
    }),
  };
  delete out.hidden;
  return out;
};

/** An entry added in the editor and left blank is not on the resume. */
const hasText = (item: ProfileItem): boolean =>
  item.heading !== null ||
  item.subheading !== null ||
  item.dates !== null ||
  item.bullets.length > 0;

/**
 * The sections a roast reads: what would be on the resume. Hidden ones are
 * left out, and bold markers and blank bullets are removed so quotes match
 * the text. An unedited profile comes out unchanged, so its cache key holds.
 * The web uses the same function, so section indexes and highlights agree.
 */
export function roastSections(sections: ProfileSection[]): ProfileSection[] {
  return sections
    .filter((section) => section.hidden !== true)
    .map((section) => mapText(section, stripBold))
    .filter((section) => section.items.some(hasText));
}

/**
 * "Contact details are masked before any LLM call." Extraction masks the
 * stored profile, but the user can type a name, email or link back into the
 * editor, so every LLM-bound section is masked again.
 */
export function maskSections(
  sections: ProfileSection[],
  name: string | null,
): ProfileSection[] {
  const placeholders: string[] = Object.values(CONTACT_PLACEHOLDERS);
  return sections.map((section) =>
    mapText(section, (text) =>
      // A line that is only a placeholder stays as it is.
      placeholders.includes(text) ? text : maskContactDetails(text, name).text,
    ),
  );
}

/** A heading that already serves as the summary, in any of its usual names. */
export const isSummaryTitle = (title: string): boolean =>
  /^(?:(?:professional |career )?(?:summary|profile|objective)|about(?: me)?)$/i.test(
    title.trim().replace(/\s*:$/, ''),
  );

const squash = (text: string): string =>
  stripBold(text).replace(/\s+/g, ' ').trim();

export interface SectionBadges {
  /** One list per section, by array index. */
  sections: EditorFinding[][];
  /** Findings about the resume as a whole. */
  general: EditorFinding[];
  /** Findings whose quoted line or item is no longer there. */
  outdated: number;
}

/**
 * Place each finding on the section that still holds it. Item ids repeat
 * across sections of one kind, so the quote decides first. A quote that is
 * no longer anywhere means the line was edited or deleted: it counts as
 * outdated instead of badging text it no longer describes.
 */
export function findingsBySection(
  sections: ProfileSection[],
  findings: EditorFinding[],
  /** Lines of the PDF that carry links: a quote of one is not an edit. */
  linkLines: string[] = [],
): SectionBadges {
  const out: SectionBadges = {
    sections: sections.map(() => []),
    general: [],
    outdated: 0,
  };
  const lines = sections.map((s) => profileSectionLines(s).map(squash));
  const printedLinks = linkLines.map(squash);
  for (const finding of findings) {
    const quote = squash(finding.quote);
    const hasItem = (s: ProfileSection): boolean =>
      s.items.some((item) => item.id === finding.itemRef);
    if (quote === '' && finding.itemRef === null) {
      out.general.push(finding);
      continue;
    }
    const holders = sections
      .map((_, i) => i)
      .filter(
        (i) => quote === '' || lines[i].some((line) => line.includes(quote)),
      );
    const index =
      finding.itemRef === null
        ? holders[0]
        : (holders.find((i) => hasItem(sections[i])) ??
          (quote === '' ? undefined : holders[0]));
    const onLinkLine =
      quote !== '' && printedLinks.some((l) => l.includes(quote));
    if (index === undefined && onLinkLine) {
      out.general.push(finding);
    } else if (index === undefined) {
      out.outdated += 1;
    } else {
      out.sections[index].push(finding);
    }
  }
  return out;
}

/**
 * P3.5 — the bullet a finding points at, so it can be fixed with the bullet
 * workflow. Null when the finding is about a heading, a section or the whole
 * resume, or its quoted line has since changed.
 */
export function bulletForFinding(
  sections: ProfileSection[],
  finding: Pick<EditorFinding, 'quote' | 'itemRef'>,
): { itemId: string; bullet: string } | null {
  const quote = squash(finding.quote);
  if (quote === '') return null;
  for (const section of sections) {
    if (section.hidden === true) continue;
    for (const item of section.items) {
      if (finding.itemRef !== null && item.id !== finding.itemRef) continue;
      const bullet = item.bullets.find((b) => squash(b).includes(quote));
      if (bullet !== undefined) return { itemId: item.id, bullet };
    }
  }
  return null;
}
