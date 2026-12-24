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
}: {
  findings: EditorFinding[];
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
          </li>
        ))}
      </ul>
    </details>
  );
}
