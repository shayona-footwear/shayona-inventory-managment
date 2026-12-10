'use server'

// Master → Settings (admin; lib/settings/messages.ts). Each action: 1 query or 1 transaction; a
// change also sends the office PC a wake email after the answer (next/server after), so it picks
// the change up at once without polling. Problems come back as { ok: false, error } because
// production builds hide the text of a thrown error.

import { after } from 'next/server'
import { db } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { MAX_AGE_DAYS, wakeWhatsAppSender } from '@/lib/payments/whatsapp'
import { loadMessagesPage, requestLink, saveMessageSettings, type MessageSettings, type MessagesPage } from '@/lib/settings/messages'

export type SettingsResult<T> = ({ ok: true } & T) | { ok: false; error: string }

function failure(e: unknown, fallback: string): { ok: false; error: string } {
  if (e instanceof AuthError) throw e
  if (e instanceof Error && e.message && !/database|connect|timeout|ECONN/i.test(e.message)) return { ok: false, error: e.message }
  console.error(fallback, e)
  return { ok: false, error: fallback }
}

/** The Settings tab, and its WhatsApp card while linking (the screen asks every 5 s then). 1 query. */
export async function getMessagesPage(): Promise<MessagesPage> {
  await requirePermission('settings.bill')
  return loadMessagesPage(db, MAX_AGE_DAYS)
}

export async function saveMessagesSettingsAction(input: MessageSettings): Promise<SettingsResult<{ settings: MessageSettings }>> {
  const u = await requirePermission('settings.bill')
  try {
    const settings = await saveMessageSettings(db, { id: u.id, name: u.name }, input)
    after(() => wakeWhatsAppSender(db))
    return { ok: true, settings }
  } catch (e) {
    return failure(e, 'Settings not saved. Try again.')
  }
}

/** "Link again": the office PC logs WhatsApp out and shows a new QR here. */
export async function linkWhatsAppAction(): Promise<SettingsResult<{ requestedAt: string }>> {
  const u = await requirePermission('settings.bill')
  try {
    const requestedAt = await requestLink(db, { id: u.id, name: u.name })
    after(() => wakeWhatsAppSender(db))
    return { ok: true, requestedAt }
  } catch (e) {
    return failure(e, 'Not sent to the office PC. Try again.')
  }
}
