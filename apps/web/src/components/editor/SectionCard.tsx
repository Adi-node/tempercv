import type {
  EditorFinding,
  ProfileItem,
  ProfileSection,
} from '@tempercv/shared';
import {
  bulletForFinding,
  ProfileSectionKindSchema,
  sectionEstimate,
  sectionTargets,
} from '@tempercv/shared';
import { type KeyboardEvent, useState } from 'react';
import { toggleBold } from '../../lib/editor/bold';
import {
  addBullet,
  addItem,
  deleteItem,
  deleteSection,
  moveSection,
  removeBullet,
  SECTION_TITLES,
  setBullet,
  setItemField,
  setItemLinks,
  setSectionKind,
  setSectionTitle,
  toggleHidden,
} from '../../lib/editor/ops';
import type { Improver } from '../../lib/editor/use-suggestion';
import FindingBadges from './FindingBadges';
import SuggestionCard from './SuggestionCard';

/** Apply a pure edit; `mergeKey` groups typing into one undo step. */
export type Edit = (
  change: (sections: ProfileSection[]) => ProfileSection[],
  mergeKey?: string,
) => void;

interface SectionCardProps {
  section: ProfileSection;
  index: number;
  count: number;
  findings: EditorFinding[];
  edit: Edit;
  improver: Improver;
  /** From contact: a bullet holding it is never sent to the AI. */
  name: string | null;
}

const INPUT =
  'w-full rounded border border-outline-variant bg-surface-container-lowest px-2 py-1 text-body-md text-on-surface focus:border-primary focus:outline-none';
const ICON_BUTTON =
  'inline-flex items-center rounded p-1 text-on-surface-variant hover:bg-surface-container disabled:opacity-30';

const LINK_BUTTON =
  'text-label-md font-medium text-primary hover:underline disabled:opacity-40';

function IconButton(props: {
  icon: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={ICON_BUTTON}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span className="material-symbols-outlined text-[18px]">
        {props.icon}
      </span>
    </button>
  );
}

/** A blank title is never saved, but the field may be blank while retyping. */
function TitleInput(props: { title: string; onChange: (t: string) => void }) {
  const [blank, setBlank] = useState<string | null>(null);
  return (
    <input
      aria-label="Section title"
      className={`${INPUT} min-w-0 flex-1 font-semibold uppercase`}
      value={blank ?? props.title}
      onChange={(e) => {
        const value = e.target.value;
        setBlank(value.trim() === '' ? value : null);
        props.onChange(value);
      }}
      onBlur={() => {
        setBlank(null);
      }}
    />
  );
}

export default function SectionCard({
  section,
  index,
  count,
  findings,
  edit,
  improver,
  name: person,
}: SectionCardProps) {
  const name = section.title;
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
    >
      <div className="flex items-center gap-1">
        <TitleInput
          title={section.title}
          onChange={(title) =>
            edit((s) => setSectionTitle(s, index, title), `title:${index}`)
          }
        />
        <IconButton
          icon="arrow_upward"
          label={`Move ${name} up`}
          disabled={index === 0}
          onClick={() => edit((s) => moveSection(s, index, -1))}
        />
        <IconButton
          icon="arrow_downward"
          label={`Move ${name} down`}
          disabled={index === count - 1}
          onClick={() => edit((s) => moveSection(s, index, 1))}
        />
        <IconButton
          icon={section.hidden ? 'visibility_off' : 'visibility'}
          label={section.hidden ? `Show ${name}` : `Hide ${name}`}
          onClick={() => edit((s) => toggleHidden(s, index))}
        />
        <IconButton
          icon="delete"
          label={`Delete ${name}`}
          onClick={() => edit((s) => deleteSection(s, index))}
        />
      </div>
      <label className="flex items-center gap-2 text-body-sm text-on-surface-variant">
        Section type
        <select
          className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 text-on-surface"
          value={section.kind}
          onChange={(e) => {
            const kind = ProfileSectionKindSchema.parse(e.target.value);
            edit((s) => setSectionKind(s, index, kind));
          }}
        >
          {ProfileSectionKindSchema.options.map((kind) => (
            <option key={kind} value={kind}>
              {SECTION_TITLES[kind]}
            </option>
          ))}
        </select>
      </label>

      <FindingBadges
        key={findings.map((f) => f.id).join()}
        findings={findings}
        canFix={(f) =>
          improver.busy === null &&
          improver.suggestions.length === 0 &&
          bulletForFinding([section], f) !== null
        }
        onFix={(f) => {
          const at = bulletForFinding([section], f);
          if (at) void improver.improve(at.itemId, at.bullet, f.id);
        }}
      />

      {!section.hidden && (
        <SectionImprover
          section={section}
          index={index}
          person={person}
          improver={improver}
        />
      )}

      {section.hidden ? (
        <p className="text-body-sm text-on-surface-variant">
          Hidden — not on the resume, and not roasted.
        </p>
      ) : (
        section.items.map((item, i) => (
          <ItemFields
            key={item.id}
            item={item}
            section={index}
            index={i}
            edit={edit}
            improver={improver}
            links={section.kind !== 'skills'}
          />
        ))
      )}
      {!section.hidden && (
        <button
          type="button"
          className={`${LINK_BUTTON} self-start`}
          onClick={() => edit((s) => addItem(s, index))}
        >
          + Add entry
        </button>
      )}
    </section>
  );
}

/**
 * P3.4 — "Improve the whole section as a list of before and after changes",
 * "with an estimate shown before it runs".
 */
function SectionImprover(props: {
  section: ProfileSection;
  index: number;
  person: string | null;
  improver: Improver;
}) {
  const { section, index, person, improver } = props;
  const { busy, suggestions, limit } = improver;
  const [asking, setAsking] = useState(false);
  const targets = sectionTargets(section, person);
  // Item ids can repeat across sections, so the bullet text decides too.
  const open = suggestions.filter((s) =>
    section.items.some(
      (item) =>
        item.id === s.targetRef && item.bullets.includes(s.originalText),
    ),
  );
  const running = busy && 'section' in busy && busy.section === index;

  if (running) {
    return (
      <p role="status" className="text-body-sm text-on-surface-variant">
        {busy.total === 0
          ? 'Starting…'
          : busy.done < busy.total
            ? `Writing suggestions: ${busy.done} of ${busy.total}…`
            : 'Checking that they read well together…'}
      </p>
    );
  }
  if (open.length > 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-body-sm text-on-surface">
        <span>
          {open.length} suggestion{open.length === 1 ? '' : 's'} to review
          below.
        </span>
        {open.length > 1 && (
          <button
            type="button"
            className={LINK_BUTTON}
            disabled={busy !== null}
            onClick={() => void improver.rejectAll(open.map((s) => s.id))}
          >
            Reject all
          </button>
        )}
      </div>
    );
  }
  if (targets.length === 0 || limit === null) return null;

  const { run, skipped, remaining } = sectionEstimate(
    targets.length,
    improver.used,
    limit,
  );
  const blocked = busy !== null || suggestions.length > 0;
  if (!asking) {
    return (
      <button
        type="button"
        className={`${LINK_BUTTON} self-start`}
        disabled={blocked}
        title={
          suggestions.length > 0
            ? 'Accept or reject the open suggestions first'
            : undefined
        }
        onClick={() => setAsking(true)}
      >
        Improve section
      </button>
    );
  }
  return (
    <fieldset
      aria-label="Estimate"
      className="flex flex-col gap-2 rounded-lg border border-outline-variant bg-surface-container p-3 text-body-sm text-on-surface"
    >
      <p>
        {run === 0
          ? `No suggestions left today (limit ${limit}).`
          : `This uses ${run} of your ${remaining} remaining suggestions today, one per bullet.`}
        {run > 0 && skipped > 0 && ` The last ${skipped} will not be improved.`}
        {run > 7 && ' It can take a few minutes.'}
      </p>
      <div className="flex gap-3">
        {run > 0 && (
          <button
            type="button"
            className={LINK_BUTTON}
            disabled={blocked}
            onClick={() => {
              setAsking(false);
              void improver.improveSection(index, section.title);
            }}
          >
            Improve {run} bullet{run === 1 ? '' : 's'}
          </button>
        )}
        <button
          type="button"
          className={LINK_BUTTON}
          onClick={() => setAsking(false)}
        >
          Cancel
        </button>
      </div>
    </fieldset>
  );
}

function ItemFields(props: {
  item: ProfileItem;
  section: number;
  index: number;
  edit: Edit;
  improver: Improver;
  /** Skill rows print no links, so they offer none. */
  links: boolean;
}) {
  const { item, section: s, index: i, edit, improver, links } = props;
  const { suggestions, busy } = improver;
  const suggestionFor = (bullet: string) =>
    suggestions.find(
      (x) => x.targetRef === item.id && x.originalText === bullet,
    );
  const isWriting = (bullet: string): boolean =>
    busy !== null &&
    'itemId' in busy &&
    busy.itemId === item.id &&
    busy.bullet === bullet;

  const field = (name: 'heading' | 'subheading' | 'dates', label: string) => (
    <input
      aria-label={label}
      placeholder={label}
      className={INPUT}
      value={item[name] ?? ''}
      onChange={(e) =>
        edit(
          (all) => setItemField(all, s, i, name, e.target.value),
          `${name}:${s}:${i}`,
        )
      }
    />
  );

  const onBoldKey = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    b: number,
  ): void => {
    if (!(event.ctrlKey || event.metaKey) || event.key !== 'b') return;
    event.preventDefault();
    const box = event.currentTarget;
    const next = toggleBold(box.value, box.selectionStart, box.selectionEnd);
    edit((all) => setBullet(all, s, i, b, next.text));
    requestAnimationFrame(() => {
      box.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  };

  return (
    <div className="flex flex-col gap-2 border-outline-variant border-t pt-3">
      <div className="flex items-center gap-2">
        {field('heading', 'Heading')}
        <IconButton
          icon="delete"
          label={`Delete entry ${item.heading ?? i + 1}`}
          onClick={() => edit((all) => deleteItem(all, s, i))}
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field('subheading', 'Subheading')}
        {field('dates', 'Dates')}
      </div>
      {links &&
        (item.links ?? []).map((link, l) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: links are plain strings; the input is fully controlled.
          <div key={l} className="flex items-center gap-2">
            <input
              aria-label={`Link ${l + 1}`}
              placeholder="https://…"
              className={`${INPUT} min-w-0 flex-1`}
              value={link}
              onChange={(e) =>
                edit(
                  (all) =>
                    setItemLinks(
                      all,
                      s,
                      i,
                      (item.links ?? []).map((x, at) =>
                        at === l ? e.target.value : x,
                      ),
                    ),
                  `link:${s}:${i}:${l}`,
                )
              }
            />
            <IconButton
              icon="close"
              label={`Remove link ${l + 1}`}
              onClick={() =>
                edit((all) =>
                  setItemLinks(
                    all,
                    s,
                    i,
                    (item.links ?? []).filter((_, at) => at !== l),
                  ),
                )
              }
            />
          </div>
        ))}
      {links && (item.links ?? []).length < 6 && (
        <button
          type="button"
          className="self-start text-label-md font-medium text-primary hover:underline"
          onClick={() =>
            edit((all) => setItemLinks(all, s, i, [...(item.links ?? []), '']))
          }
        >
          + Add link
        </button>
      )}
      {item.bullets.map((bullet, b) => {
        // Two identical bullets share one card, under the first.
        const suggestion =
          item.bullets.indexOf(bullet) === b
            ? suggestionFor(bullet)
            : undefined;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: bullets are plain strings with no id; the textarea is fully controlled.
          <div key={b} className="flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <textarea
                aria-label={`Bullet ${b + 1}`}
                className={`${INPUT} field-sizing-content resize-y`}
                rows={2}
                value={bullet}
                onKeyDown={(e) => {
                  onBoldKey(e, b);
                }}
                onChange={(e) =>
                  edit(
                    (all) => setBullet(all, s, i, b, e.target.value),
                    `bullet:${s}:${i}:${b}`,
                  )
                }
              />
              <IconButton
                icon={isWriting(bullet) ? 'hourglass_top' : 'auto_fix_high'}
                label={
                  isWriting(bullet)
                    ? 'Writing a suggestion…'
                    : suggestions.length > 0 && !suggestionFor(bullet)
                      ? 'Accept or reject the open suggestions first'
                      : `Improve bullet ${b + 1}`
                }
                disabled={
                  busy !== null ||
                  suggestions.length > 0 ||
                  bullet.trim() === ''
                }
                onClick={() => void improver.improve(item.id, bullet)}
              />
              <IconButton
                icon="close"
                label={`Remove bullet ${b + 1}`}
                onClick={() => edit((all) => removeBullet(all, s, i, b))}
              />
            </div>
            {isWriting(bullet) && (
              <p role="status" className="text-body-sm text-on-surface-variant">
                Writing a suggestion…
              </p>
            )}
            {suggestion && (
              <SuggestionCard
                key={suggestion.id}
                suggestion={suggestion}
                improver={improver}
              />
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="self-start text-label-md font-medium text-primary hover:underline"
        onClick={() => edit((all) => addBullet(all, s, i))}
      >
        + Add bullet
      </button>
    </div>
  );
}
