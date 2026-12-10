// Role and permission map shared by server actions, pages and client UI.
// Pure module: no server imports, safe to use in client components.

export const ROLES = [
  'admin',
  'supervisor',
  'accountant',
  'warehouse',
  'salesman',
  'picker',
  'biller',
  'dispatcher',
] as const

export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  supervisor: 'Supervisor',
  accountant: 'Accountant',
  warehouse: 'Warehouse helper',
  salesman: 'Salesman',
  picker: 'Picker',
  biller: 'Biller',
  dispatcher: 'Dispatcher',
}

const STAFF: Role[] = [...ROLES]
const SCANNING: Role[] = ['admin', 'supervisor', 'warehouse', 'accountant', 'salesman', 'picker', 'biller', 'dispatcher']

/**
 * Permission → roles allowed. A user without any listed role (including the
 * placeholder "user" role given at first sign-in) has no access at all.
 */
export const PERMISSIONS = {
  'scan.record': SCANNING,
  'scan.void.own': SCANNING,
  'scan.void.any': ['admin', 'supervisor'],
  // Stocktake report (/dashboard): everyone's hours and totals; anyone else sees only their own (owner, 10 Dec 2026).
  'stocktake.report.all': ['admin', 'supervisor', 'accountant'],
  'inventory.view': STAFF,
  'inventory.view.all': STAFF, // stock levels were visible to every staff member before; kept

  'inventory.export': ['admin', 'supervisor', 'accountant'],
  'inventory.adjust': ['admin', 'supervisor'], // stock corrections on the Inventory screen
  'articles.view': STAFF,
  'articles.edit': ['admin', 'accountant'],
  'articles.delete': ['admin'],
  'articles.create_from_scan': ['admin'],
  'articles.review_missing': ['admin'],
  'articles.review_catalog': ['admin'],
  'assortments.view': STAFF,
  'assortments.edit': ['admin', 'accountant'],
  'retailers.view': STAFF,
  'retailers.edit': ['admin', 'accountant'],
  'suppliers.view': ['admin', 'supervisor', 'accountant'],
  'purchases.view': ['admin', 'supervisor', 'accountant', 'warehouse'],
  'purchases.upload': ['admin', 'accountant'],
  'purchases.receive': ['admin', 'supervisor', 'warehouse'],
  'purchases.manage': ['admin', 'supervisor', 'accountant'],
  'purchases.mail_start': ['admin'], // turn reading bills from mail on/off (start date)
  'settings.bill': ['admin'], // Master → Bill template (shop, bank, QR, terms printed on bills)
  'suppliers.edit': ['admin', 'accountant'],
  // Delivery partners (owner, 4 Dec 2026): Master → Delivery partners. The dispatcher may also set a
  // shop's area from Pick Up, so the next bill to that shop suggests its drivers.
  'delivery.edit': ['admin', 'accountant'],
  'delivery.set_area': ['admin', 'accountant', 'dispatcher'],
  'sets.view': STAFF,
  // No picker: the Picker tab is off (owner, 7 Dec 2026). The biller names who picked a bill; a
  // picker's app is only his own pairs and pay (pickerOnly below, app/home).
  'orders.view': ['admin', 'accountant', 'salesman', 'biller', 'dispatcher'],
  'sets.edit': ['admin'],
  // Retailer shop store (owner, 4 Dec 2026): Master → Shop. The home page editor and extra discounts
  // are admin only; article types (Sandal, Slipper …) follow articles.edit.
  'shop.edit': ['admin'],
  'users.view': ['admin', 'accountant'],
  'users.manage': ['admin'],
  // Payments (owner, 22–23 Nov 2026): admin + accountant record; salesmen see every party's balance.
  'payments.view': ['admin', 'accountant', 'salesman'],
  'payments.record': ['admin', 'accountant'],
  // Salesman collections (owner, 26 Nov – 6 Dec 2026, migration 0031): money handed to the salesman at
  // the shop; it counts only when the office accepts it.
  'payments.collect': ['admin', 'salesman'],
  // Reports (owner, 27 Nov 2026): admin every tab; accountant Sales, Money in, Purchases; supervisor
  // Orders & staff only; a salesman later gets "My sales" (his own bills and parties) on the phone.
  // No GST tab: GST filing stays with the old ERP. Built so far: Sales, Pickers.
  // Pickers (owner, 1 Dec 2026): picker pay (₹ per billed pair) for admin, accountant, supervisor;
  // only admin changes the rate; each picker sees his own figures (today and this month) on Home.
  'reports.view': ['admin', 'accountant', 'supervisor'], // the Reports page and menu link
  'reports.sales': ['admin', 'accountant'],
  'reports.pickers': ['admin', 'accountant', 'supervisor'],
  'reports.pickers.rate': ['admin'],
  'flags.create': SCANNING,
  'racks.manage': ['admin', 'supervisor'], // Warehouse Scanner racks list (migration 0021)
  'audit.view': ['admin'],
} as const satisfies Record<string, readonly Role[]>

export type Permission = keyof typeof PERMISSIONS

/** Parse the comma-separated role column into known roles only. */
export function parseRoles(raw: string | null | undefined): Role[] {
  if (!raw) return []
  const known = new Set<string>(ROLES)
  const out: Role[] = []
  for (const part of raw.split(',')) {
    const r = part.trim().toLowerCase()
    if (known.has(r) && !out.includes(r as Role)) out.push(r as Role)
  }
  return out
}

export function hasPermission(roles: readonly Role[], permission: Permission): boolean {
  const allowed = PERMISSIONS[permission] as readonly Role[]
  return roles.some((r) => allowed.includes(r))
}

/**
 * A user whose only role is picker (owner, 7 Dec 2026): the app shows him nothing but his own pairs
 * and pay today and this month — no menu, no module tiles.
 */
export function pickerOnly(roles: readonly Role[]): boolean {
  return roles.length > 0 && roles.every((r) => r === 'picker')
}

/** Serialize roles back to the stored column format. Empty → 'user' (no access). */
export function serializeRoles(roles: readonly string[]): string {
  const valid = parseRoles(roles.join(','))
  return valid.length ? valid.join(',') : 'user'
}
