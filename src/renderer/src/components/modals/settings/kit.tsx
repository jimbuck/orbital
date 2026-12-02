import { createContext, useContext, useId, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * The pieces every settings page is built from, and the search that runs
 * across them.
 *
 * Search works on what is rendered rather than on a separate index: every
 * page, section and row is always mounted, and a row that does not match the
 * query is hidden (not unmounted, so a half-typed field keeps its text). A
 * section or page with no visible row hides itself with `:has()`, so there is
 * no list of settings to keep in step with the pages.
 */

export const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** Lower-cased words of a query. Empty when there is nothing to search for. */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** Every word of the query appears somewhere in the texts. */
export function matchesQuery(words: readonly string[], ...texts: (string | undefined)[]): boolean {
  if (words.length === 0) return true
  const hay = texts.filter(Boolean).join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}

interface SearchScope {
  words: string[]
  /** The page and section titles above a row, which count towards its match. */
  trail: string[]
}

const Scope = createContext<SearchScope>({ words: [], trail: [] })

export function SearchProvider({ query, children }: { query: string; children: ReactNode }): JSX.Element {
  return <Scope.Provider value={{ words: queryWords(query), trail: [] }}>{children}</Scope.Provider>
}

/** The search's words, for a control that filters its own entries. */
export function useSearchWords(): string[] {
  return useContext(Scope).words
}

/** `text` with the parts the query matched marked. */
export function Hl({ text }: { text: string }): JSX.Element {
  const { words } = useContext(Scope)
  if (words.length === 0) return <>{text}</>
  const lower = text.toLowerCase()
  const marks = new Array<boolean>(text.length).fill(false)
  for (const w of words) {
    for (let i = lower.indexOf(w); i !== -1; i = lower.indexOf(w, i + 1)) marks.fill(true, i, i + w.length)
  }
  const out: ReactNode[] = []
  let i = 0
  while (i < text.length) {
    let j = i
    while (j < text.length && marks[j] === marks[i]) j++
    out.push(
      marks[i] ? (
        <mark key={i} className="rounded-[3px] bg-accent/25 text-inherit">
          {text.slice(i, j)}
        </mark>
      ) : (
        text.slice(i, j)
      )
    )
    i = j
  }
  return <>{out}</>
}

/** Hide a container whose rows are all filtered out. */
const HIDE_EMPTY = '[&:not(:has([data-setting-match]))]:hidden'

/**
 * One page of settings. Shown when it is the active page, or (while searching)
 * whenever one of its rows matches.
 */
export function Page({
  id,
  title,
  description,
  active,
  searching,
  empty,
  children
}: {
  id: string
  title: string
  description?: ReactNode
  active: boolean
  searching: boolean
  /** Searching, and none of its rows match: hidden outright. */
  empty?: boolean
  children: ReactNode
}): JSX.Element {
  const parent = useContext(Scope)
  return (
    <Scope.Provider value={{ words: parent.words, trail: [title] }}>
      <section
        role="tabpanel"
        id={`settings-page-${id}`}
        aria-labelledby={`settings-tab-${id}`}
        data-settings-page={id}
        hidden={searching ? !!empty : !active}
        className={searching ? `mb-9 ${HIDE_EMPTY}` : ''}
      >
        <h2 className={`font-bold text-text ${searching ? 'mb-3 text-[13px] uppercase tracking-[0.6px] text-muted' : 'text-[19px]'}`}>
          {title}
        </h2>
        {description && !searching && (
          <p className="mt-1 max-w-[62ch] text-[12.5px] leading-relaxed text-text-3 text-pretty">{description}</p>
        )}
        <div className={searching ? 'flex flex-col gap-5' : 'mt-6 flex flex-col gap-7'}>{children}</div>
      </section>
    </Scope.Provider>
  )
}

/** A titled group of rows on a card. */
export function Section({
  title,
  description,
  aside,
  bare,
  children
}: {
  title: string
  description?: ReactNode
  /** Something at the right of the heading (an action). */
  aside?: ReactNode
  /** Children bring their own cards: lay them out without one around them. */
  bare?: boolean
  children: ReactNode
}): JSX.Element {
  const parent = useContext(Scope)
  return (
    <Scope.Provider value={{ words: parent.words, trail: [...parent.trail, title] }}>
      <div className={HIDE_EMPTY}>
        <div className="mb-2 flex items-end justify-between gap-3 px-0.5">
          <div className="min-w-0">
            <h3 className="text-[12.5px] font-bold text-text-2">{title}</h3>
            {description && parent.words.length === 0 && (
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim text-pretty">{description}</p>
            )}
          </div>
          {aside}
        </div>
        <div className={bare ? 'flex flex-col gap-3' : 'divide-y divide-line rounded-card border border-line-2 bg-bg/40'}>{children}</div>
      </div>
    </Scope.Provider>
  )
}

/**
 * One setting: its name and what it does on the left, its control on the
 * right, or under them when `stacked` (a control too wide to sit beside them).
 * `keywords` are other words someone might search for it by.
 */
export function Row({
  title,
  description,
  keywords,
  control,
  stacked,
  labelFor,
  children
}: {
  title: string
  description?: ReactNode
  keywords?: string
  control?: ReactNode
  stacked?: boolean
  /** The id of the control, so clicking the title focuses it. */
  labelFor?: string
  children?: ReactNode
}): JSX.Element {
  const { words, trail } = useContext(Scope)
  const descText = typeof description === 'string' ? description : ''
  const match = matchesQuery(words, title, descText, keywords, ...trail)
  const descId = useId()
  const Label = labelFor ? 'label' : 'div'
  return (
    <div
      data-setting-match={match ? '' : undefined}
      hidden={!match}
      className={`px-4 py-3.5 ${stacked ? '' : 'flex items-center justify-between gap-6'}`}
    >
      <div className="min-w-0">
        <Label htmlFor={labelFor} className="block text-[12.5px] font-semibold text-text-2">
          <Hl text={title} />
        </Label>
        {description && (
          <div id={descId} className="mt-0.5 text-[11.5px] leading-relaxed text-dim text-pretty">
            {typeof description === 'string' ? <Hl text={description} /> : description}
          </div>
        )}
      </div>
      {control && <div className={stacked ? 'mt-3' : 'flex flex-none items-center'}>{control}</div>}
      {children}
    </div>
  )
}

/** A searchable block of free-form content (a profile in a list, a panel with its own card). */
export function Block({ keywords, className = '', children }: { keywords: string; className?: string; children: ReactNode }): JSX.Element {
  const { words, trail } = useContext(Scope)
  const match = matchesQuery(words, keywords, ...trail)
  return (
    <div data-setting-match={match ? '' : undefined} hidden={!match} className={className}>
      {children}
    </div>
  )
}

/** A 34×19 pill switch: accent track and white knob when on, dim otherwise. */
export function Toggle({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-[19px] w-[34px] flex-none rounded-full transition-colors ${FOCUS} ${
        checked ? 'bg-accent' : 'bg-line-strong'
      }`}
    >
      <span
        className={`absolute top-[2px] size-[15px] rounded-full transition-all ${
          checked ? 'left-[17px] bg-white' : 'left-[2px] bg-text-3'
        }`}
      />
    </button>
  )
}

/** A compact select for a row's control column. */
export function SelectControl<T extends string>({
  value,
  onChange,
  options,
  label,
  id,
  mono
}: {
  value: T
  onChange: (value: T) => void
  options: readonly { value: T; label: string }[]
  label: string
  id?: string
  mono?: boolean
}): JSX.Element {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        aria-label={label}
        className={`min-w-[180px] appearance-none rounded-btn border border-line-2 bg-bg py-[7px] pl-3 pr-9 text-[12px] text-text-2 [&_option]:bg-elev [&_option]:text-text ${mono ? 'font-mono' : ''} ${FOCUS}`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={13} strokeWidth={1.5} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" />
    </div>
  )
}

export const textControl = `rounded-btn border border-line-2 bg-bg px-3 py-[7px] text-[12px] text-text-2 placeholder:text-faint focus:border-accent/40 ${FOCUS}`

/**
 * A choice between a few options that each need a sentence: a radio group of
 * cards. Native radios, so the arrow keys and one tab stop come for free.
 */
export function ChoiceCards<T extends string>({
  name,
  label,
  value,
  onChange,
  options
}: {
  name: string
  label: string
  value: T
  onChange: (value: T) => void
  options: readonly { value: T; label: string; description: string; icon?: ReactNode }[]
}): JSX.Element {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-1 gap-2 @[620px]:grid-cols-2">
      {options.map((o) => {
        const on = o.value === value
        return (
          <label
            key={o.value}
            className={`flex cursor-pointer items-start gap-2.5 rounded-btn border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/60 ${
              on ? 'border-accent/50 bg-accent/[0.08]' : 'border-line-2 bg-bg hover:bg-hover'
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={on}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.icon && <span className={`mt-px flex-none ${on ? 'text-accent' : 'text-muted'}`}>{o.icon}</span>}
            <span className="min-w-0">
              <span className={`block text-[12.5px] font-semibold ${on ? 'text-text' : 'text-text-2'}`}>{o.label}</span>
              <span className="mt-0.5 block text-[11.5px] leading-snug text-dim">{o.description}</span>
            </span>
          </label>
        )
      })}
    </div>
  )
}
