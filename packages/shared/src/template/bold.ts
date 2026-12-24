/**
 * Blueprint (Feature 2): "Bullets are plain text with simple bold markers.
 * There is no rich text editor." Only `**bold**`; everything else stays
 * literal. Shared so the preview and the PDF read the markers the same way.
 */

export interface BoldSegment {
  text: string;
  bold: boolean;
}

/** A pair around non-blank content that has no `**` inside it. */
const BOLD = /\*\*(?!\s)((?:(?!\*\*).)*?[^\s])\*\*(?!\*)/gs;

export function parseBold(text: string): BoldSegment[] {
  const segments: BoldSegment[] = [];
  let end = 0;
  for (const match of text.matchAll(BOLD)) {
    if (match.index > end) {
      segments.push({ text: text.slice(end, match.index), bold: false });
    }
    segments.push({ text: match[1] as string, bold: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) {
    segments.push({ text: text.slice(end), bold: false });
  }
  return segments;
}
