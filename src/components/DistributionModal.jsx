import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { supabase } from '../lib/supabaseClient'
import { ledgerOut, getProcurementLots, allocateFifoLots } from '../lib/stockLedger'
import { roundCurrency, formatCurrency } from '../utils/format'
import { formatDate } from '../utils/dateFormat'
import { useAuth } from '../contexts/AuthContext'

function fmtDate(d, lang = 'en') { return formatDate(d, lang) }
function fmtQty(n) { return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 }) }

const blankLine = () => ({
  typeId:           '',
  items:            [],
  item_id:          '',
  canonCount:       '',
  subCount:         '',
  notes:            '',
  procLots:         [],
  lotAllocs:        {},
  lotsLoading:      false,
  ancillaryOverride: '',   // user-editable; '' means use lot default
  costOverride:      '',   // user-editable distribution price per unit; '' means use lot CPU
})

function computeFIFO(canonCount, subCount, lots, item) {
  const isBag    = item?.unit === 'Bag'    && Number(item?.kg_per_unit) > 0
  const isBottle = item?.unit === 'Bottle' && Number(item?.ml_per_unit) > 0
  const factor   = isBag ? Number(item.kg_per_unit) : isBottle ? Number(item.ml_per_unit) : 1
  const qty      = (isBag || isBottle)
    ? (parseFloat(canonCount) || 0) + (parseFloat(subCount) || 0) / factor
    : (parseFloat(canonCount) || 0)
  if (!qty || !lots.length) return {}
  return allocateFifoLots(lots, qty)
}

function lineCanonQty(ln) {
  const item     = ln.items.find(i => i.id === ln.item_id)
  const isBag    = item?.unit === 'Bag'    && Number(item?.kg_per_unit) > 0
  const isBottle = item?.unit === 'Bottle' && Number(item?.ml_per_unit) > 0
  const factor   = isBag ? Number(item.kg_per_unit) : isBottle ? Number(item.ml_per_unit) : 1
  return (isBag || isBottle)
    ? (parseFloat(ln.canonCount) || 0) + (parseFloat(ln.subCount) || 0) / factor
    : (parseFloat(ln.canonCount) || 0)
}

// Returns the effective ancillary per unit for a line (override wins, else lot default)
function effectiveAncillary(ln) {
  if (ln.ancillaryOverride !== '') return parseFloat(ln.ancillaryOverride) || 0
  return ln.procLots[0]?.extraExpensePerUnit || 0
}

// Returns markup per unit: dist price above lot CPU, treated as ancillary
function distMarkup(ln, lot) {
  if (ln.costOverride === '') return 0
  const distPrice = parseFloat(ln.costOverride) || 0
  return Math.max(0, distPrice - (lot?.costPerUnit || 0))
}

// Combined extra per unit = ancillary + distribution markup
function effectiveExtraPerUnit(ln, lot) {
  return effectiveAncillary(ln) + distMarkup(ln, lot)
}

function lineEstimatedCost(ln) {
  const canonQty = lineCanonQty(ln)
  if (!canonQty || !ln.procLots.length) return null
  const multiLot = ln.procLots.length > 1
  let cost = 0
  let anc = 0
  if (multiLot) {
    for (const lot of ln.procLots) {
      const qty = Number(ln.lotAllocs[lot.id] || 0)
      cost += qty * lot.costPerUnit
      anc  += qty * effectiveExtraPerUnit(ln, lot)
    }
  } else {
    cost = canonQty * ln.procLots[0].costPerUnit
    anc  = canonQty * effectiveExtraPerUnit(ln, ln.procLots[0])
  }
  return { cost: roundCurrency(cost), ancillary: roundCurrency(anc) }
}

export default function DistributionModal({ farmId, initialBatchId, onClose, onSaved }) {
  const { organization, user } = useAuth()
  const { t, i18n } = useTranslation()

  const [stock,          setStock]          = useState([])
  const [activeBatches,  setActiveBatches]  = useState([])
  const [batchId,        setBatchId]        = useState(initialBatchId || '')
  const [batchesLoading, setBatchesLoading] = useState(true)
  const [itemTypes,      setItemTypes]      = useState([])
  const [date,           setDate]           = useState(new Date().toISOString().slice(0, 10))
  const [lines,          setLines]          = useState([blankLine()])
  const [saving,         setSaving]         = useState(false)
  const [error,          setError]          = useState('')

  // ── Initial load ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!organization?.id) return

    // Available quantity must come from the ledger (stock_ledger via get_stock_balances),
    // not the stock.quantity cache — that cache can drift from the real balance and would
    // otherwise let a distribution be recorded against stock that no longer exists.
    Promise.all([
      supabase.from('stock').select('*').eq('organization_id', organization.id),
      supabase.rpc('get_stock_balances', { p_organization_id: organization.id }),
    ]).then(([{ data: stockRows }, { data: balances }]) => {
      const balanceMap = {}
      for (const b of (balances || [])) balanceMap[b.item_name.toLowerCase().trim()] = Number(b.balance || 0)
      setStock((stockRows || []).map(s => ({
        ...s,
        quantity: balanceMap[s.item_name.toLowerCase().trim()] ?? 0,
      })))
    })

    supabase.from('batches')
      .select('id, start_date, chick_count')
      .eq('farm_id', farmId).eq('organization_id', organization?.id).eq('status', 'active')
      .order('start_date', { ascending: false })
      .then(({ data }) => {
        const list = data || []
        setActiveBatches(list)
        if (list.length === 1 && !initialBatchId) setBatchId(list[0].id)
        setBatchesLoading(false)
      })

    supabase.from('item_types')
      .select('id, name').eq('is_distributable', true).eq('organization_id', organization?.id).order('name')
      .then(async ({ data }) => {
        const types = data || []
        setItemTypes(types)
        if (!types.length) return
        // Seed first line with first type + first item + lots
        const firstType = types[0]
        const { data: itemData } = await supabase.from('items')
          .select('id, name, unit, kg_per_unit, ml_per_unit')
          .eq('item_type_id', firstType.id).eq('is_active', true)
          .eq('organization_id', organization?.id).order('name')
        const items = itemData || []
        const firstId = items[0]?.id || ''
        const lots = firstId
          ? (await getProcurementLots({ itemId: firstId, organizationId: organization?.id })).filter(l => l.remaining > 0)
          : []
        setLines([{ ...blankLine(), typeId: firstType.id, items, item_id: firstId, procLots: lots, ancillaryOverride: String(lots[0]?.extraExpensePerUnit || '') }])
      })
  }, [farmId, organization?.id])

  // ── Helpers ───────────────────────────────────────────────────────────────
  function patchLine(i, patch) {
    setLines(prev => prev.map((ln, idx) => idx === i ? { ...ln, ...patch } : ln))
  }

  async function fetchItems(typeId) {
    if (!typeId) return []
    const { data } = await supabase.from('items')
      .select('id, name, unit, kg_per_unit, ml_per_unit')
      .eq('item_type_id', typeId).eq('is_active', true).eq('organization_id', organization?.id).order('name')
    return data || []
  }

  async function fetchLots(itemId) {
    if (!itemId) return []
    return (await getProcurementLots({ itemId, organizationId: organization?.id })).filter(l => l.remaining > 0)
  }

  // ── Line event handlers ───────────────────────────────────────────────────
  async function handleTypeChange(i, typeId) {
    patchLine(i, { typeId, items: [], item_id: '', procLots: [], lotAllocs: {}, canonCount: '', subCount: '', lotsLoading: true })
    const items  = await fetchItems(typeId)
    const firstId = items[0]?.id || ''
    const lots   = await fetchLots(firstId)
    patchLine(i, { items, item_id: firstId, procLots: lots, lotAllocs: {}, lotsLoading: false, ancillaryOverride: String(lots[0]?.extraExpensePerUnit || ''), costOverride: '' })
  }

  async function handleItemChange(i, itemId) {
    patchLine(i, { item_id: itemId, procLots: [], lotAllocs: {}, canonCount: '', subCount: '', lotsLoading: true })
    const lots = await fetchLots(itemId)
    patchLine(i, { procLots: lots, lotAllocs: {}, lotsLoading: false, ancillaryOverride: String(lots[0]?.extraExpensePerUnit || ''), costOverride: '' })
  }

  function handleQtyChange(i, field, value) {
    setLines(prev => prev.map((ln, idx) => {
      if (idx !== i) return ln
      const next   = { ...ln, [field]: value }
      const item   = next.items.find(it => it.id === next.item_id)
      next.lotAllocs = computeFIFO(next.canonCount, next.subCount, next.procLots, item)
      return next
    }))
  }

  async function addLine() {
    const firstType = itemTypes[0]
    if (!firstType) { setLines(prev => [...prev, blankLine()]); return }
    const items   = await fetchItems(firstType.id)
    const firstId = items[0]?.id || ''
    const lots    = await fetchLots(firstId)
    setLines(prev => [...prev, { ...blankLine(), typeId: firstType.id, items, item_id: firstId, procLots: lots, ancillaryOverride: String(lots[0]?.extraExpensePerUnit || '') }])
  }

  function removeLine(i) {
    setLines(prev => prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== i))
  }

  // ── Submit ────────────────────────────────────────────────────────────────
  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    setError('')

    // Validate all lines using a running stock map so same-item duplicates catch correctly
    const stockMap = {}
    stock.forEach(s => { stockMap[s.id] = Number(s.quantity) })

    for (let i = 0; i < lines.length; i++) {
      const ln         = lines[i]
      const item       = ln.items.find(it => it.id === ln.item_id)
      if (!item) { setError(`Item ${i + 1}: select an item`); return }

      const lineTypeName = itemTypes.find(t => t.id === ln.typeId)?.name?.toLowerCase() || ''
      if (!batchId && lineTypeName.includes('chick')) {
        setError(`Item ${i + 1}: chicks need a batch — start a batch first, or add chicks from the batch page`)
        return
      }

      const stockRow   = stock.find(s => s.item_name.toLowerCase() === item.name.toLowerCase())
      const available  = stockRow ? (stockMap[stockRow.id] ?? Number(stockRow.quantity)) : 0
      const canonQty   = lineCanonQty(ln)
      const multiLot   = ln.procLots.length > 1
      const allocTotal = Object.values(ln.lotAllocs).reduce((s, v) => s + Number(v || 0), 0)

      if (available <= 0) { setError(`Item ${i + 1}: ${item.name} is out of stock`); return }
      if (canonQty <= 0)  { setError(`Item ${i + 1}: enter a valid quantity`); return }
      if (canonQty > available) {
        const isBag    = item.unit === 'Bag'    && Number(item?.kg_per_unit) > 0
        const isBottle = item.unit === 'Bottle' && Number(item?.ml_per_unit) > 0
        const label    = item.unit
        setError(`Item ${i + 1}: only ${available.toLocaleString('en-IN')} ${label} available for ${item.name}`)
        return
      }
      if (multiLot && Math.abs(allocTotal - canonQty) >= 0.001) {
        setError(`Item ${i + 1}: lot allocation must total ${fmtQty(canonQty)} ${item.unit}. Currently ${fmtQty(allocTotal)}`)
        return
      }

      // Reserve for next-line checks
      if (stockRow) stockMap[stockRow.id] = available - canonQty
    }

    setSaving(true)
    const userName = user?.user_metadata?.full_name || user?.email || 'Unknown'

    // Track stock deductions for same-item lines
    const stockDeductions = {}

    for (let i = 0; i < lines.length; i++) {
      const ln         = lines[i]
      const item       = ln.items.find(it => it.id === ln.item_id)
      const stockRow   = stock.find(s => s.item_name.toLowerCase() === item.name.toLowerCase())
      const typeName   = itemTypes.find(t => t.id === ln.typeId)?.name?.toLowerCase() || ''
      const canonQty   = lineCanonQty(ln)
      const multiLot   = ln.procLots.length > 1

      const allocRows  = multiLot
        ? Object.entries(ln.lotAllocs).filter(([, qty]) => Number(qty) > 0).map(([id, qty]) => {
            const lot = ln.procLots.find(l => l.id === id)
            return { procId: id, qty: Number(qty), costPerUnit: lot?.costPerUnit || 0, extraExpensePerUnit: effectiveExtraPerUnit(ln, lot) }
          })
        : [{ procId: ln.procLots[0]?.id || null, qty: canonQty, costPerUnit: ln.procLots[0]?.costPerUnit || 0, extraExpensePerUnit: effectiveExtraPerUnit(ln, ln.procLots[0]) }]

      let anyFailed = false
      for (const { procId, qty, costPerUnit, extraExpensePerUnit } of allocRows) {
        const { data: dist, error: distErr } = await supabase.from('distributions').insert({
          farm_id: farmId, batch_id: batchId || null, stock_id: stockRow?.id || null,
          item_name: item.name, type: typeName, quantity: qty, unit: item.unit,
          date, notes: ln.notes.trim() || null,
          organization_id: organization?.id, procurement_id: procId,
          created_by_id: user?.id, created_by_name: userName,
        }).select('id').single()

        if (distErr) { anyFailed = true; continue }

        const { error: ledgerErr } = await ledgerOut({
          itemName: item.name, itemType: typeName, quantity: qty, unit: item.unit,
          referenceType: 'distribution', referenceId: dist.id,
          date, organizationId: organization?.id,
        })
        if (ledgerErr) {
          // Stock changed since this form opened (e.g. another submission in the meantime) —
          // roll back this distribution row rather than leave it orphaned with no stock movement.
          await supabase.from('distributions').delete().eq('id', dist.id)
          anyFailed = true
          continue
        }

        const isChick = typeName.includes('chick')
        if (isChick && batchId) {
          // Chick distribution: add to batch_chick_purchases (shows in CHKP) and increment batch count
          // Do NOT create a farm_expenses row — chick cost flows into FEXP via batch_chick_purchases
          await supabase.from('batch_chick_purchases').insert({
            batch_id: batchId,
            organization_id: organization?.id,
            quantity: qty,
            price_per_chick: costPerUnit,
            ancillary_per_chick: 0,
            total_cost: roundCurrency(qty * costPerUnit),
            source: 'stock',
            procurement_id: procId || null,
          })
          const { data: batchRow } = await supabase.from('batches').select('chick_count').eq('id', batchId).single()
          if (batchRow) {
            await supabase.from('batches').update({ chick_count: Number(batchRow.chick_count || 0) + qty }).eq('id', batchId)
          }
        } else {
          await supabase.from('farm_expenses').insert({
            farm_id: farmId, batch_id: batchId || null, distribution_id: dist.id,
            item_name: item.name, item_type: typeName,
            quantity: qty, unit: item.unit,
            cost_per_unit: costPerUnit, total_cost: roundCurrency(qty * costPerUnit),
            extra_cost_per_unit: extraExpensePerUnit,
            extra_total_cost: extraExpensePerUnit > 0 ? roundCurrency(qty * extraExpensePerUnit) : 0,
            date, organization_id: organization?.id,
            created_by_id: user?.id, created_by_name: userName,
          })
        }
      }

      if (anyFailed) { setError(`Item ${i + 1}: stock changed since this form was opened — refresh and try again`); setSaving(false); return }

      // Update central stock (account for same-item multiple lines)
      if (stockRow) {
        const alreadyDeducted = stockDeductions[stockRow.id] || 0
        const newQty = Math.max(0, Number(stockRow.quantity) - alreadyDeducted - canonQty)
        await supabase.from('stock').update({ quantity: newQty })
          .eq('id', stockRow.id).eq('organization_id', organization?.id)
        stockDeductions[stockRow.id] = alreadyDeducted + canonQty
      }

      // Update farm-level stock
      const { data: fsCurrent } = await supabase.from('farm_stock')
        .select('id, quantity_on_hand').eq('farm_id', farmId)
        .eq('organization_id', organization?.id).eq('item_name', item.name).maybeSingle()
      if (fsCurrent) {
        await supabase.from('farm_stock')
          .update({ quantity_on_hand: Number(fsCurrent.quantity_on_hand) + canonQty, updated_at: new Date().toISOString() })
          .eq('id', fsCurrent.id)
      } else {
        await supabase.from('farm_stock').insert({
          farm_id: farmId, item_name: item.name,
          unit: item.unit, quantity_on_hand: canonQty, organization_id: organization?.id,
        })
      }
    }

    onSaved()
  }

  const inputCls    = 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-xl p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold text-gray-800">{t('farms.recordDistribution')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">

          {/* Batch */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('sales.batch')}</label>
            {batchesLoading ? (
              <p className="text-xs text-gray-400 py-2">{t('common.loading')}</p>
            ) : (
              <select value={batchId} onChange={e => setBatchId(e.target.value)} className={inputCls + ' bg-white'}>
                <option value="">— Not tied to a batch (hold at farm) —</option>
                {activeBatches.map(b => (
                  <option key={b.id} value={b.id}>
                    {t('sales.batch')} started {fmtDate(b.start_date, i18n.language)} — {Number(b.chick_count).toLocaleString('en-IN')} chicks
                  </option>
                ))}
              </select>
            )}
            {!batchesLoading && !batchId && (
              <p className="text-xs text-blue-600 mt-1.5">
                ℹ Recorded as farm stock, not tied to a batch — fold it into a batch later from Start Batch.
              </p>
            )}
          </div>

          {/* Date — shared across all items */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('common.date')} *</label>
            <input required type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} />
          </div>

          {/* Item lines */}
          <div className="space-y-3">
            {lines.map((ln, i) => {
              const item         = ln.items.find(it => it.id === ln.item_id)
              const stockRow     = item ? stock.find(s => s.item_name.toLowerCase() === item.name.toLowerCase()) : null
              const isBag        = item?.unit === 'Bag'    && Number(item?.kg_per_unit) > 0
              const isBottle     = item?.unit === 'Bottle' && Number(item?.ml_per_unit) > 0
              const hasSubUnit   = isBag || isBottle
              const subLabel     = isBag ? 'KG' : isBottle ? 'ml' : ''
              const canonLabel   = item?.unit ?? 'units'
              const factor       = isBag ? Number(item.kg_per_unit) : isBottle ? Number(item.ml_per_unit) : 1
              const canonQty     = lineCanonQty(ln)
              const totalSubEquiv = canonQty > 0 ? canonQty * factor : null
              const availableQty = stockRow ? Number(stockRow.quantity) : 0
              const multiLot     = ln.procLots.length > 1
              const allocTotal   = Object.values(ln.lotAllocs).reduce((s, v) => s + Number(v || 0), 0)
              const allocMatches = canonQty > 0 && Math.abs(allocTotal - canonQty) < 0.001

              return (
                <div key={i} className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-3">
                  {/* Line header */}
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Item {i + 1}</span>
                    {lines.length > 1 && (
                      <button type="button" onClick={() => removeLine(i)}
                        className="text-xs font-medium text-gray-400 hover:text-red-500 transition">Remove</button>
                    )}
                  </div>

                  {/* Type + Item */}
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">{t('procurement.itemType')} *</label>
                      <select value={ln.typeId} onChange={e => handleTypeChange(i, e.target.value)}
                        className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400">
                        {itemTypes.map(it => <option key={it.id} value={it.id}>{it.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">{t('distributions.selectItem')} *</label>
                      {ln.lotsLoading && !ln.items.length ? (
                        <p className="text-xs text-gray-400 py-2">{t('common.loading')}</p>
                      ) : ln.items.length === 0 ? (
                        <p className="text-xs text-gray-400 py-2">No items for this type.</p>
                      ) : (
                        <select value={ln.item_id} onChange={e => handleItemChange(i, e.target.value)}
                          className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400">
                          {ln.items.map(it => {
                            const s = stock.find(st => st.item_name.toLowerCase() === it.name.toLowerCase())
                            const qty = s ? Number(s.quantity) : 0
                            return (
                              <option key={it.id} value={it.id}>
                                {it.name} — {qty > 0 ? `${qty.toLocaleString('en-IN')} ${s.unit} avail` : 'out of stock'}
                              </option>
                            )
                          })}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Stock status */}
                  {item && availableQty <= 0 && (
                    <div className="flex items-center gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2">
                      <span className="text-red-500 text-sm">✕</span>
                      <p className="text-xs font-medium text-red-700">{item.name} is out of stock</p>
                    </div>
                  )}
                  {item && availableQty > 0 && (
                    <p className="text-xs font-medium text-green-600">
                      ✓ {availableQty.toLocaleString('en-IN')} {canonLabel} available
                      {hasSubUnit && ` (${(availableQty * factor).toLocaleString('en-IN', { maximumFractionDigits: 1 })} ${subLabel})`}
                    </p>
                  )}

                  {/* Quantity */}
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Quantity *</label>
                    {hasSubUnit ? (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="relative">
                            <input type="number" min="0" step="1" value={ln.canonCount}
                              onChange={e => handleQtyChange(i, 'canonCount', e.target.value)}
                              placeholder="0" className={inputCls + ' pr-12'} />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-gray-400 pointer-events-none">{canonLabel}</span>
                          </div>
                          <div className="relative">
                            <input type="number" min="0" step="any" value={ln.subCount}
                              onChange={e => handleQtyChange(i, 'subCount', e.target.value)}
                              placeholder="0" className={inputCls + ' pr-10'} />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-gray-400 pointer-events-none">{subLabel}</span>
                          </div>
                        </div>
                        {canonQty > 0 && (
                          <p className="text-xs mt-1 text-gray-500">
                            Total = {canonQty % 1 === 0 ? canonQty : canonQty.toFixed(3)} {canonLabel}
                            {' '}({totalSubEquiv?.toLocaleString('en-IN', { maximumFractionDigits: 1 })} {subLabel})
                          </p>
                        )}
                      </>
                    ) : (
                      <div className="relative">
                        <input type="number" min="0.01" step="any" value={ln.canonCount}
                          onChange={e => handleQtyChange(i, 'canonCount', e.target.value)}
                          placeholder={`e.g. 5 ${canonLabel}`} className={inputCls + ' pr-16'} />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-gray-400 pointer-events-none">{canonLabel}</span>
                      </div>
                    )}
                  </div>

                  {/* FIFO lot allocation */}
                  {!ln.lotsLoading && multiLot && canonQty > 0 && (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 space-y-2.5">
                      <p className="text-xs font-semibold text-indigo-700">Allocate from procurement lots (FIFO pre-filled):</p>
                      {ln.procLots.map(lot => {
                        const allocQty = Number(ln.lotAllocs[lot.id] || 0)
                        const lotCost  = allocQty > 0 ? roundCurrency(allocQty * lot.costPerUnit) : null
                        return (
                          <div key={lot.id} className="flex items-start gap-2">
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-gray-700 truncate">
                                {fmtDate(lot.date, i18n.language)}{lot.supplier && ` — ${lot.supplier}`}
                              </p>
                              <p className="text-xs text-gray-400">
                                {lot.invoice && `${lot.invoice} · `}{fmtQty(lot.remaining)} {lot.unit} available
                              </p>
                              <p className="text-xs text-indigo-600 font-medium mt-0.5">
                                {formatCurrency(lot.costPerUnit)}/{lot.unit}
                                {lot.extraExpensePerUnit > 0 && (
                                  <span className="text-amber-600"> + {formatCurrency(lot.extraExpensePerUnit)} ancillary</span>
                                )}
                                {lotCost !== null && (
                                  <span className="text-gray-500 font-normal"> · Total: {formatCurrency(lotCost)}</span>
                                )}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0 mt-0.5">
                              <input type="number" min="0" max={lot.remaining} step="any"
                                value={ln.lotAllocs[lot.id] ?? ''}
                                onChange={e => patchLine(i, { lotAllocs: { ...ln.lotAllocs, [lot.id]: parseFloat(e.target.value) || 0 } })}
                                className="w-24 rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-indigo-400"
                              />
                              <span className="text-xs text-gray-400 whitespace-nowrap">{canonLabel}</span>
                            </div>
                          </div>
                        )
                      })}
                      <div className={`text-xs font-semibold pt-1 border-t border-indigo-200 ${allocMatches ? 'text-green-600' : 'text-red-500'}`}>
                        Total: {fmtQty(allocTotal)} / {fmtQty(canonQty)} {canonLabel}{allocMatches ? ' ✓' : ' — must match quantity'}
                      </div>
                    </div>
                  )}
                  {!ln.lotsLoading && !multiLot && ln.procLots.length === 1 && (
                    <div className="rounded-lg bg-indigo-50 border border-indigo-100 px-3 py-2 space-y-0.5">
                      <p className="text-xs text-gray-500">
                        From: {fmtDate(ln.procLots[0].date, i18n.language)}
                        {ln.procLots[0].supplier && ` (${ln.procLots[0].supplier})`}
                        {ln.procLots[0].invoice && ` · ${ln.procLots[0].invoice}`}
                      </p>
                      <p className="text-xs text-indigo-600 font-medium">
                        {formatCurrency(ln.procLots[0].costPerUnit)}/{ln.procLots[0].unit}
                        {ln.procLots[0].extraExpensePerUnit > 0 && (
                          <span className="text-amber-600"> + {formatCurrency(ln.procLots[0].extraExpensePerUnit)} ancillary</span>
                        )}
                      </p>
                    </div>
                  )}

                  {/* Distribution Price + Ancillary + cost summary */}
                  {ln.procLots.length > 0 && (
                    <div className="rounded-lg bg-gray-100 border border-gray-200 px-3 py-2.5 space-y-2">
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-medium text-gray-600 whitespace-nowrap">Dist. Price (₹/{ln.procLots[0]?.unit || 'unit'})</label>
                        <input
                          type="number" min="0" step="any"
                          value={ln.costOverride}
                          onChange={e => patchLine(i, { costOverride: e.target.value })}
                          placeholder={String(ln.procLots[0]?.costPerUnit || '')}
                          className="w-28 rounded-lg border border-indigo-300 bg-white px-2 py-1 text-sm text-right focus:outline-none focus:ring-2 focus:ring-indigo-400"
                        />
                        <span className="text-xs text-gray-400">per {ln.procLots[0]?.unit || 'unit'}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-medium text-gray-600 whitespace-nowrap">Ancillary (₹/{ln.procLots[0]?.unit || 'unit'})</label>
                        <input
                          type="number" min="0" step="any"
                          value={ln.ancillaryOverride}
                          onChange={e => patchLine(i, { ancillaryOverride: e.target.value })}
                          placeholder="0"
                          className="w-28 rounded-lg border border-amber-300 bg-white px-2 py-1 text-sm text-right focus:outline-none focus:ring-2 focus:ring-amber-400"
                        />
                        <span className="text-xs text-gray-400">per {ln.procLots[0]?.unit || 'unit'}</span>
                      </div>
                      {(() => {
                        const est = lineEstimatedCost(ln)
                        if (!est || est.cost === 0) return null
                        return (
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5 pt-1 border-t border-gray-200">
                            <span className="text-xs text-gray-600">Cost: <span className="font-semibold text-gray-800">{formatCurrency(est.cost)}</span></span>
                            {est.ancillary > 0 && (
                              <span className="text-xs text-amber-700">Ancillary: <span className="font-semibold">{formatCurrency(est.ancillary)}</span></span>
                            )}
                            {est.ancillary > 0 && (
                              <span className="text-xs text-gray-500">Total: <span className="font-semibold text-gray-800">{formatCurrency(est.cost + est.ancillary)}</span></span>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                  )}

                  {/* Notes per line */}
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">{t('common.notes')}</label>
                    <input value={ln.notes} onChange={e => patchLine(i, { notes: e.target.value })}
                      placeholder="Optional" className={inputCls} />
                  </div>
                </div>
              )
            })}

            {/* Add item button */}
            <button type="button" onClick={addLine}
              className="w-full rounded-xl border border-dashed border-green-400 px-4 py-2.5 text-sm font-semibold text-green-600 hover:bg-green-50 transition">
              + Add another item
            </button>
          </div>

          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition">{t('common.cancel')}</button>
            <button type="submit" disabled={saving}
              className="flex-1 rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white transition">
              {saving ? t('common.loading') : t('farms.recordDistribution')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
