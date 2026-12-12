'use client'

import { useRef } from 'react'
import type React from 'react'

/**
 * Tap-outside-to-close for a hand-made overlay that does not use <DialogKeys> (which has the same
 * guard built in). Spread on the dark overlay: `<div className="fixed inset-0 …" {...backdrop}>`.
 * It closes only when the press both starts and ends on the overlay itself. Selecting text in a
 * field with the mouse and letting go over the dark area makes the browser click the overlay;
 * that must not close it (owner, 11 Dec 2026).
 */
export function useBackdropClose(onClose: () => void) {
  const down = useRef(false)
  return {
    onPointerDown: (e: React.PointerEvent) => { down.current = e.target === e.currentTarget },
    onClick: (e: React.MouseEvent) => {
      const close = down.current && e.target === e.currentTarget
      down.current = false
      if (close) onClose()
    },
  }
}
