// Indian mobile numbers (pure: server and browser). Used for WhatsApp (bills, receipts).

/**
 * An Indian mobile as 10 digits ('' = none). Takes the first mobile in the text, so
 * "+91 98250 12345 / 0261-2345678" gives 9825012345. Landlines are not on WhatsApp.
 */
export function indianMobile(...phones: string[]): string {
  for (const phone of phones) {
    for (const part of String(phone ?? '').split(/[,/;|]|\s{2,}/)) {
      let d = part.replace(/\D/g, '')
      if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
      else if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
      if (/^[6-9]\d{9}$/.test(d)) return d
    }
  }
  return ''
}

/**
 * "Send to another number" on a bill's WhatsApp (owner, 15 Dec 2026): the typed number for one party's
 * bills. Empty = use each bill's own number (mobile null). Used for that send only.
 * manyParties (owner, 15 Dec 2026): "All to one number" — several parties' bills to the one number.
 */
export function otherMobileFor(typed: string | null | undefined, partyKeys: string[], manyParties = false): { ok: true; mobile: string | null } | { ok: false; error: string } {
  const t = String(typed ?? '').trim()
  if (!t) return { ok: true, mobile: null }
  const mobile = indianMobile(t)
  if (!mobile) return { ok: false, error: 'Enter a 10-digit mobile number (starting 6, 7, 8 or 9).' }
  if (new Set(partyKeys).size > 1 && !manyParties) return { ok: false, error: "Another number works for one party's bills at a time." }
  return { ok: true, mobile }
}

/**
 * A mobile written inside other text: old parties carry it in the name, "APESVAR FOOTWEAR(ARJUN)9725154759"
 * (owner, 15 Dec 2026: the bill's WhatsApp box is filled with the party's number when there is one).
 * Only a whole 10-digit mobile (optionally +91 / 0 before it, one space or dash in the middle) counts.
 */
export function mobileInText(text: string): string {
  const m = /(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{4}[\s-]?\d{5})(?!\d)/.exec(String(text ?? ''))
  return m ? m[1].replace(/[\s-]/g, '') : ''
}
