import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../lib/supabaseClient'
import { formatCurrency, roundCurrency } from '../utils/format'
import { formatDate } from '../utils/dateFormat'
import { useAuth } from '../contexts/AuthContext'
import EditGrowingFeeModal from '../components/EditGrowingFeeModal'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function currentMonthRange() {
  const now = new Date()
  return {
    start: new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10),
    end:   new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10),
  }
}

// Post-close payments aren't linked 1:1 to a growing_fee_ledger entry — RecordPaymentModal
// distributes each one FIFO across a farm's not-yet-paid entries (oldest first) and mutates
// their running totals. Editing or deleting a past payment can't just apply a delta, since that
// FIFO distribution would need to shift — so instead replay every payment for the farm from
// scratch, in the exact same order/rule RecordPaymentModal uses for a single new one.
async function recomputeFarmLedger(organization, farmId) {
  const oid = organization.id

  const { data: entries } = await supabase
    .from('growing_fee_ledger')
    .select('id, total_fee, total_advances, calculated_at')
    .eq('organization_id', oid).eq('farm_id', farmId)
    .order('calculated_at', { ascending: true })

  const { data: payments } = await supabase
    .from('growing_fee_payments')
    .select('amount, payment_date, created_at')
    .eq('organization_id', oid).eq('farm_id', farmId)
    .order('payment_date', { ascending: true })
    .order('created_at', { ascending: true })

  // Baseline per entry: fee net of advances only, same as calculateGrowingFee at batch-close time
  const state = (entries || []).map(e => {
    const rawBalance = roundCurrency(Number(e.total_fee) - Number(e.total_advances || 0))
    return {
      id:         e.id,
      amountPaid: 0,
      balanceDue: Math.max(0, rawBalance),
      overpaid:   rawBalance < 0 ? roundCurrency(Math.abs(rawBalance)) : 0,
    }
  })

  for (const payment of (payments || [])) {
    let remaining = Number(payment.amount)
    const active = state.filter(s => s.balanceDue > 0 || s.overpaid > 0)
    for (let i = 0; i < active.length && remaining > 0; i++) {
      const s      = active[i]
      const isLast = i === active.length - 1
      const applied = isLast ? remaining : roundCurrency(Math.min(remaining, s.balanceDue))
      remaining = roundCurrency(remaining - applied)
      s.overpaid   = roundCurrency(Math.max(0, applied - s.balanceDue))
      s.balanceDue = roundCurrency(Math.max(0, s.balanceDue - applied))
      s.amountPaid = roundCurrency(s.amountPaid + applied)
    }
  }

  for (const s of state) {
    const status = s.balanceDue <= 0 ? (s.overpaid > 0 ? 'overpaid' : 'paid') : (s.amountPaid > 0 ? 'partial' : 'pending')
    await supabase.from('growing_fee_ledger')
      .update({ amount_paid: s.amountPaid, balance_due: s.balanceDue, overpaid_amount: s.overpaid, status })
      .eq('id', s.id).eq('organization_id', oid)
  }
}

// ─── Status Badge ─────────────────────────────────────────────────────────────

function StatusBadge({ status }) {
  const { t } = useTranslation()
  const styles = {
    paid:    'bg-green-100 text-green-700',
    partial: 'bg-amber-100 text-amber-700',
    pending: 'bg-red-100 text-red-700',
  }
  const labels = {
    paid:    `✓ ${t('growingFees.status.paid')}`,
    partial: t('growingFees.status.partial'),
    pending: t('growingFees.status.pending'),
  }
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${styles[status] ?? 'bg-gray-100 text-gray-600'}`}>
      {labels[status] ?? status}
    </span>
  )
}

// ─── Give Advance Modal (reused from BatchDetail logic) ───────────────────────

function GiveAdvanceModal({ farms, onClose, onSaved }) {
  const { organization } = useAuth()
  const { t, i18n } = useTranslation()
  const today = new Date().toISOString().slice(0, 10)
  const [form, setForm] = useState({
    farm_id:          '',
    batch_id:         '',
    account_id:       '',
    amount:           '',
    payment_date:     today,
    payment_method:   'Cash',
    reference_number: '',
    notes:            '',
  })
  const [accounts,      setAccounts]      = useState([])
  const [activeBatches, setActiveBatches] = useState([])
  const [saving,        setSaving]        = useState(false)
  const [error,         setError]         = useState('')

  useEffect(() => {
    supabase.from('accounts').select('id, name, type').eq('organization_id', organization.id).eq('is_active', true).order('created_at')
      .then(({ data }) => {
        const accs = data || []
        setAccounts(accs)
        const cashAcc = accs.find(a => a.type === 'cash') ?? accs[0]
        if (cashAcc) setForm(f => ({ ...f, account_id: cashAcc.id }))
      })
  }, [])

  useEffect(() => {
    if (!form.farm_id) { setActiveBatches([]); setForm(f => ({ ...f, batch_id: '' })); return }
    supabase.from('batches').select('id, start_date, chick_count').eq('organization_id', organization.id).eq('farm_id', form.farm_id).eq('status', 'active').order('start_date')
      .then(({ data }) => {
        const bs = data || []
        setActiveBatches(bs)
        setForm(f => ({ ...f, batch_id: bs[0]?.id ?? '' }))
      })
  }, [form.farm_id])

  function set(field) { return e => setForm(f => ({ ...f, [field]: e.target.value })) }

  const selectedFarm = farms.find(f => f.id === form.farm_id)

  async function handleSubmit(ev) {
    ev.preventDefault()
    setError('')
    if (!form.farm_id) { setError('Select a farm'); return }
    if (!form.batch_id) { setError('Select a batch'); return }
    const amt = parseFloat(form.amount)
    if (!amt || amt <= 0) { setError('Enter a valid amount'); return }
    if (!form.account_id) { setError('Select an account'); return }

    setSaving(true)

    const { data: adv, error: advErr } = await supabase.from('growing_fee_advances').insert({
      organization_id:  organization.id,
      farm_id:          form.farm_id,
      batch_id:         form.batch_id,
      amount:           amt,
      payment_date:     form.payment_date,
      payment_method:   form.payment_method || null,
      reference_number: form.reference_number.trim() || null,
      account_id:       form.account_id,
      notes:            form.notes.trim() || null,
    }).select('id').single()

    if (advErr) { setError(advErr.message); setSaving(false); return }

    const { data: currentBatch } = await supabase.from('batches').select('total_advances').eq('organization_id', organization.id).eq('id', form.batch_id).single()
    await supabase.from('batches').update({
      total_advances: Number(currentBatch?.total_advances || 0) + amt,
    }).eq('organization_id', organization.id).eq('id', form.batch_id)

    const selectedBatch = activeBatches.find(b => b.id === form.batch_id)
    const batchStartDate = selectedBatch ? formatDate(selectedBatch.start_date + 'T12:00:00', i18n.language) : ''
    await supabase.from('transactions').insert({
      organization_id:  organization.id,
      account_id:       form.account_id,
      transaction_type: 'out',
      category:         'growing_fee_advance',
      description:      `Growing fee advance — ${selectedFarm?.owner_name || selectedFarm?.name || 'Farm owner'}${batchStartDate ? ', Batch ' + batchStartDate : ''}`,
      amount:           amt,
      transaction_date: form.payment_date,
      reference_type:   'growing_fee_advance',
      reference_id:     adv.id,
    })

    setSaving(false)
    onSaved()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">{t('growingFees.advancePaymentTitle')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Farm */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('reports.farm')} *</label>
            <select required value={form.farm_id} onChange={set('farm_id')}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-400">
              <option value="">{t('growingFees.selectFarm')}</option>
              {farms.map(f => <option key={f.id} value={f.id}>{f.name}{f.owner_name ? ` — ${f.owner_name}` : ''}</option>)}
            </select>
          </div>

          {/* Batch */}
          {form.farm_id && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('growingFees.batch')} *</label>
              {activeBatches.length === 0 ? (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
                  {t('growingFees.noActiveBatchAdvance')}
                </div>
              ) : activeBatches.length === 1 ? (
                <div className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800 font-medium">
                  {t('growingFees.batchLabel')} {formatDate(activeBatches[0].start_date + 'T12:00:00', i18n.language)} — {t('growingFees.day')} {Math.floor((Date.now() - new Date(activeBatches[0].start_date + 'T00:00:00')) / 86400000)} — {Number(activeBatches[0].chick_count).toLocaleString('en-IN')} {t('growingFees.chicks')}
                </div>
              ) : (
                <select required value={form.batch_id} onChange={set('batch_id')}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-400">
                  {activeBatches.map(b => {
                    const day = Math.floor((Date.now() - new Date(b.start_date + 'T00:00:00')) / 86400000)
                    const sd = formatDate(b.start_date + 'T12:00:00', i18n.language)
                    return <option key={b.id} value={b.id}>{t('growingFees.batchLabel')} {sd} — {t('growingFees.day')} {day} — {Number(b.chick_count).toLocaleString('en-IN')} {t('growingFees.chicks')}</option>
                  })}
                </select>
              )}
            </div>
          )}

          {/* Account */}
          {accounts.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('growingFees.payFromAccount')} *</label>
              <select required value={form.account_id} onChange={set('account_id')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-400">
                <option value="">{t('accounts.selectAccount')}</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.type === 'cash' ? '💵' : a.type === 'bank' ? '🏦' : '📱'} {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Amount */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('growingFees.amountLabel')} *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-medium">₹</span>
              <input required type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')}
                placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
            </div>
          </div>

          {/* Date + Method */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.date')} *</label>
              <input required type="date" value={form.payment_date} onChange={set('payment_date')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('suppliers.paymentMethod')}</label>
              <select value={form.payment_method} onChange={set('payment_method')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-400">
                <option>{t('suppliers.methods.cash')}</option>
                <option>{t('suppliers.methods.bankTransfer')}</option>
                <option>{t('suppliers.methods.cheque')}</option>
                <option>{t('suppliers.methods.other')}</option>
              </select>
            </div>
          </div>

          {/* Reference */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('suppliers.referenceNumber')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <input value={form.reference_number} onChange={set('reference_number')} placeholder="e.g. Cheque no. or UTR"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('common.notes')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <textarea rows={2} value={form.notes} onChange={set('notes')}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-green-400" />
          </div>

          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition">
              {t('common.cancel')}
            </button>
            <button type="submit" disabled={saving || (form.farm_id && activeBatches.length === 0)}
              className="flex-1 rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white transition">
              {saving ? t('common.loading') : t('growingFees.giveAdvance')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ─── Record Payment Modal ─────────────────────────────────────────────────────

function RecordPaymentModal({ initialFarmId, farmGroups, onClose, onSaved }) {
  const { organization } = useAuth()
  const { t, i18n } = useTranslation()
  const today = new Date().toISOString().slice(0, 10)

  const [form, setForm] = useState({
    farm_id:          initialFarmId ?? '',
    account_id:       '',
    amount:           '',
    payment_date:     today,
    payment_method:   'Cash',
    reference_number: '',
    notes:            '',
  })
  const [accounts, setAccounts] = useState([])
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState('')

  useEffect(() => {
    supabase.from('accounts').select('id, name, type').eq('organization_id', organization.id).eq('is_active', true).order('created_at')
      .then(({ data }) => {
        const accs = data || []
        setAccounts(accs)
        // Default to first cash account
        const cashAcc = accs.find(a => a.type === 'cash') ?? accs[0]
        if (cashAcc) setForm(f => ({ ...f, account_id: cashAcc.id }))
      })
  }, [])

  function set(field) {
    return e => setForm(f => ({ ...f, [field]: e.target.value }))
  }

  // Selected farm's pending/partial ledger entries
  const selectedGroup = farmGroups.find(g => g.farm_id === form.farm_id) ?? null

  const pendingEntries = selectedGroup
    ? selectedGroup.entries.filter(e => e.status !== 'paid').sort((a, b) => new Date(a.calculated_at) - new Date(b.calculated_at))
    : []

  const totalOutstanding = pendingEntries.reduce((s, e) => s + Number(e.balance_due), 0)

  async function handleSubmit(ev) {
    ev.preventDefault()
    setError('')

    if (!form.farm_id) { setError('Please select a farm'); return }
    const amt = parseFloat(form.amount)
    if (!amt || amt <= 0) { setError('Enter a valid amount'); return }

    setSaving(true)

    // 1. Insert payment record (general payment against farm)
    const { data: inserted, error: insertErr } = await supabase.from('growing_fee_payments').insert({
      organization_id:       organization.id,
      farm_id:               form.farm_id,
      growing_fee_ledger_id: null,
      amount:                amt,
      payment_date:          form.payment_date,
      payment_method:        form.payment_method || null,
      reference_number:      form.reference_number.trim() || null,
      notes:                 form.notes.trim() || null,
    }).select('id').single()

    if (insertErr) { setError(insertErr.message); setSaving(false); return }

    // 2. Record transaction to deduct from Cash & Bank
    if (form.account_id && inserted?.id) {
      await supabase.from('transactions').insert({
        organization_id:  organization.id,
        account_id:       form.account_id,
        transaction_type: 'out',
        category:         'growing_fee_payment',
        description:      `Growing fee payment — ${selectedGroup?.owner_name || selectedGroup?.farm_name || 'Farm owner'}`,
        amount:           amt,
        transaction_date: form.payment_date,
        reference_type:   'growing_fee_payment',
        reference_id:     inserted.id,
      })
    }

    // 3. Distribute payment FIFO across pending/partial entries (oldest first).
    //    On the last entry, allow overpayment — excess becomes overpaid_amount.
    let remaining = amt
    for (let i = 0; i < pendingEntries.length; i++) {
      const entry   = pendingEntries[i]
      if (remaining <= 0) break

      const isLast       = i === pendingEntries.length - 1
      const entryBalance = Number(entry.balance_due)

      // For the last entry absorb all remaining (may exceed balance); for others cap at balance
      const applied      = isLast ? remaining : roundCurrency(Math.min(remaining, entryBalance))
      remaining          = roundCurrency(remaining - applied)

      const newAmountPaid  = roundCurrency(Number(entry.amount_paid) + applied)
      const newBalanceDue  = roundCurrency(Math.max(0, entryBalance - applied))
      const overpaidAmt    = roundCurrency(Math.max(0, applied - entryBalance))
      const newStatus      = newBalanceDue <= 0 ? (overpaidAmt > 0 ? 'overpaid' : 'paid') : 'partial'

      const { error: updateErr } = await supabase
        .from('growing_fee_ledger')
        .update({
          amount_paid:     newAmountPaid,
          balance_due:     newBalanceDue,
          overpaid_amount: overpaidAmt,
          status:          newStatus,
        })
        .eq('organization_id', organization.id)
        .eq('id', entry.id)

      if (updateErr) {
        setError(`Failed to update ledger entry: ${updateErr.message}`)
        setSaving(false)
        return
      }
    }

    onSaved()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">{t('growingFees.recordPayment')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Farm selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('reports.farm')} *</label>
            <select
              required value={form.farm_id} onChange={set('farm_id')}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
            >
              <option value="">{t('growingFees.selectFarm')}</option>
              {farmGroups.map(g => {
                const outstanding = g.entries.filter(e => e.status !== 'paid').reduce((s, e) => s + Number(e.balance_due), 0)
                return (
                  <option key={g.farm_id} value={g.farm_id}>
                    {g.farm_name} — {t('growingFees.outstanding')}: {formatCurrency(outstanding)}
                  </option>
                )
              })}
            </select>
          </div>

          {/* Account selector */}
          {accounts.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('growingFees.payFromAccount')} *</label>
              <select
                required value={form.account_id} onChange={set('account_id')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
              >
                <option value="">{t('accounts.selectAccount')}</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.type === 'cash' ? '💵' : a.type === 'bank' ? '🏦' : '📱'} {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Pending ledger entries for selected farm */}
          {selectedGroup && pendingEntries.length > 0 && (
            <div className="rounded-xl border border-gray-100 bg-gray-50 p-4">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">{t('growingFees.pendingFeeRecords')}</p>
              <div className="space-y-2">
                {pendingEntries.map(e => (
                  <div key={e.id} className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 truncate">
                        {e.fcr_tier_description || `FCR ${Number(e.fcr).toFixed(2)}`}
                        {e.batch_start_date ? ` — Batch ${formatDate(e.batch_start_date, i18n.language)}` : ''}
                      </p>
                      <p className="text-xs text-gray-400">
                        {t('growingFees.ratePerKg')} {formatCurrency(e.rate_per_kg)}/kg · {Number(e.total_sale_kg).toLocaleString('en-IN')} kg
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusBadge status={e.status} />
                      <span className="text-sm font-semibold text-red-600">{formatCurrency(e.balance_due)}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="border-t border-gray-200 mt-3 pt-3 flex items-center justify-between">
                <span className="text-sm font-semibold text-gray-600">{t('growingFees.outstanding')}</span>
                <span className="text-base font-bold text-red-600">{formatCurrency(totalOutstanding)}</span>
              </div>
            </div>
          )}

          {selectedGroup && pendingEntries.length === 0 && (
            <div className="rounded-xl bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700 font-medium">
              {t('growingFees.allFeesPaid')}
            </div>
          )}

          {/* Amount */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('growingFees.amountLabel')} *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-medium">₹</span>
              <input
                required type="number" min="0.01" step="0.01"
                value={form.amount} onChange={set('amount')}
                placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
            {form.amount && totalOutstanding > 0 && parseFloat(form.amount) > totalOutstanding + 0.01 && (
              <p className="text-xs text-orange-600 mt-1">{t('growingFees.exceedsOutstanding')}</p>
            )}
          </div>

          {/* Payment Date + Method */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.date')} *</label>
              <input
                required type="date"
                value={form.payment_date} onChange={set('payment_date')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('suppliers.paymentMethod')}</label>
              <select
                value={form.payment_method} onChange={set('payment_method')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
              >
                <option>{t('suppliers.methods.cash')}</option>
                <option>{t('suppliers.methods.bankTransfer')}</option>
                <option>{t('suppliers.methods.cheque')}</option>
                <option>{t('suppliers.methods.other')}</option>
              </select>
            </div>
          </div>

          {/* Reference Number */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('suppliers.referenceNumber')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <input
              value={form.reference_number} onChange={set('reference_number')}
              placeholder="e.g. Cheque no. or UTR"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t('common.notes')} <span className="text-gray-400 font-normal">({t('common.optional')})</span>
            </label>
            <textarea
              rows={2} value={form.notes} onChange={set('notes')}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button
              type="button" onClick={onClose}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit" disabled={saving}
              className="flex-1 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white transition"
            >
              {saving ? t('common.loading') : t('growingFees.recordPayment')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ─── Payment History Modal ────────────────────────────────────────────────────

function PaymentRow({ payment, onSave, onDelete, canEdit, canDelete }) {
  const { i18n } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({
    amount:           String(payment.amount),
    payment_date:     payment.payment_date,
    payment_method:   payment.payment_method || 'Cash',
    reference_number: payment.reference_number || '',
    notes:            payment.notes || '',
  })
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState('')

  function set(field) {
    return e => setForm(f => ({ ...f, [field]: e.target.value }))
  }

  async function handleSave() {
    const amt = parseFloat(form.amount)
    if (!amt || amt <= 0) { setError('Enter a valid amount'); return }
    setError('')
    setSaving(true)
    const ok = await onSave(payment.id, {
      amount:           roundCurrency(amt),
      payment_date:     form.payment_date,
      payment_method:   form.payment_method || null,
      reference_number: form.reference_number.trim() || null,
      notes:            form.notes.trim() || null,
    })
    setSaving(false)
    if (ok) setEditing(false); else setError('Failed to save')
  }

  if (editing) {
    return (
      <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-3 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Amount (₹)</label>
            <input type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')}
              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Date</label>
            <input type="date" value={form.payment_date} onChange={set('payment_date')}
              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Method</label>
            <select value={form.payment_method} onChange={set('payment_method')}
              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-blue-400">
              <option>Cash</option>
              <option>Bank Transfer</option>
              <option>Cheque</option>
              <option>Other</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Reference</label>
            <input value={form.reference_number} onChange={set('reference_number')} placeholder="Cheque no. / UTR"
              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Notes</label>
          <input value={form.notes} onChange={set('notes')}
            className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={() => setEditing(false)} disabled={saving}
            className="flex-1 rounded border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 transition">
            Cancel
          </button>
          <button type="button" onClick={handleSave} disabled={saving}
            className="flex-1 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-white transition">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-gray-100 px-3 py-2.5 hover:bg-gray-50/60 transition">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gray-800">{formatCurrency(payment.amount)}</p>
        <p className="text-xs text-gray-400 mt-0.5 truncate">
          {formatDate(payment.payment_date, i18n.language)}
          {payment.payment_method ? ` · ${payment.payment_method}` : ''}
          {payment.reference_number ? ` · ${payment.reference_number}` : ''}
          {payment.notes ? ` · ${payment.notes}` : ''}
        </p>
      </div>
      {(canEdit || canDelete) && (
        <div className="flex items-center gap-1.5 shrink-0">
          {canEdit && (
            <button onClick={() => setEditing(true)}
              className="text-xs text-gray-500 hover:text-blue-600 border border-gray-200 hover:border-blue-300 rounded px-2 py-1 transition">
              Edit
            </button>
          )}
          {canDelete && (
            <button onClick={() => onDelete(payment.id)}
              className="text-xs text-gray-400 hover:text-red-600 border border-gray-200 hover:border-red-300 rounded px-2 py-1 transition">
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function PaymentHistoryModal({ farmId, farmName, onClose, onChanged }) {
  const { organization, can } = useAuth()
  const canEdit   = can('growing_fees.edit')
  const canDelete = can('growing_fees.delete')
  const [payments, setPayments] = useState([])
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState('')

  async function load() {
    setLoading(true)
    const { data, error: err } = await supabase
      .from('growing_fee_payments')
      .select('id, amount, payment_date, payment_method, reference_number, notes, created_at')
      .eq('organization_id', organization.id)
      .eq('farm_id', farmId)
      .order('payment_date', { ascending: false })
      .order('created_at', { ascending: false })
    if (err) setError(err.message)
    setPayments(data || [])
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function handleSave(paymentId, updates) {
    const { error: pErr } = await supabase.from('growing_fee_payments')
      .update(updates).eq('id', paymentId).eq('organization_id', organization.id)
    if (pErr) { setError(pErr.message); return false }

    // Keep the linked Cash & Bank transaction (if any) in sync
    await supabase.from('transactions')
      .update({ amount: updates.amount, transaction_date: updates.payment_date })
      .eq('organization_id', organization.id)
      .eq('reference_type', 'growing_fee_payment')
      .eq('reference_id', paymentId)

    await recomputeFarmLedger(organization, farmId)
    await load()
    onChanged()
    return true
  }

  async function handleDelete(paymentId) {
    if (!window.confirm('Delete this payment? This cannot be undone.')) return
    await supabase.from('transactions')
      .delete()
      .eq('organization_id', organization.id)
      .eq('reference_type', 'growing_fee_payment')
      .eq('reference_id', paymentId)
    const { error: err } = await supabase.from('growing_fee_payments')
      .delete().eq('id', paymentId).eq('organization_id', organization.id)
    if (err) { setError(err.message); return }
    await recomputeFarmLedger(organization, farmId)
    await load()
    onChanged()
  }

  const total = payments.reduce((s, p) => s + Number(p.amount), 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-xl flex flex-col max-h-[85vh]">
        <div className="px-6 pt-6 pb-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-gray-800">Payment History</h2>
            <p className="text-xs text-gray-500 mt-0.5">{farmName}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <div className="px-6 py-4 overflow-y-auto flex-1 space-y-2">
          {error && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
          {loading ? (
            <div className="flex items-center justify-center py-10">
              <div className="h-6 w-6 rounded-full border-4 border-blue-400 border-t-transparent animate-spin" />
            </div>
          ) : payments.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-200 py-8 text-center text-sm text-gray-400">
              No payments recorded yet
            </div>
          ) : (
            payments.map(p => (
              <PaymentRow key={p.id} payment={p} onSave={handleSave} onDelete={handleDelete} canEdit={canEdit} canDelete={canDelete} />
            ))
          )}
        </div>

        <div className="px-6 py-3 border-t border-gray-100 flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-600">Total Paid</span>
          <span className="text-base font-bold text-green-600">{formatCurrency(total)}</span>
        </div>
      </div>
    </div>
  )
}

// ─── Farm Group Card ──────────────────────────────────────────────────────────

function FarmGroup({ group, onPayment, onEdit, onShowHistory, canEdit, canCreatePayment }) {
  const { t, i18n } = useTranslation()
  const { farm_name, owner_name, owner_phone, entries } = group

  const outstanding = entries
    .filter(e => e.status !== 'paid')
    .reduce((s, e) => s + Number(e.balance_due), 0)

  return (
    <div className="bg-white border border-gray-100 rounded-2xl shadow-sm overflow-hidden">

      {/* Farm header */}
      <div className="flex items-center justify-between gap-4 px-5 py-4 bg-gray-50 border-b border-gray-100">
        <div className="min-w-0">
          <p className="text-base font-bold text-gray-800 truncate">{farm_name}</p>
          <p className="text-sm text-gray-500 mt-0.5">
            {owner_name}
            {owner_phone && (
              <span>
                {' · '}
                <a
                  href={`tel:${owner_phone}`}
                  className="text-blue-600 hover:underline"
                  onClick={e => e.stopPropagation()}
                >
                  {owner_phone}
                </a>
              </span>
            )}
          </p>
        </div>
        <div className="shrink-0 text-sm text-gray-500">
          {entries.length} {t('growingFees.batches', { count: entries.length })}
        </div>
      </div>

      {/* Batch rows table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[780px]">
          <thead>
            <tr className="text-left text-xs font-semibold text-gray-400 uppercase tracking-wider border-b border-gray-100">
              <th className="px-5 py-2.5">{t('growingFees.batchLabel')}</th>
              <th className="px-5 py-2.5 text-right">{t('batches.fcr')}</th>
              <th className="px-5 py-2.5">{t('growingFees.fcrTier')}</th>
              <th className="px-5 py-2.5 text-right">{t('growingFees.ratePerKg')}</th>
              <th className="px-5 py-2.5 text-right">{t('growingFees.grossFee')}</th>
              <th className="px-5 py-2.5 text-right">{t('growingFees.advances')}</th>
              <th className="px-5 py-2.5 text-right">{t('growingFees.postClosePaid')}</th>
              <th className="px-5 py-2.5 text-right">{t('growingFees.balanceDue')}</th>
              <th className="px-5 py-2.5 text-center">{t('common.status')}</th>
              {canEdit && <th className="px-5 py-2.5" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {entries.map(entry => (
              <tr key={entry.id} className="hover:bg-gray-50/60 transition">
                <td className="px-5 py-3 text-gray-500 whitespace-nowrap">
                  {entry.batch_start_date ? formatDate(entry.batch_start_date, i18n.language) : '—'}
                </td>
                <td className="px-5 py-3 text-right font-medium text-gray-700">
                  {Number(entry.fcr).toFixed(2)}
                </td>
                <td className="px-5 py-3 text-gray-600 max-w-[160px] truncate" title={entry.fcr_tier_description || ''}>
                  {entry.fcr_tier_description || '—'}
                </td>
                <td className="px-5 py-3 text-right text-gray-700">
                  {formatCurrency(entry.rate_per_kg)}
                </td>
                <td className="px-5 py-3 text-right font-semibold text-gray-800">
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{formatCurrency(entry.total_fee)}</span>
                    {(entry.other_expenses || []).length > 0 && (
                      <span className="text-xs text-orange-600 font-normal">
                        incl. {(entry.other_expenses).length} extra{(entry.other_expenses).length > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-5 py-3 text-right text-amber-600 font-medium">
                  {Number(entry.total_advances) > 0 ? formatCurrency(entry.total_advances) : <span className="text-gray-300">—</span>}
                </td>
                <td className="px-5 py-3 text-right text-green-600 font-medium">
                  <button
                    type="button"
                    onClick={() => onShowHistory(group.farm_id, group.farm_name)}
                    className="hover:underline underline-offset-2 decoration-dashed"
                    title="View payment history"
                  >
                    {Number(entry.amount_paid) > 0 ? formatCurrency(entry.amount_paid) : <span className="text-gray-300">—</span>}
                  </button>
                </td>
                <td className={`px-5 py-3 text-right font-semibold ${Number(entry.balance_due) > 0 ? 'text-red-600' : 'text-gray-400'}`}>
                  {Number(entry.balance_due) > 0 ? formatCurrency(entry.balance_due) : '—'}
                </td>
                <td className="px-5 py-3 text-center">
                  <StatusBadge status={entry.status} />
                </td>
                {canEdit && (
                  <td className="px-3 py-3 text-center">
                    <button
                      onClick={() => onEdit(entry)}
                      className="text-xs text-gray-400 hover:text-orange-600 border border-gray-200 hover:border-orange-300 rounded px-2 py-1 transition"
                      title="Edit growing fee"
                    >
                      Edit
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Farm footer */}
      <div className="flex items-center justify-between gap-4 px-5 py-3 border-t border-gray-100 bg-gray-50/50">
        <div className="text-sm">
          <span className="text-gray-500">{t('growingFees.outstanding')}: </span>
          <span className={`font-bold ${outstanding > 0 ? 'text-red-600' : 'text-green-600'}`}>
            {outstanding > 0 ? formatCurrency(outstanding) : t('growingFees.fullyPaid')}
          </span>
        </div>
        {outstanding > 0 && canCreatePayment && (
          <button
            onClick={() => onPayment(group.farm_id)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white transition"
          >
            {t('growingFees.recordPayment')}
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function GrowingFees() {
  const { organization, can } = useAuth()
  const canViewGrowingFees  = can('menu.growing_fees')
  const canCreateGrowingFee = can('growing_fees.create')
  const canEdit             = can('growing_fees.edit')
  const { t, i18n } = useTranslation()
  const [ledger, setLedger]               = useState([])
  const [farms, setFarms]                 = useState([])
  const [activeBatchFarms, setActiveBatchFarms] = useState([]) // farms with active batches + advance totals
  const [loading, setLoading]             = useState(true)
  const [error, setError]                 = useState('')
  const [statusFilter, setStatusFilter]   = useState('All')
  const [farmFilter, setFarmFilter]       = useState('')
  const [payModal, setPayModal]           = useState(false)
  const [payFarmId, setPayFarmId]         = useState(null)
  const [advModal, setAdvModal]           = useState(false)
  const [editFeeEntry, setEditFeeEntry]   = useState(null)
  const [historyFarm, setHistoryFarm]     = useState(null) // { farm_id, farm_name } or null
  const [paidThisMonth, setPaidThisMonth] = useState(0)
  const [totalAllAdvances,    setTotalAllAdvances]    = useState(0)
  const [activeAdvancesTotal, setActiveAdvancesTotal] = useState(0)
  const [advByFarm,           setAdvByFarm]           = useState({})

  async function fetchData() {
    setLoading(true)
    setError('')
    const { start, end } = currentMonthRange()

    const [
      { data: ledgerRows, error: ledgerErr },
      { data: farmRows,   error: farmErr   },
      { data: batchRows,  error: batchErr  },
      { data: monthPays,  error: monthErr  },
      { data: activeBatches },
      { data: advRows },
    ] = await Promise.all([
      supabase
        .from('growing_fee_ledger')
        .select('id, farm_id, batch_id, owner_name, fcr, fcr_tier_description, rate_per_kg, total_sale_kg, total_fee, other_expenses, total_advances, status, amount_paid, balance_due, calculated_at, created_at')
        .eq('organization_id', organization.id)
        .order('calculated_at', { ascending: false }),
      supabase
        .from('farms')
        .select('id, name, owner_name, owner_phone')
        .eq('organization_id', organization.id),
      supabase
        .from('batches')
        .select('id, start_date')
        .eq('organization_id', organization.id),
      supabase
        .from('growing_fee_payments')
        .select('amount')
        .eq('organization_id', organization.id)
        .gte('payment_date', start)
        .lte('payment_date', end),
      supabase
        .from('batches')
        .select('id, farm_id, start_date, chick_count')
        .eq('organization_id', organization.id)
        .eq('status', 'active'),
      supabase
        .from('growing_fee_advances')
        .select('amount, batch_id, farm_id')
        .eq('organization_id', organization.id),
    ])

    if (ledgerErr || farmErr || batchErr || monthErr) {
      setError((ledgerErr || farmErr || batchErr || monthErr).message)
      setLoading(false)
      return
    }

    // Build lookup maps
    const farmMap  = Object.fromEntries((farmRows  || []).map(f => [f.id, f]))
    const batchMap = Object.fromEntries((batchRows || []).map(b => [b.id, b]))

    // Enrich ledger rows
    const enriched = (ledgerRows || []).map(row => ({
      ...row,
      farm_name:        farmMap[row.farm_id]?.name       ?? row.owner_name ?? '—',
      owner_name_disp:  farmMap[row.farm_id]?.owner_name ?? row.owner_name ?? '—',
      owner_phone:      farmMap[row.farm_id]?.owner_phone ?? null,
      batch_start_date: batchMap[row.batch_id]?.start_date ?? null,
    }))

    // Build active batch farms list (farms that have at least one active batch)
    const farmMap2 = Object.fromEntries((farmRows || []).map(f => [f.id, f]))
    const activeFarmMap = {}
    for (const b of (activeBatches || [])) {
      const f = farmMap2[b.farm_id]
      if (!f) continue
      if (!activeFarmMap[b.farm_id]) {
        activeFarmMap[b.farm_id] = {
          farm_id:    b.farm_id,
          farm_name:  f.name,
          owner_name: f.owner_name,
          batches:    [],
        }
      }
      activeFarmMap[b.farm_id].batches.push(b)
    }
    setActiveBatchFarms(Object.values(activeFarmMap))

    // Compute advance totals from growing_fee_advances (single source of truth)
    const activeBatchIds = new Set((activeBatches || []).map(b => b.id))
    const allAdvances    = advRows || []
    const allAdvTotal    = allAdvances.reduce((s, r) => s + Number(r.amount || 0), 0)
    const activeAdvTotal = allAdvances
      .filter(r => activeBatchIds.has(r.batch_id))
      .reduce((s, r) => s + Number(r.amount || 0), 0)
    const byFarm = {}
    for (const r of allAdvances) {
      if (activeBatchIds.has(r.batch_id)) {
        byFarm[r.farm_id] = (byFarm[r.farm_id] || 0) + Number(r.amount || 0)
      }
    }

    setLedger(enriched)
    setFarms(farmRows || [])
    setPaidThisMonth((monthPays || []).reduce((s, r) => s + Number(r.amount), 0))
    setTotalAllAdvances(allAdvTotal)
    setActiveAdvancesTotal(activeAdvTotal)
    setAdvByFarm(byFarm)
    setLoading(false)
  }

  useEffect(() => { fetchData() }, [])

  // Guard — after all hooks
  if (!canViewGrowingFees) return <Navigate to="/dashboard" replace />

  // ── Summary stats ──
  const pendingRows      = ledger.filter(r => r.status !== 'paid')
  const totalPending     = pendingRows.reduce((s, r) => s + Number(r.balance_due), 0)
  const totalGrossFees   = ledger.reduce((s, r) => s + Number(r.total_fee || 0), 0)
  const totalPostClosePaid = ledger.reduce((s, r) => s + Number(r.amount_paid || 0), 0)

  // ── Filter ledger ──
  const filtered = ledger.filter(row => {
    const matchStatus = statusFilter === 'All' || row.status === statusFilter.toLowerCase()
    const matchFarm   = !farmFilter || row.farm_id === farmFilter
    return matchStatus && matchFarm
  })

  // ── Group by farm ──
  const farmGroupMap = {}
  for (const row of filtered) {
    if (!farmGroupMap[row.farm_id]) {
      farmGroupMap[row.farm_id] = {
        farm_id:   row.farm_id,
        farm_name: row.farm_name,
        owner_name: row.owner_name_disp,
        owner_phone: row.owner_phone,
        entries:   [],
      }
    }
    farmGroupMap[row.farm_id].entries.push(row)
  }
  const farmGroups = Object.values(farmGroupMap)

  // For the modal, always pass all ledger-having farm groups (unfiltered by status/farm)
  const allFarmGroups = (() => {
    const map = {}
    for (const row of ledger) {
      if (!map[row.farm_id]) {
        map[row.farm_id] = {
          farm_id:    row.farm_id,
          farm_name:  row.farm_name,
          owner_name: row.owner_name_disp,
          owner_phone: row.owner_phone,
          entries:    [],
        }
      }
      map[row.farm_id].entries.push(row)
    }
    return Object.values(map)
  })()

  // Unique farms in ledger for the filter dropdown
  const ledgerFarms = (() => {
    const seen = new Set()
    const result = []
    for (const row of ledger) {
      if (!seen.has(row.farm_id)) {
        seen.add(row.farm_id)
        result.push({ id: row.farm_id, name: row.farm_name })
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
  })()

  function openHistory(farmId, farmName) {
    setHistoryFarm({ farm_id: farmId, farm_name: farmName })
  }

  function openPayment(farmId) {
    setPayFarmId(farmId)
    setPayModal(true)
  }

  return (
    <div>
      {/* ── Page header ── */}
      <div className="flex items-center justify-between mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">{t('growingFees.title')}</h1>
          <p className="text-sm text-gray-500 mt-0.5">{t('growingFees.subtitle')}</p>
        </div>
        {canCreateGrowingFee && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setAdvModal(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-green-600 text-green-700 hover:bg-green-50 px-4 py-2 text-sm font-semibold transition"
            >
              {t('growingFees.giveAdvance')}
            </button>
            <button
              onClick={() => { setPayFarmId(null); setPayModal(true) }}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-sm transition"
            >
              <span className="text-base leading-none">+</span> {t('growingFees.recordPayment')}
            </button>
          </div>
        )}
      </div>

      {/* ── Summary bar ── */}
      {!loading && (
        <div className="mb-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-3">
            {/* Card 1: Total Gross Fees */}
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('growingFees.totalGrossFees')}</p>
              <p className="text-2xl font-bold text-gray-800 mt-1">{formatCurrency(totalGrossFees)}</p>
              <p className="text-xs text-gray-400 mt-0.5">{t('growingFees.fromClosedBatches')}</p>
            </div>

            {/* Card 2: Total Advances (source of truth: growing_fee_advances table) */}
            <div className="bg-white rounded-2xl border border-amber-200 shadow-sm px-5 py-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('growingFees.totalAdvances')}</p>
              <p className="text-2xl font-bold text-amber-600 mt-1">{formatCurrency(totalAllAdvances)}</p>
              <p className="text-xs text-gray-400 mt-0.5">{t('growingFees.allTimeAdvances')}</p>
            </div>

            {/* Card 3: Post-close Paid */}
            <div className="bg-white rounded-2xl border border-green-200 shadow-sm px-5 py-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('growingFees.postClosePaid')}</p>
              <p className="text-2xl font-bold text-green-600 mt-1">{formatCurrency(totalPostClosePaid)}</p>
              <p className="text-xs text-gray-400 mt-0.5">{t('growingFees.paymentsAfterClose')}</p>
            </div>

            {/* Card 4: Outstanding */}
            <div className={`bg-white rounded-2xl border shadow-sm px-5 py-4 ${totalPending > 0 ? 'border-red-200' : 'border-gray-100'}`}>
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{t('growingFees.outstanding')}</p>
              <p className={`text-2xl font-bold mt-1 ${totalPending > 0 ? 'text-red-600' : 'text-green-600'}`}>
                {formatCurrency(totalPending)}
              </p>
              <p className="text-xs text-gray-400 mt-0.5">{t('growingFees.balanceDueOnClosed')}</p>
            </div>
          </div>

          {/* Info row: active batch advances */}
          {activeAdvancesTotal > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-sm">
              <span className="font-semibold text-amber-800">{t('growingFees.activeBatchAdvances')}: {formatCurrency(activeAdvancesTotal)}</span>
              <span className="text-amber-600">— {t('growingFees.activeBatchAdvancesNote')}</span>
            </div>
          )}
        </div>
      )}

      {/* ── Active Batch Advances ── */}
      {!loading && activeBatchFarms.length > 0 && (
        <div className="bg-white border border-green-100 rounded-2xl shadow-sm overflow-hidden mb-6">
          <div className="flex items-center justify-between px-5 py-4 bg-green-50 border-b border-green-100">
            <div>
              <p className="text-sm font-bold text-green-800">{t('growingFees.activeBatchAdvances')}</p>
              <p className="text-xs text-green-600 mt-0.5">{t('growingFees.activeBatchAdvancesDesc')}</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[560px]">
              <thead>
                <tr className="text-left text-xs font-semibold text-gray-400 uppercase tracking-wider border-b border-gray-100">
                  <th className="px-5 py-2.5">{t('reports.farm')}</th>
                  <th className="px-5 py-2.5">{t('farms.owner')}</th>
                  <th className="px-5 py-2.5">{t('growingFees.activeBatch')}</th>
                  <th className="px-5 py-2.5 text-right">{t('growingFees.advancesGiven')}</th>
                  <th className="px-5 py-2.5"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {activeBatchFarms.map(af => {
                  const totalAdv = advByFarm[af.farm_id] || 0
                  const newestBatch = af.batches.sort((a, b) => new Date(b.start_date) - new Date(a.start_date))[0]
                  const day = newestBatch ? Math.floor((Date.now() - new Date(newestBatch.start_date + 'T00:00:00')) / 86400000) : 0
                  return (
                    <tr key={af.farm_id} className="hover:bg-gray-50/60 transition">
                      <td className="px-5 py-3 font-medium text-gray-800">{af.farm_name}</td>
                      <td className="px-5 py-3 text-gray-500">{af.owner_name || '—'}</td>
                      <td className="px-5 py-3 text-gray-500">
                        {newestBatch ? `${t('growingFees.batchLabel')} ${formatDate(newestBatch.start_date, i18n.language)} — ${t('growingFees.day')} ${day}` : '—'}
                      </td>
                      <td className="px-5 py-3 text-right font-semibold text-amber-700">
                        {totalAdv > 0 ? formatCurrency(totalAdv) : <span className="text-gray-300 font-normal">{t('growingFees.noneYet')}</span>}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {canCreateGrowingFee && (
                          <button
                            onClick={() => setAdvModal(true)}
                            className="rounded-lg border border-green-500 text-green-700 hover:bg-green-50 px-3 py-1.5 text-xs font-medium transition"
                          >
                            {t('growingFees.giveAdvance')}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Filter bar ── */}
      {!loading && ledger.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-6">
          {/* Status segmented buttons */}
          <div className="flex items-center gap-1 bg-gray-100 rounded-xl p-1">
            {[
              { key: 'All',     label: t('common.all') },
              { key: 'Pending', label: t('growingFees.status.pending') },
              { key: 'Partial', label: t('growingFees.status.partial') },
              { key: 'Paid',    label: t('growingFees.status.paid') },
            ].map(s => (
              <button
                key={s.key}
                onClick={() => setStatusFilter(s.key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  statusFilter === s.key
                    ? 'bg-white text-gray-800 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* Farm dropdown */}
          {ledgerFarms.length > 1 && (
            <select
              value={farmFilter} onChange={e => setFarmFilter(e.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-700"
            >
              <option value="">{t('reports.allFarms')}</option>
              {ledgerFarms.map(f => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* ── Content ── */}
      {loading ? (
        <div className="flex items-center justify-center py-24">
          <div className="h-8 w-8 rounded-full border-4 border-blue-500 border-t-transparent animate-spin" />
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-5 py-4 max-w-md">{error}</p>
          <button
            onClick={fetchData}
            className="mt-4 text-sm text-blue-600 hover:underline"
          >
            {t('growingFees.tryAgain')}
          </button>
        </div>
      ) : ledger.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-gray-400">
          <span className="text-5xl mb-3">🐔</span>
          <p className="text-sm font-medium text-gray-500">{t('growingFees.noGrowingFees')}</p>
          <p className="text-xs mt-1 text-gray-400">{t('growingFees.noFeesHint')}</p>
        </div>
      ) : farmGroups.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-gray-400">
          <span className="text-4xl mb-2">🔍</span>
          <p className="text-sm">{t('growingFees.noMatchFilters')}</p>
          <button
            onClick={() => { setStatusFilter('All'); setFarmFilter('') }}
            className="text-xs text-blue-600 hover:underline mt-2"
          >
            {t('common.clear')} {t('common.filter')}
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {farmGroups.map(group => (
            <FarmGroup key={group.farm_id} group={group} onPayment={openPayment} onEdit={setEditFeeEntry} onShowHistory={openHistory} canEdit={canEdit} canCreatePayment={canCreateGrowingFee} />
          ))}
        </div>
      )}

      {/* ── Advance modal ── */}
      {advModal && (
        <GiveAdvanceModal
          farms={farms}
          onClose={() => setAdvModal(false)}
          onSaved={() => { setAdvModal(false); fetchData() }}
        />
      )}

      {/* ── Payment modal ── */}
      {payModal && (
        <RecordPaymentModal
          initialFarmId={payFarmId}
          farmGroups={allFarmGroups}
          onClose={() => { setPayModal(false); setPayFarmId(null) }}
          onSaved={() => { setPayModal(false); setPayFarmId(null); fetchData() }}
        />
      )}

      {/* ── Edit Growing Fee modal ── */}
      {editFeeEntry && (
        <EditGrowingFeeModal
          entry={{
            id:             editFeeEntry.id,
            batch_id:       editFeeEntry.batch_id,
            total_fee:      Number(editFeeEntry.total_fee || 0),
            other_expenses: editFeeEntry.other_expenses || [],
            total_advances: Number(editFeeEntry.total_advances || 0),
            amount_paid:    Number(editFeeEntry.amount_paid || 0),
          }}
          onClose={() => setEditFeeEntry(null)}
          onSaved={() => { setEditFeeEntry(null); fetchData() }}
        />
      )}

      {/* ── Payment History modal ── */}
      {historyFarm && (
        <PaymentHistoryModal
          farmId={historyFarm.farm_id}
          farmName={historyFarm.farm_name}
          onClose={() => setHistoryFarm(null)}
          onChanged={fetchData}
        />
      )}
    </div>
  )
}
