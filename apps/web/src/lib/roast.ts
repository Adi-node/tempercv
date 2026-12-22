import type {
  ProfileSection,
  Rating,
  RoastFindingResponse,
  RoastProgress,
  RoastReportResponse,
  Tone,
} from '@tempercv/shared';
import { profileSectionLines } from '@tempercv/shared';

/**
 * P2.8 — the Roast UI's pure helpers: quote-to-line matching, the
 * tone pickers, and the progress-stage view model. All display logic
 * that can be unit-tested lives here; the components stay glue.
 *
 * Golden rules mirrored in code:
 * - A quote highlights only a line that EXISTS (rule 2's read-side
 *   twin) — same whitespace-collapsed, per-line semantics as the
 *   engine's own check.
 * - Tone changes WORDING only: the stored rewrite sits beside the
 *   neutral text and falls back to it, never re-runs anything.
 * - '' quote = "no line to highlight" (P2.4).
 */

/** The engine's own normalization (report.ts): trim, collapse runs. */
export function collapseWs(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * The line a finding's quote points at, or -1: the first rendered
 * line whose whitespace-collapsed text contains the collapsed quote —
 * per LINE, exactly like the engine's existence check.
 */
export function matchQuoteLine(quote: string, lines: string[]): number {
  const collapsed = collapseWs(quote);
  if (collapsed === '') {
    return -1;
  }
  return lines.findIndex((line) => collapseWs(line).includes(collapsed));
}

/** One finding's wording in a tone — the stored rewrite, else the neutral. */
export function findingWording(
  finding: RoastFindingResponse,
  tone: Tone,
): { reason: string; fixDirection: string } {
  const neutral = {
    reason: finding.reason,
    fixDirection: finding.fixDirection,
  };
  if (tone === 'honest') {
    return neutral;
  }
  return finding.toneTexts[tone] ?? neutral;
}

/** The run-level wording in a tone — the stored rewrite, else the neutral. */
export function runWording(
  report: RoastReportResponse,
  tone: Tone,
): { verdict: string; strengths: string[] } {
  const neutral = { verdict: report.verdict, strengths: report.strengths };
  if (tone === 'honest') {
    return neutral;
  }
  return report.toneTexts[tone] ?? neutral;
}

/**
 * Whether a tone's stored rewrite exists for the run — the UI shows
 * the honest "could not be stored" note when it does not, instead of
 * silently rendering neutral text under a savage pill.
 */
export function toneAvailable(
  report: RoastReportResponse,
  tone: Tone,
): boolean {
  return tone === 'honest' || report.toneTexts[tone] !== undefined;
}

/** The severity chip: Critical = error red, Major = ember, Minor = calm. */
export function severityChip(severity: RoastFindingResponse['severity']): {
  label: string;
  classes: string;
} {
  switch (severity) {
    case 'critical':
      return {
        label: 'Critical',
        classes: 'bg-error text-on-error-container',
      };
    case 'major':
      return {
        label: 'Major',
        classes: 'bg-primary text-on-primary',
      };
    default:
      return {
        label: 'Minor',
        classes:
          'border border-outline-variant bg-surface-container-low text-on-surface-variant',
      };
  }
}

/** The rating badge: Strong = ember, OK = outlined, Weak = error red. */
export function ratingBadge(level: Rating): { label: string; classes: string } {
  switch (level) {
    case 'strong':
      return { label: 'Strong', classes: 'bg-primary text-on-primary' };
    case 'ok':
      return {
        label: 'OK',
        classes:
          'border border-outline-variant bg-surface-container-low text-on-surface',
      };
    default:
      return { label: 'Weak', classes: 'bg-error text-on-error-container' };
  }
}

/** The category label: `missing_information` → `missing information`. */
export function categoryLabel(category: string): string {
  return category.replaceAll('_', ' ');
}

/** The resume pane's model: each section's own lines, title included. */
export interface RoastPaneSection {
  title: string;
  /** profileSectionLines output — the title is lines[0]. */
  lines: string[];
}

export function roastPaneModel(sections: ProfileSection[]): RoastPaneSection[] {
  return sections.map((section) => ({
    title: section.title,
    lines: profileSectionLines(section),
  }));
}

/** Every pane line, flat — the array a finding's quote matches against. */
export function roastPaneLines(model: RoastPaneSection[]): string[] {
  return model.flatMap((section) => section.lines);
}

export interface RoastStageView {
  key: string;
  label: string;
  state: 'done' | 'active' | 'pending';
}

/**
 * The progress view model, in the blueprint's streaming order:
 * "formatting, GitHub, then each section", plus the verdict and —
 * only when a rewrite tone was asked for — the rewording stage.
 */
export function roastStages(
  sectionTitles: string[],
  progress: RoastProgress | null,
  tone: Tone,
): RoastStageView[] {
  const sectionsDone = new Set(progress?.sectionsDone ?? []);
  const stage = progress?.stage ?? null;
  const after = (...passed: string[]): boolean =>
    stage !== null && passed.includes(stage);
  const rows: RoastStageView[] = [
    {
      key: 'formatting',
      label: 'Reading formatting & structure',
      state:
        stage === null ? 'pending' : stage === 'formatting' ? 'active' : 'done',
    },
    {
      key: 'evidence',
      label: 'Checking GitHub & coding profiles',
      state:
        stage === null
          ? 'pending'
          : stage === 'evidence'
            ? 'active'
            : after('sections', 'verdict', 'tone', 'done')
              ? 'done'
              : 'pending',
    },
  ];
  sectionTitles.forEach((title, index) => {
    const done = sectionsDone.has(index);
    rows.push({
      key: `section-${index}`,
      label: `Analyzing ${title}`,
      state: done
        ? 'done'
        : stage === 'sections'
          ? 'active'
          : after('verdict', 'tone', 'done')
            ? 'done'
            : 'pending',
    });
  });
  rows.push({
    key: 'verdict',
    label: 'Writing the verdict',
    state: after('verdict', 'tone', 'done')
      ? 'done'
      : stage === 'verdict'
        ? 'active'
        : 'pending',
  });
  if (tone !== 'honest') {
    rows.push({
      key: 'tone',
      label: `Rewording in ${tone} tone`,
      state:
        stage === 'done' ? 'done' : stage === 'tone' ? 'active' : 'pending',
    });
  }
  return rows;
}
