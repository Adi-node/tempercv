/**
 * P3.1 — blueprint: "Bullets are plain text with simple bold markers. There
 * is no rich text editor." Only `**bold**`; everything else stays literal.
 */

export interface Selection {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Wraps the selection in `**`, or unwraps it when the markers sit just
 * outside it or at its own edges. Surrounding spaces in the selection are
 * left outside the markers, so the result still parses as bold.
 */
export function toggleBold(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): Selection {
  const unchanged = { text, selectionStart, selectionEnd };
  const raw = text.slice(selectionStart, selectionEnd);
  const selected = raw.trim();
  if (selected === '') {
    return unchanged;
  }
  let start = selectionStart + (raw.length - raw.trimStart().length);
  let end = start + selected.length;

  let inner: string | null = null;
  if (
    selected.length > 4 &&
    selected.startsWith('**') &&
    selected.endsWith('**')
  ) {
    inner = selected.slice(2, -2);
  } else if (
    text.slice(start - 2, start) === '**' &&
    text.slice(end, end + 2) === '**'
  ) {
    inner = selected;
    start -= 2;
    end += 2;
  }

  const middle = inner ?? `**${selected}**`;
  const innerStart = inner === null ? start + 2 : start;
  return {
    text: text.slice(0, start) + middle + text.slice(end),
    selectionStart: innerStart,
    selectionEnd: innerStart + (inner ?? selected).length,
  };
}
