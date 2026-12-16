'use client'

// Bills on WhatsApp (owner, 14 Dec 2026): Biller → Receipts → tick bills → WhatsApp, or a bill's
// preview → WhatsApp. The PDF is made once when this opens (1 server call), so the buttons act at
// once (a phone only lets a page open the share sheet straight after a tap).
//   Phone: Share → the phone's share sheet → WhatsApp → pick the party's chat → Send.
//   PC:    the PDF is downloaded and the party's chat opens (WhatsApp Web / app) with the text; attach it there.
//   Send from office WhatsApp (only when the office PC's sender is set up): the PC sends each bill by itself.
// The number (owner, 15 Dec 2026): for one party's bills the box is filled with the party's mobile (if
// saved) and can be changed (wrong or missing number, or someone else asked for it). A changed number is
// used for this send only; the party's saved number does not change.
// Send (owner, 15 Dec 2026: "sending sends the bill PDF"): when the office PC's WhatsApp is set up, Send
// queues the bill and that WhatsApp sends the PDF itself to the number in the box (1 server call). Without
// it, a phone shares the PDF into WhatsApp (share sheet: the biller picks the chat), and a PC (or a
// changed number) downloads the PDF and opens that number's chat to attach it.
// Bills of several parties (owner, 15 Dec 2026): "Each to its own party" (office WhatsApp, each bill to
// its party's saved number) or "All to one number" (every bill to the number typed, e.g. the owner,
// an agent or a transporter; the text then names each bill's party).
// Also: downloadBillPdf for the PDF buttons.

import { useEffect, useState, useTransition, type FormEvent } from 'react'
import { Download, MessageCircle, Send, Share2, X } from 'lucide-react'
import { getBillFile, sendBillsByWhatsApp, type BillFile } from '@/app/actions/bill-share'
import { indianMobile } from '@/lib/payments/mobile'
import { MobileBox, openWhatsAppChat, spacedMobile } from '@/components/whatsapp-text-dialog'
import { DialogKeys } from '@/components/dialog-keys'
import { WhatsAppLinkPopup } from '@/components/whatsapp-link-popup'

const NET_ERROR = 'Could not reach the server. Check the connection and try again.'

function pdfFile(f: Pick<BillFile, 'pdfBase64' | 'fileName'>): File {
  const bin = atob(f.pdfBase64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], f.fileName, { type: 'application/pdf' })
}

function saveFile(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** PDF button: the bills as one PDF file, downloaded. Returns an error to show, or null. */
export async function downloadBillPdf(orderIds: number[]): Promise<string | null> {
  try {
    const r = await getBillFile(orderIds)
    if (!r.ok) return r.error
    saveFile(pdfFile(r))
    return null
  } catch {
    return NET_ERROR
  }
}

/** A phone (touch screen) shares the file; a PC opens the chat instead. */
function isPhone(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
}

export function BillWhatsAppDialog({ orderIds, onClose }: { orderIds: number[]; onClose: () => void }) {
  const [f, setF] = useState<BillFile | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  const [phone] = useState(isPhone)
  const [linkPopup, setLinkPopup] = useState(false)
  // The number box: the party's saved mobile when the PDF is ready (one party), then whatever is typed.
  const [typed, setTyped] = useState('')
  // Several parties: each bill to its own party, or all to one number.
  const [toEach, setToEach] = useState(true)

  // Keyed by the ids, not the array: a parent's new [id] on each render must not make the PDF again.
  const key = orderIds.join(',')
  useEffect(() => {
    let live = true
    getBillFile(key.split(',').map(Number))
      .then((r) => {
        if (!live) return
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        setF(r)
        setFile(pdfFile(r))
        setTyped(r.parties === 1 ? r.mobile : '')
        setToEach(r.parties > 1 && r.auto.on)
      })
      .catch(() => { if (live) setMsg({ ok: false, text: NET_ERROR }) })
    return () => { live = false }
  }, [key])

  const n = orderIds.length
  const many = Boolean(f && f.parties > 1)
  const each = many && toEach
  const saved = f && !many ? f.mobile : ''
  const mobile = indianMobile(typed)
  const box = { typed, setTyped, mobile, bad: typed.trim() !== '' && !mobile, changed: Boolean(mobile && mobile !== saved), saved }
  const office = Boolean(f?.auto.on)
  // To one number: a good number in the box. Each to its own party: only the office WhatsApp can.
  const ready = Boolean(f && file && !busy && (each ? office : mobile))
  const canShareFile = Boolean(file && phone && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] }))
  const useShareSheet = canShareFile && !box.changed

  /** The phone's share sheet with the PDF (the biller picks the chat in WhatsApp). */
  async function shareSheet() {
    if (!f || !file) return
    setMsg(null)
    try {
      await navigator.share({ files: [file], text: f.text })
      setMsg({ ok: true, text: 'Shared. Check it was sent in WhatsApp.' })
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') setMsg({ ok: false, text: 'This phone could not share the file. Use "Download PDF" and attach it in WhatsApp.' })
    }
  }

  /** Download the PDF and open the number's chat with the text, to attach it there (PC, or no office WhatsApp). */
  function openChat() {
    if (!f || !file) return
    setMsg(null)
    saveFile(file)
    openWhatsAppChat(mobile, f.text)
    setMsg({ ok: true, text: `${file.name} is downloaded. In the WhatsApp chat, attach it (📎 → Document) and send.` })
  }

  /** The office PC's WhatsApp sends the PDF itself. */
  function sendFromOffice() {
    start(async () => {
      setMsg(null)
      try {
        // One party: a changed number only. Several parties to one number: that number for every bill.
        const other = each ? null : many ? mobile : box.changed ? mobile : null
        const r = await sendBillsByWhatsApp(orderIds, other, many && !each)
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        const to = !each && mobile ? ` to +91 ${spacedMobile(mobile)}` : each ? ', each to its party' : ''
        const parts = [
          r.queued.length ? `Sending the PDF of ${r.queued.length === 1 ? `bill ${r.queued[0]}` : `${r.queued.length} bills`}${r.test ? " to the shop's own WhatsApp (test mode)" : to}. It goes in a few seconds while the office PC is on.` : '',
          r.waiting.length ? `Already waiting to go: ${r.waiting.join(', ')}.` : '',
          r.noMobile.length ? `No mobile number, not sent: ${r.noMobile.join(', ')}.` : '',
        ].filter(Boolean)
        setMsg({ ok: r.queued.length > 0 || r.waiting.length > 0, text: parts.join(' ') || 'Nothing to send.' })
        // The office WhatsApp is logged out: show its QR now (owner, 15 Dec 2026). The bills wait in the queue.
        if (!r.linked && (r.queued.length > 0 || r.waiting.length > 0)) setLinkPopup(true)
      } catch { setMsg({ ok: false, text: NET_ERROR }) }
    })
  }

  function send(e?: FormEvent) {
    e?.preventDefault()
    if (!ready) return
    if (office) sendFromOffice()
    else if (useShareSheet) void shareSheet()
    else openChat()
  }

  const sendLabel = busy ? 'Sending…'
    : office ? (each ? 'Send each bill to its party' : `Send PDF${n > 1 ? 's' : ''}${mobile ? ` to +91 ${spacedMobile(mobile)}` : ''}`)
    : useShareSheet ? 'Share PDF on WhatsApp'
    : `Open chat${mobile ? ` with +91 ${spacedMobile(mobile)}` : ''}`

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => !busy && !linkPopup && onClose()}>
      <DialogKeys onClose={() => !busy && onClose()} />
      <form role="dialog" aria-modal="true" aria-labelledby="wa-h" onClick={(e) => e.stopPropagation()} onSubmit={send} noValidate
        className="max-h-[100dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"><MessageCircle className="h-4 w-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <h2 id="wa-h" className="text-base font-bold">{`WhatsApp ${n} bill${n === 1 ? '' : 's'}`}</h2>
            <p className="truncate text-xs text-muted-foreground" data-no-translate>{f ? f.fileName : msg ? 'Not ready' : 'Making the PDF…'}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted disabled:opacity-50"><X className="h-4 w-4" aria-hidden /></button>
        </div>

        {f && (
          <div className="space-y-3 text-sm">
            {many ? (
              <div className="space-y-2">
                <p className="font-semibold">{`These bills are for ${f.parties} parties.`}</p>
                <div role="radiogroup" aria-label="Send to" className="grid grid-cols-2 gap-1 rounded-xl border border-border p-1">
                  {([[true, 'Each to its own party'], [false, 'All to one number']] as const).map(([v, label]) => (
                    <button key={label} type="button" role="radio" aria-checked={toEach === v} disabled={busy || (v && !office)} onClick={() => { setToEach(v); setMsg(null) }}
                      className={`rounded-lg px-2 py-2 text-xs font-semibold disabled:opacity-40 ${toEach === v ? 'bg-emerald-600 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
                      {label}
                    </button>
                  ))}
                </div>
                {each ? (
                  <p className="text-xs text-muted-foreground">The office WhatsApp sends each bill to its own party&apos;s saved number.</p>
                ) : (
                  <>
                    {!office && <p className="text-xs text-muted-foreground">&quot;Each to its own party&quot; needs the office WhatsApp (Master → Settings).</p>}
                    <MobileBox box={box} id="wa-mobile" label="Send all the bills to" disabled={busy} onChange={() => setMsg(null)} />
                  </>
                )}
              </div>
            ) : (
              <>
                <p className="font-semibold" data-no-translate>{f.party}</p>
                <MobileBox box={box} id="wa-mobile" disabled={busy} onChange={() => setMsg(null)} />
              </>
            )}
            {office && !f.auto.toParties && (
              <p className="rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">Test mode (Master → Settings): the office WhatsApp sends bills to the shop&apos;s own chat, not to parties.</p>
            )}
            <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 font-sans text-xs text-muted-foreground" data-no-translate>{f.text}</pre>
          </div>
        )}

        {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}

        <div className="space-y-2">
          <button data-primary type="submit" disabled={!ready}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {office ? <Send className="h-4 w-4" aria-hidden /> : <Share2 className="h-4 w-4" aria-hidden />}{sendLabel}
          </button>
          {/* With the office WhatsApp, the biller can still send it from this phone / WhatsApp Web. */}
          {office && !each && (
            <button type="button" onClick={() => (useShareSheet ? void shareSheet() : openChat())} disabled={!file || busy || !mobile}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-emerald-600/50 text-sm font-semibold text-emerald-700 hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-300">
              <Share2 className="h-4 w-4" aria-hidden />{useShareSheet ? 'Share from this phone instead' : 'Open the chat myself instead'}
            </button>
          )}
          <button type="button" onClick={() => file && saveFile(file)} disabled={!file}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold hover:bg-muted disabled:opacity-50">
            <Download className="h-4 w-4" aria-hidden />Download PDF
          </button>
        </div>
        {f && !each && (
          <p className="text-xs text-muted-foreground">
            {office ? `Send: the office WhatsApp sends ${n === 1 ? 'the PDF' : 'each bill\'s PDF'} with its text by itself.`
              : useShareSheet ? 'Share puts the PDF straight into WhatsApp: pick the chat and send.'
              : 'The PDF is downloaded and the chat opens; attach the PDF there (📎 → Document).'}
          </p>
        )}
      </form>
    </div>
    {/* Beside the dialog, not inside it: a tap outside the popup must not close the dialog too. */}
    {linkPopup && <WhatsAppLinkPopup what="The bills" onClose={() => setLinkPopup(false)} />}
    </>
  )
}
