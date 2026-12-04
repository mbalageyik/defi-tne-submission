/**
 * The frame of every page (docs/DESIGN.md §3.2, §2.4): `Page` is the page column (1312 px of content,
 * centred, with the gutters of each width, 40 px above and 96 px below) and stacks its children, the
 * PageHeader and the sheets, with the sheet rhythm between them (56 px on phones, 72 on tablets, 96 from
 * 1024). Group what belongs together (a notice under the header, a ticket beside a chart) in one child.
 *
 * `PageHeader` opens the page: the kicker or the breadcrumb in the label face, the one h1 of the page
 * (balanced, at most two lines at 1440), the lede (at most about 62 characters a line), the page's terms
 * (Glossary) and, from 1024 px on the right, the aside: usually the page's provenance line.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { GlossaryKey } from '../lib/glossary.js';
import { cx } from './atlas/classes.js';
import { Glossary } from './Glossary.js';

/**
 * The page column's width and gutters (20 px below 768, 32 from 768, 40 from 1024, 64 from 1440), for the
 * text parts of a `wide` page. `box-content`: the 1312 px are the content, the gutters come on top.
 */
export const PAGE_COLUMN = 'mx-auto box-content max-w-page px-5 md:px-8 lg:px-10 2xl:px-16';

/** The vertical rhythm between sheets: 56, 72 and 96 px (docs/DESIGN.md §2.4). */
export const SHEET_GAP = 'gap-14 md:gap-18 lg:gap-24';

export interface PageProps {
  readonly children: ReactNode;
  /**
   * Full-bleed children (a map, a night band): the column drops its width and gutters, and each child
   * that holds text puts itself in `PAGE_COLUMN`. Text never runs full-bleed.
   */
  readonly wide?: boolean | undefined;
  readonly className?: string | undefined;
}

export function Page({ children, wide = false, className }: PageProps) {
  return <div className={cx('flex min-w-0 flex-col pb-24 pt-10', SHEET_GAP, wide ? 'w-full' : PAGE_COLUMN, className)}>{children}</div>;
}

export interface Crumb {
  readonly to: string;
  readonly label: string;
}

export interface PageHeaderProps {
  /** The page's short name above the title ("Markets"); with `crumbs`, the current page at the end of the breadcrumb ("Series #18"). */
  readonly kicker: ReactNode;
  /** The h1's text. */
  readonly title: ReactNode;
  /** The paragraph under the title: what the page shows, at most three lines. */
  readonly lede?: ReactNode | undefined;
  /** The page's own words (lib/glossary.ts), shown under the lede. */
  readonly glossary?: readonly GlossaryKey[] | undefined;
  /** On the right from 1024 px, under the title below: usually the page's provenance line. */
  readonly aside?: ReactNode | undefined;
  /** The pages above this one ("Markets"), as links; the kicker follows them as the current page. */
  readonly crumbs?: readonly Crumb[] | undefined;
  /**
   * The title renders its own h1 (a KeyDecoder with `as="h1"`, whose text is the ticker): PageHeader then
   * places it as it is instead of wrapping it in one.
   */
  readonly ownHeading?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * A breadcrumb link: on phones and touch screens its box is 44 px tall and 8 px wider on each side (a tap
 * target, docs/DESIGN.md §6.9 and §10.2), pulled back by the same negative margins so the label line keeps
 * its 16 px rhythm.
 */
export const CRUMB_LINK =
  'inline-flex items-center text-fg-2 underline decoration-rule-2 underline-offset-4 hover:text-fg hover:decoration-fg max-md:-mx-2 max-md:-my-3.5 max-md:min-h-11 max-md:px-2 pointer-coarse:-mx-2 pointer-coarse:-my-3.5 pointer-coarse:min-h-11 pointer-coarse:px-2';

function Breadcrumb({ crumbs, current }: { readonly crumbs: readonly Crumb[]; readonly current: ReactNode }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 type-label text-fg-3">
        {crumbs.map((c) => (
          <li key={c.to} className="flex items-center gap-x-2">
            <Link to={c.to} className={CRUMB_LINK}>
              {c.label}
            </Link>
            <span aria-hidden="true">/</span>
          </li>
        ))}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}

export function PageHeader({ kicker, title, lede, glossary, aside, crumbs, ownHeading = false, className }: PageHeaderProps) {
  return (
    <header className={cx('grid min-w-0 grid-cols-1 gap-x-6 gap-y-5 lg:grid-cols-12', className)}>
      <div className={cx('min-w-0', aside ? 'lg:col-span-8' : 'lg:col-span-10')}>
        {crumbs && crumbs.length > 0 ? <Breadcrumb crumbs={crumbs} current={kicker} /> : <p className="type-label text-fg-3">{kicker}</p>}
        {ownHeading ? <div className="mt-3 min-w-0">{title}</div> : <h1 className="mt-3 type-display text-h1 text-fg">{title}</h1>}
        {lede ? <div className="mt-4 max-w-prose text-lede text-pretty text-fg-2">{lede}</div> : null}
      </div>
      {aside ? <div className="min-w-0 text-caption text-fg-3 lg:col-span-4 lg:text-right">{aside}</div> : null}
      {glossary && glossary.length > 0 ? (
        <div className="min-w-0 lg:col-span-12">
          <Glossary terms={glossary} />
        </div>
      ) : null}
    </header>
  );
}
