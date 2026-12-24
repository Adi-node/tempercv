import type {
  Contact,
  ParseWarning,
  ProfileItem,
  ProfileSection,
} from '@tempercv/shared';
import { hostOf } from '../lib/format';

interface ProfileCardProps {
  contact: Contact;
  sections: ProfileSection[];
  warnings: ParseWarning[];
}

/**
 * P1.7 — the structured profile, from the Stitch screen's left column.
 * Everything rendered is verbatim profile data: headings, subheadings,
 * dates and bullets exactly as extracted — the UI never rewrites or
 * reorders the resume's own words.
 */
export default function ProfileCard({
  contact,
  sections,
  warnings,
}: ProfileCardProps) {
  const hasContact =
    contact.name !== null ||
    contact.email !== null ||
    contact.phone !== null ||
    contact.links.length > 0;

  return (
    <section className="flex flex-col gap-6 rounded-xl border border-outline-variant bg-surface-container-lowest p-6">
      <h2 className="border-b border-outline-variant pb-4 text-headline-sm font-semibold text-on-surface">
        Your profile
      </h2>

      {hasContact ? (
        <div className="flex flex-col gap-3 rounded-lg border border-outline-variant bg-surface-container-low p-4">
          {contact.name !== null && (
            <h3 className="text-headline-sm font-semibold text-on-surface">
              {contact.name}
            </h3>
          )}
          <div className="flex flex-wrap items-center gap-3 text-body-sm text-on-surface-variant">
            {contact.email !== null && <span>{contact.email}</span>}
            {contact.email !== null && contact.phone !== null && (
              <span className="text-outline-variant">·</span>
            )}
            {contact.phone !== null && <span>{contact.phone}</span>}
          </div>
          {contact.links.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {contact.links.map((link) => (
                <a
                  key={link.url}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant bg-surface-container-lowest px-2.5 py-1 text-label-md font-medium text-on-surface transition-colors duration-150 hover:bg-surface-container"
                >
                  <span>{hostOf(link.url)}</span>
                  <span className="material-symbols-outlined text-[14px] text-on-surface-variant">
                    open_in_new
                  </span>
                </a>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1.5 pt-1 text-on-surface-variant">
            <span className="material-symbols-outlined text-[14px]">lock</span>
            <span className="text-body-sm">
              contact details are stored separately and masked before any AI
              call
            </span>
          </div>
        </div>
      ) : (
        <p className="text-body-sm text-on-surface-variant">
          No contact details were detected in the resume.
        </p>
      )}

      <div className="flex flex-col gap-4">
        {sections.map((section, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: sections have no stable id of their own, kinds can repeat, and nothing here reorders them.
            key={`${section.kind}:${index}`}
            className="flex flex-col gap-4 rounded-lg border border-outline-variant p-4"
          >
            <div className="text-label-sm font-medium tracking-wider text-on-surface-variant">
              {section.title.toUpperCase()}
              {section.hidden === true && ' · HIDDEN'}
            </div>
            {section.items.map((item: ProfileItem) => (
              <div key={item.id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    {item.heading !== null && (
                      <h4 className="text-label-lg font-medium text-on-surface">
                        {item.heading}
                      </h4>
                    )}
                    {item.subheading !== null && (
                      <p className="text-body-sm text-on-surface-variant">
                        {item.subheading}
                      </p>
                    )}
                  </div>
                  {item.dates !== null && (
                    <span className="text-body-sm tabular-nums text-on-surface-variant">
                      {item.dates}
                    </span>
                  )}
                </div>
                {item.bullets.length > 0 && (
                  <ul className="list-inside list-disc space-y-1 pt-1 text-body-md text-on-surface-variant">
                    {item.bullets.map((bullet, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: bullets are plain strings with no stable id; two identical bullets in one item are legitimate, and nothing here reorders them.
                      <li key={`${item.id}:${index}`}>{bullet}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>

      {warnings.length > 0 && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-outline-variant bg-primary-fixed/40 px-4 py-3">
          {warnings.map((warning) => (
            <div key={warning.kind} className="flex items-start gap-2.5">
              <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px] text-primary">
                warning
              </span>
              <p className="text-body-sm text-on-surface">{warning.message}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
