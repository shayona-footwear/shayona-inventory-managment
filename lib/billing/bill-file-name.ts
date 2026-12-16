// Bill PDF file names (owner, 15 Dec 2026: "wherever a bill PDF is downloaded, the name should be the
// party name and the bill no."). Pure: the browser (download, share, Save as PDF from print) and the
// server (email attachment, the office WhatsApp's document name) use the same name.
//
//   one bill                  Om Shoes - Bill S117.pdf
//   one party, a few bills    Om Shoes - Bills S117, S118.pdf
//   one party, many bills     Om Shoes - Bills S117 to S130.pdf
//   several parties           Bills S117 to S130 (3 parties).pdf
// Orders (printed / saved as PDF) are named the same way: "Om Shoes - Order ORD-12"; and receipts,
// statements, credit notes: "Om Shoes - Receipt R5" (owner, 15 Dec 2026: "like the bills").

export interface NamedBill {
  /** The bill number (else the order number). */
  no: string
  party: string
}

const MAX_PARTY = 60

/** Text safe in a file name on Windows, Android and iPhone: no \ / : * ? " < > | or control characters. */
export function fileSafe(s: string): string {
  return String(s ?? '')
    .replace(/[\\/]/g, '-')
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must go
    .replace(/[:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+|[.\s]+$/g, '')
}

const partyOf = (s: string) => fileSafe(s).slice(0, MAX_PARTY).trim()

/**
 * "Party - Word no" for one or more documents of one kind (Bill, Order, Receipt…), without ".pdf":
 * also the print page's title (Chrome's Save as PDF names the file from it).
 */
export function partyTitle(word: string, items: NamedBill[], plural = `${word}s`): string {
  const nos = items.map((b) => fileSafe(b.no)).filter(Boolean)
  const parties = [...new Set(items.map((b) => partyOf(b.party)).filter(Boolean).map((p) => p.toLowerCase()))]
  const party = parties.length === 1 ? partyOf(items.find((b) => partyOf(b.party))!.party) : ''
  if (nos.length <= 1) {
    const one = nos[0] ? `${word} ${nos[0]}` : word
    return party ? `${party} - ${one}` : one
  }
  const list = nos.length <= 3 ? nos.join(', ') : `${nos[0]} to ${nos[nos.length - 1]}`
  if (party) return `${party} - ${plural} ${list}`
  return parties.length > 1 ? `${plural} ${list} (${parties.length} parties)` : `${plural} ${list}`
}

/** Om Shoes - Bill S117 */
export function billTitle(bills: NamedBill[]): string {
  return partyTitle('Bill', bills)
}

/** Om Shoes - Order ORD-12 (the order print; owner, 15 Dec 2026). */
export function orderTitle(orders: NamedBill[]): string {
  return partyTitle('Order', orders)
}

/** Om Shoes - Bill S117.pdf */
export function billPdfName(bills: NamedBill[]): string {
  return `${billTitle(bills)}.pdf`
}

/**
 * A Content-Disposition header for the file. filename="…" is plain ASCII (header values must be; the
 * office WhatsApp sender reads this one), filename*= keeps a name in any script.
 */
export function attachmentHeader(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}
