// Delivery partners (owner, 4 Dec 2026): which drivers are suggested on Pick Up (lib/delivery/match.ts)
// and the checks on a Pick Up (lib/delivery/dispatch.ts cleanPickup).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanAreas, driverAreas, normPlace, placeMatch, suggestDrivers } from '../../lib/delivery/match'
import { cleanPickup } from '../../lib/delivery/dispatch'
import { cleanCartons, packagesLabel } from '../../lib/billing/bundles'

const ramesh = { id: 1, name: 'Ramesh', phone: '98250 11111', areas: ['Varachha', 'Kapodra'] }
const suresh = { id: 2, name: 'Suresh', phone: '', areas: ['varachha road', 'Katargam'] }
const navsari = { id: 3, name: 'Navsari Tempo', phone: '', areas: ['Navsari'] }
const drivers = [ramesh, suresh, navsari]

describe('delivery partner suggestions', () => {
  test('place names compare without case, spaces or punctuation', () => {
    assert.equal(normPlace('  Varachha   Road, '), 'varachha road')
    assert.equal(normPlace(null), '')
  })

  test('area, a phrase of the area, city, then address', () => {
    assert.deepEqual(placeMatch(['Varachha'], { area: 'VARACHHA', city: 'Surat', address: '' }), { area: 'Varachha', strength: 4 })
    assert.deepEqual(placeMatch(['Varachha'], { area: 'Varachha Road', city: 'Surat', address: '' }), { area: 'Varachha', strength: 3 })
    assert.deepEqual(placeMatch(['Navsari'], { area: '', city: 'Navsari', address: '' }), { area: 'Navsari', strength: 2 })
    assert.deepEqual(placeMatch(['Kapodra'], { area: '', city: 'Surat', address: 'Shop 4, Kapodra Char Rasta' }), { area: 'Kapodra', strength: 1 })
    // Whole words only: "Varachha" is not in "Varachhaa", "Road" alone does not match a longer area name.
    assert.equal(placeMatch(['Varachha'], { area: 'Varachhaa', city: '', address: '' }), null)
    assert.equal(placeMatch(['Varachha Road'], { area: 'Varachha', city: '', address: '' }), null)
    assert.equal(placeMatch([], { area: 'Varachha', city: '', address: '' }), null)
  })

  test('an area can have several drivers; the closest fit comes first', () => {
    const s = suggestDrivers(drivers, [{ area: 'Varachha Road', city: 'Surat', address: '' }])
    // Suresh has "varachha road" (exact), Ramesh has "Varachha" (a phrase of it).
    assert.deepEqual(s.map((x) => x.driver.name), ['Suresh', 'Ramesh'])
    assert.deepEqual(s[0].areas, ['varachha road'])
  })

  test('no area on the shop: none suggested unless its city or address names one', () => {
    assert.deepEqual(suggestDrivers(drivers, [{ area: '', city: '', address: '' }]), [])
    assert.deepEqual(suggestDrivers(drivers, [{ area: '', city: 'NAVSARI', address: '' }]).map((x) => x.driver.id), [3])
  })

  test('several bills: drivers going to most of them first, with how many', () => {
    const s = suggestDrivers(drivers, [
      { area: 'Varachha', city: 'Surat', address: '' },
      { area: 'Kapodra', city: 'Surat', address: '' },
      { area: 'Katargam', city: 'Surat', address: '' },
    ])
    assert.deepEqual(s.map((x) => [x.driver.name, x.shops]), [['Ramesh', 2], ['Suresh', 1]])
    assert.deepEqual(s[0].areas, ['Varachha', 'Kapodra'])
  })

  test('areas typed for a driver: trimmed, no repeats in any case; choices list once each, A–Z', () => {
    assert.deepEqual(cleanAreas([' Varachha ', 'VARACHHA', '', 'Kapodra   Char Rasta', ',']), ['Varachha', 'Kapodra Char Rasta'])
    assert.deepEqual(driverAreas(drivers), ['Kapodra', 'Katargam', 'Navsari', 'Varachha', 'varachha road'])
  })
})

describe('pick up checks', () => {
  test('a driver and, per bill, whole bundles and/or cartons (at least one) are required', () => {
    assert.deepEqual(cleanPickup([{ orderId: 5, bundles: 3 }], '  Ramesh  bhai '), { bills: [{ orderId: 5, bundles: 3, cartons: 0 }], driverName: 'Ramesh bhai' })
    // Cartons only, or both (owner, 5 Dec 2026: "7B/2K").
    assert.deepEqual(cleanPickup([{ orderId: 5, bundles: 0, cartons: 2 }, { orderId: 6, bundles: 7, cartons: 2 }], 'Ramesh').bills,
      [{ orderId: 5, bundles: 0, cartons: 2 }, { orderId: 6, bundles: 7, cartons: 2 }])
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 3 }], '  '), /driver/)
    assert.throws(() => cleanPickup([], 'Ramesh'), /at least one bill/)
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 0 }], 'Ramesh'), /bundles or cartons/)
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 0, cartons: 0 }], 'Ramesh'), /bundles or cartons/)
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 1.5 }], 'Ramesh'), /whole numbers/)
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 1, cartons: -1 }], 'Ramesh'), /whole numbers/)
    assert.throws(() => cleanPickup([{ orderId: 5, bundles: 1 }, { orderId: 5, bundles: 2 }], 'Ramesh'), /twice/)
  })
})

describe('bundles and cartons label', () => {
  test('"7B/2K": bundles B, cartons K, either alone, nothing when neither', () => {
    assert.equal(packagesLabel(7, 2), '7B/2K')
    assert.equal(packagesLabel(7, null), '7B')
    assert.equal(packagesLabel(0, 2), '2K')
    assert.equal(packagesLabel('3', '1'), '3B/1K')
    assert.equal(packagesLabel(null, 0), '')
    assert.equal(cleanCartons(''), null)
    assert.equal(cleanCartons(5000), 999)
  })
})
