// What the shopkeeper is sent when a salesman records money (migration 0031; owner 26 Nov – 6 Dec
// 2026). Pure: no database, no I/O — the same text goes by email now and WhatsApp later.
//
// The receipt says exactly what the salesman typed (amount, mode, his name, receipt no.) so a
// shopkeeper who paid more notices at once; the correction tells him the office did NOT get the money.

import { formatRs } from '@/lib/billing/bill-amounts'

export type CollectMode = 'cash' | 'upi' | 'cheque'

export interface ReceiptFacts {
  shopName: string
  /** Shop phone printed on bills ('' = none): whom the shopkeeper calls when it is wrong. */
  shopPhone: string
  partyName: string
  receiptNo: string
  amountPaise: number
  mode: CollectMode
  /** YYYY-MM-DD (IST). */
  receivedOn: string
  salesmanName: string
  chequeNo?: string
  chequeBank?: string
  chequeDate?: string
  reference?: string
}

export interface MessageText { subject: string; text: string }

const MODE_WORDS: Record<CollectMode, string> = { cash: 'in cash', upi: 'by UPI', cheque: 'by cheque' }

/** 27 Nov 2026 — fixed words, not the server's locale. */
export function dayWords(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  if (!y || !m || !d || m > 12) return iso
  return `${d} ${months[m - 1]} ${y}`
}

const callLine = (f: { shopPhone: string }) => f.shopPhone.trim()
  ? `If this is not what you paid, please call us at ${f.shopPhone.trim()} straight away.`
  : 'If this is not what you paid, please call our office straight away.'

export function receiptText(f: ReceiptFacts): MessageText {
  const amount = formatRs(f.amountPaise)
  const lines = [
    `Dear ${f.partyName},`,
    '',
    `${f.shopName} has received ${amount} ${MODE_WORDS[f.mode]} from you on ${dayWords(f.receivedOn)}, collected by ${f.salesmanName}.`,
    `Receipt no.: ${f.receiptNo}`,
  ]
  if (f.mode === 'cheque') {
    const parts = [f.chequeNo && `Cheque no. ${f.chequeNo}`, f.chequeBank, f.chequeDate && `dated ${dayWords(f.chequeDate)}`].filter(Boolean)
    lines.push(`${parts.join(', ')}. It is counted when the cheque is cleared.`)
  }
  if (f.mode === 'upi' && f.reference) lines.push(`UPI reference: ${f.reference}`)
  lines.push('', callLine(f), '', `— ${f.shopName}`)
  return { subject: `${f.shopName}: ${amount} received, receipt ${f.receiptNo}`, text: lines.join('\n') }
}

/** The office did not get the money the salesman recorded. */
export function correctionText(f: ReceiptFacts & { reason: string }): MessageText {
  const amount = formatRs(f.amountPaise)
  const lines = [
    `Dear ${f.partyName},`,
    '',
    `Our office has NOT received the ${amount} recorded ${MODE_WORDS[f.mode]} on receipt ${f.receiptNo} (${dayWords(f.receivedOn)}, collected by ${f.salesmanName}).`,
    `Reason: ${f.reason}`,
    'This amount is not counted as paid.',
    '',
    f.shopPhone.trim() ? `If you did pay it, please call us at ${f.shopPhone.trim()} straight away.` : 'If you did pay it, please call our office straight away.',
    '',
    `— ${f.shopName}`,
  ]
  return { subject: `${f.shopName}: receipt ${f.receiptNo} not received by the office`, text: lines.join('\n') }
}

/** Until receipt emails to parties are on (Master → Settings), the shop's own Gmail gets the message, headed with where it would have gone. */
export function testInboxText(m: MessageText, partyAddress: string): MessageText {
  const head = `[TEST — would go to ${partyAddress || 'nobody: no email on file for this party'}]`
  return { subject: `[TEST] ${m.subject}`, text: `${head}\n\n${m.text}` }
}

/** Plain text → minimal HTML (escaped, line breaks kept). */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc}</div>`
}
