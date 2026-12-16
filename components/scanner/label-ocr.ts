'use client'

// Free, on-phone text reading for box labels (Scan from a photo when the photo has no readable QR).
// tesseract.js runs in a Web Worker; the photo never leaves the phone. Its program and English data
// (about 5 MB) download from the jsDelivr CDN on first use and stay in the browser after that.
// Labels are often photographed upside down or sideways: upright first, then turned (180°, 90°, 270°).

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

type Box = { x: number; y: number; w: number; h: number }

/**
 * The label: the biggest white, colourless area of the photo (found on a 160-px copy). Reading only
 * the label, not the printed box around it, read more of the owner's 12 real labels and was faster.
 * Null when there is no clear white area (the whole photo is read).
 */
function labelBox(bitmap: ImageBitmap): Box | null {
  const s = 160 / Math.max(bitmap.width, bitmap.height)
  const w = Math.max(1, Math.round(bitmap.width * s)), h = Math.max(1, Math.round(bitmap.height * s))
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  const white = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]
    white[i] = Math.min(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 45 ? 1 : 0
  }
  const seen = new Uint8Array(w * h)
  let best: { n: number; x0: number; y0: number; x1: number; y1: number } | null = null
  for (let i = 0; i < w * h; i++) {
    if (!white[i] || seen[i]) continue
    const stack = [i]; seen[i] = 1
    let n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0
    while (stack.length) {
      const p = stack.pop()!, px = p % w, py = (p - px) / w
      n++; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py
      if (px > 0 && white[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1) }
      if (px < w - 1 && white[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1) }
      if (py > 0 && white[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w) }
      if (py < h - 1 && white[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w) }
    }
    if (!best || n > best.n) best = { n, x0, y0, x1, y1 }
  }
  if (!best || best.n < w * h * 0.03) return null
  const pad = 3
  const x0 = Math.max(0, best.x0 - pad), y0 = Math.max(0, best.y0 - pad), x1 = Math.min(w - 1, best.x1 + pad), y1 = Math.min(h - 1, best.y1 + pad)
  return { x: x0 / s, y: y0 / s, w: (x1 - x0 + 1) / s, h: (y1 - y0 + 1) / s }
}

/** Label (or photo) → grey, contrast-stretched canvas, longest side 2000 px, turned by `turn` degrees. */
function prepare(bitmap: ImageBitmap, box: Box | null, turn: 0 | 90 | 180 | 270): HTMLCanvasElement {
  const b = box ?? { x: 0, y: 0, w: bitmap.width, h: bitmap.height }
  const scale = 2000 / Math.max(b.w, b.h)
  const w = Math.round(b.w * scale), h = Math.round(b.h * scale)
  const side = turn === 90 || turn === 270
  const c = document.createElement('canvas')
  c.width = side ? h : w; c.height = side ? w : h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.translate(c.width / 2, c.height / 2)
  ctx.rotate((turn * Math.PI) / 180)
  ctx.drawImage(bitmap, b.x, b.y, b.w, b.h, -w / 2, -h / 2, w, h)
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

/** Words every Relaxo box label prints: seeing one means the photo is the right way up. */
const LABEL_WORDS = /\b(SIZE|MRP|M\.R\.P|MFG|TAXES|FOOTWEAR|RELAXO)\b/

export interface LabelRead { guess: LabelGuess; text: string }

/**
 * Reads the label text: upright first, then turned, stopping at the first turn where label words
 * are read. None read → what all turns found together.
 */
export async function readLabelPhoto(file: Blob, onStep: (text: string) => void): Promise<LabelRead> {
  onLoadStep = onStep
  try {
    const worker = await getWorker()
    const bitmap = await createImageBitmap(file)
    try {
      const box = labelBox(bitmap)
      const texts: string[] = []
      const turns = [0, 180, 90, 270] as const
      for (let i = 0; i < turns.length; i++) {
        onStep(i === 0 ? 'Reading the label…' : 'Reading the label (turning the photo)…')
        const { data } = await worker.recognize(prepare(bitmap, box, turns[i]))
        if (LABEL_WORDS.test(data.text.toUpperCase())) return { guess: parseLabelText(data.text), text: data.text }
        texts.push(data.text)
      }
      const all = texts.join('\n')
      return { guess: parseLabelText(all), text: all }
    } finally { bitmap.close() }
  } finally { onLoadStep = null }
}
