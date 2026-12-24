import {
  type Contact,
  type ProfileSection,
  RESUME_PAGE,
  renderResumeHtml,
} from '@tempercv/shared';
import { useEffect, useRef, useState } from 'react';

const { width: PAGE_WIDTH, height: PAGE_HEIGHT, margin: MARGIN } = RESUME_PAGE;

interface PreviewProps {
  contact: Contact;
  /** Every section, hidden ones included: the template leaves them out. */
  sections: ProfileSection[];
}

/**
 * P3.2 — the live preview: the one template, in a frame so the app's styles
 * cannot touch it. The same HTML is what the PDF export prints. The page is
 * laid out at its real width and scaled to fit, so the one-page warning
 * measures real layout rather than guessing from character counts.
 */
export default function Preview({ contact, sections }: PreviewProps) {
  const wrapper = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const html = renderResumeHtml(sections, contact, { markPlaceholders: true });
  // Loaded once; later edits swap the body so the preview never flashes.
  const [initialHtml] = useState(html);
  const [loaded, setLoaded] = useState(false);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState<number>(PAGE_HEIGHT);
  const [placeholders, setPlaceholders] = useState(0);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const width = wrapper.current?.clientWidth ?? 0;
      if (width > 0) setScale(Math.min(1, width / PAGE_WIDTH));
    });
    if (wrapper.current) observer.observe(wrapper.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!loaded || !doc) return;
    const next = new DOMParser().parseFromString(html, 'text/html');
    doc.body.replaceWith(doc.adoptNode(next.body));
    const measure = (): void => {
      setHeight(doc.body.offsetHeight);
      setPlaceholders(doc.querySelectorAll('mark').length);
    };
    measure();
    void doc.fonts.ready.then(measure);
  }, [html, loaded]);

  // The body includes both margins; each printed page has its own pair.
  // Sub-pixel rounding must not turn a full page into "two pages".
  const pages = Math.ceil(
    (height - 2 * MARGIN - 1) / (PAGE_HEIGHT - 2 * MARGIN),
  );
  const shown = Math.max(height, PAGE_HEIGHT);

  return (
    <div className="flex flex-col gap-3">
      {pages > 1 && (
        <p
          role="status"
          className="rounded-lg border border-outline-variant bg-primary-fixed/40 px-4 py-2 text-body-sm text-on-surface"
        >
          Longer than one page (about {pages} pages in this preview). Aim for
          one.
        </p>
      )}
      {placeholders > 0 && (
        <p className="rounded-lg border border-outline-variant bg-primary-fixed/40 px-4 py-2 text-body-sm text-on-surface">
          The highlighted placeholders stand where contact details were hidden
          from the AI. Edit those lines to type them back.
        </p>
      )}
      <div ref={wrapper} className="w-full">
        <div
          className="overflow-hidden rounded-lg border border-outline-variant bg-white"
          style={{ width: PAGE_WIDTH * scale, height: shown * scale }}
        >
          <iframe
            ref={frame}
            title="Resume preview"
            data-testid="preview-page"
            // No scripts; same origin only so the height can be measured.
            sandbox="allow-same-origin"
            tabIndex={-1}
            srcDoc={initialHtml}
            onLoad={() => setLoaded(true)}
            className="pointer-events-none block origin-top-left border-0"
            style={{
              width: PAGE_WIDTH,
              height: shown,
              transform: `scale(${scale})`,
            }}
          />
        </div>
      </div>
    </div>
  );
}
