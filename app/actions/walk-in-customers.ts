'use server'

import { db } from '@/lib/db'
import { requireAnyRole } from '@/lib/authz'
import { loadWalkInCustomers } from '@/lib/billing/walk-in-customers'
import type { WalkInCustomer } from '@/lib/billing/walk-in-list'

/** Walk-in customers remembered from past walk-in bills (billers, admins). One query. */
export async function getWalkInCustomers(): Promise<WalkInCustomer[]> {
  await requireAnyRole('biller', 'admin')
  return loadWalkInCustomers(db)
}
