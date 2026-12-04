import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSafexTime, parseShipment } from '../../lib/purchases/safexpress'

// Real answers from Safexpress tracking (2 Dec 2026), shortened.
const DELIVERED = {
  shipment: {
    deliveryDate: '30-Nov-2026', destination: 'SURAT', edd: '2026-12-02 00:00:00.0', error: '', message: 'data found',
    origin: 'DELHI SOUTH WEST-802', refNo: 'RV0626386587', result: 'success', status: 'DELIVERED', waybill: '100044084232',
    tracking: [
      { date: '30-Nov-2026 11:59:59 PM', description: 'Consignment Delivered :- 30-Nov-2026', status: 'DELIVERED' },
      { date: '30-Nov-2026 03:30:22 pm', description: 'Consignment Out for Delivery ', status: 'OUT FOR DELIVERY' },
      { date: '29-Nov-2026 02:50:31 pm', description: 'Consignment Arrived at SURAT', status: 'ARRIVED AT DESTINATION' },
      { date: '27-Nov-2026 12:00:00 am', description: 'Waybill Generated at DELHI SOUTH WEST', status: 'BOOKED' },
      { date: '26-Nov-2026 07:40:37 pm', description: 'Consignment Arrived at PATAUDI HUB', status: 'IN-TRANSIT' },
    ],
  },
}
const IN_TRANSIT = {
  shipment: {
    destination: 'SURAT', edd: '2026-12-07 00:00:00.0', message: 'data found', refNo: 'RV0526026322', result: 'success', status: 'IN-TRANSIT', waybill: '100044303721',
    // Not in time order: the pickup is listed after "Waybill Generated".
    tracking: [
      { date: '01-Dec-2026 12:00:00 am', description: 'Waybill Generated at HARIDWAR', status: 'BOOKED' },
      { date: '02-Dec-2026 01:34:00 pm', description: 'Consignment In Transit To Next Hub - SURAT', status: 'IN-TRANSIT' },
      { date: '30-Nov-2026 08:16:00 pm', description: 'Consignment Arrived at HARIDWAR HUB', status: 'IN-TRANSIT' },
    ],
  },
}
const NOT_FOUND = { shipment: { error: '', message: 'Data Not Found for : RV0000000001', result: 'failed' } }

describe('Safexpress tracking answers', () => {
  test('times are India time, 12-hour clock in either case', () => {
    assert.equal(parseSafexTime('30-Nov-2026 03:30:22 pm'), '2026-11-30T10:00:22.000Z')
    assert.equal(parseSafexTime('30-Nov-2026 11:59:59 PM'), '2026-11-30T18:29:59.000Z')
    assert.equal(parseSafexTime('27-Nov-2026 12:00:00 am'), '2026-11-26T18:30:00.000Z')
    assert.equal(parseSafexTime('01-Dec-2026 12:05:00 pm'), '2026-12-01T06:35:00.000Z')
    assert.equal(parseSafexTime('30-Nov-2026'), '2026-11-29T18:30:00.000Z')
    for (const v of ['', null, '2026-11-30', '30-Abc-2026 10:00:00 am']) assert.equal(parseSafexTime(v), null)
  })

  test('delivered: waybill, status, latest event and expected date', () => {
    assert.deepEqual(parseShipment(DELIVERED), {
      found: true, waybill: '100044084232', status: 'DELIVERED', note: 'Consignment Delivered :- 30-Nov-2026',
      at: '2026-11-30T18:29:59.000Z', eta: '2026-12-02', waybillOn: '2026-11-27',
    })
  })

  test('latest event is taken by time, not by position', () => {
    const s = parseShipment(IN_TRANSIT)
    assert.equal(s.status, 'IN-TRANSIT')
    assert.equal(s.note, 'Consignment In Transit To Next Hub - SURAT')
    assert.equal(s.at, '2026-12-02T08:04:00.000Z')
    assert.equal(s.eta, '2026-12-07')
    assert.equal(s.waybillOn, '2026-12-01') // "Waybill Generated" at 12:00 am India time = that day, not the day before in UTC
  })

  test('"Data Not Found" = not booked with Safexpress yet', () => {
    assert.deepEqual(parseShipment(NOT_FOUND), { found: false, waybill: null, status: 'NOT_FOUND', note: null, at: null, eta: null, waybillOn: null })
  })

  test('any other answer is an error (the service changed or failed), never a status', () => {
    assert.throws(() => parseShipment({}))
    assert.throws(() => parseShipment(null))
    assert.throws(() => parseShipment({ shipment: { result: 'failed', message: 'Internal error' } }))
  })
})
