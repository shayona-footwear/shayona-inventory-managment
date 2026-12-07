import { getSessionUser } from '@/lib/authz'
import { hasPermission, pickerOnly, ROLE_LABELS } from '@/lib/permissions'
import { goToTargets, NAV_ITEMS, sidebarSections } from '@/lib/nav'
import { BottomNav } from './bottom-nav'
import { SessionUserProvider } from './session-user'
import { Sidebar } from './sidebar'
import { KeyboardHelp } from './keyboard-help'
import { GoToKeys } from './go-to-keys'
import { ConfirmHost } from './confirm-dialog'
import { PrintPreviewHost } from './print-preview-host'
import { FormKeys } from './form-keys'
import { ArrowNav } from './arrow-nav'
import { FocusScroll } from './focus-scroll'
import { KeyboardDismiss } from './keyboard-dismiss'
import { OutboxSync } from './outbox-sync'
import { OfflinePages } from './offline-pages'

/**
 * Wraps every page (root layout): shares the signed-in user's name and role with the profile menu,
 * adds the sidebar on computers (redesign, 21 Nov 2026) and the phone bottom bar. Uses the session the page already loaded (getSessionUser is cached
 * per request), so it adds no query on most pages.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  const u = await getSessionUser().catch(() => null)
  // A picker with no other role has no menu: his app is only Home, his pairs and pay (owner, 7 Dec 2026).
  const menu = !!u && !pickerOnly(u.roles)
  const items = u && menu ? NAV_ITEMS.filter((i) => !i.permission || hasPermission(u.roles, i.permission)) : []
  const sections = u && menu ? sidebarSections(u.roles) : []
  const info = u ? { name: u.name, roleLabel: u.roles.map((r) => ROLE_LABELS[r]).join(', ') || 'No role yet' } : null
  return (
    <SessionUserProvider user={info}>
      {/* First Tab stop on every page (keyboard): jump past the menu. */}
      <a href="#main" className="skip-link rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-lg">Skip to content</a>
      <div className="md:flex md:min-h-dvh">
        {u && menu && <Sidebar sections={sections} />}
        <div id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">{children}</div>
      </div>
      {u && menu && <BottomNav items={items} />}
      {u && <KeyboardHelp />}
      {u && menu && <GoToKeys targets={goToTargets(sections, u.roles)} />}
      {u && <FormKeys />}
      {u && <ArrowNav />}
      {u && <FocusScroll />}
      {u && <KeyboardDismiss />}
      {u && hasPermission(u.roles, 'payments.collect') && <OutboxSync userId={u.id} />}
      {u && hasPermission(u.roles, 'payments.collect') && process.env.NODE_ENV === 'production' && <OfflinePages />}
      <ConfirmHost />
      <PrintPreviewHost />
    </SessionUserProvider>
  )
}
