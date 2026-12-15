// The text lines of an old-software report PDF (Reports → Old ERP check). Server only.
// The old billing software prints its reports as fixed-width text ("REPO2.TXT", "REPO3.TXT") and the
// PDF keeps each printed line at one height, with the column bars "|" as text. Joining the pieces of a
// line left to right gives back the printed line, so the readers in parse.ts work on plain lines.

import { getDocumentProxy } from 'unpdf'

/** A month of the full ledger is about 650 pages. */
export const MAX_PAGES = 2000

export async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  // pdf.js takes over (detaches) the buffer it is given, so it gets a copy.
  const pdf = await getDocumentProxy(bytes.slice())
  if (pdf.numPages > MAX_PAGES) throw new Error(`The PDF has ${pdf.numPages} pages (limit ${MAX_PAGES}). Export a shorter period.`)
  const out: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const content = await page.getTextContent()
    const rows = new Map<number, Array<{ x: number; s: string }>>()
    for (const it of content.items) {
      if (!('str' in it) || !it.str.trim()) continue
      const y = Math.round(it.transform[5])
      // Pieces of one printed line can differ in height by a point.
      const key = rows.has(y) ? y : rows.has(y - 1) ? y - 1 : rows.has(y + 1) ? y + 1 : y
      const row = rows.get(key) ?? []
      row.push({ x: it.transform[4], s: it.str })
      rows.set(key, row)
    }
    for (const y of [...rows.keys()].sort((a, b) => b - a)) {
      out.push(rows.get(y)!.sort((a, b) => a.x - b.x).map((p) => p.s).join(' '))
    }
    page.cleanup()
  }
  await pdf.cleanup()
  return out
}
