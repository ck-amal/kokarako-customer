import { useEffect, useState, useCallback, useMemo } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabaseClient'

// ─── Confirm Modal ────────────────────────────────────────────────────────────

function ConfirmModal({ title, message, onClose, onConfirm, destructive = true, confirmLabel = 'Confirm' }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl p-6">
        <h2 className="text-lg font-semibold text-gray-800 mb-2">{title}</h2>
        <p className="text-sm text-gray-600 mb-6 leading-relaxed">{message}</p>
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition">
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="flex-1 rounded-lg px-4 py-2 text-sm font-semibold text-white transition"
            style={{ backgroundColor: destructive ? '#ef4444' : '#f59e0b' }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Checkbox chip ────────────────────────────────────────────────────────────

function Chip({ checked, onChange, label, disabled }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition text-left ${
        checked
          ? 'bg-amber-50 border-amber-300 text-amber-800'
          : 'bg-white border-gray-200 text-gray-500 hover:bg-gray-50'
      } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${checked ? 'bg-amber-500 border-amber-500 text-white' : 'border-gray-300'}`}>
        {checked && <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none"><path d="M2 6l2.5 2.5L10 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      </span>
      {label}
    </button>
  )
}

// ─── Base-role reference ──────────────────────────────────────────────────────

const BASE_ROLE_OPTIONS = [
  { value: 'owner',           label: 'Owner tier' },
  { value: 'manager',         label: 'Manager tier' },
  { value: 'farm_supervisor', label: 'Farm Supervisor tier' },
  { value: 'accountant',      label: 'Accountant tier' },
  { value: 'viewer',          label: 'Viewer tier' },
]

const ROLE_BADGE_COLOR = {
  owner:           'bg-gray-800 text-white',
  manager:         'bg-blue-100 text-blue-700',
  farm_supervisor: 'bg-green-100 text-green-700',
  accountant:      'bg-amber-100 text-amber-700',
  viewer:          'bg-gray-100 text-gray-600',
}

// ─── Role card (collapsed row + expandable editor) ───────────────────────────

function RoleCard({
  role, permissions, grantedIds, memberCount, canManage,
  isOpen, onToggle, onSave, onDelete, onDuplicate, saving,
}) {
  const [name,        setName]        = useState(role.name)
  const [description,  setDescription] = useState(role.description || '')
  const [baseRole,     setBaseRole]    = useState(role.base_role)
  const [granted,      setGranted]     = useState(() => new Set(grantedIds))
  const [error,        setError]       = useState('')

  useEffect(() => {
    setName(role.name)
    setDescription(role.description || '')
    setBaseRole(role.base_role)
    setGranted(new Set(grantedIds))
    setError('')
  }, [role.id, isOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty =
    name !== role.name ||
    description !== (role.description || '') ||
    baseRole !== role.base_role ||
    granted.size !== grantedIds.length ||
    grantedIds.some(id => !granted.has(id))

  function toggle(permId, value) {
    setGranted(prev => {
      const next = new Set(prev)
      if (value) next.add(permId); else next.delete(permId)
      return next
    })
  }

  function toggleAllInCategory(ids, value) {
    setGranted(prev => {
      const next = new Set(prev)
      ids.forEach(id => value ? next.add(id) : next.delete(id))
      return next
    })
  }

  const menus = permissions.filter(p => p.kind === 'menu')
  const actionCategories = useMemo(() => {
    const byCat = new Map()
    for (const p of permissions) {
      if (p.kind !== 'action') continue
      if (!byCat.has(p.category)) byCat.set(p.category, [])
      byCat.get(p.category).push(p)
    }
    return [...byCat.entries()]
  }, [permissions])

  async function handleSave() {
    if (!name.trim()) { setError('Name is required'); return }
    await onSave(role, { name: name.trim(), description: description.trim(), base_role: baseRole }, granted)
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left hover:bg-gray-50 transition"
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 ${ROLE_BADGE_COLOR[role.base_role] || 'bg-gray-100 text-gray-600'}`}>
            {role.name}
          </span>
          {role.is_system && (
            <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 shrink-0">System</span>
          )}
          <span className="text-sm text-gray-400 truncate hidden sm:inline">{role.description}</span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs text-gray-400">{memberCount} member{memberCount === 1 ? '' : 's'}</span>
          <svg className={`h-4 w-4 text-gray-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-gray-100 px-5 py-5 space-y-6">
          {/* Details */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Role name</label>
              <input
                value={name} onChange={e => setName(e.target.value)} disabled={!canManage}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">
                Base tier <span className="font-normal normal-case text-gray-400">(fallback for internal stock/ledger records)</span>
              </label>
              <select
                value={baseRole} onChange={e => setBaseRole(e.target.value)} disabled={!canManage || role.is_system}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {BASE_ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Description</label>
              <input
                value={description} onChange={e => setDescription(e.target.value)} disabled={!canManage}
                placeholder="What is this role for?"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>
          </div>

          {/* Menus & Pages */}
          <div>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Menus &amp; Pages this role can see</h3>
            <div className="flex flex-wrap gap-2">
              {menus.map(p => (
                <Chip key={p.id} checked={granted.has(p.id)} onChange={v => toggle(p.id, v)} label={p.label} disabled={!canManage} />
              ))}
            </div>
          </div>

          {/* Actions, grouped by category */}
          <div>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Actions this role can perform</h3>
            <div className="overflow-x-auto rounded-xl border border-gray-100">
              <table className="w-full text-sm min-w-[480px]">
                <tbody>
                  {actionCategories.map(([category, perms]) => {
                    const isCRUD = perms.length === 3 && ['Create', 'Edit', 'Delete'].every(l => perms.some(p => p.label === l))
                    const ids = perms.map(p => p.id)
                    const allGranted = ids.every(id => granted.has(id))
                    if (isCRUD) {
                      const create = perms.find(p => p.label === 'Create')
                      const edit   = perms.find(p => p.label === 'Edit')
                      const del    = perms.find(p => p.label === 'Delete')
                      return (
                        <tr key={category} className="border-b border-gray-50 last:border-0">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <button
                              type="button" disabled={!canManage}
                              onClick={() => toggleAllInCategory(ids, !allGranted)}
                              className="font-medium text-gray-700 hover:text-amber-600 transition disabled:hover:text-gray-700"
                              title={allGranted ? 'Clear all' : 'Grant all'}
                            >
                              {category}
                            </button>
                          </td>
                          <td className="px-2 py-2.5"><Chip checked={granted.has(create.id)} onChange={v => toggle(create.id, v)} label="Create" disabled={!canManage} /></td>
                          <td className="px-2 py-2.5"><Chip checked={granted.has(edit.id)}   onChange={v => toggle(edit.id, v)}   label="Edit"   disabled={!canManage} /></td>
                          <td className="px-2 py-2.5"><Chip checked={granted.has(del.id)}    onChange={v => toggle(del.id, v)}    label="Delete" disabled={!canManage} /></td>
                        </tr>
                      )
                    }
                    return (
                      <tr key={category} className="border-b border-gray-50 last:border-0">
                        <td className="px-4 py-2.5 whitespace-nowrap align-top">
                          <button
                            type="button" disabled={!canManage}
                            onClick={() => toggleAllInCategory(ids, !allGranted)}
                            className="font-medium text-gray-700 hover:text-amber-600 transition disabled:hover:text-gray-700"
                            title={allGranted ? 'Clear all' : 'Grant all'}
                          >
                            {category}
                          </button>
                        </td>
                        <td colSpan={3} className="px-2 py-2.5">
                          <div className="flex flex-wrap gap-2">
                            {perms.map(p => (
                              <Chip key={p.id} checked={granted.has(p.id)} onChange={v => toggle(p.id, v)} label={p.label} disabled={!canManage} />
                            ))}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

          {canManage && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                onClick={handleSave}
                disabled={!dirty || saving}
                className="rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-40 disabled:cursor-not-allowed px-5 py-2 text-sm font-semibold text-white transition"
              >
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              {dirty && !saving && <span className="text-xs text-amber-600">Unsaved changes</span>}

              <div className="ml-auto flex items-center gap-2">
                <button onClick={() => onDuplicate(role)} className="text-xs font-medium text-gray-500 hover:text-gray-700 transition">
                  Duplicate
                </button>
                {!role.is_system && (
                  <button onClick={() => onDelete(role, memberCount)} className="text-xs font-medium text-red-500 hover:text-red-700 transition">
                    Delete
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── New Role Modal ───────────────────────────────────────────────────────────

function NewRoleModal({ roles, onClose, onCreate, saving, error }) {
  const [name,        setName]        = useState('')
  const [description,  setDescription] = useState('')
  const [baseRole,     setBaseRole]    = useState('manager')
  const [cloneFrom,    setCloneFrom]   = useState(roles.find(r => r.base_role === 'manager')?.id || roles[0]?.id || '')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">New Role</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Senior Farm Supervisor"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
            <input value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Base tier <span className="text-xs font-normal text-gray-400">(fallback for internal stock/ledger records)</span>
            </label>
            <select value={baseRole} onChange={e => setBaseRole(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400">
              {BASE_ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Start from</label>
            <select value={cloneFrom} onChange={e => setCloneFrom(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400">
              <option value="">Blank — no permissions</option>
              {roles.map(r => <option key={r.id} value={r.id}>Copy permissions from "{r.name}"</option>)}
            </select>
          </div>
          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
          <div className="flex gap-3 pt-1">
            <button onClick={onClose} className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 transition">
              Cancel
            </button>
            <button
              onClick={() => onCreate({ name: name.trim(), description: description.trim(), base_role: baseRole, cloneFrom })}
              disabled={saving || !name.trim()}
              className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition"
            >
              {saving ? 'Creating…' : 'Create Role'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function RoleSettings() {
  const { organization, can } = useAuth()
  const canManage = can('roles.manage')

  const [roles,       setRoles]       = useState([])
  const [permissions, setPermissions] = useState([])
  const [grants,      setGrants]      = useState({}) // roleId -> [permissionId]
  const [memberCounts, setMemberCounts] = useState({}) // roleId -> count
  const [loading,     setLoading]     = useState(true)
  const [pageError,   setPageError]   = useState('')
  const [openRoleId,  setOpenRoleId]  = useState(null)
  const [saving,       setSaving]      = useState(false)
  const [showNewModal, setShowNewModal] = useState(false)
  const [newError,     setNewError]     = useState('')
  const [confirmDelete, setConfirmDelete] = useState(null)

  const fetchData = useCallback(async () => {
    setLoading(true)
    setPageError('')
    const orgId = organization?.id
    const [{ data: rolesData, error: rolesErr }, { data: permsData }, { data: rpData }, { data: ouData }] = await Promise.all([
      supabase.from('roles').select('id, name, description, base_role, is_system, created_at').eq('organization_id', orgId),
      supabase.from('permissions').select('id, key, label, category, kind, description, sort_order').order('sort_order'),
      supabase.from('role_permissions').select('role_id, permission_id'),
      supabase.from('organization_users').select('role_id').eq('organization_id', orgId).eq('is_active', true),
    ])
    if (rolesErr) { setPageError(rolesErr.message); setLoading(false); return }

    const sortedRoles = (rolesData || []).sort((a, b) => {
      if (a.is_system !== b.is_system) return a.is_system ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    setRoles(sortedRoles)
    setPermissions(permsData || [])

    const grantsMap = {}
    for (const rp of (rpData || [])) {
      if (!grantsMap[rp.role_id]) grantsMap[rp.role_id] = []
      grantsMap[rp.role_id].push(rp.permission_id)
    }
    setGrants(grantsMap)

    const counts = {}
    for (const ou of (ouData || [])) {
      if (!ou.role_id) continue
      counts[ou.role_id] = (counts[ou.role_id] || 0) + 1
    }
    setMemberCounts(counts)
    setLoading(false)
  }, [organization?.id])

  useEffect(() => { fetchData() }, [fetchData])

  async function handleSaveRole(role, fields, grantedSet) {
    setSaving(true)
    setPageError('')

    const { error: updErr } = await supabase.from('roles').update(fields).eq('id', role.id)
    if (updErr) { setPageError(updErr.message); setSaving(false); return }

    const wantedIds = [...grantedSet]
    const { error: delErr } = await supabase.from('role_permissions').delete().eq('role_id', role.id)
    if (delErr) { setPageError(delErr.message); setSaving(false); return }

    if (wantedIds.length > 0) {
      const { error: insErr } = await supabase.from('role_permissions')
        .insert(wantedIds.map(permission_id => ({ role_id: role.id, permission_id })))
      if (insErr) { setPageError(insErr.message); setSaving(false); return }
    }

    setSaving(false)
    await fetchData()
  }

  async function handleCreateRole({ name, description, base_role, cloneFrom }) {
    if (!name) { setNewError('Name is required'); return }
    if (roles.some(r => r.name.toLowerCase() === name.toLowerCase())) {
      setNewError('A role with this name already exists'); return
    }
    setSaving(true)
    setNewError('')
    const { data: created, error } = await supabase.from('roles')
      .insert({ organization_id: organization?.id, name, description, base_role, is_system: false })
      .select('id').single()
    if (error) { setNewError(error.message); setSaving(false); return }

    if (cloneFrom && grants[cloneFrom]?.length) {
      await supabase.from('role_permissions')
        .insert(grants[cloneFrom].map(permission_id => ({ role_id: created.id, permission_id })))
    }

    setSaving(false)
    setShowNewModal(false)
    await fetchData()
    setOpenRoleId(created.id)
  }

  async function handleDuplicateRole(role) {
    const baseName = role.name.replace(/\s*\(Copy\)$/, '')
    let candidate = `${baseName} (Copy)`
    let n = 2
    while (roles.some(r => r.name.toLowerCase() === candidate.toLowerCase())) {
      candidate = `${baseName} (Copy ${n})`; n++
    }
    setSaving(true)
    const { data: created, error } = await supabase.from('roles')
      .insert({ organization_id: organization?.id, name: candidate, description: role.description, base_role: role.base_role, is_system: false })
      .select('id').single()
    if (error) { setPageError(error.message); setSaving(false); return }
    if (grants[role.id]?.length) {
      await supabase.from('role_permissions')
        .insert(grants[role.id].map(permission_id => ({ role_id: created.id, permission_id })))
    }
    setSaving(false)
    await fetchData()
    setOpenRoleId(created.id)
  }

  async function confirmDeleteRole() {
    const role = confirmDelete
    setConfirmDelete(null)
    setSaving(true)
    const { error } = await supabase.from('roles').delete().eq('id', role.id)
    setSaving(false)
    if (error) { setPageError(error.message); return }
    await fetchData()
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-8 w-8 rounded-full border-4 border-amber-500 border-t-transparent animate-spin" />
      </div>
    )
  }

  return (
    <div>
      <div className="mb-6 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Roles &amp; Permissions</h1>
          <p className="text-sm text-gray-500 mt-0.5 max-w-xl">
            Owner, Manager, Accountant and Farm Supervisor are set up for every organisation. Create your own
            roles and pick exactly which menus and actions each one can use.
          </p>
        </div>
        {canManage && (
          <button
            onClick={() => { setNewError(''); setShowNewModal(true) }}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white shadow-sm transition shrink-0"
            style={{ backgroundColor: '#f59e0b' }}
          >
            <span className="text-base leading-none">+</span> New Role
          </button>
        )}
      </div>

      {!canManage && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          You can view roles and their permissions, but only a role with "Manage roles &amp; permissions" can change them.
        </div>
      )}

      {pageError && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span className="shrink-0">&#9888;</span>
          <span>{pageError}</span>
        </div>
      )}

      <div className="space-y-3">
        {roles.map(role => (
          <RoleCard
            key={role.id}
            role={role}
            permissions={permissions}
            grantedIds={grants[role.id] || []}
            memberCount={memberCounts[role.id] || 0}
            canManage={canManage}
            isOpen={openRoleId === role.id}
            onToggle={() => setOpenRoleId(prev => prev === role.id ? null : role.id)}
            onSave={handleSaveRole}
            onDelete={r => setConfirmDelete(r)}
            onDuplicate={handleDuplicateRole}
            saving={saving}
          />
        ))}
      </div>

      {showNewModal && (
        <NewRoleModal
          roles={roles}
          onClose={() => setShowNewModal(false)}
          onCreate={handleCreateRole}
          saving={saving}
          error={newError}
        />
      )}

      {confirmDelete && (
        (memberCounts[confirmDelete.id] || 0) > 0 ? (
          <ConfirmModal
            title="Can't delete this role"
            message={`${memberCounts[confirmDelete.id]} team member${memberCounts[confirmDelete.id] === 1 ? ' is' : 's are'} still assigned to "${confirmDelete.name}". Move them to a different role from the Team tab first.`}
            confirmLabel="Got it"
            destructive={false}
            onClose={() => setConfirmDelete(null)}
            onConfirm={() => setConfirmDelete(null)}
          />
        ) : (
          <ConfirmModal
            title={`Delete "${confirmDelete.name}"?`}
            message="This role will be removed permanently. This can't be undone."
            confirmLabel="Delete"
            onClose={() => setConfirmDelete(null)}
            onConfirm={confirmDeleteRole}
          />
        )
      )}
    </div>
  )
}
