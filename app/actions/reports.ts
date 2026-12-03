'use server'

// Reports writes (docs/architecture/reports.md). Only the picker rate is written here: admin sets
// a new rate per pair from a date on; bills before that date keep their rate. The screen updates
// in place from the returned steps (no revalidatePath, no page refresh).

import { db } from '@/lib/db'
import { requirePermission } from '@/lib/authz'
import { setPickerRate } from '@/lib/reports/pickers'
import type { RateStep } from '@/lib/reports/picker-rate'

export async function setPickerRateAction(input: { rupees: string; from: string }): Promise<{ ok: true; steps: RateStep[] } | { ok: false; error: string }> {
  const u = await requirePermission('reports.pickers.rate')
  try {
    const steps = await db.transaction((tx) => setPickerRate(tx, { id: u.id, name: u.name }, String(input?.rupees ?? ''), String(input?.from ?? '')))
    return { ok: true, steps }
  } catch (e) {
    // Plain messages from the checks reach the screen; anything else is logged and kept vague.
    const msg = e instanceof Error ? e.message : ''
    if (/amount per pair|more than ₹100|date the new rate/.test(msg)) return { ok: false, error: msg }
    console.error('[setPickerRateAction]', e)
    return { ok: false, error: 'Could not save the rate. Try again.' }
  }
}
