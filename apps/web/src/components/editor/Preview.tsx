import type { Contact, ProfileSection } from '@tempercv/shared';
import { useEffect, useRef, useState } from 'react';
import { parseBold } from '../../lib/editor/bold';

/** A4 at 96 dpi, in CSS pixels. */
const PAGE_WIDTH = 794;
const PAGE_HEIGHT = 1123;

interface PreviewProps {
  contact: Contact;
  sections: ProfileSection[];
}

function Rich({ text }: { text: string }) {
  return parseBold(text).map((segment, i) =>
    segment.bold ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments are derived from the text on every render and hold no state.
      <strong key={i}>{segment.text}</strong>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
      <span key={i}>{segment.text}</span>
    ),
  );
}

/**
 * P3.1 — the live preview. A plain single column for now: P3.2 replaces
 * this markup with the one template that preview and PDF share. The page is
 * laid out at A4 width and scaled to fit, so the one-page warning measures
 * real layout rather than guessing from character counts.
 */
export default function Preview({ contact, sections }: PreviewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState(PAGE_HEIGHT);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const width = frame.current?.clientWidth ?? 0;
      if (width > 0) {
        setScale(Math.min(1, width / PAGE_WIDTH));
      }
      // offsetHeight ignores the transform: this is the unscaled height.
      setHeight(page.current?.offsetHeight ?? PAGE_HEIGHT);
    });
    if (frame.current) observer.observe(frame.current);
    if (page.current) observer.observe(page.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Sub-pixel rounding must not turn a full page into "two pages".
  const pages = Math.ceil((height - 1) / PAGE_HEIGHT);
  const contactLine = [
    contact.email,
    contact.phone,
    ...contact.links.map((l) => l.url.replace(/^(https?:\/\/|mailto:)/, '')),
  ].filter((part) => part !== null);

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
      <div ref={frame} className="w-full">
        <div
          className="relative overflow-hidden rounded-lg border border-outline-variant"
          style={{
            width: PAGE_WIDTH * scale,
            height: Math.max(height, PAGE_HEIGHT) * scale,
          }}
        >
          <div
            ref={page}
            data-testid="preview-page"
            className="origin-top-left bg-white p-12 text-black"
            style={{
              width: PAGE_WIDTH,
              minHeight: PAGE_HEIGHT,
              height: 'max-content',
              transform: `scale(${scale})`,
            }}
          >
            {contact.name !== null && (
              <h2 className="text-center font-semibold text-[24px]">
                {contact.name}
              </h2>
            )}
            {contactLine.length > 0 && (
              <p className="break-words text-center text-[12px]">
                {contactLine.join(' · ')}
              </p>
            )}
            {sections.map((section, s) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id of their own and the preview holds no state.
              <section key={s} className="mt-4">
                <h3 className="border-black border-b font-semibold text-[14px] uppercase">
                  {section.title}
                </h3>
                {section.items.map((item) => (
                  <div key={item.id} className="mt-2 text-[13px] leading-snug">
                    <div className="flex justify-between gap-4">
                      <span className="font-semibold">
                        {item.heading !== null && <Rich text={item.heading} />}
                      </span>
                      <span className="shrink-0">{item.dates}</span>
                    </div>
                    {item.subheading !== null && (
                      <p className="italic">
                        <Rich text={item.subheading} />
                      </p>
                    )}
                    <ul className="list-disc pl-5">
                      {item.bullets.map(
                        (bullet, b) =>
                          bullet.trim() !== '' && (
                            // biome-ignore lint/suspicious/noArrayIndexKey: bullets are plain strings with no id.
                            <li key={b}>
                              <Rich text={bullet} />
                            </li>
                          ),
                      )}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
