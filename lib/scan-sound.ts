// Scan feedback sounds, shared by every scanner screen. Each has its own rhythm, so staff know what
// happened without looking (owner, 5 Dec 2026: wrong pair, wrong colour and already scanned differ).
//   OK:              one short high beep + short vibration.
//   Already scanned: two low buzzes + double vibration.
//   Wrong pair:      one long low buzzer + long vibration (not on the order, size change, more than ordered, other MRP).
//   Wrong colour:    four quick high-low beeps (a siren) + four short vibrations.
//   New article:     a rising three-note chime + long vibration.
// One AudioContext is reused for all scans (creating one per scan is slow on phones).

let ctx: AudioContext | null = null

function audio(): AudioContext | null {
  try {
    if (!ctx || ctx.state === 'closed') {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return null
      ctx = new Ctor()
    }
    if (ctx.state === 'suspended') void ctx.resume()
    return ctx
  } catch {
    return null
  }
}

function tone(c: AudioContext, freq: number, at: number, dur: number, type: OscillatorType, volume: number) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.connect(gain)
  gain.connect(c.destination)
  osc.type = type
  osc.frequency.setValueAtTime(freq, at)
  gain.gain.setValueAtTime(volume, at)
  gain.gain.exponentialRampToValueAtTime(0.001, at + dur)
  osc.start(at)
  osc.stop(at + dur)
}

function vibrate(pattern: number | number[]) {
  try { navigator.vibrate?.(pattern) } catch { /* not supported */ }
}

export function playScanOk() {
  const c = audio()
  if (c) tone(c, 1046, c.currentTime, 0.18, 'sine', 0.35)
  vibrate(80)
}

export function playAlreadyScanned() {
  const c = audio()
  if (c) {
    const t = c.currentTime
    tone(c, 330, t, 0.14, 'square', 0.25)
    tone(c, 247, t + 0.2, 0.22, 'square', 0.25)
  }
  vibrate([120, 80, 120])
}

/** Wrong pair for the order (not on it, another size, more than ordered, another MRP): one long low buzzer. */
export function playWrongPair() {
  const c = audio()
  if (c) {
    const t = c.currentTime
    tone(c, 150, t, 0.6, 'sawtooth', 0.3)
    tone(c, 152, t, 0.6, 'square', 0.12) // a little beat in it: a buzzer, not a beep
  }
  vibrate(500)
}

/** Wrong colour (article and size are on the order, this colour is not): four quick high-low beeps. */
export function playWrongColour() {
  const c = audio()
  if (c) {
    const t = c.currentTime
    for (let n = 0; n < 4; n++) tone(c, n % 2 ? 587 : 880, t + n * 0.11, 0.1, 'square', 0.22)
  }
  vibrate([60, 40, 60, 40, 60, 40, 60])
}

/** New article detected (not in the article master): a rising three-note chime + long vibration. */
export function playNewArticle() {
  const c = audio()
  if (c) {
    const t = c.currentTime
    tone(c, 523, t, 0.16, 'triangle', 0.35)
    tone(c, 659, t + 0.17, 0.16, 'triangle', 0.35)
    tone(c, 880, t + 0.34, 0.32, 'triangle', 0.35)
  }
  vibrate([60, 40, 60, 40, 220])
}
