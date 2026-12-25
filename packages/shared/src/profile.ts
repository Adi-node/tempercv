import { z } from 'zod';
import { ParseWarningSchema } from './resume';

/**
 * P1.5 — the Resume Profile: the structured form of a parsed resume that
 * every feature (Roast, Improver, Interview) reads.
 *
 * Blueprint (shared foundation, "What the Resume Profile holds"):
 * | Contact details   | Name, email, phone, links. Stored separately and
 * |                   | masked before any LLM call
 * | Sections          | Education, projects, skills, experience, awards,
 * |                   | certifications
 * | Items and bullets | Each has a stable ID, so findings and suggestions
 * |                   | can point at it
 * | Parse warnings    | Scrambled text order, missing sections, odd
 * |                   | characters
 */

/**
 * Section kinds. The blueprint's six, plus `other` — an implementation
 * completion recorded in plan.md: the Roast's "unnecessary content"
 * category (objective statements, hobbies, "references available") can
 * only be found if that text survives somewhere in the profile, and the
 * Improver's editor can only delete what the profile holds. Nothing is
 * ever dropped or forced into a wrong kind.
 */
export const ProfileSectionKindSchema = z.enum([
  'education',
  'projects',
  'skills',
  'experience',
  'awards',
  'certifications',
  'other',
]);
export type ProfileSectionKind = z.infer<typeof ProfileSectionKindSchema>;

/** A link from the resume's link annotations, with its visible label. */
export const ContactLinkSchema = z.object({
  label: z.string().nullable(),
  url: z.url(),
});
export type ContactLink = z.infer<typeof ContactLinkSchema>;

/**
 * Contact details — extracted by CODE from the parse result, never by the
 * LLM, and stored separately in resume_versions.contact. The blueprint's
 * privacy rule: "Stored in the resume version, separate from the rest.
 * Masked before any LLM call" — see packages/shared/src/masking.ts.
 */
export const ContactSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  links: z.array(ContactLinkSchema),
});
export type Contact = z.infer<typeof ContactSchema>;

/**
 * One item inside a section (a degree, project, role, skill group, award,
 * certification). `id` is assigned by code — stable per profile, the thing
 * findings (`item_ref`) and suggestions (`target_ref`) point at.
 */
export const ProfileItemSchema = z.object({
  id: z.string().min(1),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  dates: z.string().nullable(),
  bullets: z.array(z.string()),
  /**
   * P3.9 — the entry's own link URLs. Absent until the editor assigns them
   * (then the template matches by heading); [] means the user removed them.
   * Contact-like data: stripped before any LLM call (editor.ts mapText).
   */
  links: z.array(z.string().max(2048)).max(6).optional(),
});
export type ProfileItem = z.infer<typeof ProfileItemSchema>;

export const ProfileSectionSchema = z.object({
  kind: ProfileSectionKindSchema,
  /** The heading as printed in the resume, e.g. "TECHNICAL SKILLS". */
  title: z.string().min(1),
  items: z.array(ProfileItemSchema),
  /** P3.1 — hidden in the editor: kept in the version, left off the resume. */
  hidden: z.boolean().optional(),
});
export type ProfileSection = z.infer<typeof ProfileSectionSchema>;

/** The full profile stored in resume_versions (sections + contact as jsonb). */
export const ResumeProfileSchema = z.object({
  sections: z.array(ProfileSectionSchema),
  contact: ContactSchema,
  /** The parse warnings ride along (blueprint: the profile holds them). */
  warnings: z.array(ParseWarningSchema),
});
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

/** Where the async profile extraction stands (resumes.profile_status). */
export const ProfileStatusSchema = z.enum(['pending', 'ready', 'failed']);
export type ProfileStatus = z.infer<typeof ProfileStatusSchema>;

/**
 * P2.8 — the section's semantic lines: the title, then each item's own
 * fields in order. This is the EXACT non-blank line set the roast
 * engine renders for the LLM (the api's renderSectionText) — an api
 * unit test locks the two together, so the report UI that renders
 * these lines can highlight precisely the lines a finding's quote was
 * checked against (golden rule 2's counterpart on the read side).
 */
export function profileSectionLines(section: ProfileSection): string[] {
  const lines: string[] = [section.title];
  for (const item of section.items) {
    if (item.heading !== null) {
      lines.push(item.heading);
    }
    if (item.subheading !== null) {
      lines.push(item.subheading);
    }
    if (item.dates !== null) {
      lines.push(item.dates);
    }
    lines.push(...item.bullets);
  }
  return lines;
}

/**
 * What the profile-extraction LLM call returns — BEFORE code post-processing
 * (code assigns the stable item IDs, drops empty items and invented
 * bullets, and attaches contact + warnings). Deliberately lenient: an item
 * with every field empty still parses here and is dropped in code, so a
 * near-miss from the model costs one dropped item, not a whole retry.
 */
export const ProfileLlmItemSchema = z.object({
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  dates: z.string().nullable(),
  bullets: z.array(z.string()),
});
export type ProfileLlmItem = z.infer<typeof ProfileLlmItemSchema>;

export const ProfileLlmSectionSchema = z.object({
  kind: ProfileSectionKindSchema,
  title: z.string(),
  items: z.array(ProfileLlmItemSchema),
});
export type ProfileLlmSection = z.infer<typeof ProfileLlmSectionSchema>;

/** The Zod contract for the prompts/profile/v1 call (generateObject). */
export const ProfileLlmOutputSchema = z.object({
  sections: z.array(ProfileLlmSectionSchema),
});
export type ProfileLlmOutput = z.infer<typeof ProfileLlmOutputSchema>;

/**
 * GET /api/resumes/:id — the read path the profile view (P1.7) polls.
 * `profile` is null until extraction completes; `profileError` carries the
 * human failure message on 'failed'. The API validates its own output
 * against this before responding (house rule).
 */
export const ResumeProfileResponseSchema = z.object({
  resume: z.object({
    id: z.uuid(),
    title: z.string(),
    profileStatus: ProfileStatusSchema,
    profileError: z.string().nullable(),
  }),
  versionId: z.uuid().nullable(),
  profile: ResumeProfileSchema.nullable(),
});
export type ResumeProfileResponse = z.infer<typeof ResumeProfileResponseSchema>;
