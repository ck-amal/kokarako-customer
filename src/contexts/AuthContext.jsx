import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { supabase, setCurrentOrgId } from '../lib/supabaseClient'
import { getSubscriptionState } from '../lib/subscription'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user,            setUser]            = useState(undefined) // undefined = loading
  const [organization,    setOrganization]    = useState(null)
  const [userRole,        setUserRole]        = useState(null)
  const [roleId,          setRoleId]          = useState(null)
  const [permissionKeys,  setPermissionKeys]  = useState(() => new Set())
  const [serviceBlocked,  setServiceBlocked]  = useState(null) // null | 'suspended' | 'cancelled'
  const [loading,         setLoading]         = useState(true)

  // Dynamic permission set for the active org/role — see ROLE_PERMISSIONS.md
  async function loadPermissions() {
    const { data, error } = await supabase.rpc('get_my_permissions')
    if (error) { setPermissionKeys(new Set()); return }
    setPermissionKeys(new Set((data || []).map(r => r.key)))
  }

  // true after the first loadOrgContext completes — prevents spinner on background reloads
  // (token refresh, tab focus, refreshOrg calls)
  const initialized = useRef(false)

  // Load org + role for a given auth user
  async function loadOrgContext(authUser) {
    if (!authUser) {
      setUser(null)
      setOrganization(null)
      setUserRole(null)
      setServiceBlocked(null)
      setLoading(false)
      return
    }

    // Only show the full-screen loading spinner on the very first load.
    // After that, data refreshes happen silently in the background.
    if (!initialized.current) setLoading(true)
    setUser(authUser)

    const { data: ouRows } = await supabase
      .from('organization_users')
      .select('organization_id, role, role_id, organizations(id, name, phone, address, subscription_plan, billing_period, subscription_status, current_period_end, trial_ends_at, is_active, onboarding_completed_at)')
      .eq('user_id', authUser.id)
      .eq('is_active', true)

    const rows = ouRows || []

    if (rows.length === 0) {
      // New user — no org yet; ProtectedRoute will redirect to /setup
      setOrganization(null)
      setUserRole(null)
      setRoleId(null)
      setPermissionKeys(new Set())
      setServiceBlocked(null)
    } else {
      let match
      if (rows.length === 1) {
        match = rows[0]
      } else {
        const storedOrgId = sessionStorage.getItem('selectedOrgId')
        match = rows.find(r => r.organization_id === storedOrgId) || rows[0]
      }
      const org = match.organizations
      // Check service status — suspended/cancelled blocks access
      if (org?.service_status === 'suspended' || org?.service_status === 'cancelled') {
        setServiceBlocked(org.service_status)
        setOrganization(null)
        setUserRole(null)
        setRoleId(null)
        setPermissionKeys(new Set())
        await supabase.auth.signOut()
      } else {
        setServiceBlocked(null)
        setOrganization(org)
        setUserRole(match.role)
        setRoleId(match.role_id)
        setCurrentOrgId(org.id)
        await loadPermissions()
      }
    }

    setLoading(false)
    initialized.current = true
  }

  // Switch active organization (for multi-org users)
  async function selectOrganization(orgId) {
    if (!user) return
    sessionStorage.setItem('selectedOrgId', orgId)
    const { data: ouRows } = await supabase
      .from('organization_users')
      .select('role, role_id, organizations(*)')
      .eq('user_id', user.id)
      .eq('organization_id', orgId)
      .eq('is_active', true)
      .single()
    if (ouRows) {
      setOrganization(ouRows.organizations)
      setUserRole(ouRows.role)
      setRoleId(ouRows.role_id)
      setCurrentOrgId(orgId)
      await loadPermissions()
    }
  }

  useEffect(() => {
    // onAuthStateChange fires INITIAL_SESSION on subscribe, so no need for a
    // separate getSession() call — that would double-invoke loadOrgContext.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        // JWT silently refreshed (happens on tab focus or every ~50 min).
        // Just keep the user object current — no loading state, no DB re-fetch.
        if (session?.user) setUser(session.user)
        return
      }

      if (event === 'SIGNED_OUT') {
        initialized.current = false // allow spinner on next login
        setUser(null)
        setOrganization(null)
        setUserRole(null)
        setRoleId(null)
        setPermissionKeys(new Set())
        setServiceBlocked(null)
        setCurrentOrgId(null)
        setLoading(false)
        return
      }

      // INITIAL_SESSION, SIGNED_IN, PASSWORD_RECOVERY — full org context load.
      // If a Google OAuth invite redirect stored a token, accept it first so
      // loadOrgContext finds the org on the very first load.
      const pendingToken = localStorage.getItem('kokarako_invite_token')
      if (pendingToken && session?.user) {
        localStorage.removeItem('kokarako_invite_token');
        (async () => {
          await supabase.rpc('accept_invitation', { p_token: pendingToken, p_user_id: session.user.id })
          await loadOrgContext(session.user)
        })()
      } else {
        loadOrgContext(session?.user ?? null)
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  async function signOut() {
    sessionStorage.removeItem('selectedOrgId')
    await supabase.auth.signOut()
  }

  // ── Derived permission booleans ──────────────────────────────────────────
  const isOwner           = userRole === 'owner'
  const isManager         = userRole === 'manager'
  const isFarmSupervisor  = userRole === 'farm_supervisor'
  const isAccountant      = userRole === 'accountant'
  const isViewer          = userRole === 'viewer'

  // Can create/update records (not delete)
  const canEdit              = isOwner || isManager
  // Can delete records
  const canDelete            = isOwner
  // Can see P&L, Cash & Bank, financial reports
  const canViewFinancials    = isOwner || isManager || isAccountant
  // Can record distributions, sales, expenses
  const canRecordOperations  = isOwner || isManager || isFarmSupervisor
  // Can manage team and org settings
  const canManageUsers       = isOwner

  // Subscription lifecycle (paid-through date → warn / grace / block)
  const subscriptionState = getSubscriptionState(organization)

  const value = {
    user,
    organization,
    userRole,
    serviceBlocked,
    subscriptionState,
    loading,
    // role booleans
    isOwner,
    isManager,
    isFarmSupervisor,
    isAccountant,
    isViewer,
    // permission booleans
    canEdit,
    canDelete,
    canViewFinancials,
    canRecordOperations,
    canManageUsers,
    // dynamic roles & permissions — see ROLE_PERMISSIONS.md
    roleId,
    permissionKeys,
    can: (key) => permissionKeys.has(key),
    refreshPermissions: loadPermissions,
    // actions
    signOut,
    selectOrganization,
    refreshOrg: async () => {
      // Re-fetch the current session and reload org context.
      // Using getSession() ensures auth.uid() is fresh in subsequent queries.
      const { data } = await supabase.auth.getSession()
      await loadOrgContext(data.session?.user ?? null)
    },
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
