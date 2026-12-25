/**
 * P3.7 — what the export warns about. Blueprint: "Export warns if placeholders
 * such as [X users] are still in the resume." The check reads the rendered
 * template, so it reports what the PDF would print and nothing else: hidden
 * sections and masks the template fills back in are not in there.
 */

import { CONTACT_PLACEHOLDERS } from './masking';
import { findPlaceholders } from './placeholders';
import type { Contact, ProfileSection } from './profile';
import { renderResumeHtml } from './template/resume-template';

/** Tags that sit inside a line, so removing them must not split a word. */
const INLINE_TAG_RE = /<\/?(?:strong|a|mark)\b[^>]*>/g;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** The text of the template's <body>, one line per block. */
function visibleText(html: string): string {
  const body = html.slice(html.indexOf('<body>'));
  return (
    body
      .replace(INLINE_TAG_RE, '')
      // The template escapes "<" and ">" in all data, so this only meets tags.
      .replace(/<[^>]*>/g, '\n')
      // One pass, so "&amp;lt;" stays the "&lt;" the user typed.
      .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] as string)
  );
}

/** Distinct placeholders the PDF would print, in order of appearance. */
export function exportPlaceholders(
  sections: ProfileSection[],
  contact: Contact,
): string[] {
  const text = visibleText(renderResumeHtml(sections, contact));
  const masks = Object.values(CONTACT_PLACEHOLDERS).filter((mask) =>
    text.includes(mask),
  );
  return [...findPlaceholders(text), ...masks].sort(
    (a, b) => text.indexOf(a) - text.indexOf(b),
  );
}
