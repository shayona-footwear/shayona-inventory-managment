// Text helpers for the Stocktake report, shared by the screen and the Excel file. Pure: safe in the browser.

/** "2:05 pm" in IST. */
export function istTime(isoText: string): string {
  return new Date(isoText).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
}

/** Clock hour 0–23 → "10 am". */
export function hourText(h: number): string {
  const x = h % 12 === 0 ? 12 : h % 12
  return `${x} ${h < 12 ? 'am' : 'pm'}`
}

/** 75 → "1 h 15 m", 40 → "40 m". */
export function minutesText(m: number): string {
  if (m < 60) return `${m} m`
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} m` : ''}`
}

/** Hour columns to draw: at least 8 am – 8 pm, widened to any hour that has scans. */
export function hourSpan(hoursWithData: number[]): number[] {
  const lo = Math.min(8, ...hoursWithData), hi = Math.max(20, ...hoursWithData)
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
}

/** The TREND_DAYS dates (YYYY-MM-DD) ending on `day`. */
export function trendDays(day: string, count: number): string[] {
  const end = new Date(`${day}T00:00:00Z`).getTime()
  return Array.from({ length: count }, (_, i) => new Date(end - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10))
}
