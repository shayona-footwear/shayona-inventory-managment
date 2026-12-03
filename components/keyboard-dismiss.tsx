'use client'

// Phones: when the on-screen keyboard is closed (the phone's Back button, or the keyboard's own
// hide key) the text box leaves typing too — the cursor goes and the box's search list closes —
// instead of staying "in" the box with its list still over the page. Owner, 3 Dec 2026.
//
// The keyboard is seen through the visual viewport: it shrinks the visible height while it is open
// and gives it back when it closes. Touch screens only (pointer: coarse); computers are unchanged.
// No network, no timers: one resize listener.

import { useEffect } from 'react'

const KEYBOARD_PX = 120 // smaller height changes are browser bars, not the keyboard
const TEXT = 'textarea, [contenteditable="true"], input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="tel"], input[type="url"], input[type="password"], input[type="number"]'

export function KeyboardDismiss() {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv || !window.matchMedia('(pointer: coarse)').matches) return
    let full = vv.height // tallest height seen at this width = keyboard closed
    let width = vv.width
    let keyboardOpen = false
    const onResize = () => {
      if (vv.scale > 1.01) return // pinch zoom, not the keyboard
      if (Math.abs(vv.width - width) > 1) { width = vv.width; full = vv.height; keyboardOpen = false; return } // turned the phone
      if (vv.height > full) full = vv.height
      const open = vv.height < full - KEYBOARD_PX
      if (keyboardOpen && !open) {
        const el = document.activeElement as HTMLElement | null
        if (el && el !== document.body && el.matches(TEXT)) el.blur()
      }
      keyboardOpen = open
    }
    vv.addEventListener('resize', onResize)
    return () => vv.removeEventListener('resize', onResize)
  }, [])
  return null
}
