/**
 * P1.4 — reading-order reconstruction, pure functions on a neutral item
 * shape (the pdfjs adapter maps into this; nothing here touches pdfjs).
 *
 * Blueprint: "Use `pdfjs-dist` with position data" — pdfjs returns text
 * items in CONTENT-STREAM order, not visual order (verified in
 * docs/notes/pdfjs-dist.md). This module rebuilds visual lines from the
 * position data: cluster items by baseline y (user space, y-up), sort lines
 * top-to-bottom, items left-to-right within a line.
 *
 * In-page rotated text (transform b/c non-zero, e.g. a vertical sidebar
 * label) is bucketed out of the horizontal lines and appended at the end —
 * its baseline does not cluster with horizontal text.
 */

/** One extracted text item in PDF user space (origin bottom-left, y-up). */
export interface PageItem {
  /** The item's text. Empty-string artifacts are filtered before this. */
  str: string;
  /** Baseline start x (`transform[4]`). */
  x: number;
  /** Baseline y (`transform[5]`). */
  y: number;
  /** Advance width in device space. */
  width: number;
  /** Font size in device space (`height`, verified == |transform[3]|). */
  fontSize: number;
  /** Position in the (filtered) content stream — the scramble detector
   * compares this against the final visual order. */
  streamIdx: number;
  /** True when transform[1]/[2] are non-zero (rotated run). */
  rotated: boolean;
}

export interface LineItem {
  x: number;
  y: number;
  width: number;
  fontSize: number;
  /** The originating PageItem's stream index. */
  streamIdx: number;
}

export interface OrderedLine {
  /** Baseline y of the line's anchor (first, highest) item. */
  y: number;
  left: number;
  right: number;
  text: string;
  /** Items left-to-right — the layout detectors read these. */
  items: LineItem[];
}

export interface PageOrder {
  lines: OrderedLine[];
  /**
   * Per horizontal item (indexed by streamIdx): how far the visual sort
   * moved it from its content-stream position. ~0 when the stream order is
   * the reading order; large when the two disagree (the scramble detector
   * reads this).
   */
  displacement: number[];
  itemCount: number;
}

/**
 * Verified tolerance recipe (docs/notes/pdfjs-dist.md Q5): an item joins a
 * line when its baseline is within `max(2, 0.5 * its font size)` of the
 * line's anchor — merges a 6pt text-rise superscript into its 12pt line,
 * keeps 20pt-pitched lines separate.
 */
export function lineTolerance(item: { fontSize: number }): number {
  return Math.max(2, item.fontSize * 0.5);
}

/** Horizontal gap (pt) between neighbors that still joins without a space. */
const JOIN_GAP_PT = 1.2;

/**
 * Rebuild the visual lines of one page. Items must already be filtered
 * (no empty strings).
 */
export function orderPageLines(items: PageItem[]): PageOrder {
  const horizontal = items.filter((it) => !it.rotated);
  const rotated = items.filter((it) => it.rotated);

  // Cluster by baseline y: sort by y descending (y-up space — bigger y is
  // higher on the page), then greedily attach each item to the current line
  // when its own tolerance reaches the line's anchor.
  const sorted = [...horizontal].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters: PageItem[][] = [];
  for (const item of sorted) {
    const cluster = clusters[clusters.length - 1];
    if (cluster) {
      const anchor = cluster[0];
      if (Math.abs(item.y - anchor.y) <= lineTolerance(item)) {
        cluster.push(item);
        continue;
      }
    }
    clusters.push([item]);
  }

  const lines: OrderedLine[] = clusters.map((cluster) => {
    const inLine = [...cluster].sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = Number.NaN;
    for (const item of inLine) {
      const gap = Number.isNaN(prevEnd)
        ? Number.POSITIVE_INFINITY
        : item.x - prevEnd;
      if (!Number.isNaN(prevEnd) && gap > JOIN_GAP_PT) {
        text += ' ';
      }
      text += item.str;
      prevEnd = item.x + item.width;
    }
    return {
      y: cluster[0].y,
      left: inLine[0].x,
      right: inLine[inLine.length - 1].x + inLine[inLine.length - 1].width,
      text: text.trim(),
      items: inLine.map((it) => ({
        x: it.x,
        y: it.y,
        width: it.width,
        fontSize: it.fontSize,
        streamIdx: it.streamIdx,
      })),
    };
  });

  // Rotated runs keep their own lines at the end, top first. They do not
  // participate in the displacement metric (their reading order is the
  // column order, which the stream rarely matches).
  const rotatedLines: OrderedLine[] = [...rotated]
    .sort((a, b) => b.y - a.y)
    .map((it) => ({
      y: it.y,
      left: it.x,
      right: it.x + it.width,
      text: it.str.trim(),
      items: [
        {
          x: it.x,
          y: it.y,
          width: it.width,
          fontSize: it.fontSize,
          streamIdx: it.streamIdx,
        },
      ],
    }));

  const allLines = [...lines, ...rotatedLines];

  // Displacement: walk the final visual order, rank by rank, and compare
  // each item's final rank with its stream position.
  const displacement: number[] = new Array(horizontal.length).fill(0);
  let rank = 0;
  for (const line of allLines) {
    const inLine = [...line.items].sort((a, b) => a.x - b.x);
    for (const item of inLine) {
      displacement[item.streamIdx] = Math.abs(rank - item.streamIdx);
      rank += 1;
    }
  }

  return { lines: allLines, displacement, itemCount: horizontal.length };
}
