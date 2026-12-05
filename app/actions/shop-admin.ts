'use server'

// Master → Shop (owner, 4 Dec 2026): article types, extra discounts and the shop home page.
// Database work in lib/shop/store-admin.ts (query counts there). Every write refreshes the shop's
// cached store data at once (refreshShopStoreNow), so retailers see the change on their next visit.

import ExcelJS from 'exceljs'
import { db } from '@/lib/db'
import { requirePermission } from '@/lib/authz'
import { refreshShopStoreNow } from '@/lib/shop/cache'
import { sheetCells } from '@/lib/catalog/assortment-excel'
import * as store from '@/lib/shop/store-admin'
import type { ShopPageData } from '@/lib/shop/page-model'

const actorOf = (u: { id: string; name: string }) => ({ id: u.id, name: u.name })

// ── Types ──

export async function getShopTypeRows(): Promise<{ rows: store.TypeRow[] }> {
  await requirePermission('articles.view')
  return { rows: await store.listTypeRows(db) }
}

export async function setShopCodeDetails(input: { codes: string[]; type?: string; segment?: string }): Promise<{ changed: number; rows: store.TypeRow[] }> {
  const u = await requirePermission('articles.edit')
  const changed = await store.setCodeDetails(db, actorOf(u), input)
  refreshShopStoreNow()
  return { changed, rows: await store.listTypeRows(db) }
}

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024

/** Read a Type sheet and say what it would change. Writes nothing. 1 query. */
export async function previewShopTypeUpload(form: FormData): Promise<store.TypeUploadPreview & { fileName: string }> {
  await requirePermission('articles.edit')
  const file = form.get('file')
  if (!(file instanceof File)) throw new Error('Choose an Excel file.')
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('The file is larger than 2 MB.')
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Upload an .xlsx file (Excel). Save older .xls files as .xlsx first.')
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.load(await file.arrayBuffer()) } catch { throw new Error('Could not read this file as an Excel workbook.') }
  const cells = sheetCells(wb)
  if (!cells) throw new Error('The workbook has no sheets.')
  const parsed = store.parseTypeSheet(cells)
  if (parsed.rows.length === 0) return { fileName: file.name, rows: [], typeChanges: [], segmentFills: [], problems: parsed.problems.length ? parsed.problems : ['No rows with a Type or Segment under the header.'] }
  return { fileName: file.name, ...(await store.previewTypeSheet(db, parsed.rows, parsed.problems)) }
}

export async function applyShopTypeUpload(rows: store.TypeSheetRow[], fileName: string): Promise<{ types: number; segments: number; rows: store.TypeRow[] }> {
  const u = await requirePermission('articles.edit')
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 5000) throw new Error('Nothing to upload.')
  const clean = rows.map((r) => ({ rowNumber: Number(r.rowNumber) || 0, name: String(r.name ?? '').slice(0, 60), code: String(r.code ?? '').slice(0, 40).toUpperCase(), type: store.cleanType(r.type), segment: store.cleanSegment(r.segment) ?? '' }))
  const res = await store.applyTypeSheet(db, actorOf(u), clean, String(fileName ?? '').slice(0, 200))
  refreshShopStoreNow()
  return { ...res, rows: await store.listTypeRows(db) }
}

// ── Extra discounts ──

export async function getShopDiscounts(): Promise<store.DiscountRow[]> {
  await requirePermission('shop.edit')
  return store.listDiscounts(db)
}

export async function saveShopDiscount(input: store.DiscountInput): Promise<store.DiscountRow[]> {
  const u = await requirePermission('shop.edit')
  await store.saveDiscount(db, actorOf(u), input)
  refreshShopStoreNow()
  return store.listDiscounts(db)
}

export async function deleteShopDiscount(id: number): Promise<store.DiscountRow[]> {
  const u = await requirePermission('shop.edit')
  await store.deleteDiscount(db, actorOf(u), Number(id))
  refreshShopStoreNow()
  return store.listDiscounts(db)
}

// ── Home page ──

export async function saveShopPageDraft(data: unknown): Promise<{ page: ShopPageData; savedAt: string }> {
  const u = await requirePermission('shop.edit')
  const page = await store.saveShopPage(db, actorOf(u), data, false)
  return { page, savedAt: new Date().toISOString() }
}

export async function publishShopPage(data: unknown): Promise<{ page: ShopPageData; publishedAt: string }> {
  const u = await requirePermission('shop.edit')
  const page = await store.saveShopPage(db, actorOf(u), data, true)
  refreshShopStoreNow()
  return { page, publishedAt: new Date().toISOString() }
}
