import type { EvidenceResponse, FetchErrorData } from '@tempercv/shared';
import { useEffect, useState } from 'react';
import { getEvidence } from '../api';

/** One line per thing the evidence layer could not check. */
export function uncheckedLines(evidence: EvidenceResponse): string[] {
  const lines = evidence.items
    .filter((item) => item.kind === 'fetch_error')
    .map((item) => (item.data as FetchErrorData).message);
  const busy = Object.values(evidence.evidenceStatus ?? {}).some(
    (source) => source?.state === 'pending' || source?.state === 'fetching',
  );
  if (busy) {
    lines.push('Some public profiles were still being fetched.');
  }
  return [...new Set(lines)];
}

/**
 * Blueprint: "A failed fetch never blocks a feature. The result says
 * what could not be checked." Reads the evidence as it stands now.
 */
export default function UncheckedSources({ resumeId }: { resumeId: string }) {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    getEvidence(resumeId)
      .then((evidence) => {
        setLines(evidence ? uncheckedLines(evidence) : []);
      })
      .catch(() => {
        setLines(['The evidence list could not be loaded.']);
      });
  }, [resumeId]);

  if (lines.length === 0) return null;
  return (
    <section className="rounded-xl border border-outline-variant bg-surface-container p-4 text-body-sm text-on-surface-variant">
      <p className="text-label-md font-medium tracking-[0.04em]">
        COULD NOT BE CHECKED
      </p>
      <ul className="mt-1.5 flex flex-col gap-1">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
