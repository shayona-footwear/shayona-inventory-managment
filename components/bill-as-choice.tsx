'use client'

// Shayona Shoe Palace / Sai / Cash on an order (owner, 10 Dec 2026; lib/orders/bill-as.ts): the bill
// opens in that series. Arrow keys move between the choices (one radio group).

import { BILL_AS, BILL_AS_HINT, BILL_AS_LABEL, BILL_AS_SHORT, type BillAs } from '@/lib/orders/bill-as'

const ON: Record<BillAs, string> = {
  shayona: 'bg-primary text-primary-foreground',
  sai: 'bg-amber-500 text-white',
  cash: 'bg-emerald-600 text-white',
}

export function BillAsChoice({ value, onChange, disabled, compact, label = 'Bill as' }: {
  value: BillAs
  onChange: (v: BillAs) => void
  disabled?: boolean
  compact?: boolean
  label?: string
}) {
  return (
    <div className="min-w-0">
      {label && <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>}
      <div role="radiogroup" aria-label={label || 'Bill as'} className="flex gap-1 rounded-xl border border-border bg-muted/40 p-1">
        {BILL_AS.map((b) => {
          const on = b === value
          return (
            <button key={b} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} disabled={disabled}
              title={BILL_AS_HINT[b]} data-bill-as={b}
              onClick={() => onChange(b)}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
                if (!step) return
                e.preventDefault()
                const next = BILL_AS[(BILL_AS.indexOf(value) + step + BILL_AS.length) % BILL_AS.length]
                onChange(next)
                ;(e.currentTarget.parentElement?.querySelector(`[data-bill-as="${next}"]`) as HTMLElement | null)?.focus()
              }}
              className={`min-w-0 flex-1 whitespace-nowrap rounded-lg px-1.5 font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${compact ? 'h-8 text-xs' : 'h-11 text-sm'} ${
                on ? ON[b] : 'text-muted-foreground hover:bg-background hover:text-foreground'
              }`}>
              {/* Phones: the short name (the full one is in the hint below; audit UI-05). */}
              {compact ? BILL_AS_SHORT[b] : <><span className="sm:hidden">{BILL_AS_SHORT[b]}</span><span className="hidden sm:inline">{BILL_AS_LABEL[b]}</span></>}
            </button>
          )
        })}
      </div>
      {!compact && <p className="mt-1 text-[11px] text-muted-foreground">{BILL_AS_HINT[value]}</p>}
    </div>
  )
}

/** Small badge for lists: Sai and Cash only (Shayona is the usual one, so it stays quiet). */
export function BillAsBadge({ value, always }: { value: BillAs | null | undefined; always?: boolean }) {
  const v = value ?? 'shayona'
  if (v === 'shayona' && !always) return null
  const cls = v === 'sai'
    ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
    : v === 'cash'
    ? 'border-emerald-600/40 bg-emerald-600/15 text-emerald-800 dark:text-emerald-200'
    : 'border-primary/30 bg-primary/10 text-primary'
  return (
    <span title={BILL_AS_HINT[v]} className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${cls}`}>
      {BILL_AS_SHORT[v]}
    </span>
  )
}
