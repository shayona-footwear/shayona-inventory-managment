import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cartonWarning, cleanArticleNotes, cleanNote, mrpWarning, noteDiscFor, noteFor, noteLabel, orderArticleFor } from '../../lib/orders/article-notes'
import { parseDrafts } from '../../lib/orders/drafts'
import { pickListHtml } from '../../lib/orders/pick-list-print'

describe('article notes on an order (lib/orders/article-notes)', () => {
  test('a note is MRP only, Mix, or words — MRP wins over Mix, empty notes go', () => {
    assert.deepEqual(cleanNote({ mrp: 499 }), { mrp: 499 })
    assert.deepEqual(cleanNote({ mrp: '499.5' }), { mrp: 499.5 })
    assert.deepEqual(cleanNote({ mix: true, text: '  new   stock ' }), { mix: true, text: 'new stock' })
    assert.deepEqual(cleanNote({ mrp: 499, mix: true }), { mrp: 499 })
    assert.equal(cleanNote({ mrp: 0, text: '   ' }), null)
    assert.equal(cleanNote({ mrp: -5 }), null)
    assert.equal(cleanNote('MRP 499'), null)
    assert.equal(cleanNote({ text: 'x'.repeat(500) })!.text!.length, 120)
  })

  test('saved notes: upper-case keys, only articles on the order', () => {
    const raw = { 'ss-101': { mrp: 499 }, 'FL-02': { mix: true }, 'GONE': { text: 'x' }, 'EMPTY': {} }
    assert.deepEqual(cleanArticleNotes(raw, ['SS-101', 'fl-02']), { 'SS-101': { mrp: 499 }, 'FL-02': { mix: true } })
    assert.deepEqual(cleanArticleNotes(raw), { 'SS-101': { mrp: 499 }, 'FL-02': { mix: true }, GONE: { text: 'x' } })
    assert.deepEqual(cleanArticleNotes(null), {})
    assert.deepEqual(cleanArticleNotes([1, 2]), {})
    assert.deepEqual(noteFor({ 'SS-101': { mrp: 499 } }, ' ss-101 '), { mrp: 499 })
  })

  test('how a note reads', () => {
    assert.equal(noteLabel({ mrp: 499 }), 'MRP ₹499 only')
    assert.equal(noteLabel({ mrp: 499.5, text: 'new stock' }), 'MRP ₹499.50 only · new stock')
    assert.equal(noteLabel({ mix: true }), 'Mix')
    assert.equal(noteLabel({ text: 'call before' }), 'call before')
    assert.equal(noteLabel(null), '')
  })

  test('a box belongs to the order article by its saved code, else by name', () => {
    const items = [{ artNumber: 'SS-101', artCode: 'SS0101S' }, { artNumber: 'FL-02', artCode: null }]
    assert.equal(orderArticleFor(items, 'SS0101S'), 'SS-101')
    assert.equal(orderArticleFor(items, 'SS0101C'), null) // the children's code is another article line
    assert.equal(orderArticleFor(items, 'FL02'), 'FL-02')
    assert.equal(orderArticleFor(items, ''), null)
  })

  test('billing warns only when the note asks for one MRP and the box is another', () => {
    const items = [{ artNumber: 'SS-101', artCode: 'SS0101S' }, { artNumber: 'FL-02', artCode: null }]
    const notes = { 'SS-101': { mrp: 499 }, 'FL-02': { mix: true as const } }
    assert.equal(mrpWarning(notes, items, 'SS0101S', 499), null)
    assert.equal(mrpWarning(notes, items, 'SS0101S', 549), 'SS-101: party wants MRP ₹499 only — this is ₹549.')
    assert.equal(mrpWarning(notes, items, 'FL02', 299), null) // Mix: any MRP
    assert.equal(mrpWarning(notes, items, 'XX99', 299), null) // not on the order
    assert.equal(mrpWarning(notes, items, 'SS0101S', 0), null) // MRP unknown
    assert.equal(mrpWarning({}, items, 'SS0101S', 549), null)
    // Typed by hand with the order's article name (biller's manual verify)
    assert.match(mrpWarning(notes, [], 'SS-101', 399) ?? '', /₹499 only — this is ₹399/)
  })
})

describe('Carton pack and Disc % on an article note (owner, 7 Dec 2026)', () => {
  test('kept when valid, dropped when not', () => {
    assert.deepEqual(cleanNote({ carton: true }), { carton: true })
    assert.deepEqual(cleanNote({ disc: 35 }), { disc: 35 })
    assert.deepEqual(cleanNote({ disc: '35.555' }), { disc: 35.56 })
    assert.deepEqual(cleanNote({ disc: 0 }), { disc: 0 }) // 0 % is a real discount (net rate)
    assert.equal(cleanNote({ disc: 101 }), null)
    assert.equal(cleanNote({ disc: -1 }), null)
    assert.equal(cleanNote({ disc: '' }), null)
    assert.equal(cleanNote({ carton: 'yes' }), null)
    assert.deepEqual(cleanNote({ carton: true, disc: 35, mrp: 499, text: 'x' }), { mrp: 499, carton: true, disc: 35, text: 'x' })
  })

  test('how it reads', () => {
    assert.equal(noteLabel({ carton: true }), 'Carton pack')
    assert.equal(noteLabel({ disc: 35 }), 'Disc 35%')
    assert.equal(noteLabel({ disc: 32.5 }), 'Disc 32.5%')
    assert.equal(noteLabel({ carton: true, disc: 35, mrp: 499, text: 'urgent' }), 'Carton pack · Disc 35% · MRP ₹499 only · urgent')
  })

  test('billing: Disc % found by the order article name or a box code', () => {
    const items = [{ artNumber: 'SS-101', artCode: 'SS0101S' }, { artNumber: 'FL-02', artCode: null }]
    const notes = { 'SS-101': { disc: 35 }, 'FL-02': { carton: true as const } }
    assert.equal(noteDiscFor(notes, items, 'SS-101'), 35)
    assert.equal(noteDiscFor(notes, items, 'SS0101S'), 35)
    assert.equal(noteDiscFor(notes, items, 'SS0101C'), null) // another article line
    assert.equal(noteDiscFor(notes, items, 'FL02'), null) // note without Disc %
    assert.equal(noteDiscFor(notes, [{ artNumber: 'SS-101' }], 'SS0101S'), 35) // matched by name only ("Bill on ORD-…")
    assert.equal(noteDiscFor({}, items, 'SS0101S'), null)
    assert.equal(noteDiscFor(null, items, 'SS0101S'), null)
  })

  test('billing warns when a Carton pack order has no cartons typed', () => {
    const notes = { 'SS-101': { carton: true as const }, 'FL-02': { disc: 30 } }
    assert.equal(cartonWarning(notes, null), 'Carton pack on this order (SS-101) — no cartons typed. Packed in bundles?')
    assert.match(cartonWarning(notes, 0) ?? '', /SS-101/)
    assert.equal(cartonWarning(notes, 2), null)
    assert.equal(cartonWarning({ 'FL-02': { disc: 30 } }, null), null)
    assert.equal(cartonWarning(null, null), null)
  })
})

describe('article notes travel with drafts and print', () => {
  test('drafts keep notes; older drafts without them still open', () => {
    const base = { id: 'a', savedAt: 1, vendor: null, lines: [], notes: '' }
    const [withNotes] = parseDrafts(JSON.stringify([{ ...base, articleNotes: { 'ss-101': { mrp: 499 }, bad: 5 } }]))
    assert.deepEqual(withNotes.articleNotes, { 'SS-101': { mrp: 499 } })
    const [old] = parseDrafts(JSON.stringify([base]))
    assert.deepEqual(old.articleNotes, {})
  })

  test('the pick list prints the note under the article, without a tick box', () => {
    const html = pickListHtml([{
      orderNumber: 'ORD-1', shopkeeperName: 'RAM', orderedAt: '2026-12-03T10:00:00Z',
      items: [
        { artNumber: 'SS-101', colorNumber: 'BLACK', sizeNumber: '7', quantityOrdered: 2 },
        { artNumber: 'FL-02', colorNumber: 'RED', sizeNumber: '6', quantityOrdered: 1 },
      ],
      notes: { 'SS-101': { mrp: 499, text: 'new <stock>' } },
    }], 'A4', 'portrait', { autoPrint: false })
    assert.match(html, /<tr class="x"><td class="n"><\/td><td colspan="5">Note: MRP ₹499 only · new &lt;stock&gt;<\/td><\/tr>/)
    assert.equal((html.match(/class="x"/g) ?? []).length, 1)
    // The note row follows SS-101's line, before FL-02's.
    assert.ok(html.indexOf('Note: MRP') < html.indexOf('FL-02'))
  })
})
