'use client'

// WhatsApp a text to a party (owner, 15 Dec 2026: "do the same wherever sending is required", as the
// bill's WhatsApp): the number box is filled with the party's mobile (if there is one, else a mobile
// written in the party name) and can be changed; Send opens that number's WhatsApp chat with the text
// filled in. A changed number is used for this send only; the party's saved number does not change.
// Used for payment receipts, party statements and the shop PIN. No server call.

import { useState, type FormEvent } from 'react'
import { MessageCircle, Send, X } from 'lucide-react'
import { indianMobile, mobileInText } from '@/lib/payments/mobile'
import { DialogKeys } from '@/components/dialog-keys'

/** 9825012345 → "98250 12345" */
export function spacedMobile(m: string): string {
  return m.length === 10 ? `${m.slice(0, 5)} ${m.slice(5)}` : m
}

/** The party's mobile for the box: the saved phone(s), else one written in the party name. */
export function partyMobile(party: string, ...phones: Array<string | null | undefined>): string {
  return indianMobile(...phones.map((p) => p ?? '')) || mobileInText(party)
}

/**
 * The number box (pre-filled, editable, checked) shared by the WhatsApp dialogs. `saved` = the party's
 * own number ('' = none). Returns the field and the checked number ('' = not a mobile yet).
 */
export function useMobileBox(saved: string) {
  const [typed, setTyped] = useState(saved)
  const mobile = indianMobile(typed)
  const bad = typed.trim() !== '' && !mobile
  const changed = Boolean(mobile && mobile !== saved)
  return { typed, setTyped, mobile, bad, changed, saved }
}

export function MobileBox({ box, id, label = 'WhatsApp number', disabled, savedNote = 'The party\'s saved number. Change it to send somewhere else.', onChange }: {
  box: ReturnType<typeof useMobileBox>
  id: string
  label?: string
  disabled?: boolean
  savedNote?: string
  onChange?: () => void
}) {
  const { typed, setTyped, bad, changed, saved } = box
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium">{label}</label>
        {changed && saved && (
          <button type="button" onClick={() => { setTyped(saved); onChange?.() }} disabled={disabled}
            className="text-xs font-semibold text-emerald-700 underline underline-offset-2 disabled:opacity-50 dark:text-emerald-300">
            {`Use saved +91 ${spacedMobile(saved)}`}
          </button>
        )}
      </div>
      <div className={`flex h-11 items-center rounded-lg border bg-background focus-within:ring-2 focus-within:ring-ring ${bad ? 'border-red-500' : 'border-border'}`}>
        <span className="shrink-0 whitespace-nowrap pl-3 pr-1.5 text-sm text-muted-foreground">+91</span>
        <input id={id} autoFocus={!saved} inputMode="tel" autoComplete="off" value={typed} disabled={disabled}
          onChange={(e) => { setTyped(e.target.value.replace(/[^\d+\s-]/g, '').slice(0, 16)); onChange?.() }}
          placeholder="10-digit mobile" aria-invalid={bad} aria-describedby={`${id}-hint`}
          className="h-full w-full min-w-0 rounded-r-lg bg-transparent pr-3 text-base tabular-nums focus:outline-none" />
      </div>
      <p id={`${id}-hint`} className={`text-xs ${bad ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>
        {bad ? 'Enter a 10-digit mobile number (starting 6, 7, 8 or 9).'
          : !typed.trim() ? (saved ? 'Type the number to send to.' : 'No mobile number saved for this party. Type one.')
          : changed ? (saved ? 'Changed for this send only. The party\'s saved number stays the same.' : 'Used for this send only (not saved on the party).')
          : savedNote}
      </p>
    </div>
  )
}

/** Opens a WhatsApp chat with the text filled in (the person taps Send in WhatsApp). */
export function openWhatsAppChat(mobile: string, text: string) {
  window.open(`https://wa.me/${mobile ? `91${mobile}` : ''}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
}

export function WhatsAppTextDialog({ title, party, mobile: saved, text, onClose }: {
  title: string
  party: string
  /** The party's mobile, 10 digits ('' = none): use partyMobile(). */
  mobile: string
  text: string
  onClose: () => void
}) {
  const box = useMobileBox(saved)
  const [sent, setSent] = useState(false)

  function send(e: FormEvent) {
    e.preventDefault()
    if (!box.mobile) return
    openWhatsAppChat(box.mobile, text)
    setSent(true)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <DialogKeys onClose={onClose} />
      <form role="dialog" aria-modal="true" aria-labelledby="wat-h" onClick={(e) => e.stopPropagation()} onSubmit={send} noValidate
        className="w-full max-w-md space-y-4 rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"><MessageCircle className="h-4 w-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <h2 id="wat-h" className="text-base font-bold">{title}</h2>
            <p className="truncate text-xs text-muted-foreground" data-no-translate>{party}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"><X className="h-4 w-4" aria-hidden /></button>
        </div>
        <MobileBox box={box} id="wat-mobile" onChange={() => setSent(false)} />
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 font-sans text-xs text-muted-foreground" data-no-translate>{text}</pre>
        {sent && <p role="status" className="rounded-lg bg-emerald-500/15 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">WhatsApp is open with the message. Tap Send there.</p>}
        <button data-primary type="submit" disabled={!box.mobile}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
          <Send className="h-4 w-4" aria-hidden />{box.mobile ? `Send to +91 ${spacedMobile(box.mobile)}` : 'Send'}
        </button>
      </form>
    </div>
  )
}
