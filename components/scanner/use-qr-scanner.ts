'use client'

import jsQR from 'jsqr'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SCAN_INTERVAL_MS, SCAN_MAX_DIM } from './constants'

// The phone's own QR reader (Chrome on Android, Safari 17+ where enabled): much faster than jsQR
// and off the main thread. Missing or failing → jsQR on a small canvas, as before.
type Detector = { detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>> }
let nativeDetector: Promise<Detector | null> | null = null
function getNativeDetector(): Promise<Detector | null> {
  if (nativeDetector) return nativeDetector
  nativeDetector = (async () => {
    const BD = (globalThis as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector
    if (!BD) return null
    try {
      const formats = await BD.getSupportedFormats?.()
      if (formats && !formats.includes('qr_code')) return null
      return new BD({ formats: ['qr_code'] })
    } catch { return null }
  })()
  return nativeDetector
}

/**
 * Read a QR code from a photo (Scan from a photo). Null when none is found.
 * A phone photo is large and the QR small, so several sizes and crops are tried (one look at a
 * 1600 px copy missed many readable labels).
 */
export async function decodeQrImage(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file)
  try {
    const det = await getNativeDetector()
    if (det) {
      try { const r = await det.detect(bitmap); if (r[0]?.rawValue) return r[0].rawValue } catch { /* fall back */ }
    }
    const W = bitmap.width, H = bitmap.height
    // [x, y, w, h] of the photo as fractions, and the longest sides it is drawn at (9 looks at most).
    const looks: Array<[[number, number, number, number], number[]]> = [
      [[0, 0, 1, 1], [1600, 1000, 2400, 700]],
      [[0.15, 0.15, 0.7, 0.7], [1200]],
      [[0, 0, 0.6, 0.6], [1000]], [[0.4, 0, 0.6, 0.6], [1000]], [[0, 0.4, 0.6, 0.6], [1000]], [[0.4, 0.4, 0.6, 0.6], [1000]],
    ]
    const c = document.createElement('canvas')
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    for (const [[fx, fy, fw, fh], sizes] of looks) {
      const sw = W * fw, sh = H * fh
      const tried = new Set<number>()
      for (const max of sizes) {
        const scale = Math.min(1, max / Math.max(sw, sh))
        const w = Math.round(sw * scale)
        if (tried.has(w)) continue // a small photo: this size is the same as one already tried
        tried.add(w)
        c.width = w; c.height = Math.round(sh * scale)
        ctx.drawImage(bitmap, W * fx, H * fy, sw, sh, 0, 0, c.width, c.height)
        if (det) {
          try { const r = await det.detect(c); if (r[0]?.rawValue) return r[0].rawValue } catch { /* jsQR below */ }
        }
        const hit = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data
        if (hit) return hit
      }
    }
    return null
  } finally { bitmap.close() }
}

/**
 * Read one camera frame (screens with their own camera loop: Billing, Biller). The phone's own
 * reader on the whole frame; without it, jsQR takes turns between the whole frame and the
 * middle 60 % (where the box is aimed), each at most `maxDim` px, so small or dense codes keep
 * enough detail without reading a big picture every frame. Null when no code is seen.
 */
let frameTurn = 0
export async function readVideoQr(video: HTMLVideoElement, canvasRef: { current: HTMLCanvasElement | null }, maxDim = 720): Promise<string | null> {
  if (!video.videoWidth || !video.videoHeight) return null
  const det = await getNativeDetector()
  if (det) {
    try { const r = await det.detect(video); return r[0]?.rawValue || null } catch { /* jsQR below */ }
  }
  const middle = frameTurn++ % 2 === 1
  const fx = middle ? 0.2 : 0, fw = middle ? 0.6 : 1
  const sw = video.videoWidth * fw, sh = video.videoHeight * fw
  const scale = Math.min(1, maxDim / Math.max(sw, sh))
  const w = Math.round(sw * scale), h = Math.round(sh * scale)
  let c = canvasRef.current
  if (!c || c.width !== w || c.height !== h) { c = document.createElement('canvas'); c.width = w; c.height = h; canvasRef.current = c }
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(video, video.videoWidth * fx, video.videoHeight * fx, sw, sh, 0, 0, w, h)
  return jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data || null
}

/**
 * QR input for a screen: the phone camera and USB / Bluetooth scanners that type the code
 * followed by Enter. The same code read again within `repeatMs` is ignored (camera re-reads).
 * `paused()` → the camera keeps running but nothing is decoded (a dialog or card is open).
 */
export function useQrScanner(onCode: (raw: string) => void, opts: { repeatMs?: number; hardware?: boolean; paused?: () => boolean } = {}) {
  const repeatMs = opts.repeatMs ?? 2500
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const runningRef = useRef(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const lastRef = useRef<{ raw: string; at: number }>({ raw: '', at: 0 })
  const onCodeRef = useRef(onCode)
  const pausedRef = useRef(opts.paused)
  const [active, setActive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [torch, setTorchState] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)

  useEffect(() => { onCodeRef.current = onCode; pausedRef.current = opts.paused }, [onCode, opts.paused])

  const emit = useCallback((raw: string) => {
    const now = Date.now()
    if (raw === lastRef.current.raw && now - lastRef.current.at < repeatMs) return
    lastRef.current = { raw, at: now }
    onCodeRef.current(raw)
  }, [repeatMs])

  const stop = useCallback(() => {
    runningRef.current = false
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setActive(false)
    setTorchState(false)
  }, [])

  const start = useCallback(async () => {
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      const video = videoRef.current
      if (!video) { stream.getTracks().forEach((t) => t.stop()); return }
      video.srcObject = stream
      streamRef.current = stream
      runningRef.current = true
      setActive(true)
      try {
        const caps = stream.getVideoTracks()[0]?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined
        setTorchSupported(Boolean(caps?.torch))
      } catch { setTorchSupported(false) }
      await video.play().catch(() => {})
      const det = await getNativeDetector()
      let last = 0
      let busy = false
      const loop = () => {
        if (!runningRef.current) return
        const now = performance.now()
        if (!busy && video.videoWidth && now - last >= SCAN_INTERVAL_MS && !pausedRef.current?.()) {
          last = now
          if (det) {
            busy = true
            det.detect(video).then((r) => { if (r[0]?.rawValue) emit(r[0].rawValue) }).catch(() => {}).finally(() => { busy = false })
          } else {
            const scale = Math.min(1, SCAN_MAX_DIM / Math.max(video.videoWidth, video.videoHeight))
            const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale)
            let c = canvasRef.current
            if (!c || c.width !== w || c.height !== h) { c = document.createElement('canvas'); c.width = w; c.height = h; canvasRef.current = c }
            const ctx = c.getContext('2d', { willReadFrequently: true })
            if (ctx) {
              ctx.drawImage(video, 0, 0, w, h)
              const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)
              if (code?.data) emit(code.data)
            }
          }
        }
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)
    } catch {
      setError('Camera permission denied or unavailable.')
      stop()
    }
  }, [emit, stop])

  /** Torch (flashlight) while the camera runs; false when the phone does not allow it. */
  const setTorch = useCallback(async (on: boolean): Promise<boolean> => {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return false
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      setTorchState(on)
      return true
    } catch { return false }
  }, [])

  // Hardware scanners: fast keys ending with Enter, outside form fields.
  useEffect(() => {
    if (opts.hardware === false) return
    let buf = ''
    let timer: ReturnType<typeof setTimeout> | null = null
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.matches('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === 'Enter') { const raw = buf.trim(); buf = ''; if (raw) emit(raw); return }
      if (e.key.length !== 1) return
      buf += e.key
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { buf = '' }, 120)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); if (timer) clearTimeout(timer) }
  }, [emit, opts.hardware])

  useEffect(() => stop, [stop])

  return { videoRef, active, error, start, stop, torch, torchSupported, setTorch }
}
