import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../lib/supabaseClient'
import { ledgerIn, ledgerOut, getChickBalance, getProcurementLots } from '../lib/stockLedger'
import { formatCurrency, roundCurrency } from '../utils/format'
import { formatDate } from '../utils/dateFormat'
import { useAuth } from '../contexts/AuthContext'

function fmtQty(n) { return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }) }

/**
 * Shared "Start New Batch" modal used by Farms page.
 *
 * Props:
 *   farmId        — when set, hides the farm dropdown and checks farm capacity
 *   farms         — array of farm objects for the dropdown (Batches page)
 *   initialFarmId — pre-select a farm in the dropdown
 *   onClose / onSaved
 */
export default function NewBatchModal({ farmId, farms = [], initialFarmId, onClose, onSaved }) {
  const { organization, user } = useAuth()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()

  const fixedFarm = !!farmId

  const [form, setForm] = useState({
    farm_id:    farmId ?? initialFarmId ?? farms[0]?.id ?? '',
    chick_count: '',
    start_date:  new Date().toISOString().slice(0, 10),
  })

  const [chickBalance,  setChickBalance]  = useState(null)
  const [capacity,      setCapacity]      = useState(null)
  const [liveChicks,    setLiveChicks]    = useState(0)
  const [chickLots,     setChickLots]     = useState([])  // procurement lots with remaining > 0
  const [lotAllocs,     setLotAllocs]     = useState({})  // { [procId]: number }
  const [lotAncillary,  setLotAncillary]  = useState({})  // { [procId]: string } editable ancillary ₹/bird
  const [saving,        setSaving]        = useState(false)
  const [error,         setError]         = useState('')

  // Stock already distributed to this farm before any batch existed (batch_id IS NULL) —
  // offered here so it can be folded into the batch about to be created.
  const [unassignedDist,   setUnassignedDist]   = useState([])
  const [selectedDistIds,  setSelectedDistIds]  = useState(new Set())

  useEffect(() => {
    async function loadUnassigned() {
      if (!form.farm_id || !organization?.id) { setUnassignedDist([]); setSelectedDistIds(new Set()); return }
      const { data } = await supabase
        .from('distributions')
        .select('id, item_name, quantity, unit, date')
        .eq('organization_id', organization.id)
        .eq('farm_id', form.farm_id)
        .is('batch_id', null)
        .order('date')
      const list = data || []
      setUnassignedDist(list)
      setSelectedDistIds(new Set(list.map(d => d.id)))
    }
    loadUnassigned()
  }, [form.farm_id, organization?.id])

  useEffect(() => {
    async function load() {
      const queries = [getChickBalance(organization?.id)]
      if (fixedFarm) {
        queries.push(
          supabase.from('farms').select('capacity').eq('id', farmId).eq('organization_id', organization?.id).single(),
          supabase.from('batches').select('chick_count, mortality_count').eq('farm_id', farmId).eq('organization_id', organization?.id).eq('status', 'active'),
        )
      }
      const [balance, farmRes, batchRes] = await Promise.all(queries)
      setChickBalance(balance)
      if (fixedFarm) {
        setCapacity(farmRes?.data?.capacity ?? null)
        setLiveChicks((batchRes?.data || []).reduce(
          (s, b) => s + Math.max(0, Number(b.chick_count || 0) - Number(b.mortality_count || 0)), 0
        ))
      }

      // Fetch chick procurement lots across all chick item brands
      const lots = await getProcurementLots({ itemTypeName: 'Chick', organizationId: organization?.id })
      const available = lots.filter(l => l.remaining > 0)
      setChickLots(available)
      // Pre-fill ancillary from procurement's extra_expense_per_unit
      const ancillary = {}
      for (const l of available) ancillary[l.id] = l.extraExpensePerUnit > 0 ? String(l.extraExpensePerUnit) : ''
      setLotAncillary(ancillary)
    }
    load()
  }, [farmId])

  function set(field) { return e => setForm(prev => ({ ...prev, [field]: e.target.value })) }

  function goToProcurement() {
    onClose()
    navigate('/procurement', { state: { openModal: true } })
  }

  const chickCount    = Number(form.chick_count) || 0
  const shortfall     = chickBalance !== null ? Math.max(0, chickCount - chickBalance) : 0
  const needsPurchase = chickBalance !== null && chickCount > 0 && chickBalance < chickCount
  const remaining     = fixedFarm && capacity != null ? Math.max(0, capacity - liveChicks) : null
  const multiLot      = chickLots.length > 1
  const allocTotal    = Object.values(lotAllocs).reduce((s, v) => s + Number(v || 0), 0)
  const allocMatches  = chickCount > 0 && Math.abs(allocTotal - chickCount) < 0.5

  // Recompute FIFO when chick_count or lots change
  useEffect(() => {
    if (!chickLots.length || chickCount <= 0) { setLotAllocs({}); return }
    const allocs = {}
    let rem = chickCount
    for (const lot of chickLots) {
      const take = Math.min(lot.remaining, rem)
      if (take > 0) { allocs[lot.id] = Math.round(take); rem -= take }
      if (rem <= 0) break
    }
    setLotAllocs(allocs)
  }, [chickCount, chickLots])

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')

    if (remaining !== null && chickCount > remaining) {
      setError(`Exceeds farm capacity. Only ${remaining.toLocaleString('en-IN')} spots available.`)
      return
    }
    if (needsPurchase) {
      setError(`Not enough chicks in stock. Add ${shortfall.toLocaleString('en-IN')} more via Procurement first.`)
      return
    }
    if (multiLot && !allocMatches) {
      setError(`Lot allocation must total ${chickCount.toLocaleString('en-IN')} chicks. Currently: ${allocTotal.toLocaleString('en-IN')}`)
      return
    }

    // Guard: if balance shows chicks available but no procurement lots exist,
    // we'd create a zero-cost batch with no lot link — block this instead.
    if (chickBalance !== null && chickBalance >= chickCount && chickCount > 0 && chickLots.length === 0) {
      setError('Chick stock is recorded but no open procurement lot was found. Please add procurement first or check existing lots.')
      return
    }

    setSaving(true)
    const userName = user?.user_metadata?.full_name || user?.email || 'Unknown'

    // Create batch
    const { data: inserted, error: batchErr } = await supabase.from('batches').insert({
      organization_id: organization?.id,
      farm_id:         form.farm_id,
      chick_count:     chickCount,
      start_date:      form.start_date,
      status:          'active',
      created_by_id:   user?.id,
      created_by_name: userName,
    }).select('id').single()

    if (batchErr) { setError(batchErr.message); setSaving(false); return }

    // Fold any selected pre-existing farm stock (distributed before this batch existed) into it
    const idsToAssign = [...selectedDistIds]
    if (idsToAssign.length > 0) {
      await supabase.from('distributions').update({ batch_id: inserted.id })
        .in('id', idsToAssign).eq('organization_id', organization?.id)
      await supabase.from('farm_expenses').update({ batch_id: inserted.id })
        .in('distribution_id', idsToAssign).eq('organization_id', organization?.id)
    }

    // Build per-lot allocation rows (base cost + ancillary per bird)
    const lotCostMap      = Object.fromEntries(chickLots.map(l => [l.id, l.costPerUnit]))
    const lotAncillaryMap = Object.fromEntries(Object.entries(lotAncillary).map(([id, v]) => [id, parseFloat(v) || 0]))
    const allocRows = multiLot
      ? Object.entries(lotAllocs).filter(([, qty]) => Number(qty) > 0).map(([id, qty]) => ({
          procId: id, qty: Number(qty),
          base:      lotCostMap[id] ?? 0,
          ancillary: lotAncillaryMap[id] ?? 0,
        }))
      : [{
          procId:    chickLots[0]?.id || null, qty: chickCount,
          base:      chickLots[0]?.costPerUnit ?? 0,
          ancillary: lotAncillaryMap[chickLots[0]?.id] ?? 0,
        }]

    // Insert one batch_chick_purchases row per lot (price_per_chick = base cost, ancillary_per_chick = markup)
    for (const { procId, qty, base, ancillary } of allocRows) {
      const { error: cpErr } = await supabase.from('batch_chick_purchases').insert({
        organization_id:     organization?.id,
        batch_id:            inserted.id,
        quantity:            qty,
        price_per_chick:     roundCurrency(base),
        ancillary_per_chick: roundCurrency(ancillary),
        total_cost:          roundCurrency(qty * base),
        source:              'stock',
        procurement_id:      procId,
        notes:               procId ? null : 'Drawn from existing stock',
      })
      if (cpErr) console.error('batch_chick_purchases insert failed:', cpErr.message)
    }

    // Deduct from stock ledger — one entry per chick item brand from the allocated lots
    const lotMap = Object.fromEntries(chickLots.map(l => [l.id, l]))
    const brandQty = {}
    for (const { procId, qty } of allocRows) {
      const lotItemName = lotMap[procId]?.itemName
      if (!lotItemName) continue // skip if no valid lot — prevents generic 'Chicks' fallback corrupting stock
      brandQty[lotItemName] = (brandQty[lotItemName] || 0) + qty
    }
    for (const [name, qty] of Object.entries(brandQty)) {
      const { error: ledgerErr } = await ledgerOut({
        itemName: name, itemType: 'chick',
        quantity: qty, unit: 'birds',
        referenceType: 'batch', referenceId: inserted.id,
        date: form.start_date, organizationId: organization?.id,
      })
      if (ledgerErr) {
        setError(`${name}: ${ledgerErr.message}`)
        setSaving(false)
        return
      }
      // Keep stock cache in sync — procurement adds to it, batch placement must subtract
      const { data: stockRow } = await supabase
        .from('stock')
        .select('id, quantity')
        .ilike('item_name', name)
        .eq('organization_id', organization?.id)
        .maybeSingle()
      if (stockRow) {
        await supabase.from('stock')
          .update({ quantity: Math.max(0, Number(stockRow.quantity) - qty) })
          .eq('id', stockRow.id)
      }
    }

    onSaved()
  }

  const inputCls = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">

        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">{t('batches.startBatch')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">

          {/* Farm dropdown */}
          {!fixedFarm && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Farm *</label>
              <select required value={form.farm_id} onChange={set('farm_id')} className={inputCls + ' bg-white'}>
                {farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </div>
          )}

          {/* Unassigned farm stock — distributed before any batch existed */}
          {unassignedDist.length > 0 && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 space-y-2">
              <p className="text-xs font-semibold text-blue-700">
                This farm has stock already recorded that isn't tied to a batch — include it in this batch?
              </p>
              <div className="space-y-1.5">
                {unassignedDist.map(d => (
                  <label key={d.id} className="flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      checked={selectedDistIds.has(d.id)}
                      onChange={e => setSelectedDistIds(prev => {
                        const next = new Set(prev)
                        if (e.target.checked) next.add(d.id); else next.delete(d.id)
                        return next
                      })}
                    />
                    {fmtQty(d.quantity)} {d.unit} {d.item_name} — {formatDate(d.date, i18n.language)}
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Chick count */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('batches.chickCount')} *</label>
            <input required type="number" min="1"
              value={form.chick_count} onChange={set('chick_count')}
              placeholder="e.g. 3000" className={inputCls}
            />

            {chickBalance !== null && (
              chickBalance === 0 ? (
                <div className="mt-1.5 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-amber-500 text-sm">⚠</span>
                    <p className="text-xs font-medium text-amber-700">No chicks in stock</p>
                  </div>
                  <button type="button" onClick={goToProcurement}
                    className="shrink-0 rounded-lg bg-amber-500 hover:bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition">
                    Add Procurement
                  </button>
                </div>
              ) : needsPurchase ? (
                <div className="mt-1.5 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-amber-500 text-sm">⚠</span>
                    <p className="text-xs font-medium text-amber-700">
                      {chickBalance.toLocaleString('en-IN')} in stock — {shortfall.toLocaleString('en-IN')} more needed
                    </p>
                  </div>
                  <button type="button" onClick={goToProcurement}
                    className="shrink-0 rounded-lg bg-amber-500 hover:bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition">
                    Add Procurement
                  </button>
                </div>
              ) : (
                <div className="mt-1.5 flex items-center justify-between gap-3">
                  <p className="text-xs font-medium text-green-600">
                    ✓ {chickBalance.toLocaleString('en-IN')} chicks available in stock
                  </p>
                  <button type="button" onClick={goToProcurement}
                    className="shrink-0 rounded-lg border border-amber-300 hover:bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700 transition">
                    + Add More Procurement
                  </button>
                </div>
              )
            )}

            {remaining !== null && (
              <p className={`text-xs mt-1 font-medium ${remaining === 0 ? 'text-red-500' : 'text-gray-400'}`}>
                {remaining === 0
                  ? '⚠ Farm is at full capacity'
                  : `Farm capacity remaining: ${remaining.toLocaleString('en-IN')} birds`}
              </p>
            )}
          </div>

          {/* Per-lot chick allocation — only when multiple lots */}
          {multiLot && chickCount > 0 && !needsPurchase && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 space-y-2.5">
              <p className="text-xs font-semibold text-indigo-700">Allocate chicks from procurement lots (FIFO pre-filled):</p>
              {chickLots.map(lot => (
                <div key={lot.id} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-gray-700 truncate">
                        {lot.itemName && <span className="text-indigo-600">{lot.itemName} · </span>}
                        {formatDate(lot.date, i18n.language)}
                        {lot.supplier && ` — ${lot.supplier}`}
                      </p>
                      <p className="text-xs text-gray-400">
                        {lot.invoice && `${lot.invoice} · `}{fmtQty(lot.remaining)} birds · ₹{lot.costPerUnit}/bird
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number" min="0" max={lot.remaining} step="1"
                        value={lotAllocs[lot.id] ?? ''}
                        onChange={e => setLotAllocs(prev => ({ ...prev, [lot.id]: parseInt(e.target.value) || 0 }))}
                        className="w-24 rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                      <span className="text-xs text-gray-400 whitespace-nowrap">birds</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pl-1">
                    <label className="text-xs text-gray-500 flex-1">Ancillary cost / bird (₹)</label>
                    <input
                      type="number" min="0" step="0.01"
                      value={lotAncillary[lot.id] ?? ''}
                      onChange={e => setLotAncillary(prev => ({ ...prev, [lot.id]: e.target.value }))}
                      placeholder="0.00"
                      className="w-24 rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    />
                  </div>
                </div>
              ))}
              <div className={`text-xs font-semibold pt-1 border-t border-indigo-200 ${allocMatches ? 'text-green-600' : 'text-red-500'}`}>
                Total allocated: {allocTotal.toLocaleString('en-IN')} / {chickCount.toLocaleString('en-IN')} chicks
                {allocMatches ? ' ✓' : ' — must match chick count above'}
              </div>
            </div>
          )}
          {!multiLot && chickLots.length === 1 && chickCount > 0 && !needsPurchase && (
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
              <p className="text-xs text-gray-500">
                Chicks from: {chickLots[0].itemName && <span className="font-medium text-indigo-600">{chickLots[0].itemName} · </span>}
                {formatDate(chickLots[0].date, i18n.language)}
                {chickLots[0].supplier && ` (${chickLots[0].supplier})`}
                {chickLots[0].invoice && ` · ${chickLots[0].invoice}`}
                {' '}— {fmtQty(chickLots[0].remaining)} birds · ₹{chickLots[0].costPerUnit}/bird
              </p>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-500 flex-1">Ancillary cost / bird (₹)</label>
                <input
                  type="number" min="0" step="0.01"
                  value={lotAncillary[chickLots[0].id] ?? ''}
                  onChange={e => setLotAncillary(prev => ({ ...prev, [chickLots[0].id]: e.target.value }))}
                  placeholder="0.00"
                  className="w-28 rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>
              {(parseFloat(lotAncillary[chickLots[0].id]) > 0) && (
                <p className="text-xs text-amber-600 font-medium">
                  Effective cost: ₹{(chickLots[0].costPerUnit + (parseFloat(lotAncillary[chickLots[0].id]) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2 })} / bird
                  {chickCount > 0 && ` · Total: ₹${((chickLots[0].costPerUnit + (parseFloat(lotAncillary[chickLots[0].id]) || 0)) * chickCount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`}
                </p>
              )}
            </div>
          )}

          {/* Start date */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('batches.startDate')} *</label>
            <input required type="date" value={form.start_date} onChange={set('start_date')} className={inputCls} />
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition">
              {t('common.cancel')}
            </button>
            <button type="submit" disabled={saving || chickBalance === null}
              className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white transition">
              {saving || chickBalance === null ? t('common.loading') : t('batches.startBatch')}
            </button>
          </div>

        </form>
      </div>
    </div>
  )
}
