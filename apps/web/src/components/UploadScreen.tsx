import { type DragEvent, useState } from 'react';
import { uploadResume } from '../api';

interface UploadScreenProps {
  /** Called with the new resume's id + title once the upload succeeds. */
  onUploaded: (resumeId: string, title: string) => void;
}

type UploadState =
  | { kind: 'idle' }
  | { kind: 'uploading'; filename: string }
  | { kind: 'error'; message: string };

/**
 * P1.7 — the upload screen, from the Stitch screen "TemperCV — Resume
 * Upload". The privacy note is part of the screen itself, per the
 * blueprint: "The privacy note tells testers before they upload."
 * The server is the only validator — its human error messages are
 * shown verbatim below the drop zone.
 */
export default function UploadScreen({ onUploaded }: UploadScreenProps) {
  const [state, setState] = useState<UploadState>({ kind: 'idle' });
  const [dragOver, setDragOver] = useState(false);

  const startUpload = (file: File): void => {
    // One upload at a time — a second pick while busy is ignored.
    if (state.kind === 'uploading') {
      return;
    }
    setState({ kind: 'uploading', filename: file.name });
    void (async () => {
      const result = await uploadResume(file);
      if (result.ok) {
        onUploaded(result.data.resume.id, result.data.resume.title);
        return;
      }
      setState({ kind: 'error', message: result.message });
    })();
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      startUpload(file);
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12 md:py-16">
      <section className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-headline-lg font-semibold text-on-surface">
          Upload your resume
        </h1>
        <p className="max-w-xl text-body-lg text-on-surface-variant">
          PDF only, up to 10 MB. We read it, structure it, and check your public
          coding profiles against it.
        </p>
      </section>

      <section aria-label="Resume upload">
        <input
          accept="application/pdf,.pdf"
          className="sr-only"
          id="resume-file-input"
          type="file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              startUpload(file);
            }
            // Let the same file be picked again after an error.
            event.target.value = '';
          }}
        />
        <label
          className={`block w-full cursor-pointer rounded-xl border-2 border-dashed p-10 text-center transition-colors duration-150 md:p-14 ${
            dragOver
              ? 'border-primary bg-surface-container-low'
              : 'border-outline-variant bg-surface-container-lowest hover:border-primary hover:bg-surface-container-low/50'
          }`}
          htmlFor="resume-file-input"
          onDragEnter={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(event) => {
            event.preventDefault();
            setDragOver(false);
          }}
          onDrop={onDrop}
        >
          {state.kind === 'uploading' ? (
            <div className="flex flex-col items-center gap-4">
              <span className="relative flex h-12 w-12 items-center justify-center rounded-xl bg-primary-fixed text-primary">
                <span className="animate-pulse-dot inline-block h-2.5 w-2.5 rounded-full bg-primary" />
              </span>
              <div className="flex flex-col gap-1">
                <p className="text-body-lg font-medium text-on-surface">
                  Uploading {state.filename}…
                </p>
                <p className="text-body-sm text-on-surface-variant">
                  Parsing the PDF, then the profile build starts.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary-fixed text-primary">
                <span className="material-symbols-outlined text-[24px]">
                  upload_file
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-body-lg text-on-surface">
                  Drop your resume PDF here or{' '}
                  <span className="text-label-lg font-medium text-primary underline underline-offset-4">
                    browse
                  </span>
                </p>
                <p className="text-body-sm text-on-surface-variant">
                  PDF only · Up to 10 MB
                </p>
              </div>
            </div>
          )}
        </label>
        {state.kind === 'error' && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-outline-variant bg-error-container px-4 py-3">
            <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px] text-on-error-container">
              error
            </span>
            <p className="text-body-sm text-on-error-container">
              {state.message}
            </p>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-label-md font-medium text-on-surface-variant">
          What happens next
        </h2>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
            <span className="w-fit rounded-full bg-primary-fixed px-2.5 py-0.5 text-label-md font-medium text-primary">
              Step 1
            </span>
            <p className="text-body-md text-on-surface-variant">
              Your PDF is parsed — text in reading order, links extracted. The
              file itself is deleted right after parsing; only the structured
              text stays.
            </p>
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
            <span className="w-fit rounded-full bg-primary-fixed px-2.5 py-0.5 text-label-md font-medium text-primary">
              Step 2
            </span>
            <p className="text-body-md text-on-surface-variant">
              An AI builds your profile — sections, items, bullets. Your name,
              email and phone are masked before any AI call.
            </p>
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
            <span className="w-fit rounded-full bg-primary-fixed px-2.5 py-0.5 text-label-md font-medium text-primary">
              Step 3
            </span>
            <p className="text-body-md text-on-surface-variant">
              Your links are checked — GitHub, LeetCode and Codeforces profiles
              are fetched in the background with live progress.
            </p>
          </div>
        </div>
      </section>

      <section aria-label="Privacy notice">
        <div className="flex items-start gap-2.5 rounded-xl border border-outline-variant bg-surface-container-low p-4">
          <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px] text-on-surface-variant">
            shield
          </span>
          <p className="text-body-sm text-on-surface-variant">
            Privacy: contact details are masked before any AI call, and the
            uploaded PDF is deleted right after parsing. The AI runs on a free
            Google tier which may use prompt content to improve its products —
            upload a resume you're comfortable with that.
          </p>
        </div>
      </section>
    </main>
  );
}
