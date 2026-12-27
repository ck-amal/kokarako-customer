import { useState, useEffect } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../contexts/AuthContext'

// ─── Nav structure ────────────────────────────────────────────────────────────

const ALL_NAV = [
  // Core
  { to: '/dashboard',        labelKey: 'nav.dashboard',    icon: '🏠', perm: 'menu.dashboard' },
  { to: '/farms',            labelKey: 'nav.farms',        icon: '🏡', perm: 'menu.farms' },
  { to: '/batches',          labelKey: 'nav.batches',      icon: '🐣', perm: 'menu.batches' },
  { to: '/sales',            labelKey: 'nav.sales',        icon: '💰', perm: 'menu.sales' },

  { to: '/cash-collection', labelKey: 'nav.cashCollection',icon: '💳', perm: 'menu.cash_collection' },
  { to: '/expenses',        labelKey: 'nav.expenses',      icon: '🧾', perm: 'menu.expenses' },

  // Financial
  { to: '/growing-fees', labelKey: 'nav.growingFees', icon: '🌿', perm: 'menu.growing_fees' },
  { to: '/assets',       labelKey: 'nav.fixedAssets', icon: '🏗️', perm: 'menu.assets' },
  { to: '/visits',       labelKey: 'nav.visits',      icon: '🚜', perm: 'menu.visits' },

  // Settings
  { to: '/settings/profile', labelKey: 'nav.profile', icon: '👤', perm: null },
]

// Inventory group
const INVENTORY_GROUP = {
  labelKey: 'nav.inventory',
  label:    'Inventory',
  icon:     '📦',
  children: [
    { to: '/stock',       labelKey: 'nav.stock',       icon: '🗂️',  perm: 'menu.stock' },
    { to: '/procurement', labelKey: 'nav.procurement', icon: '🛒',  perm: 'menu.procurement' },
    { to: '/suppliers',   labelKey: 'nav.suppliers',   icon: '🏭',  perm: 'menu.suppliers' },
  ],
}

// Reports group
const REPORTS_GROUP = {
  labelKey: 'nav.reports',
  label:    'Reports',
  icon:     '📊',
  children: [
    { to: '/accounts',    labelKey: 'nav.cashBank',  icon: '💵', perm: 'menu.accounts' },
    { to: '/reports/pl',            labelKey: 'nav.plReport',      icon: '📈', perm: 'menu.reports_pl' },
    { to: '/reports/fcr',           labelKey: 'nav.fcrReport',     icon: '🌾', perm: 'menu.reports_fcr' },
    { to: '/reports/trial-balance', label: 'Trial Balance',        icon: '⚖️', perm: 'menu.trial_balance' },
  ],
}

// Config group — rendered separately as a collapsible submenu
const CONFIG_GROUP = {
  labelKey: 'nav.config',
  label:    'Config',
  icon:     '⚙️',
  children: [
    { to: '/settings/catalog',     labelKey: 'nav.itemCatalog', icon: '📋', perm: 'menu.catalog_settings' },
    { to: '/settings/growing-fee', labelKey: 'nav.feeConfig',   icon: '🔧', perm: 'menu.growing_fee_config' },
    { to: '/settings/roles',       label: 'Roles & Permissions',icon: '🛡️', perm: 'menu.roles' },
  ],
}

function permAllowed(perm, can) {
  if (!perm) return true
  return can(perm)
}

// ─── Components ───────────────────────────────────────────────────────────────

function NavItem({ to, label, icon, onClick, sub = false }) {
  return (
    <NavLink
      to={to}
      onClick={onClick}
      className={({ isActive }) =>
        `flex items-center gap-3 rounded-xl text-sm font-medium transition-all ${
          sub ? 'px-3 py-2' : 'px-3 py-2.5'
        } ${
          isActive
            ? 'bg-amber-500 text-white shadow-sm'
            : 'text-gray-600 hover:bg-amber-50 hover:text-amber-700'
        }`
      }
    >
      <span className={`text-base w-5 text-center leading-none ${sub ? 'text-sm' : ''}`}>{icon}</span>
      <span>{label}</span>
    </NavLink>
  )
}

function NavGroup({ group, can, onChildClick }) {
  const { t }    = useTranslation()
  const location = useLocation()

  const visibleChildren = group.children.filter(c => permAllowed(c.perm, can))
  if (visibleChildren.length === 0) return null

  const isAnyChildActive = visibleChildren.some(c => location.pathname.startsWith(c.to))
  const [open, setOpen]  = useState(isAnyChildActive)

  useEffect(() => {
    if (isAnyChildActive) setOpen(true)
  }, [location.pathname])

  return (
    <div>
      <button
        onClick={() => setOpen(o => !o)}
        className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all ${
          isAnyChildActive
            ? 'bg-amber-50 text-amber-700'
            : 'text-gray-600 hover:bg-amber-50 hover:text-amber-700'
        }`}
      >
        <div className="flex items-center gap-3">
          <span className="text-base w-5 text-center leading-none">{group.icon}</span>
          <span>{t(group.labelKey, { defaultValue: group.label })}</span>
        </div>
        <svg
          className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="mt-0.5 ml-4 pl-3 border-l-2 border-amber-100 space-y-0.5">
          {visibleChildren.map(child => (
            <NavItem
              key={child.to}
              to={child.to}
              label={child.labelKey ? t(child.labelKey) : child.label}
              icon={child.icon}
              onClick={onChildClick}
              sub
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ── Read-only banner ──────────────────────────────────────────────────────────

function RoleBanner({ userRole }) {
  if (userRole === 'accountant') return (
    <div className="mx-3 mb-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-700">
      📊 Read-only access to financial data
    </div>
  )
  if (userRole === 'viewer') return (
    <div className="mx-3 mb-2 rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-500">
      👁 View-only access
    </div>
  )
  return null
}

// ─── Shared nav renderer ──────────────────────────────────────────────────────

function NavList({ can, onItemClick }) {
  const { t } = useTranslation()
  const filteredNav = ALL_NAV.filter(item => permAllowed(item.perm, can))

  // Split: items before profile (all main items), profile last
  const mainItems    = filteredNav.filter(i => i.to !== '/settings/profile')
  const profileItem  = filteredNav.find(i => i.to === '/settings/profile')

  return (
    <>
      <div className="space-y-0.5">
        {mainItems.map(item => (
          <NavItem key={item.to} to={item.to} label={t(item.labelKey)} icon={item.icon} onClick={onItemClick} />
        ))}
        <NavGroup group={INVENTORY_GROUP} can={can} onChildClick={onItemClick} />
        <NavGroup group={REPORTS_GROUP}   can={can} onChildClick={onItemClick} />
        <NavGroup group={CONFIG_GROUP}    can={can} onChildClick={onItemClick} />
      </div>
      {profileItem && (
        <div className="mt-auto pt-2 border-t border-gray-100">
          <NavItem to={profileItem.to} label={t(profileItem.labelKey)} icon={profileItem.icon} onClick={onItemClick} />
        </div>
      )}
    </>
  )
}

// ─── Desktop sidebar ──────────────────────────────────────────────────────────

export function DesktopSidebar() {
  const { organization, userRole, can } = useAuth()

  return (
    <aside className="hidden lg:flex flex-col w-56 shrink-0 bg-white border-r border-gray-100 min-h-screen sticky top-0 h-screen">
      {/* Brand */}
      <div className="px-4 py-5 border-b border-gray-100">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-amber-500 flex items-center justify-center text-white text-base shrink-0">
            🐔
          </div>
          <div className="min-w-0">
            <span className="font-bold text-gray-800 text-sm leading-tight block truncate">
              {organization?.name || 'Kokarako'}
            </span>
            <span className="text-xs text-gray-400 leading-tight block">Kokarako</span>
          </div>
        </div>
      </div>

      {/* Role banner */}
      <div className="pt-3">
        <RoleBanner userRole={userRole} />
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 pb-4 overflow-y-auto flex flex-col">
        <NavList can={can} />
      </nav>
    </aside>
  )
}

// ─── Mobile header + drawer ───────────────────────────────────────────────────

export function MobileHeader() {
  const [open, setOpen] = useState(false)
  const location        = useLocation()
  const { t }           = useTranslation()
  const { organization, userRole, can } = useAuth()

  useEffect(() => { setOpen(false) }, [location.pathname])
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [open])

  // Find current page label from flat nav + config children
  const allFlat = [
    ...ALL_NAV,
    ...INVENTORY_GROUP.children,
    ...REPORTS_GROUP.children,
    ...CONFIG_GROUP.children,
  ]
  const currentPage = allFlat.find(n => location.pathname.startsWith(n.to))?.labelKey ?? null

  return (
    <>
      <header className="lg:hidden sticky top-0 z-30 bg-white border-b border-gray-100 flex items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-lg bg-amber-500 flex items-center justify-center text-sm">🐔</div>
          <span className="font-semibold text-gray-800 text-sm">
            {currentPage ? t(currentPage) : 'Kokarako'}
          </span>
        </div>
        <button onClick={() => setOpen(true)} className="p-2 rounded-lg hover:bg-gray-100 transition" aria-label="Open menu">
          <svg className="h-5 w-5 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
      </header>

      {open && <div className="lg:hidden fixed inset-0 z-40 bg-black/40" onClick={() => setOpen(false)} />}

      <div className={`lg:hidden fixed top-0 left-0 z-50 h-full w-64 bg-white shadow-xl transform transition-transform duration-200 ease-in-out flex flex-col ${
        open ? 'translate-x-0' : '-translate-x-full'
      }`}>
        <div className="px-4 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-amber-500 flex items-center justify-center text-white text-base">🐔</div>
            <span className="font-bold text-gray-800 text-sm truncate max-w-[140px]">{organization?.name || 'Kokarako'}</span>
          </div>
          <button onClick={() => setOpen(false)} className="p-1.5 rounded-lg hover:bg-gray-100 transition text-gray-400 hover:text-gray-600">
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <RoleBanner userRole={userRole} />

        <nav className="flex-1 px-3 py-4 overflow-y-auto flex flex-col">
          <NavList can={can} onItemClick={() => setOpen(false)} />
        </nav>
      </div>
    </>
  )
}
