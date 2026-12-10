'use client'

// Free, on-phone text reading for box labels (Scan from a photo when the photo has no readable QR).
// tesseract.js runs in a Web Worker; the photo never leaves the phone. Its program and English data
// (about 5 MB) download from the jsDelivr CDN on first use and stay in the browser after that.
// Labels are often photographed sideways, so the photo is read upright first, then turned.

import { parseLabelText, type LabelGuess } from '@/lib/scanner/label-text'

type TWorker = import('tesseract.js').Worker
let workerPromise: Promise<TWorker> | null = null
let onLoadStep: ((text: string) => void) | null = null

function getWorker(): Promise<TWorker> {
  workerPromise ??= (async () => {
    const T = await import('tesseract.js')
    const w = await T.createWorker('eng', T.OEM.LSTM_ONLY, {
      logger: (m) => {
        if (m.status.startsWith('loading') && m.progress < 1) onLoadStep?.('Getting the label reader ready (first time only)…')
      },
    })
    await w.setParameters({ tessedit_pageseg_mode: T.PSM.SPARSE_TEXT, preserve_interword_spaces: '1' })
    return w
  })().catch((e) => { workerPromise = null; throw e })
  return workerPromise
}

/** Photo → grey, contrast-stretched canvas, longest side ≤ 2000 px, turned by `turn` degrees. */
function prepare(bitmap: ImageBitmap, turn: 0 | 90 | 180 | 270): HTMLCanvasElement {
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale)
  const side = turn === 90 || turn === 270
  const c = document.createElement('canvas')
  c.width = side ? h : w; c.height = side ? w : h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.translate(c.width / 2, c.height / 2)
  ctx.rotate((turn * Math.PI) / 180)
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h)
  const img = ctx.getImageData(0, 0, c.width, c.height)
  const d = img.data
  let lo = 255, hi = 0
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000
    d[i] = g
    if (g < lo) lo = g
    if (g > hi) hi = g
  }
  const span = Math.max(1, hi - lo)
  for (let i = 0; i < d.length; i += 4) { const g = ((d[i] - lo) * 255) / span; d[i] = d[i + 1] = d[i + 2] = g }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.putImageData(img, 0, 0)
  return c
}

const good = (g: LabelGuess) => g.fromCode || (g.articleCandidates.length > 0 && (g.size != null || g.mrp != null))

export interface LabelRead { guess: LabelGuess; text: string }

/**
 * Reads the label text. Stops at the first turn that gives an article and a size or MRP;
 * otherwise returns what the turns found together (articles from every turn).
 */
export async function readLabelPhoto(file: Blob, onStep: (text: string) => void): Promise<LabelRead> {
  onLoadStep = onStep
  try {
    const worker = await getWorker()
    const bitmap = await createImageBitmap(file)
    try {
      const texts: string[] = []
      let best: LabelGuess | null = null
      const turns = [0, 90, 270] as const
      for (let i = 0; i < turns.length; i++) {
        onStep(i === 0 ? 'Reading the label…' : 'Reading the label (turning the photo)…')
        const { data } = await worker.recognize(prepare(bitmap, turns[i]))
        texts.push(data.text)
        const g = parseLabelText(data.text)
        if (good(g)) return { guess: g, text: data.text }
        if (!best || g.articleCandidates.length > best.articleCandidates.length) best = g
      }
      const all = texts.join('\n')
      const merged = parseLabelText(all)
      return { guess: { ...merged, size: merged.size ?? best?.size ?? null, mrp: merged.mrp ?? best?.mrp ?? null }, text: all }
    } finally { bitmap.close() }
  } finally { onLoadStep = null }
}
