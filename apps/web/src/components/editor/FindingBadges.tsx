import type { EditorFinding } from '@tempercv/shared';

const BADGE = {
  critical: 'bg-error text-on-primary',
  major: 'bg-error-container text-on-error-container',
  minor: 'bg-surface-container-high text-on-surface-variant',
} as const;

const ORDER = ['critical', 'major', 'minor'] as const;

/** Blueprint: "Roast findings show as badges on each section." */
export default function FindingBadges({
  findings,
  canFix,
  onFix,
}: {
  findings: EditorFinding[];
  /** True when the finding points at a bullet the AI can rewrite now. */
  canFix?: (finding: EditorFinding) => boolean;
  onFix?: (finding: EditorFinding) => void;
}) {
  if (findings.length === 0) return null;
  return (
    <details>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
        {ORDER.map((severity) => {
          const n = findings.filter((f) => f.severity === severity).length;
          return n === 0 ? null : (
            <span
              key={severity}
              className={`rounded-full px-2 py-0.5 text-label-md font-medium ${BADGE[severity]}`}
            >
              {n} {severity}
            </span>
          );
        })}
      </summary>
      <ul className="flex flex-col gap-2 pt-2">
        {findings.map((finding) => (
          <li key={finding.id} className="text-body-sm text-on-surface-variant">
            {finding.quote !== '' && (
              <span className="block text-on-surface">“{finding.quote}”</span>
            )}
            {finding.reason}
            {onFix && canFix?.(finding) && (
              <button
                type="button"
                className="block text-label-md font-medium text-primary hover:underline"
                onClick={() => onFix(finding)}
              >
                Fix this bullet
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
