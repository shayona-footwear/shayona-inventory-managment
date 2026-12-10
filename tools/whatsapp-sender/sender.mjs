// Shayona WhatsApp sender — runs on the office PC (owner, 10 Dec 2026).
//
// Sends the app's WhatsApp receipts from the shop's WhatsApp, as a linked device (QR scanned once,
// the way the old ERP sends bills). The app itself never talks to WhatsApp; see
// lib/payments/whatsapp.ts, lib/settings/messages.ts and app/api/whatsapp/*.
//
//   When to look:  a "wake" email in the shop's Gmail (IMAP IDLE: arrives within seconds of a Collect
//                  or a change in Master → Settings), at start, and at the start of sending hours.
//                  Never on a timer, so the database (Neon) can sleep. Only while Gmail cannot be
//                  reached: once an hour in sending hours.
//   What to send:  GET  /api/whatsapp/outbox  → messages [{ id, to, text }] (to = 10 digits or 'self')
//                                               + config (hours, daily limit, Link again, Gmail changed)
//   What happened: POST /api/whatsapp/outbox  { id, result: sent | retry | failed, error, sentTo }
//   Which Gmail:   GET  /api/whatsapp/config  — the app's bill-email Gmail (at start / when it changed)
//   Its state:     POST /api/whatsapp/status  — connected / linking + QR / logged out, only on a change
//   Link again:    an admin presses it in Master → Settings: this program logs WhatsApp out and shows
//                  a new QR there (and here) for 3 minutes.
//   Gently:        one message every 20–40 s, only in sending hours (India time), at most the daily
//                  limit — WhatsApp bans numbers that behave like bulk senders.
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
const LINK_FOR_MS = 3 * 60_000
const GAP_MIN = 20_000
const GAP_MAX = 40_000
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

const appUrl = (process.env.APP_URL ?? '').replace(/\/+$/, '')
const token = process.env.SENDER_TOKEN ?? ''
if (!appUrl || !token) {
  log('Missing APP_URL or SENDER_TOKEN in tools/whatsapp-sender/.env — see README.md.')
  process.exit(1)
}

// ── what this PC remembers (state.json: settings from the app, the Gmail, Link again handled) ──
const stateFile = file('state.json')
const state = {
  sendFrom: Number(process.env.SEND_FROM ?? 9),
  sendTo: Number(process.env.SEND_TO ?? 21),
  dailyLimit: Number(process.env.DAILY_LIMIT ?? 300),
  /** The Gmail to watch: from the app (Master → Settings); .env is only the first-run fallback. */
  gmail: process.env.GMAIL_USER ? { user: process.env.GMAIL_USER, password: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, ''), gmailAt: '' } : null,
  /** The last Link again this PC acted on. */
  linkHandledAt: '',
  /** When a QR was last scanned here (ISO): a Link again asked before that is already done. */
  linkedAt: '',
}
try { Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf8'))) } catch { /* first run */ }
// For a test run, SEND_FROM / SEND_TO in the environment win over what the app said.
const hoursOverride = process.env.SEND_FROM !== undefined && process.env.SEND_TO !== undefined
  ? { sendFrom: Number(process.env.SEND_FROM), sendTo: Number(process.env.SEND_TO) } : null
const saveState = () => { try { fs.writeFileSync(stateFile, JSON.stringify(state)) } catch (e) { log('Could not save state.json:', e.message) } }
const hours = () => hoursOverride ?? state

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
const inHours = () => { const h = ist().getUTCHours(); return h >= hours().sendFrom && h < hours().sendTo }
/** Milliseconds until the next start of sending hours, India time. */
function msUntilOpen() {
  const now = ist()
  const open = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours().sendFrom, 0, 30))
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
async function app(method, route, body) {
  const res = await fetch(`${appUrl}/api/whatsapp/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`App answered ${res.status}${res.status === 401 ? ' (SENDER_TOKEN does not match the app)' : res.status === 404 ? ' (WhatsApp is off in the app)' : ''}`)
  return res.json()
}
async function report(id, result, extra = {}) {
  try { await app('POST', 'outbox', { id, result, ...extra }) } catch (e) { log(`Could not tell the app about message ${id}: ${e.message}`) }
}

/** Tell the app what WhatsApp is doing — only when it changed (each report is a database write). */
let lastStatus = ''
async function postStatus(s) {
  const body = { phone: '', qr: '', linkRequestedAt: state.linkHandledAt, ...s }
  const key = JSON.stringify(body)
  if (key === lastStatus) return
  lastStatus = key
  try { await app('POST', 'status', body) } catch (e) { lastStatus = ''; log('Could not tell the app the WhatsApp status:', e.message) }
}

// ── WhatsApp ────────────────────────────────────────────────────────────────────
let sock = null
let connected = false
let ownJid = ''
/** Linking: showing QRs until this time (0 = not linking). */
let linkUntil = 0
/** No socket on purpose (logged out / QR not scanned): wait for Link again. */
let idle = false
const quiet = pino({ level: 'silent' })
const authDir = file('auth')
const hasLogin = () => fs.existsSync(path.join(authDir, 'creds.json')) && Boolean(JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8')).me)

function forgetLogin() {
  try { fs.rmSync(authDir, { recursive: true, force: true }) } catch (e) { log('Could not delete the old login:', e.message) }
}

async function connectWhatsApp() {
  idle = false
  if (!hasLogin() && !linkUntil) linkUntil = Date.now() + LINK_FOR_MS // first run: show a QR
  const { state: auth, saveCreds } = await loadAuthState(authDir)
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))
  const s = makeWASocket({
    auth,
    ...(version ? { version } : {}),
    logger: quiet,
    browser: Browsers.windows('Shayona sender'),
    markOnlineOnConnect: false, // the phone keeps getting notifications
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  })
  sock = s
  s.ev.on('creds.update', saveCreds)
  s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (s !== sock) return // an old socket
    if (qr) {
      if (!linkUntil || Date.now() > linkUntil) { expireLink(); return }
      log('Scan this QR on the shop phone: WhatsApp → Linked devices → Link a device. It is also in Master → Settings and qr.png.')
      qrTerminal.generate(qr, { small: true })
      await QRCode.toFile(file('qr.png'), qr, { width: 400 }).catch(() => {})
      await postStatus({ state: 'linking', qr })
    }
    if (connection === 'open') {
      connected = true
      if (linkUntil) { state.linkedAt = new Date().toISOString(); saveState() } // just scanned
      linkUntil = 0
      ownJid = jidNormalizedUser(s.user?.id)
      try { fs.unlinkSync(file('qr.png')) } catch { /* none */ }
      log(`WhatsApp connected as +${ownJid.split('@')[0]}.`)
      await postStatus({ state: 'connected', phone: ownJid.split('@')[0] })
      drain('WhatsApp connected')
    }
    if (connection === 'close') {
      connected = false
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.connectionReplaced) {
        log('Another copy of this sender took over the WhatsApp session. This copy stops.')
        process.exit(1)
      }
      if (code === DisconnectReason.loggedOut) {
        forgetLogin()
        if (linkUntil && Date.now() < linkUntil) {
          log('Logged out for Link again; showing a new QR.')
          setTimeout(() => connectWhatsApp().catch((e) => log('Reconnect failed:', e.message)), 1_000)
        } else {
          log('WhatsApp logged this PC out (removed from Linked devices). Press "Link WhatsApp" in Master → Settings to link it again.')
          idle = true
          await postStatus({ state: 'logged_out' })
        }
        return
      }
      if (idle) return
      // Just scanned (WhatsApp restarts the connection once after pairing): never cut that off.
      if (linkUntil && Date.now() > linkUntil && !hasLogin()) { expireLink(); return }
      log(`WhatsApp disconnected (${code ?? 'no code'}); reconnecting in 5 s.`)
      setTimeout(() => connectWhatsApp().catch((e) => log('Reconnect failed:', e.message)), 5_000)
    }
  })
}

/** Nobody scanned in time: stop showing QRs (each is a database write) until Link again. */
function expireLink() {
  if (idle) return
  idle = true
  linkUntil = 0
  try { sock?.end(undefined) } catch { /* closed */ }
  try { fs.unlinkSync(file('qr.png')) } catch { /* none */ }
  log('The QR was not scanned in time. Press "Link WhatsApp" in Master → Settings to try again.')
  postStatus({ state: 'link_expired' })
}

/** An admin pressed Link again: log out (if linked) and show a new QR for 3 minutes. */
async function startLink(requestedAt) {
  state.linkHandledAt = requestedAt
  saveState()
  linkUntil = Date.now() + LINK_FOR_MS
  log('Link again was pressed in the app.')
  if (connected && sock) {
    try { await sock.logout(); return } catch (e) { log('Logout failed:', e.message, '— starting a new link anyway.') }
  }
  try { sock?.end(undefined) } catch { /* closed */ }
  sock = null
  connected = false
  forgetLogin()
  await connectWhatsApp()
}

/** The chat for a message: the shop's own chat, or the party's number if it is on WhatsApp. */
async function chatFor(to) {
  if (to === 'self') return ownJid
  if (!/^[6-9]\d{9}$/.test(to)) return null
  const [r] = (await sock.onWhatsApp(`91${to}`)) ?? []
  return r?.exists ? r.jid : null
}

// ── settings from the app ───────────────────────────────────────────────────────
let morningTimer = null
async function applyConfig(c) {
  if (!c) return
  const changed = c.sendFrom !== state.sendFrom || c.sendTo !== state.sendTo || c.dailyLimit !== state.dailyLimit
  if (changed) {
    Object.assign(state, { sendFrom: c.sendFrom, sendTo: c.sendTo, dailyLimit: c.dailyLimit })
    saveState()
    log(`Settings from the app: ${c.sendFrom}:00–${c.sendTo}:00, at most ${c.dailyLimit} a day.`)
    scheduleMorning()
  }
  if (c.gmailAt && c.gmailAt !== state.gmail?.gmailAt) await loadGmail('the Gmail changed in the app')
  if (c.linkRequestedAt && c.linkRequestedAt !== state.linkHandledAt) {
    if (state.linkedAt && c.linkRequestedAt <= state.linkedAt) {
      // Asked before the last scan (e.g. pressed while this PC was off, then linked here): already done.
      state.linkHandledAt = c.linkRequestedAt
      saveState()
      if (connected) await postStatus({ state: 'connected', phone: ownJid.split('@')[0] })
    } else {
      await startLink(c.linkRequestedAt)
    }
  }
}

/** The app's bill-email Gmail (Master → Settings); watch it from now on. */
async function loadGmail(why) {
  try {
    const { gmail } = await app('GET', 'config')
    if (!gmail) { log('The app has no Gmail set up (Master → Settings); keeping', state.gmail?.user ?? 'none'); return }
    const moved = gmail.user !== state.gmail?.user || gmail.password !== state.gmail?.password
    state.gmail = gmail
    saveState()
    if (moved) { log(`Gmail (${why}): now watching ${gmail.user}.`); restartGmail() }
  } catch (e) { log('Could not get the Gmail from the app:', e.message) }
}

// ── sending ─────────────────────────────────────────────────────────────────────
let draining = false
let again = false
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const gap = () => GAP_MIN + Math.random() * (GAP_MAX - GAP_MIN)

/**
 * Ask the app what is waiting (and its settings), then send in sending hours. Only ever called by
 * an event (wake email, start, WhatsApp connected, start of sending hours), never by a timer.
 */
async function drain(why) {
  if (draining) { again = true; return }
  draining = true
  again = false
  let count = 0
  let lastBatch = ''
  try {
    for (;;) {
      const { messages, config } = await app('GET', 'outbox')
      if (!lastStatus && connected) await postStatus({ state: 'connected', phone: ownJid.split('@')[0] }) // an earlier report was lost
      await applyConfig(config)
      if (!connected) { if (messages.length) log(`(${why}) ${messages.length} waiting; WhatsApp is not connected.`); break }
      if (!inHours()) {
        if (messages.length) log(`(${why}) ${messages.length} waiting; outside sending hours (${hours().sendFrom}:00–${hours().sendTo}:00), they go at ${hours().sendFrom}:00.`)
        break
      }
      const batch = messages.map((m) => m.id).join(',')
      if (!batch || batch === lastBatch) break // nothing left, or the app did not take our answers
      lastBatch = batch
      let stop = false
      for (const m of messages) {
        if (sent.ids.includes(m.id)) { await report(m.id, 'sent', { sentTo: 'sent earlier' }); continue }
        if (!connected || !inHours()) { stop = true; break }
        if (sentToday() >= state.dailyLimit) { log(`Daily limit of ${state.dailyLimit} reached; the rest go tomorrow.`); stop = true; break }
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
          log(`Message ${m.id} sent to ${m.to === 'self' ? "the shop's own chat (test)" : `+91 ${m.to}`}.`)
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
  if (once) { log('Done (--once).'); process.exit(0) }
}

/** Start of sending hours every day: anything queued at night or while the PC was off. */
function scheduleMorning() {
  clearTimeout(morningTimer)
  morningTimer = setTimeout(() => { drain('start of sending hours'); scheduleMorning() }, msUntilOpen())
}

// ── Gmail: the wake email ───────────────────────────────────────────────────────
let imapUp = false
let imap = null
let lastHourly = 0

async function watchGmail() {
  const g = state.gmail
  if (!g?.user || !g.password) {
    log('No Gmail to watch yet (Master → Settings): checking once an hour in sending hours instead of on each receipt.')
    return
  }
  const client = new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true, auth: { user: g.user, pass: g.password }, logger: false,
    // Re-issue IDLE every 5 minutes: after sleep or a dropped Wi-Fi a dead connection is noticed and reopened.
    maxIdleTime: 5 * 60_000,
  })
  imap = client
  // By subject only: after a Gmail change the wake comes from the new address to the old one.
  const check = async (why) => {
    try {
      const uids = await client.search({ subject: WAKE_SUBJECT }, { uid: true })
      if (uids && uids.length) {
        await client.messageDelete(uids, { uid: true })
        drain(why)
      }
    } catch (e) { log('Gmail check failed:', e.message) }
  }
  client.on('exists', () => check('wake email'))
  client.on('close', () => {
    if (imap !== client) return
    imapUp = false
    log('Gmail connection closed; reconnecting in 30 s.')
    setTimeout(() => { if (imap === client) watchGmail().catch(() => {}) }, 30_000)
  })
  client.on('error', (e) => log('Gmail error:', e.message))
  try {
    await client.connect()
    await client.mailboxOpen('INBOX')
    imapUp = true
    log(`Watching ${g.user} for new receipts.`)
    await check('wake emails while off')
  } catch (e) {
    // A wrong password: try again in 10 minutes (Google locks out fast retries). No internet: 30 s.
    const badLogin = Boolean(e.authenticationFailed)
    log(badLogin ? `Gmail refused the sign-in for ${g.user} — check the app password in Master → Settings. Trying again in 10 minutes.` : `Gmail not reachable (${e.message}); trying again in 30 s.`)
    client.removeAllListeners('close')
    try { await client.logout() } catch { /* closed */ }
    if (badLogin) setTimeout(() => loadGmail('retry after a refused sign-in').then(() => { if (imap === client) watchGmail() }).catch(() => {}), 600_000)
    else setTimeout(() => { if (imap === client) watchGmail().catch(() => {}) }, 30_000)
  }
}

function restartGmail() {
  const old = imap
  imap = null
  imapUp = false
  if (old) { old.removeAllListeners('close'); old.logout().catch(() => {}) }
  watchGmail().catch((e) => log('Gmail:', e.message))
}

/** Only while Gmail is down: once an hour in sending hours (each check can wake the database). */
setInterval(() => {
  if (once || imapUp || !inHours() || Date.now() - lastHourly < 3_600_000) return
  lastHourly = Date.now()
  drain('hourly (Gmail not connected)')
}, 60_000).unref()

// ── start ─────────────────────────────────────────────────────────────────────
log(`Starting. App: ${appUrl}. Sending hours ${hours().sendFrom}:00–${hours().sendTo}:00 India time, at most ${state.dailyLimit} a day.`)
if (!once) {
  if (!state.gmail?.gmailAt) await loadGmail('first start')
  scheduleMorning()
  watchGmail().catch((e) => log('Gmail:', e.message))
  lastHourly = Date.now() // the start already checks
}
// Not linked yet (first setup at this PC): connectWhatsApp shows a QR for 3 minutes, then waits for "Link WhatsApp".
await connectWhatsApp()
