import {
  type Contact,
  exportPlaceholders,
  type ParseBack,
  type ProfileSection,
  renderResumeHtml,
} from '@tempercv/shared';
import { useState } from 'react';
import { downloadPdf } from '../../api';
import { printHtml } from '../../lib/editor/print';

interface ExportPanelProps {
  resumeId: string;
  versionId: string;
  contact: Contact;
  sections: ProfileSection[];
  /** Save what is pending; false when the server does not hold the text. */
  save: () => Promise<boolean>;
}

const BUTTON =
  'inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-label-md font-medium text-on-surface hover:bg-surface-container disabled:opacity-40';
const BOX =
  'flex flex-col items-start gap-2 rounded-lg border border-outline-variant bg-primary-fixed/40 px-4 py-3 text-body-sm text-on-surface';

/** P3.8 — what our own parser found in the PDF that was just downloaded. */
function ParseBackResult({ report }: { report: ParseBack }) {
  const { status, total, found, missing, message } = report;
  return (
    <div role="status" className={BOX}>
      {status === 'passed' && (
        <p>
          <strong>Parse-back test passed.</strong> Our parser read the PDF and
          found every section heading ({found} of {total}).
        </p>
      )}
      {status === 'failed' && (
        <>
          <p>
            <strong>Parse-back test failed.</strong> Our parser found {found} of{' '}
            {total} section headings in the PDF. Not found: {missing.join(', ')}
            .
          </p>
          {message !== null && <p>{message}</p>}
        </>
      )}
      {status === 'unchecked' && (
        <p>
          The PDF was downloaded, but the parse-back test could not run on it.
        </p>
      )}
    </div>
  );
}

/**
 * P3.7 — export. Blueprint: "Export warns if placeholders such as [X users]
 * are still in the resume", and browser print is the fallback when the
 * server cannot build the PDF.
 */
export default function ExportPanel({
  resumeId,
  versionId,
  contact,
  sections,
  save,
}: ExportPanelProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<{
    report: ParseBack;
    sections: ProfileSection[];
  } | null>(null);

  // Read off the text on screen, so the warning clears as the user edits.
  const leftover = confirming ? exportPlaceholders(sections, contact) : [];

  const build = async (): Promise<void> => {
    setConfirming(false);
    setError(null);
    setChecked(null);
    setBusy(true);
    try {
      if (!(await save())) {
        setError(
          'Your latest changes are not saved, so the PDF would miss them.',
        );
        return;
      }
      const report = await downloadPdf(resumeId, versionId);
      setChecked({ report, sections });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onExport = (): void => {
    if (exportPlaceholders(sections, contact).length > 0) {
      setError(null);
      setConfirming(true);
    } else {
      void build();
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        className={BUTTON}
        disabled={busy}
        onClick={onExport}
      >
        <span className="material-symbols-outlined text-[16px]">download</span>
        {busy ? 'Building the PDF…' : 'Export PDF'}
      </button>

      {confirming && leftover.length > 0 && (
        <div role="alert" className={BOX}>
          <p>
            These placeholders are still in your resume and will be printed as
            they are: <strong>{leftover.join(', ')}</strong>
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              onClick={() => setConfirming(false)}
            >
              Keep editing
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => void build()}
            >
              Export anyway
            </button>
          </div>
        </div>
      )}

      {/* The result describes the text that was exported, so an edit hides it. */}
      {checked !== null && checked.sections === sections && (
        <ParseBackResult report={checked.report} />
      )}

      {error !== null && (
        <div role="alert" className={BOX}>
          <p>{error}</p>
          <p>
            You can still print from your browser and choose “Save as PDF”. Turn
            “Headers and footers” off.
          </p>
          <button
            type="button"
            className={BUTTON}
            onClick={() => printHtml(renderResumeHtml(sections, contact))}
          >
            Print from the browser
          </button>
        </div>
      )}
    </div>
  );
}
