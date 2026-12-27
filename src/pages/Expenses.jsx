import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../lib/supabaseClient'
import { formatCurrency } from '../utils/format'
import { formatDate } from '../utils/dateFormat'
import { useAuth } from '../contexts/AuthContext'
import AuditInfo from '../components/AuditInfo'

const CATEGORIES = ['labour', 'transport', 'utilities', 'veterinary', 'maintenance', 'damage', 'misc']

const CATEGORY_STYLES = {
  labour:      'bg-blue-100   text-blue-700',
  transport:   'bg-purple-100 text-purple-700',
  utilities:   'bg-yellow-100 text-yellow-700',
  veterinary:  'bg-teal-100   text-teal-700',
  maintenance: 'bg-orange-100 text-orange-700',
  damage:      'bg-red-100    text-red-700',
  misc:        'bg-gray-100   text-gray-600',
}

function currentMonthRange() {
  const now   = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10)
  const end   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10)
  return { start, end }
}

// ─── Category badge ───────────────────────────────────────────────────────────

function CategoryBadge({ category }) {
  const style = CATEGORY_STYLES[category] ?? CATEGORY_STYLES.misc
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${style}`}>
      {category}
    </span>
  )
}

// ─── New expense modal ────────────────────────────────────────────────────────

function ExpenseModal({ batches, expense, onClose, onSaved }) {
  const { t, i18n } = useTranslation()
  const { organization, user } = useAuth()
  const userName = user?.user_metadata?.full_name || user?.email || 'Unknown'
  const isEdit = Boolean(expense)
  const [form, setForm] = useState({
    batch_id:             expense?.batch_id || '',
    category:             expense?.category || 'labour',
    amount:               expense?.amount ?? '',
    description:          expense?.description || '',
    date:                 expense?.date || new Date().toISOString().slice(0, 10),
    expense_category_type: expense?.expense_category_type || 'operating',
    account_id:           '',
    supplier_id:          expense?.supplier_id || '',
  })
  const [accounts,     setAccounts]     = useState([])
  const [suppliers,    setSuppliers]    = useState([])
  const [paymentMode,  setPaymentMode]  = useState(isEdit ? (expense.supplier_id ? 'supplier' : 'loading') : 'none') // 'none' | 'account' | 'supplier' | 'loading'
  const [existingTxnId, setExistingTxnId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState('')

  useEffect(() => {
    supabase.from('accounts').select('id, name, type').eq('organization_id', organization.id).eq('is_active', true).order('name')
      .then(({ data }) => {
        const list = data || []
        setAccounts(list)
        if (!isEdit) {
          const cash = list.find(a => a.type === 'cash')
          if (cash) { setForm(f => ({ ...f, account_id: cash.id })); setPaymentMode('account') }
        }
      })
    supabase.from('contacts').select('id, name, business_name').eq('organization_id', organization.id).eq('is_supplier', true).eq('is_active', true).order('name')
      .then(({ data }) => setSuppliers(data || []))

    // Editing: find any linked account transaction so we know the current payment mode
    if (isEdit && !expense.supplier_id) {
      supabase.from('transactions').select('id, account_id')
        .eq('organization_id', organization.id).eq('reference_type', 'expense').eq('reference_id', expense.id)
        .maybeSingle()
        .then(({ data }) => {
          if (data) {
            setExistingTxnId(data.id)
            setForm(f => ({ ...f, account_id: data.account_id }))
            setPaymentMode('account')
          } else {
            setPaymentMode('none')
          }
        })
    }
  }, [])

  function set(field) { return e => setForm(p => ({ ...p, [field]: e.target.value })) }

  function choosePaymentMode(mode) {
    setPaymentMode(mode)
    setForm(f => ({
      ...f,
      account_id:  mode === 'account'  ? f.account_id  : '',
      supplier_id: mode === 'supplier' ? f.supplier_id : '',
    }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    if (paymentMode === 'supplier' && !form.supplier_id) {
      setError('Select a supplier to charge this expense to')
      return
    }
    if (paymentMode === 'account' && !form.account_id) {
      setError('Select an account this was paid from')
      return
    }
    setSaving(true)

    const payload = {
      batch_id:              form.batch_id || null,
      supplier_id:           paymentMode === 'supplier' ? form.supplier_id : null,
      category:              form.category,
      amount:                Number(form.amount),
      description:           form.description.trim() || null,
      date:                  form.date,
      expense_category_type: form.expense_category_type,
    }

    let expenseId = expense?.id
    if (isEdit) {
      const { error } = await supabase.from('expenses').update({
        ...payload,
        updated_by_id:   user?.id,
        updated_by_name: userName,
      }).eq('id', expenseId).eq('organization_id', organization.id)
      if (error) { setError(error.message); setSaving(false); return }
    } else {
      const { data: inserted, error } = await supabase.from('expenses').insert({
        organization_id:  organization.id,
        ...payload,
        created_by_id:    user?.id,
        created_by_name:  userName,
      }).select('id').single()
      if (error) { setError(error.message); setSaving(false); return }
      expenseId = inserted.id
    }

    // Reconcile the linked account transaction to match the chosen payment mode
    if (paymentMode === 'account' && form.account_id) {
      if (existingTxnId) {
        await supabase.from('transactions').update({
          account_id:       form.account_id,
          amount:           Number(form.amount),
          transaction_date: form.date,
          description:      form.description.trim() || `Expense — ${form.category}`,
        }).eq('id', existingTxnId).eq('organization_id', organization.id)
      } else {
        await supabase.from('transactions').insert({
          organization_id:  organization.id,
          account_id:       form.account_id,
          transaction_type: 'out',
          category:         'expense',
          description:      form.description.trim() || `Expense — ${form.category}`,
          amount:           Number(form.amount),
          transaction_date: form.date,
          reference_type:   'expense',
          reference_id:     expenseId,
          created_by_id:    user?.id,
          created_by_name:  userName,
        })
      }
    } else if (existingTxnId) {
      // Switched away from "Paid from Account" — remove the now-stale transaction
      await supabase.from('transactions').delete().eq('id', existingTxnId).eq('organization_id', organization.id)
    }

    onSaved()
  }

  const inputCls = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">{isEdit ? 'Edit Expense' : t('expenses.addExpense')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('expenses.category')} *</label>
              <select required value={form.category} onChange={set('category')} className={inputCls + ' bg-white'}>
                {CATEGORIES.map(c => (
                  <option key={c} value={c} className="capitalize">{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('expenses.amount')} (₹) *</label>
              <input
                required type="number" min="0.01" step="0.01"
                value={form.amount} onChange={set('amount')}
                placeholder="e.g. 1500"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.description')}</label>
            <input
              type="text" value={form.description} onChange={set('description')}
              placeholder="e.g. Daily labour for cleaning"
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.date')} *</label>
              <input
                required type="date" value={form.date} onChange={set('date')}
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {t('expenses.batch')}
              </label>
              <select value={form.batch_id} onChange={set('batch_id')} className={inputCls + ' bg-white'}>
                <option value="">— none —</option>
                {batches.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.farms?.name} ({formatDate(b.start_date, i18n.language)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Cost type */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t('expenses.expenseType')}</label>
            <div className="flex gap-2">
              {[
                { value: 'operating', label: t('expenses.operatingExpense'), sub: 'Labour, transport, utilities…' },
                { value: 'cogs',      label: t('expenses.directCost'), sub: 'Goes into COGS / P&L' },
              ].map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setForm(f => ({ ...f, expense_category_type: opt.value }))}
                  className={`flex-1 rounded-lg border px-3 py-2 text-left text-xs transition ${
                    form.expense_category_type === opt.value
                      ? 'bg-amber-50 border-amber-400 text-amber-700'
                      : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-semibold">{opt.label}</div>
                  <div className="text-gray-400 mt-0.5">{opt.sub}</div>
                </button>
              ))}
            </div>
          </div>

          {/* How is this settled? */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">How is this settled?</label>
            <div className="flex gap-2 mb-2">
              {[
                { value: 'none',     label: 'Not recorded' },
                ...(accounts.length  > 0 ? [{ value: 'account',  label: 'Paid from Account' }]   : []),
                ...(suppliers.length > 0 ? [{ value: 'supplier', label: 'Supplier Liability' }]   : []),
              ].map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => choosePaymentMode(opt.value)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                    paymentMode === opt.value
                      ? 'bg-amber-50 border-amber-400 text-amber-700'
                      : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {paymentMode === 'account' && (
              <select value={form.account_id} onChange={set('account_id')} className={inputCls + ' bg-white'}>
                <option value="">— select account —</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            )}

            {paymentMode === 'supplier' && (
              <>
                <select value={form.supplier_id} onChange={set('supplier_id')} className={inputCls + ' bg-white'}>
                  <option value="">— select supplier —</option>
                  {suppliers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}{s.business_name ? ` — ${s.business_name}` : ''}</option>
                  ))}
                </select>
                <p className="text-xs text-gray-400 mt-1">Adds this amount to the supplier's outstanding payable — no cash is recorded.</p>
              </>
            )}
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition">
              {t('common.cancel')}
            </button>
            <button type="submit" disabled={saving}
              className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white transition">
              {saving ? `${t('common.save')}…` : isEdit ? t('common.save') : t('expenses.addExpense')}
            </button>
          </div>

        </form>
      </div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function Expenses() {
  const { t, i18n } = useTranslation()
  const { organization, can } = useAuth()
  const canViewExpenses  = can('menu.expenses')
  const canCreateExpense = can('expenses.create')
  const canEditExpense   = can('expenses.edit')
  const canDeleteExpense = can('expenses.delete')
  const [expenses, setExpenses]   = useState([])
  const [batches, setBatches]     = useState([])
  const [loading, setLoading]     = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [editingExpense, setEditingExpense] = useState(null)
  const [deletingId, setDeletingId] = useState(null)
  const [catFilter, setCatFilter] = useState('all')

  async function handleDelete(expense) {
    if (!window.confirm(`Delete this ${formatCurrency(expense.amount)} expense${expense.description ? ` ("${expense.description}")` : ''}? This cannot be undone.`)) return
    setDeletingId(expense.id)
    await supabase.from('transactions').delete()
      .eq('organization_id', organization.id).eq('reference_type', 'expense').eq('reference_id', expense.id)
    const { error } = await supabase.from('expenses').delete()
      .eq('id', expense.id).eq('organization_id', organization.id)
    setDeletingId(null)
    if (error) { window.alert(error.message); return }
    fetchData()
  }

  async function fetchData() {
    setLoading(true)
    const [{ data: expData }, { data: batchData }] = await Promise.all([
      supabase
        .from('expenses')
        .select('*, batches(start_date, farms(name)), supplier:supplier_id(name), created_by_name, created_at, updated_by_name, updated_at')
        .eq('organization_id', organization.id)
        .order('date', { ascending: false }),
      supabase
        .from('batches')
        .select('id, start_date, farms(name)')
        .eq('organization_id', organization.id)
        .order('start_date', { ascending: false }),
    ])
    setExpenses(expData || [])
    setBatches(batchData || [])
    setLoading(false)
  }

  useEffect(() => { fetchData() }, [])

  // Guard — after all hooks
  if (!canViewExpenses) return <Navigate to="/dashboard" replace />

  const { start, end } = currentMonthRange()
  const monthName = new Date().toLocaleString(i18n.language === 'ml' ? 'ml-IN' : 'en-IN', { month: 'long' })

  const thisMonth     = expenses.filter(e => e.date >= start && e.date <= end)
  const monthTotal    = thisMonth.reduce((s, e) => s + Number(e.amount), 0)
  const allTotal      = expenses.reduce((s, e) => s + Number(e.amount), 0)

  // Category breakdown for this month
  const breakdown = {}
  for (const e of thisMonth) {
    breakdown[e.category] = (breakdown[e.category] || 0) + Number(e.amount)
  }

  const visible = catFilter === 'all'
    ? expenses
    : expenses.filter(e => e.category === catFilter)

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">{t('expenses.title')}</h1>
          <p className="text-sm text-gray-500 mt-0.5">Labour, transport, utilities and more</p>
        </div>
        {canCreateExpense && (
          <button
            onClick={() => setShowModal(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition"
          >
            <span className="text-base leading-none">+</span> {t('expenses.addExpense')}
          </button>
        )}
      </div>

      {/* Monthly summary */}
      {!loading && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4">
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('expenses.totalThisMonth')} — {monthName}</p>
            <p className="text-2xl font-bold text-gray-800 mt-1">{formatCurrency(monthTotal)}</p>
            <p className="text-xs text-gray-400 mt-0.5">{thisMonth.length} entries</p>
          </div>

          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4">
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('common.total')}</p>
            <p className="text-2xl font-bold text-gray-800 mt-1">{formatCurrency(allTotal)}</p>
            <p className="text-xs text-gray-400 mt-0.5">{expenses.length} entries</p>
          </div>

          {/* Top category this month */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4">
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('expenses.category')} ({monthName})</p>
            {Object.keys(breakdown).length === 0 ? (
              <p className="text-sm text-gray-400 mt-2">No data this month</p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {Object.entries(breakdown)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 3)
                  .map(([cat, amt]) => (
                    <div key={cat} className="flex items-center justify-between">
                      <CategoryBadge category={cat} />
                      <span className="text-xs font-semibold text-gray-700">{formatCurrency(amt)}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Filter pills */}
      <div className="flex flex-wrap gap-2 mb-4">
        {['all', ...CATEGORIES].map(c => (
          <button
            key={c}
            onClick={() => setCatFilter(c)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition border capitalize ${
              catFilter === c
                ? 'bg-amber-500 text-white border-amber-500'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {c === 'all' ? `${t('common.all')} (${expenses.length})` : c}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="h-8 w-8 rounded-full border-4 border-amber-400 border-t-transparent animate-spin" />
          </div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-gray-400">
            <span className="text-5xl mb-3">🧾</span>
            <p className="text-sm font-medium">{t('expenses.noExpenses')}</p>
            <p className="text-xs mt-1">
              {catFilter !== 'all' ? t('common.filter') : t('expenses.addExpense')}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[560px]">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  <th className="px-5 py-3">{t('common.date')}</th>
                  <th className="px-5 py-3">{t('expenses.category')}</th>
                  <th className="px-5 py-3">{t('common.description')}</th>
                  <th className="px-5 py-3">{t('expenses.batch')}</th>
                  <th className="px-5 py-3 text-right">{t('expenses.amount')}</th>
                  <th className="px-3 py-3 text-center">
                    <svg className="h-3.5 w-3.5 inline text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </th>
                  {(canEditExpense || canDeleteExpense) && <th className="px-4 py-3"></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {visible.map(e => (
                  <tr key={e.id} className="hover:bg-amber-50/40 transition">
                    <td className="px-5 py-4 text-gray-600 whitespace-nowrap">{formatDate(e.date, i18n.language)}</td>
                    <td className="px-5 py-4"><CategoryBadge category={e.category} /></td>
                    <td className="px-5 py-4 text-gray-700">
                      {e.description || <span className="text-gray-300">—</span>}
                      {e.supplier?.name && (
                        <span className="block text-xs text-purple-600 mt-0.5">→ {e.supplier.name} (liability)</span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-gray-500 text-xs">
                      {e.batches
                        ? `${e.batches.farms?.name} (${formatDate(e.batches.start_date, i18n.language)})`
                        : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-5 py-4 text-right font-semibold text-gray-800">
                      {formatCurrency(e.amount)}
                    </td>
                    <td className="px-3 py-4 text-center">
                      <AuditInfo createdByName={e.created_by_name} createdAt={e.created_at} updatedByName={e.updated_by_name} updatedAt={e.updated_at} />
                    </td>
                    {(canEditExpense || canDeleteExpense) && (
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-1.5">
                          {canEditExpense && (
                            <button
                              onClick={() => setEditingExpense(e)}
                              className="rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 transition"
                            >
                              Edit
                            </button>
                          )}
                          {canDeleteExpense && (
                            <button
                              onClick={() => handleDelete(e)}
                              disabled={deletingId === e.id}
                              className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-500 hover:bg-red-50 transition disabled:opacity-50"
                            >
                              {deletingId === e.id ? '…' : 'Delete'}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 px-5 py-3 bg-gray-50 border-t border-gray-100">
              <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                {catFilter === 'all' ? t('common.total') : `${catFilter} ${t('common.total').toLowerCase()}`}
              </span>
              <span className="text-sm font-bold text-gray-800">
                {formatCurrency(visible.reduce((s, e) => s + Number(e.amount), 0))}
              </span>
            </div>
          </>
        )}
      </div>

      {showModal && (
        <ExpenseModal
          batches={batches}
          onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); fetchData() }}
        />
      )}

      {editingExpense && (
        <ExpenseModal
          batches={batches}
          expense={editingExpense}
          onClose={() => setEditingExpense(null)}
          onSaved={() => { setEditingExpense(null); fetchData() }}
        />
      )}
    </div>
  )
}
