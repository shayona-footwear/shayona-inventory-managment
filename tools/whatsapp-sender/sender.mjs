// Shayona WhatsApp sender — runs on the office PC (owner, 10 Dec 2026).
//
// Sends the app's WhatsApp receipts from the shop's WhatsApp, as a linked device (QR scanned once,
// the way the old ERP sends bills). The app itself never talks to WhatsApp; see
// lib/payments/whatsapp.ts and app/api/whatsapp/outbox/route.ts.
//
//   When to look:  a "wake" email in the shop's Gmail (IMAP IDLE: arrives within seconds of a Collect),
//                  at start, and at 9:00. Never on a timer, so the database (Neon) can sleep. Only if
//                  Gmail cannot be reached, once an hour in sending hours.
//   What to send:  GET  <APP_URL>/api/whatsapp/outbox   → [{ id, to, text }]  (to = 10 digits or 'self')
//   What happened: POST <APP_URL>/api/whatsapp/outbox   { id, result: sent | retry | failed, error, sentTo }
//   Gently:        one message every 20–40 s, only between SEND_FROM and SEND_TO (India time), at most
//                  DAILY_LIMIT a day — WhatsApp bans numbers that behave like bulk senders.
//   Never twice:   sent.json remembers what went out, in case the app could not be told.
//
// Setup and everyday use: README.md in this folder.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import makeWASocket, { Browsers, DisconnectReason, fetchLatestBaileysVersion, jidNormalizedUser, useMultiFileAuthState as loadAuthState } from 'baileys'
import { ImapFlow } from 'imapflow'
import pino from 'pino'
import QRCode from 'qrcode'
import qrTerminal from 'qrcode-terminal'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const file = (name) => path.join(DIR, name)
if (fs.existsSync(file('.env'))) process.loadEnvFile(file('.env'))

const WAKE_SUBJECT = 'Shayona WhatsApp sender: new messages' // = lib/payments/whatsapp.ts
const cfg = {
  appUrl: (process.env.APP_URL ?? '').replace(/\/+$/, ''),
  token: process.env.SENDER_TOKEN ?? '',
  gmailUser: process.env.GMAIL_USER ?? '',
  gmailPassword: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, ''),
  sendFrom: Number(process.env.SEND_FROM ?? 9),
  sendTo: Number(process.env.SEND_TO ?? 21),
  dailyLimit: Number(process.env.DAILY_LIMIT ?? 300),
  gapMin: 20_000,
  gapMax: 40_000,
}
const once = process.argv.includes('--once') // send what is waiting now, then stop (for testing)

// ── log ───────────────────────────────────────────────────────────────────────
const logFile = file('sender.log')
function log(...a) {
  const line = `${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}  ${a.join(' ')}`
  console.log(line)
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2_000_000) fs.renameSync(logFile, file('sender.old.log'))
    fs.appendFileSync(logFile, line + '\n')
  } catch { /* a log problem never stops sending */ }
}

if (!cfg.appUrl || !cfg.token) {
  log('Missing APP_URL or SENDER_TOKEN in tools/whatsapp-sender/.env — see README.md.')
  process.exit(1)
}

// ── one copy only (two copies would send everything twice) ──────────────────────
const lockFile = file('sender.lock')
try {
  const pid = Number(fs.readFileSync(lockFile, 'utf8'))
  if (pid && pid !== process.pid) {
    try { process.kill(pid, 0); log(`Already running (process ${pid}). This copy stops.`); process.exit(0) } catch { /* old lock: that process is gone */ }
  }
} catch { /* no lock yet */ }
fs.writeFileSync(lockFile, String(process.pid))
const unlock = () => { try { if (fs.readFileSync(lockFile, 'utf8') === String(process.pid)) fs.unlinkSync(lockFile) } catch { /* gone */ } }
process.on('exit', unlock)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { log('Stopped.'); process.exit(0) })

// ── India time ──────────────────────────────────────────────────────────────────
const ist = (ms = Date.now()) => new Date(ms + 5.5 * 3600_000) // read with getUTC*
const istDay = () => ist().toISOString().slice(0, 10)
const inHours = () => { const h = ist().getUTCHours(); return h >= cfg.sendFrom && h < cfg.sendTo }
/** Milliseconds until the next SEND_FROM o'clock, India time. */
function msUntilOpen() {
  const now = ist()
  const open = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), cfg.sendFrom, 0, 30))
  if (open <= now) open.setUTCDate(open.getUTCDate() + 1)
  return open - now
}

// ── what already went (never send twice) ────────────────────────────────────────
const sentFile = file('sent.json')
let sent = { day: istDay(), today: 0, ids: [] }
try { sent = { ...sent, ...JSON.parse(fs.readFileSync(sentFile, 'utf8')) } } catch { /* first run */ }
function markSent(id) {
  if (sent.day !== istDay()) { sent.day = istDay(); sent.today = 0 }
  sent.today++
  sent.ids = [...sent.ids, id].slice(-2000)
  fs.writeFileSync(sentFile, JSON.stringify(sent))
}
const sentToday = () => (sent.day === istDay() ? sent.today : 0)

// ── the app ───────────────────────────────────────────────────────────────────
async function app(method, body) {
  const res = await fetch(`${cfg.appUrl}/api/whatsapp/outbox`, {
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`App answered ${res.status}${res.status === 401 ? ' (SENDER_TOKEN does not match the app)' : res.status === 404 ? ' (WhatsApp is off in the app)' : ''}`)
  return res.json()
}
async function report(id, result, extra = {}) {
  try { await app('POST', { id, result, ...extra }) } catch (e) { log(`Could not tell the app about message ${id}: ${e.message}`) }
}

// ── WhatsApp ────────────────────────────────────────────────────────────────────
let sock = null
let connected = false
let ownJid = ''
const quiet = pino({ level: 'silent' })

async function connectWhatsApp() {
  const { state, saveCreds } = await loadAuthState(file('auth'))
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))
  sock = makeWASocket({
    auth: state,
    ...(version ? { version } : {}),
    logger: quiet,
    browser: Browsers.windows('Shayona sender'),
    markOnlineOnConnect: false, // the phone keeps getting notifications
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  })
  sock.ev.on('creds.update', saveCreds)
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      log('Scan this QR on the shop phone: WhatsApp → Linked devices → Link a device. (Also saved as qr.png in this folder.)')
      qrTerminal.generate(qr, { small: true })
      await QRCode.toFile(file('qr.png'), qr, { width: 400 }).catch(() => {})
    }
    if (connection === 'open') {
      connected = true
      ownJid = jidNormalizedUser(sock.user?.id)
      try { fs.unlinkSync(file('qr.png')) } catch { /* none */ }
      log(`WhatsApp connected as +${ownJid.split('@')[0]}.`)
      drain('WhatsApp connected')
    }
    if (connection === 'close') {
      connected = false
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.loggedOut) {
        log('WhatsApp logged this PC out (removed from Linked devices). Delete the "auth" folder and start again to scan a new QR.')
        process.exit(1)
      }
      if (code === DisconnectReason.connectionReplaced) {
        log('Another copy of this sender took over the WhatsApp session. This copy stops.')
        process.exit(1)
      }
      log(`WhatsApp disconnected (${code ?? 'no code'}); reconnecting in 5 s.`)
      setTimeout(() => connectWhatsApp().catch((e) => log('Reconnect failed:', e.message)), 5_000)
    }
  })
}

/** The chat for a message: the shop's own chat, or the party's number if it is on WhatsApp. */
async function chatFor(to) {
  if (to === 'self') return ownJid
  if (!/^[6-9]\d{9}$/.test(to)) return null
  const [r] = (await sock.onWhatsApp(`91${to}`)) ?? []
  return r?.exists ? r.jid : null
}

// ── sending ─────────────────────────────────────────────────────────────────────
let draining = false
let again = false
let morningTimer = null
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const gap = () => cfg.gapMin + Math.random() * (cfg.gapMax - cfg.gapMin)

async function drain(why) {
  if (draining) { again = true; return }
  if (!connected) { log(`(${why}) waiting for WhatsApp to connect.`); return finish() }
  if (!inHours()) {
    log(`(${why}) outside sending hours (${cfg.sendFrom}:00–${cfg.sendTo}:00); will send at ${cfg.sendFrom}:00.`)
    return finish()
  }
  draining = true
  again = false
  let count = 0
  let lastBatch = ''
  try {
    for (;;) {
      const { messages } = await app('GET')
      const batch = messages.map((m) => m.id).join(',')
      if (!batch || batch === lastBatch) break // nothing left, or the app did not take our answers
      lastBatch = batch
      let stop = false
      for (const m of messages) {
        if (sent.ids.includes(m.id)) { await report(m.id, 'sent', { sentTo: 'sent earlier' }); continue }
        if (!connected || !inHours()) { stop = true; break }
        if (sentToday() >= cfg.dailyLimit) { log(`Daily limit of ${cfg.dailyLimit} reached; the rest go tomorrow.`); stop = true; break }
        if (count > 0) await pause(gap())
        try {
          const jid = await chatFor(m.to)
          if (!jid) {
            log(`Message ${m.id}: +91 ${m.to} is not on WhatsApp.`)
            await report(m.id, 'failed', { error: 'This number is not on WhatsApp.' })
            continue
          }
          await sock.sendMessage(jid, { text: m.text })
          markSent(m.id)
          count++
          log(`Message ${m.id} sent to ${m.to === 'self' ? 'the shop\'s own chat (test)' : `+91 ${m.to}`}.`)
          await report(m.id, 'sent', { sentTo: jid.split('@')[0] })
        } catch (e) {
          log(`Message ${m.id} not sent: ${e.message}`)
          await report(m.id, 'retry', { error: String(e.message).slice(0, 200) })
          stop = true // WhatsApp trouble: stop for now; the next wake / start tries again
          break
        }
      }
      if (stop) { again = false; break }
    }
  } catch (e) {
    log(`(${why}) could not reach the app: ${e.message}`)
  } finally {
    draining = false
  }
  if (count) log(`(${why}) ${count} sent.`)
  if (again) return drain('more arrived')
  finish()
}

/** --once: stop after the first look. */
function finish() {
  if (once) { log('Done (--once).'); process.exit(0) }
}

/** 9:00 India time every day: anything queued at night or while the PC was off. */
function scheduleMorning() {
  clearTimeout(morningTimer)
  morningTimer = setTimeout(() => { drain('morning'); scheduleMorning() }, msUntilOpen())
}

// ── Gmail: the wake email ───────────────────────────────────────────────────────
let imapUp = false
let lastHourly = 0

async function watchGmail() {
  if (!cfg.gmailUser || !cfg.gmailPassword) {
    log('No GMAIL_USER / GMAIL_APP_PASSWORD: checking once an hour in sending hours instead of on each receipt.')
    return
  }
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: cfg.gmailUser, pass: cfg.gmailPassword }, logger: false,
    // Re-issue IDLE every 5 minutes: after sleep or a dropped Wi-Fi a dead connection is noticed and reopened.
    maxIdleTime: 5 * 60_000 })
  const check = async (why) => {
    try {
      const uids = await client.search({ subject: WAKE_SUBJECT, from: cfg.gmailUser }, { uid: true })
      if (uids && uids.length) {
        await client.messageDelete(uids, { uid: true })
        drain(why)
      }
    } catch (e) { log('Gmail check failed:', e.message) }
  }
  client.on('exists', () => check('new receipt'))
  client.on('close', () => {
    imapUp = false
    log('Gmail connection closed; reconnecting in 30 s.')
    setTimeout(() => watchGmail().catch(() => {}), 30_000)
  })
  client.on('error', (e) => log('Gmail error:', e.message))
  try {
    await client.connect()
    await client.mailboxOpen('INBOX')
    imapUp = true
    log(`Watching ${cfg.gmailUser} for new receipts.`)
    await check('wake emails while off')
  } catch (e) {
    // A wrong password: try again in 10 minutes (Google locks out fast retries). No internet: 30 s.
    const badLogin = Boolean(e.authenticationFailed)
    log(badLogin ? `Gmail refused the sign-in — check GMAIL_USER / GMAIL_APP_PASSWORD. Trying again in 10 minutes.` : `Gmail not reachable (${e.message}); trying again in 30 s.`)
    client.removeAllListeners('close')
    try { await client.logout() } catch { /* closed */ }
    setTimeout(() => watchGmail().catch(() => {}), badLogin ? 600_000 : 30_000)
  }
}

/** Only while Gmail is down: once an hour in sending hours (each check can wake the database). */
setInterval(() => {
  if (once || imapUp || !inHours() || Date.now() - lastHourly < 3_600_000) return
  lastHourly = Date.now()
  drain('hourly (Gmail not connected)')
}, 60_000).unref()

// ── start ─────────────────────────────────────────────────────────────────────
log(`Starting. App: ${cfg.appUrl}. Sending hours ${cfg.sendFrom}:00–${cfg.sendTo}:00 India time.`)
await connectWhatsApp()
if (!once) {
  scheduleMorning()
  watchGmail().catch((e) => log('Gmail:', e.message))
  lastHourly = Date.now() // the start already checks
}
