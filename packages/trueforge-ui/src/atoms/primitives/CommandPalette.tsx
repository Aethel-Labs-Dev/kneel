'use client';

import { ArrowDown, ArrowUp, Command, CornerDownLeft, Search } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '../lib/cn.js';
import { themePortalRoot } from '../lib/themePortalRoot.js';

export interface CommandPaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string | undefined;
  icon?: ReactNode | undefined;
  keywords?: string | undefined;
  shortcut?: string | undefined;
  preview?:
    | {
        description: string;
        details?: readonly [string, string][] | undefined;
      }
    | undefined;
  onSelect?: (() => void) | undefined;
}

export interface CommandPaletteProps {
  items: readonly CommandPaletteItem[];
  placeholder?: string | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  defaultOpen?: boolean | undefined;
  shortcutKey?: string | undefined;
  renderTrigger?:
    | ((args: { open: boolean; toggle: () => void; triggerRef: RefObject<HTMLButtonElement | null> }) => ReactNode)
    | undefined;
  triggerLabel?: string | undefined;
  className?: string | undefined;
}

/**
 * Case-insensitive subsequence fuzzy matcher adapted from 21st.dev CommandPalette (#46285).
 * Returns matched character indices and a ranking score (lower is better), or null.
 */
export function fuzzyMatchCommand(text: string, query: string): { idx: number[]; score: number } | null {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { idx: [], score: 0 };
  }
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) {
    return {
      idx: Array.from({ length: q.length }, (_, i) => at + i),
      score: at * 0.5,
    };
  }
  const idx: number[] = [];
  let j = 0;
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] === q[j]) {
      idx.push(i);
      j++;
    }
  }
  if (j < q.length || idx.length === 0) {
    return null;
  }
  const first = idx[0] ?? 0;
  const last = idx[idx.length - 1] ?? first;
  return { idx, score: 20 + (last - first) };
}

function HighlightedTitle({ text, idx }: { text: string; idx: readonly number[] }) {
  if (idx.length === 0) {
    return <>{text}</>;
  }
  const matched = new Set(idx);
  return (
    <>
      {Array.from(text).map((char, i) =>
        matched.has(i) ? (
          <span
            key={i}
            className="font-semibold text-text-primary underline decoration-focus-ring decoration-2 underline-offset-[3px]"
          >
            {char}
          </span>
        ) : (
          char
        ),
      )}
    </>
  );
}

function KeyCap({ children, pressed, label }: { children: ReactNode; pressed?: boolean; label?: string }) {
  return (
    <kbd
      aria-label={label}
      className={cn(
        'inline-grid h-5 min-w-5 place-items-center rounded border border-border bg-primary-bg px-1 text-[11px] font-medium text-text-secondary transition-transform duration-75',
        pressed && 'translate-y-px',
      )}
    >
      {children}
    </kbd>
  );
}

/**
 * Keyboard-first Cmd/Ctrl+K command palette styled with Kneel's native Obsidian & Forged Zinc tokens.
 */
export function CommandPalette({
  items,
  placeholder = 'Type a command, session, or setting…',
  open: controlledOpen,
  onOpenChange,
  defaultOpen = false,
  shortcutKey = 'k',
  renderTrigger,
  triggerLabel = 'Commands',
  className,
}: CommandPaletteProps) {
  const uid = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const setOpenState = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(open) : next;
      if (controlledOpen === undefined) {
        setUncontrolledOpen(resolved);
      }
      onOpenChange?.(resolved);
      if (!resolved) {
        setQuery('');
        setActiveIndex(0);
        window.setTimeout(() => triggerRef.current?.focus(), 0);
      }
    },
    [controlledOpen, onOpenChange, open],
  );

  const groups = useMemo(() => {
    const scored = items
      .map(item => {
        const titleMatch = fuzzyMatchCommand(item.title, query);
        const metaMatch = query
          ? fuzzyMatchCommand(`${item.subtitle ?? ''} ${item.keywords ?? ''} ${item.group}`, query)
          : null;
        if (!titleMatch && !metaMatch) {
          return null;
        }
        return {
          item,
          idx: titleMatch?.idx ?? [],
          score: titleMatch ? titleMatch.score : 60 + (metaMatch?.score ?? 0),
        };
      })
      .filter((entry): entry is { item: CommandPaletteItem; idx: number[]; score: number } => entry !== null);

    if (query.trim()) {
      scored.sort((a, b) => a.score - b.score);
    }

    const grouped: { name: string; rows: typeof scored }[] = [];
    for (const entry of scored) {
      let bucket = grouped.find(g => g.name === entry.item.group);
      if (!bucket) {
        bucket = { name: entry.item.group, rows: [] };
        grouped.push(bucket);
      }
      bucket.rows.push(entry);
    }
    return grouped;
  }, [items, query]);

  const flatRows = useMemo(() => groups.flatMap(g => g.rows), [groups]);
  const safeIndex = flatRows.length === 0 ? -1 : Math.min(activeIndex, flatRows.length - 1);
  const current = (safeIndex >= 0 ? flatRows[safeIndex] : undefined)?.item;

  useEffect(() => {
    if (!shortcutKey) return;
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === shortcutKey.toLowerCase()) {
        event.preventDefault();
        setOpenState(prev => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [setOpenState, shortcutKey]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (safeIndex < 0) return;
    const el = listRef.current?.querySelector(`[data-palette-index="${String(safeIndex)}"]`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [safeIndex]);

  const runItem = useCallback(
    (item?: CommandPaletteItem) => {
      if (!item) return;
      item.onSelect?.();
      setOpenState(false);
    },
    [setOpenState],
  );

  const onDialogKeyDown = (event: ReactKeyboardEvent) => {
    const count = flatRows.length;
    const flash = (key: string) => {
      setPressedKey(key);
      window.setTimeout(() => setPressedKey(null), 140);
    };
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (count > 0) setActiveIndex(i => (i + 1) % count);
      flash('down');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (count > 0) setActiveIndex(i => (i - 1 + count) % count);
      flash('up');
    } else if (event.key === 'Home') {
      event.preventDefault();
      if (count > 0) setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      if (count > 0) setActiveIndex(Math.max(0, count - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      flash('enter');
      runItem(current);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpenState(false);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      inputRef.current?.focus();
    }
  };

  let rowCounter = -1;

  const modalContent = open ? (
    <div className="fixed inset-0 z-50 grid place-items-start justify-items-center px-3 pt-[8vh] sm:px-4">
      <div
        aria-hidden="true"
        onClick={() => setOpenState(false)}
        className="absolute inset-0 bg-[var(--overlay)] backdrop-blur-xs"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onDialogKeyDown}
        className="relative w-full max-w-2xl overflow-hidden rounded-2xl border border-border bg-card-bg text-text-primary shadow-2xl"
      >
        <div className="relative flex items-center gap-3 border-b border-border px-4">
          <Search className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${uid}-list`}
            aria-activedescendant={current ? `${uid}-opt-${current.id}` : undefined}
            aria-label="Search commands"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            className="h-12 min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none focus:outline-none focus-visible:!outline-none placeholder:text-text-secondary sm:h-13 sm:text-base"
          />
          <kbd className="rounded border border-border bg-secondary-bg px-1.5 py-0.5 text-[11px] font-medium text-text-secondary">
            Esc
          </kbd>
        </div>

        <div className="relative grid sm:grid-cols-[1.15fr_1fr]">
          <ul
            ref={listRef}
            role="listbox"
            id={`${uid}-list`}
            aria-label="Command results"
            className="max-h-[min(22rem,55vh)] overflow-y-auto p-2"
          >
            {flatRows.length === 0 ? (
              <li className="grid h-36 place-items-center px-4 text-center text-sm text-text-secondary">
                No commands match “{query}”.
              </li>
            ) : (
              groups.map(group => (
                <li key={group.name} role="presentation">
                  <p className="sticky top-0 z-10 bg-card-bg/95 px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-secondary backdrop-blur">
                    {group.name}
                  </p>
                  <ul role="group" aria-label={group.name}>
                    {group.rows.map(({ item, idx }) => {
                      rowCounter++;
                      const rowIndex = rowCounter;
                      const selected = rowIndex === safeIndex;
                      return (
                        <li
                          key={item.id}
                          id={`${uid}-opt-${item.id}`}
                          data-palette-index={rowIndex}
                          role="option"
                          aria-selected={selected}
                          onMouseMove={() => setActiveIndex(rowIndex)}
                          onClick={() => runItem(item)}
                          className={cn(
                            'relative flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-sm transition-colors',
                            selected
                              ? 'bg-secondary-bg text-text-primary'
                              : 'text-text-secondary hover:bg-secondary-bg/60',
                          )}
                        >
                          {selected ? (
                            <span
                              aria-hidden="true"
                              className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary-button-bg"
                            />
                          ) : null}
                          {item.icon ? (
                            <span
                              className={cn(
                                'grid size-7 shrink-0 place-items-center rounded-lg border border-border transition-colors',
                                selected
                                  ? 'border-transparent bg-primary-button-bg text-primary-button-text'
                                  : 'bg-primary-bg text-text-secondary',
                              )}
                            >
                              {item.icon}
                            </span>
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-text-primary">
                              <HighlightedTitle text={item.title} idx={idx} />
                            </span>
                            {item.subtitle ? (
                              <span className="block truncate text-xs text-text-secondary">{item.subtitle}</span>
                            ) : null}
                          </span>
                          {item.shortcut ? (
                            <kbd className="rounded border border-border bg-primary-bg px-1.5 py-0.5 text-[11px] text-text-secondary">
                              {item.shortcut}
                            </kbd>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))
            )}
          </ul>

          <div className="hidden border-l border-border bg-primary-bg/40 p-4 sm:flex sm:flex-col sm:justify-between">
            {current ? (
              <div>
                <div className="grid size-12 place-items-center rounded-xl border border-border bg-secondary-bg text-text-primary">
                  {current.icon ?? <Search className="size-5" aria-hidden="true" />}
                </div>
                <h3 className="mt-3 text-sm font-semibold text-text-primary">{current.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                  {current.preview?.description ?? current.subtitle ?? 'Press Enter to open or run this action.'}
                </p>
                {current.preview?.details && current.preview.details.length > 0 ? (
                  <dl className="mt-3 space-y-1.5 text-xs">
                    {current.preview.details.map(([label, val]) => (
                      <div key={label} className="flex justify-between gap-3 border-b border-border/70 pb-1">
                        <dt className="text-text-secondary">{label}</dt>
                        <dd className="truncate font-medium text-text-primary">{val}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-text-secondary">Try typing a session name, setting, or navigation target.</p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-text-secondary">
          <span aria-live="polite">
            {flatRows.length} {flatRows.length === 1 ? 'result' : 'results'}
          </span>
          <span className="flex items-center gap-3" aria-hidden="true">
            <span className="flex items-center gap-1">
              <KeyCap pressed={pressedKey === 'up'}>
                <ArrowUp className="size-3" />
              </KeyCap>
              <KeyCap pressed={pressedKey === 'down'}>
                <ArrowDown className="size-3" />
              </KeyCap>
              <span>move</span>
            </span>
            <span className="flex items-center gap-1">
              <KeyCap pressed={pressedKey === 'enter'}>
                <CornerDownLeft className="size-3" />
              </KeyCap>
              <span>select</span>
            </span>
          </span>
        </div>
      </div>
    </div>
  ) : null;

  const portalTarget = typeof document !== 'undefined' ? themePortalRoot(anchorRef.current) : null;

  return (
    <div ref={anchorRef} className={className}>
      {renderTrigger ? (
        renderTrigger({ open, toggle: () => setOpenState(prev => !prev), triggerRef })
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpenState(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="Open command palette"
          className="inline-flex h-8 w-full items-center gap-2 rounded-lg border border-border bg-primary-bg px-2.5 text-xs text-text-secondary transition-colors hover:bg-secondary-bg hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <Search className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">{triggerLabel}</span>
          <span className="flex items-center gap-0.5 text-[10px]" aria-hidden="true">
            <Command className="size-2.5" />K
          </span>
        </button>
      )}
      {modalContent && portalTarget ? createPortal(modalContent, portalTarget) : modalContent}
    </div>
  );
}
