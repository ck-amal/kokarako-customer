import { useEffect, useState } from 'react'
import { useParams, useNavigate, Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../lib/supabaseClient'
import { formatCurrency } from '../utils/format'
import { formatDate } from '../utils/dateFormat'
import { useAuth } from '../contexts/AuthContext'
import AuditInfo from '../components/AuditInfo'
import ReturnProcurementModal from '../components/ReturnProcurementModal'

// Hides everything except the print area when printing — same technique as Sales.jsx.
const PRINT_STYLE = `
@media print {
  @page { size: landscape; margin: 12mm 10mm; }
  body * { visibility: hidden !important; }
  #supplier-print-area, #supplier-print-area * { visibility: visible !important; }
  #supplier-print-area { position: absolute; top: 0; left: 0; width: 100%; }
  .no-print { display: none !important; }
}
`

// ─── Purchase group helpers ───────────────────────────────────────────────────

function groupByPurchaseGroup(procurements) {
  const map = new Map()
  for (const p of procurements) {
    const gid = p.purchase_group_id || p.id
    if (!map.has(gid)) {
      map.set(gid, {
        purchase_group_id: gid,
        date:              p.date,
        invoice_number:    p.invoice_number || null,
        items:             [],
        totalCost:         0,
        is_return_group:   false,
      })
    }
    const g = map.get(gid)
    g.items.push(p)
    g.totalCost += Number(p.cost)
    if (p.is_return) g.is_return_group = true
    // Use the oldest date in the group
    if (p.date < g.date) g.date = p.date
  }
  return [...map.values()].sort((a, b) => new Date(a.date) - new Date(b.date))
}

function computeGroupPaymentStatus(groups, totalPaid) {
  let remaining = totalPaid
  return groups.map(g => {
    const cost = g.totalCost
    if (cost <= 0) return { ...g, payStatus: 'Credit', paidAmount: 0 }
    if (remaining >= cost) {
      remaining -= cost
      return { ...g, payStatus: 'Paid', paidAmount: cost }
    } else if (remaining > 0) {
      const paidAmount = remaining
      remaining = 0
      return { ...g, payStatus: 'Partial', paidAmount }
    } else {
      return { ...g, payStatus: 'Unpaid', paidAmount: 0 }
    }
  })
}

// ─── Status badge ─────────────────────────────────────────────────────────────

function StatusBadge({ status }) {
  const styles = {
    Paid:    'bg-green-100 text-green-700',
    Partial: 'bg-amber-100 text-amber-700',
    Unpaid:  'bg-red-100   text-red-700',
    Credit:  'bg-teal-100  text-teal-700',
  }
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${styles[status] ?? 'bg-gray-100 text-gray-600'}`}>
      {status}
    </span>
  )
}

// ─── Record Payment Modal ─────────────────────────────────────────────────────

function RecordPaymentModal({ supplier, outstanding, onClose, onSaved }) {
  const { organization, user } = useAuth()
  const { t, i18n } = useTranslation()
  const [form, setForm] = useState({
    amount:           '',
    payment_method:   'Cash',
    reference_number: '',
    payment_date:     new Date().toISOString().slice(0, 10),
    notes:            '',
    account_id:       '',
  })
  const [accounts, setAccounts] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState('')

  useEffect(() => {
    supabase.from('accounts').select('id, name, type').eq('organization_id', organization.id).eq('is_active', true).order('name')
      .then(({ data }) => {
        const list = data || []
        setAccounts(list)
        const cash = list.find(a => a.type === 'cash')
        if (cash) setForm(f => ({ ...f, account_id: cash.id }))
      })
  }, [])

  function set(field) {
    return e => setForm(f => ({ ...f, [field]: e.target.value }))
  }

  const isAdvance  = outstanding !== null && outstanding <= 0
  const overpaying = outstanding !== null && parseFloat(form.amount) > outstanding + 0.01 && !isAdvance

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    const amt = parseFloat(form.amount)
    if (!amt || amt <= 0) { setError('Enter a valid amount'); return }
    setSaving(true)
    const userName = user?.user_metadata?.full_name || user?.email || 'Unknown'

    const { data: inserted, error: err } = await supabase.from('supplier_payments').insert({
      organization_id:  organization.id,
      supplier_id:      supplier.id,
      amount:           amt,
      payment_date:     form.payment_date,
      payment_method:   form.payment_method || null,
      reference_number: form.reference_number.trim() || null,
      notes:            form.notes.trim() || null,
      created_by_id:    user?.id,
      created_by_name:  userName,
    }).select('id').single()

    if (err) { setError(err.message); setSaving(false); return }

    if (form.account_id && inserted) {
      await supabase.from('transactions').insert({
        organization_id:  organization.id,
        account_id:       form.account_id,
        transaction_type: 'out',
        category:         'supplier_payment',
        description:      isAdvance ? `Advance to ${supplier.name}` : `Payment to ${supplier.name}`,
        amount:           amt,
        transaction_date: form.payment_date,
        reference_type:   'supplier_payment',
        reference_id:     inserted.id,
      })
    }

    onSaved()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-gray-800">{isAdvance ? 'Give Advance to Supplier' : t('suppliers.recordPayment')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        {/* Outstanding */}
        <div className={`rounded-lg px-4 py-3 mb-4 flex items-center justify-between ${
          outstanding > 0 ? 'bg-red-50 border border-red-200' : isAdvance ? 'bg-blue-50 border border-blue-200' : 'bg-green-50 border border-green-200'
        }`}>
          <span className="text-sm font-medium text-gray-700">
            {outstanding > 0 ? t('suppliers.outstandingBalance') : isAdvance ? 'Credit Balance' : t('suppliers.outstandingBalance')}
          </span>
          <span className={`text-xl font-bold ${outstanding > 0 ? 'text-red-600' : isAdvance ? 'text-blue-600' : 'text-green-600'}`}>
            {isAdvance ? formatCurrency(Math.abs(outstanding)) : formatCurrency(outstanding)}
          </span>
        </div>
        {isAdvance && (
          <p className="text-xs text-blue-600 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mb-4">
            💡 This supplier already has a credit balance. The new amount will be added as an advance.
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Amount (₹) *</label>
            <input
              required type="number" min="0.01" step="0.01"
              value={form.amount} onChange={set('amount')}
              placeholder="e.g. 5000"
              className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400 ${
                overpaying ? 'border-orange-400 bg-orange-50' : 'border-gray-300'
              }`}
            />
            {overpaying && (
              <p className="text-xs text-orange-600 mt-1">⚠ This exceeds the outstanding balance and will create an advance credit</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('suppliers.paymentMethod')}</label>
              <select
                value={form.payment_method} onChange={set('payment_method')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                <option>{t('suppliers.methods.cash')}</option>
                <option>{t('suppliers.methods.bankTransfer')}</option>
                <option>{t('suppliers.methods.cheque')}</option>
                <option>UPI</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.date')} *</label>
              <input
                required type="date"
                value={form.payment_date} onChange={set('payment_date')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('suppliers.referenceNumber')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <input
              value={form.reference_number} onChange={set('reference_number')}
              placeholder="Cheque no. or UTR"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
          </div>

          {/* Account */}
          {accounts.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Pay from Account</label>
              <select
                value={form.account_id} onChange={set('account_id')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                <option value="">— don't record in ledger —</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('common.notes')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <textarea
              rows={2} value={form.notes} onChange={set('notes')}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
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
              {saving ? t('common.loading') : isAdvance ? 'Give Advance' : t('suppliers.recordPayment')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ─── Purchases Tab ────────────────────────────────────────────────────────────

function PurchasesTab({ procurements, totalPaid, canEdit, onReturn }) {
  const { t, i18n } = useTranslation()
  const [statusFilter, setStatusFilter] = useState('All')

  const groups     = groupByPurchaseGroup(procurements)
  const withStatus = computeGroupPaymentStatus(groups, totalPaid)
  const filtered   = statusFilter === 'All' ? withStatus : withStatus.filter(g => g.payStatus === statusFilter)

  return (
    <div>
      {/* Filter pills */}
      <div className="no-print flex items-center gap-2 mb-4 flex-wrap">
        {['All', 'Unpaid', 'Partial', 'Paid', 'Credit'].map(s => (
          <button key={s} onClick={() => setStatusFilter(s)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition border ${
              statusFilter === s ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {s === 'All' ? `${t('common.all')} (${withStatus.length})` : s}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-gray-400">
          <span className="text-4xl mb-2">🛒</span>
          <p className="text-sm">No purchases {statusFilter !== 'All' ? `with status "${statusFilter}"` : ''}</p>
        </div>
      ) : (
        <>
        <div className="print:hidden space-y-3">
          {filtered.map(group => (
            <div
              key={group.purchase_group_id}
              className={`bg-white rounded-2xl border shadow-sm overflow-hidden ${
                group.is_return_group ? 'border-teal-100' : 'border-gray-100'
              }`}
            >
              {/* Group header */}
              <div className={`flex items-center justify-between gap-3 px-5 py-3.5 ${
                group.is_return_group ? 'bg-teal-50/40' : 'bg-gray-50/60'
              }`}>
                <div className="flex items-center gap-3 flex-wrap min-w-0">
                  <StatusBadge status={group.payStatus} />
                  <span className="text-xs text-gray-500 whitespace-nowrap">{formatDate(group.date, i18n.language)}</span>
                  {group.invoice_number && (
                    <span className="text-xs text-gray-400">Invoice #{group.invoice_number}</span>
                  )}
                  {group.items.length > 1 && (
                    <span className="text-xs text-gray-400">{group.items.length} items</span>
                  )}
                  {group.payStatus === 'Partial' && (
                    <span className="text-xs text-amber-600">
                      Paid {formatCurrency(group.paidAmount)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className={`text-sm font-bold ${group.totalCost < 0 ? 'text-teal-600' : 'text-gray-800'}`}>
                    {group.totalCost < 0 ? '−' : ''}{formatCurrency(Math.abs(group.totalCost))}
                  </span>
                  {canEdit && !group.is_return_group && onReturn && group.items.some(r => r.supplier_id) && (
                    <button
                      onClick={() => onReturn({ ...group, supplierName: procurements[0]?.contacts?.name || '—' })}
                      className="no-print rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 transition"
                    >
                      Return
                    </button>
                  )}
                </div>
              </div>

              {/* Items */}
              <div className="divide-y divide-gray-50">
                {group.items.map(p => (
                  <div key={p.id} className={`flex items-center gap-4 px-5 py-3 ${p.is_return ? 'bg-teal-50/20' : ''}`}>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-800">{p.item_name}</p>
                      <p className="text-xs text-gray-400 capitalize mt-0.5">{p.type}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs text-gray-500">
                        {Number(p.quantity).toLocaleString('en-IN')} {p.unit}
                      </p>
                      <p className={`text-sm font-semibold ${p.is_return ? 'text-teal-600' : 'text-gray-800'}`}>
                        {p.is_return ? '−' : ''}{formatCurrency(Math.abs(Number(p.cost)))}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Print-only tabular view — one row per item line, same filtered groups */}
        <div className="hidden print:block">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b-2 border-gray-800">
                <th className="text-left py-1.5 pr-3">{t('common.date')}</th>
                <th className="text-left py-1.5 pr-3">Invoice</th>
                <th className="text-left py-1.5 pr-3">Item</th>
                <th className="text-left py-1.5 pr-3">Type</th>
                <th className="text-right py-1.5 pr-3">Qty</th>
                <th className="text-right py-1.5 pr-3">Cost</th>
                <th className="text-left py-1.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.flatMap(group => group.items.map(p => (
                <tr key={p.id} className="border-b border-gray-200">
                  <td className="py-1 pr-3 whitespace-nowrap">{formatDate(group.date, i18n.language)}</td>
                  <td className="py-1 pr-3">{group.invoice_number || '—'}</td>
                  <td className="py-1 pr-3">{p.item_name}{p.is_return ? ' (Return)' : ''}</td>
                  <td className="py-1 pr-3 capitalize">{p.type}</td>
                  <td className="py-1 pr-3 text-right whitespace-nowrap">{Number(p.quantity).toLocaleString('en-IN')} {p.unit}</td>
                  <td className="py-1 pr-3 text-right whitespace-nowrap">{p.is_return ? '−' : ''}{formatCurrency(Math.abs(Number(p.cost)))}</td>
                  <td className="py-1">{group.payStatus}</td>
                </tr>
              )))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-gray-800 font-bold">
                <td colSpan={5} className="text-right py-1.5 pr-3">Total</td>
                <td className="text-right py-1.5 pr-3">{formatCurrency(filtered.reduce((s, g) => s + g.totalCost, 0))}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
        </>
      )}
    </div>
  )
}

// ─── Payments Tab ─────────────────────────────────────────────────────────────

function PaymentsTab({ payments }) {
  const { t, i18n } = useTranslation()

  if (payments.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-gray-400">
        <span className="text-4xl mb-2">💳</span>
        <p className="text-sm">No payments recorded yet</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[550px]">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
              <th className="px-5 py-3">{t('common.date')}</th>
              <th className="px-5 py-3 text-right">Amount</th>
              <th className="px-5 py-3">{t('suppliers.paymentMethod')}</th>
              <th className="px-5 py-3">{t('suppliers.referenceNumber')}</th>
              <th className="px-5 py-3">{t('common.notes')}</th>
              <th className="px-5 py-3">🕐</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {payments.map(p => (
              <tr key={p.id} className="hover:bg-green-50/30 transition">
                <td className="px-5 py-3.5 text-gray-500 whitespace-nowrap">{formatDate(p.payment_date, i18n.language)}</td>
                <td className="px-5 py-3.5 text-right font-semibold text-green-600">{formatCurrency(p.amount)}</td>
                <td className="px-5 py-3.5 text-gray-600">{p.payment_method || '—'}</td>
                <td className="px-5 py-3.5 text-gray-500">{p.reference_number || '—'}</td>
                <td className="px-5 py-3.5 text-gray-400 max-w-[160px] truncate" title={p.notes || ''}>{p.notes || '—'}</td>
                <td className="px-5 py-3.5">
                  <AuditInfo createdByName={p.created_by_name} createdAt={p.created_at} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-50 border-t border-gray-100">
              <td className="px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">{t('suppliers.totalPaid')}</td>
              <td className="px-5 py-3 text-right font-bold text-green-600">
                {formatCurrency(payments.reduce((s, p) => s + Number(p.amount), 0))}
              </td>
              <td colSpan={4} />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

// ─── Ledger Tab ───────────────────────────────────────────────────────────────

function LedgerTab({ procurements, payments, expenseLiabilities }) {
  const { t, i18n } = useTranslation()

  // Merge and sort by date ascending
  const entries = [
    ...procurements.map(p => {
      const isReturn = Boolean(p.is_return)
      const cost     = Number(p.cost)
      return {
        id:     p.id,
        date:   p.date,
        type:   isReturn ? 'return' : 'purchase',
        label:  isReturn ? `Return — ${p.item_name}` : p.item_name,
        sub:    p.type,
        debit:  isReturn ? 0 : cost,
        credit: isReturn ? Math.abs(cost) : 0,
      }
    }),
    ...expenseLiabilities.map(e => ({
      id:     e.id,
      date:   e.date,
      type:   'expense',
      label:  e.description || `Expense — ${e.category}`,
      sub:    e.category,
      debit:  Number(e.amount),
      credit: 0,
    })),
    ...payments.map(p => ({
      id:     p.id,
      date:   p.payment_date,
      type:   'payment',
      label:  `Payment — ${p.payment_method || 'Cash'}`,
      sub:    p.reference_number || '',
      debit:  0,
      credit: Number(p.amount),
    })),
  ].sort((a, b) => new Date(a.date) - new Date(b.date))

  // Running balance
  let balance = 0
  const rows = entries.map(e => {
    balance += e.debit - e.credit
    return { ...e, balance }
  })

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-gray-400">
        <span className="text-4xl mb-2">📒</span>
        <p className="text-sm">No transactions yet</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[550px]">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
              <th className="px-5 py-3">{t('common.date')}</th>
              <th className="px-5 py-3">{t('common.description')}</th>
              <th className="px-5 py-3 text-right">Debit (You owe)</th>
              <th className="px-5 py-3 text-right">Credit (You paid)</th>
              <th className="px-5 py-3 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map(r => (
              <tr key={`${r.type}-${r.id}`} className={`transition ${r.type === 'payment' || r.type === 'return' ? 'hover:bg-green-50/30' : 'hover:bg-red-50/20'}`}>
                <td className="px-5 py-3.5 text-gray-500 whitespace-nowrap">{formatDate(r.date, i18n.language)}</td>
                <td className="px-5 py-3.5">
                  <p className="font-medium text-gray-800">{r.label}</p>
                  {r.sub && <p className="text-xs text-gray-400 capitalize">{r.sub}</p>}
                </td>
                <td className="px-5 py-3.5 text-right font-semibold text-red-500">
                  {r.debit > 0 ? formatCurrency(r.debit) : '—'}
                </td>
                <td className="px-5 py-3.5 text-right font-semibold text-green-600">
                  {r.credit > 0 ? formatCurrency(r.credit) : '—'}
                </td>
                <td className={`px-5 py-3.5 text-right font-bold ${r.balance > 0 ? 'text-red-600' : 'text-green-600'}`}>
                  {formatCurrency(r.balance)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function SupplierDetail() {
  const { id }     = useParams()
  const navigate   = useNavigate()
  const { organization, can } = useAuth()
  const canViewSuppliers     = can('menu.suppliers')
  const canCreatePayment     = can('supplier_payments.create')
  const canCreateProcurement = can('procurement.create')
  const { t } = useTranslation()

  const [supplier,        setSupplier]        = useState(null)
  const [procurements,    setProcurements]    = useState([])
  const [payments,        setPayments]        = useState([])
  const [expenseLiabilities, setExpenseLiabilities] = useState([])
  const [loading,         setLoading]         = useState(true)
  const [activeTab,       setActiveTab]       = useState('Purchases')
  const [payModal,        setPayModal]        = useState(false)
  const [returningGroup,  setReturningGroup]  = useState(null)
  const [vendorSide,      setVendorSide]      = useState(null) // outstanding as a vendor, when this contact is also one

  async function fetchAll() {
    setLoading(true)
    const [{ data: sup }, { data: procs }, { data: pays }, { data: supExp }] = await Promise.all([
      supabase.from('contacts').select('*').eq('organization_id', organization.id).eq('id', id).single(),
      supabase.from('procurement').select('*').eq('organization_id', organization.id).eq('supplier_id', id).order('date', { ascending: false }),
      supabase.from('supplier_payments').select('*, created_by_name, created_at').eq('organization_id', organization.id).eq('supplier_id', id).order('payment_date', { ascending: false }),
      supabase.from('expenses').select('id, category, amount, description, date').eq('organization_id', organization.id).eq('supplier_id', id).order('date', { ascending: false }),
    ])
    setSupplier(sup)
    setProcurements(procs || [])
    setPayments(pays || [])
    setExpenseLiabilities(supExp || [])

    // Same contact can also be a vendor — pull that side's balance too, using the
    // same formula VendorDetail.jsx uses, so the two pages never disagree.
    if (sup?.is_vendor) {
      const [{ data: s }, { data: cc }] = await Promise.all([
        supabase.from('sales').select('total_amount, final_amount, status').eq('organization_id', organization.id).eq('vendor_id', id),
        supabase.from('cash_collection').select('amount_paid, status, entry_type').eq('organization_id', organization.id).eq('vendor_id', id),
      ])
      const totalSales     = (s || []).filter(r => r.status === 'confirmed').reduce((sum, r) => sum + Number(r.total_amount || r.final_amount || 0), 0)
      const totalCollected = (cc || []).filter(c => c.status === 'verified' && c.entry_type !== 'credit').reduce((sum, c) => sum + Number(c.amount_paid), 0)
      const totalCredits   = (cc || []).filter(c => c.status === 'verified' && c.entry_type === 'credit').reduce((sum, c) => sum + Number(c.amount_paid), 0)
      const openingBalance = Number(sup.opening_balance || 0)
      setVendorSide(openingBalance + totalSales + totalCredits - totalCollected)
    } else {
      setVendorSide(null)
    }

    setLoading(false)
  }

  useEffect(() => { fetchAll() }, [id])

  // Guard — after all hooks
  if (!canViewSuppliers) return <Navigate to="/dashboard" replace />

  const totalPurchased = procurements.filter(p => !p.is_return).reduce((s, p) => s + Number(p.cost), 0)
  const totalReturned  = procurements.filter(p =>  p.is_return).reduce((s, p) => s + Math.abs(Number(p.cost)), 0)
  const totalPaid      = payments.reduce((s, p) => s + Number(p.amount), 0)
  const totalExpenseLiability = expenseLiabilities.reduce((s, e) => s + Number(e.amount || 0), 0)
  const openingBalance = Number(supplier?.opening_balance || 0)
  const outstanding    = openingBalance + totalPurchased - totalReturned - totalPaid + totalExpenseLiability
  const netBalance     = supplier?.is_vendor && vendorSide != null ? vendorSide - outstanding : null
  // Same sign convention as `outstanding` here (positive = we owe them), so flip netBalance
  // (which is positive when they owe us overall) before using it in place of outstanding.
  const displayOutstanding = netBalance != null ? -netBalance : outstanding

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="h-8 w-8 rounded-full border-4 border-amber-400 border-t-transparent animate-spin" />
      </div>
    )
  }

  if (!supplier) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-gray-400">
        <span className="text-5xl mb-3">🤝</span>
        <p className="text-sm font-medium">Supplier not found</p>
        <button onClick={() => navigate('/suppliers')} className="text-xs text-amber-500 hover:underline mt-1">← {t('common.back')} to {t('suppliers.title')}</button>
      </div>
    )
  }

  const TABS = [t('suppliers.purchases'), t('suppliers.payments'), t('suppliers.ledger')]
  const TAB_KEYS = ['Purchases', 'Payments', 'Ledger']

  const printableTab = activeTab === 'Purchases' || activeTab === 'Ledger'

  return (
    <>
    <style>{PRINT_STYLE}</style>
    <div>
      {/* Header */}
      <div className="no-print flex items-start justify-between mb-6 gap-4">
        <div>
          <button
            onClick={() => navigate('/suppliers')}
            className="text-sm text-gray-500 hover:text-amber-600 flex items-center gap-1 mb-2 transition"
          >
            ← {t('suppliers.title')}
          </button>
          <h1 className="text-2xl font-bold text-gray-800">{supplier.name}</h1>
          {supplier.business_name && (
            <p className="text-sm text-gray-500 mt-0.5">{supplier.business_name}</p>
          )}
          {supplier.phone && (
            <p className="text-sm text-gray-500 mt-0.5">📞 {supplier.phone}</p>
          )}
        </div>

        <div className="flex flex-col items-end gap-2 shrink-0">
          <span className={`inline-flex items-center rounded-full px-4 py-1.5 text-base font-bold ${
            displayOutstanding < 0 ? 'bg-blue-100 text-blue-700' : displayOutstanding > 0 ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
          }`}>
            {displayOutstanding < 0 ? `Credit ${formatCurrency(Math.abs(displayOutstanding))}` : displayOutstanding > 0 ? `${formatCurrency(displayOutstanding)} owed` : '✓ All cleared'}
          </span>
          {canCreatePayment && (
            <button
              onClick={() => setPayModal(true)}
              className={`rounded-lg px-4 py-2 text-sm font-semibold text-white transition ${
                displayOutstanding <= 0 ? 'bg-blue-500 hover:bg-blue-600' : 'bg-amber-500 hover:bg-amber-600'
              }`}
            >
              {displayOutstanding <= 0 ? '💰 Give Advance' : `💳 ${t('suppliers.recordPayment')}`}
            </button>
          )}
        </div>
      </div>

      {/* Summary row */}
      <div className={`grid gap-4 mb-6 ${supplier.is_vendor ? 'grid-cols-4' : totalReturned > 0 ? 'grid-cols-4' : 'grid-cols-3'}`}>
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-4 py-3">
          <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">{t('suppliers.totalPurchased')}</p>
          <p className="text-xl font-bold text-gray-800 mt-1">{formatCurrency(totalPurchased)}</p>
          {openingBalance !== 0 && (
            <p className="text-xs text-gray-400 mt-0.5">
              Opening: {openingBalance > 0 ? '+' : ''}{formatCurrency(openingBalance)}
            </p>
          )}
          {totalExpenseLiability > 0 && (
            <p className="text-xs text-purple-500 mt-0.5">+ Expenses charged: {formatCurrency(totalExpenseLiability)}</p>
          )}
          {totalReturned > 0 && (
            <p className="text-xs text-teal-600 mt-0.5">− Returned: {formatCurrency(totalReturned)}</p>
          )}
        </div>
        <div className="bg-white rounded-2xl border border-green-100 shadow-sm px-4 py-3">
          <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">{t('suppliers.totalPaid')}</p>
          <p className="text-xl font-bold text-green-600 mt-1">{formatCurrency(totalPaid)}</p>
        </div>
        {supplier.is_vendor && (
          <button
            onClick={() => navigate(`/vendors/${supplier.id}`)}
            className="text-left bg-white rounded-2xl border border-purple-100 shadow-sm px-4 py-3 hover:bg-purple-50/50 transition"
          >
            <p className="text-xs text-purple-500 uppercase tracking-wide font-medium">Sales (also a Vendor)</p>
            <p className="text-xl font-bold text-purple-700 mt-1">
              {vendorSide == null ? '…' : formatCurrency(Math.abs(vendorSide))}
            </p>
            <p className="text-xs text-gray-400 mt-0.5">{vendorSide > 0 ? 'they owe you' : vendorSide < 0 ? 'credit with them' : 'settled'}</p>
          </button>
        )}
        <div className={`bg-white rounded-2xl border shadow-sm px-4 py-3 ${displayOutstanding > 0 ? 'border-red-200' : displayOutstanding < 0 ? 'border-blue-200' : 'border-gray-100'}`}>
          <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">
            {supplier.is_vendor ? (displayOutstanding < 0 ? 'Net Credit' : 'Net Balance Due') : (displayOutstanding < 0 ? 'Credit Balance' : t('suppliers.balanceDue'))}
          </p>
          <p className={`text-xl font-bold mt-1 ${displayOutstanding > 0 ? 'text-red-600' : displayOutstanding < 0 ? 'text-blue-600' : 'text-green-600'}`}>
            {formatCurrency(Math.abs(displayOutstanding))}
          </p>
          {supplier.is_vendor && (
            <p className="text-xs text-gray-400 mt-0.5">procurement − sales</p>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="no-print flex items-center justify-between gap-3 border-b border-gray-200 mb-5">
        <div className="flex items-center gap-1">
          {TABS.map((tab, idx) => (
            <button
              key={TAB_KEYS[idx]}
              onClick={() => setActiveTab(TAB_KEYS[idx])}
              className={`px-4 py-2.5 text-sm font-semibold transition border-b-2 -mb-px ${
                activeTab === TAB_KEYS[idx]
                  ? 'border-amber-500 text-amber-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
        {printableTab && (
          <button onClick={() => window.print()}
            className="mb-2 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-800 text-white text-xs font-semibold hover:bg-gray-700 transition">
            🖨️ Print
          </button>
        )}
      </div>

      {/* Tab content */}
      <div id="supplier-print-area">
        {printableTab && (
          <div className="hidden print:block mb-4">
            <p className="text-xl font-extrabold text-gray-900">{supplier.name}</p>
            {supplier.business_name && <p className="text-sm text-gray-500">{supplier.business_name}</p>}
            <p className="text-base font-bold text-gray-700 mt-1">{activeTab} Report</p>
            <p className="text-xs text-gray-400 mt-1">Generated {formatDate(new Date().toISOString().slice(0, 10), 'en')}</p>
          </div>
        )}
        {activeTab === 'Purchases' && (
          <PurchasesTab
            procurements={procurements}
            totalPaid={totalPaid}
            canEdit={canCreateProcurement}
            onReturn={group => setReturningGroup({ ...group, supplierName: supplier?.name || '—' })}
          />
        )}
        {activeTab === 'Payments' && (
          <PaymentsTab payments={payments} />
        )}
        {activeTab === 'Ledger' && (
          <LedgerTab procurements={procurements} payments={payments} expenseLiabilities={expenseLiabilities} />
        )}
      </div>

      {/* Payment modal */}
      {payModal && (
        <RecordPaymentModal
          supplier={supplier}
          outstanding={outstanding}
          onClose={() => setPayModal(false)}
          onSaved={() => { setPayModal(false); fetchAll() }}
        />
      )}

      {/* Return to supplier modal */}
      {returningGroup && (
        <ReturnProcurementModal
          group={returningGroup}
          onClose={() => setReturningGroup(null)}
          onSaved={() => { setReturningGroup(null); fetchAll() }}
        />
      )}
    </div>
    </>
  )
}
