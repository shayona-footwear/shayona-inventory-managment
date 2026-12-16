'use client'

// Walk-in customer name with suggestions from past walk-in bills (owner, 15 Dec 2026): picking one
// fills the name and the phone they gave before. The list is loaded once per screen by the caller.

import { useMemo, useState } from 'react'
import { matchWalkIns, type WalkInCustomer } from '@/lib/billing/walk-in-list'

export function WalkInNameInput({ value, onChange, onPick, customers, className }: {
  value: string
  onChange: (name: string) => void
  /** A remembered customer chosen: name and phone. */
  onPick: (c: WalkInCustomer) => void
  customers: WalkInCustomer[]
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const hits = useMemo(() => matchWalkIns(customers, value), [customers, value])
  const show = open && hits.length > 0
  const pick = (c: WalkInCustomer) => { onPick(c); setOpen(false) }

  return (
    <div className="relative min-w-0">
      <label className="sr-only" htmlFor="walk-name">Customer name</label>
      <input id="walk-name" value={value} maxLength={200} autoComplete="off" autoFocus
        role="combobox" aria-expanded={show} aria-controls="walk-name-list" aria-autocomplete="list"
        placeholder="Walk-in customer — name"
        onChange={e => { onChange(e.target.value); setOpen(true); setActive(0) }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={e => {
          if (!show) return
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => (i + 1) % hits.length) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i - 1 + hits.length) % hits.length) }
          else if (e.key === 'Enter') { e.preventDefault(); pick(hits[Math.min(active, hits.length - 1)]) }
          else if (e.key === 'Escape') setOpen(false)
        }}
        className={className} />
      {show && (
        <ul id="walk-name-list" role="listbox" aria-label="Walk-in customers billed before"
          className="absolute z-50 mt-1 max-h-64 w-full min-w-[16rem] overflow-y-auto rounded-xl border border-border bg-card py-1 shadow-xl">
          {hits.map((c, i) => (
            <li key={`${c.name}|${c.phone}`} role="option" aria-selected={i === active}>
              <button type="button" tabIndex={-1}
                onMouseDown={e => { e.preventDefault(); pick(c) }}
                onMouseEnter={() => setActive(i)}
                className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm ${i === active ? 'bg-muted' : ''}`}>
                <span className="min-w-0 truncate font-medium text-foreground" data-no-translate>{c.name}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{c.phone || 'no phone'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
