import { NextResponse } from 'next/server'
import { handleUploadPresigned, type HandleUploadPresignedBody } from '@vercel/blob/client'
import { issueSignedToken } from '@vercel/blob'
import { AuthError, requirePermission } from '@/lib/authz'
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { blobAuth, blobStoreReady } from '@/lib/photos/store'
import { PHOTO_CONTENT_TYPES, PHOTO_MAX_BYTES, PHOTO_MONTHLY_UPLOAD_LIMIT } from '@/lib/photos/limits'
import { photoUploadsThisMonth } from '@/lib/photos/uploads-this-month'

// POST /api/shop/images/upload — a short-lived presigned URL for ONE shop page picture (banner or
// tile) straight to Vercel Blob, like article photos (app/api/article-photos/upload). The link is
// kept in the shop page JSON. Checks: shop.edit, path shop/…, WebP/JPEG, ≤ 2 MB, the monthly upload
// budget shared with article photos (each token is counted by an audit row).
// Queries: session (1) + uploads this month (1) + audit (1).
const SHOP_IMAGE_PATH = /^shop\/[A-Za-z0-9._-]+\.(webp|jpe?g)$/

export async function POST(request: Request): Promise<NextResponse> {
  if (!blobStoreReady()) return NextResponse.json({ error: 'The photo store is not set up yet (Vercel Blob).' }, { status: 503 })
  try {
    const body = (await request.json()) as HandleUploadPresignedBody
    if (body?.type !== 'blob.generate-presigned-url') return NextResponse.json({ error: 'Not supported' }, { status: 400 })
    const result = await handleUploadPresigned({
      body,
      request,
      webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || 'unused',
      getSignedToken: async (pathname) => {
        const u = await requirePermission('shop.edit')
        if (!SHOP_IMAGE_PATH.test(pathname)) throw new Error('Wrong picture path.')
        if (await photoUploadsThisMonth(db) >= PHOTO_MONTHLY_UPLOAD_LIMIT) {
          throw new Error(`This month's photo uploads (${PHOTO_MONTHLY_UPLOAD_LIMIT}) are used up. Uploads open again on the 1st.`)
        }
        await audit(db, { actor: { id: u.id, name: u.name }, action: 'shop.image_upload', entityType: 'shop_page', entityId: 'home', after: { pathname } })
        const validUntil = Date.now() + 10 * 60 * 1000
        const token = await issueSignedToken({
          ...blobAuth(), pathname, operations: ['put'], validUntil,
          allowedContentTypes: PHOTO_CONTENT_TYPES, maximumSizeInBytes: PHOTO_MAX_BYTES,
        })
        return {
          token,
          urlOptions: {
            validUntil, allowedContentTypes: PHOTO_CONTENT_TYPES, maximumSizeInBytes: PHOTO_MAX_BYTES,
            addRandomSuffix: true, cacheControlMaxAge: 60 * 60 * 24 * 365,
          },
        }
      },
    })
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    console.error('[shop/images/upload]', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Upload failed' }, { status: 400 })
  }
}
