import { NextResponse } from 'next/server'
import ExcelJS from 'exceljs'
import { db } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { listTypeRows } from '@/lib/shop/store-admin'

// GET /api/shop/types — every active article code with its Type and Segment as an .xlsx (owner,
// 4 Dec 2026). Fill the Type column (Sandal, Slipper, School, Shoes …) and any blank Segment, then
// upload it in Master → Shop → Types. One query.
export async function GET() {
  try {
    await requirePermission('articles.view')
    const rows = await listTypeRows(db)
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Types')
    ws.columns = [
      { header: 'artName', key: 'name', width: 14 },
      { header: 'artCode', key: 'code', width: 14 },
      { header: 'Division', key: 'division', width: 12 },
      { header: 'Segment', key: 'segment', width: 12 },
      { header: 'Type', key: 'type', width: 14 },
      { header: 'Colours', key: 'colours', width: 9 },
      { header: 'With photo', key: 'withPhoto', width: 11 },
    ]
    ws.getRow(1).font = { bold: true }
    ws.views = [{ state: 'frozen', ySplit: 1 }]
    for (const r of rows) ws.addRow(r)
    const buf = await wb.xlsx.writeBuffer()
    return new NextResponse(buf as ArrayBuffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="shop-article-types.xlsx"',
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    console.error('[/api/shop/types]', err)
    return NextResponse.json({ error: 'Could not build the file' }, { status: 500 })
  }
}
