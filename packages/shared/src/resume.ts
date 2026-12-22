import { z } from 'zod';

/**
 * P1.4 — what the upload endpoint hands back after parsing a resume PDF.
 *
 * Blueprint (shared foundation): "The server extracts the text and the link
 * annotations with pdfjs-dist. Annotations matter because a label such as
 * 'GitHub' hides the real URL." The parse result carries exactly that:
 * ordered text, links, warnings.
 */

/**
 * Parse warnings. Blueprint: "Parse warnings: Scrambled text order, missing
 * sections, odd characters" — three kinds, each phrased as one human sentence.
 */
export const ParseWarningSchema = z.object({
  kind: z.enum(['scrambled_order', 'missing_sections', 'odd_characters']),
  message: z.string(),
});
export type ParseWarning = z.infer<typeof ParseWarningSchema>;

/**
 * A link annotation: the real URL (the label's hidden target) plus the
 * visible text on the line it sits on, when that line could be matched.
 */
export const ParsedLinkSchema = z.object({
  url: z.url(),
  text: z.string().nullable(),
  page: z.number().int().positive(),
});
export type ParsedLink = z.infer<typeof ParsedLinkSchema>;

/** One page's reconstructed lines, top to bottom. */
export const ParsedPageSchema = z.object({
  number: z.number().int().positive(),
  lines: z.array(z.string()),
});
export type ParsedPage = z.infer<typeof ParsedPageSchema>;

/**
 * The full parse output. `text` is the convenience join of every page's
 * lines (pages separated by a blank line) — the input the profile step
 * (P1.5) will send to the LLM.
 */
export const ParsedResumeSchema = z.object({
  pages: z.array(ParsedPageSchema).min(1),
  text: z.string(),
  links: z.array(ParsedLinkSchema),
  warnings: z.array(ParseWarningSchema),
});
export type ParsedResume = z.infer<typeof ParsedResumeSchema>;

/**
 * POST /api/resumes success payload: the new resume row plus the parse.
 * `profileStatus` is 'pending' when the LLM profile extraction was queued
 * (P1.5) or 'failed' when queueing itself failed — the profile view polls
 * GET /api/resumes/:id (ResumeProfileResponseSchema) for the result.
 */
export const ResumeUploadResponseSchema = z.object({
  resume: z.object({
    id: z.uuid(),
    title: z.string(),
    createdAt: z.iso.datetime(),
  }),
  parse: ParsedResumeSchema,
  profileStatus: z.enum(['pending', 'failed']),
});
export type ResumeUploadResponse = z.infer<typeof ResumeUploadResponseSchema>;

/**
 * Machine-readable upload failure codes — the web UI maps each to its copy,
 * e.g. the scanned-PDF tips. Unexpected server errors stay a plain 500
 * `{ message }` (the auth convention).
 */
export const UploadErrorCodeSchema = z.enum([
  'no_file',
  'too_large',
  'not_pdf',
  'invalid_pdf',
  'password_protected',
  'scanned_pdf',
  'not_a_resume',
]);
export type UploadErrorCode = z.infer<typeof UploadErrorCodeSchema>;

export const UploadErrorResponseSchema = z.object({
  code: UploadErrorCodeSchema,
  message: z.string(),
});
export type UploadErrorResponse = z.infer<typeof UploadErrorResponseSchema>;
