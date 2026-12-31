import { supabase } from './supabaseClient'
import { roundCurrency, roundQty } from '../utils/format'

/**
 * Record a stock-IN movement (procurement received).
 */
export async function ledgerIn({ itemName, itemType, quantity, unit, referenceType, referenceId, date, organizationId }) {
  return supabase.from('stock_ledger').insert({
    item_name:       itemName,
    item_type:       (itemType || '').toLowerCase(),
    change_type:     'in',
    quantity:        Number(quantity),
    unit,
    reference_type:  referenceType,
    reference_id:    referenceId,
    date,
    organization_id: organizationId,
  })
}

/**
 * Record a stock-OUT movement (batch placement or distribution).
 */
export async function ledgerOut({ itemName, itemType, quantity, unit, referenceType, referenceId, date, organizationId }) {
  return supabase.from('stock_ledger').insert({
    item_name:       itemName,
    item_type:       (itemType || '').toLowerCase(),
    change_type:     'out',
    quantity:        Number(quantity),
    unit,
    reference_type:  referenceType,
    reference_id:    referenceId,
    date,
    organization_id: organizationId,
  })
}

/**
 * Return current chick balance (in - out) from stock_ledger.
 */
export async function getChickBalance(organizationId) {
  const { data } = await supabase
    .from('stock_ledger')
    .select('change_type, quantity')
    .ilike('item_type', 'chick%')
    .eq('organization_id', organizationId)

  return (data || []).reduce((bal, row) => {
    return bal + (row.change_type === 'in' ? Number(row.quantity) : -Number(row.quantity))
  }, 0)
}

/**
 * Calculate weighted-average cost per unit for an item.
 *
 * Scope priority (most accurate → least):
 *  1. batch_id match  — requires procurement records to have batch_id set
 *  2. date >= startDate — works for existing data where batch_id is missing
 *  3. global average  — last resort only; produces wrong numbers when prices vary between batches
 *
 * Always pass at least startDate (the batch's start_date) when calling from a distribution context.
 */
export async function getAverageCostPerUnit(itemName, { batchId, startDate, organizationId } = {}) {
  // 1. Batch-scoped (most accurate — future data)
  if (batchId) {
    const { data } = await supabase
      .from('procurement')
      .select('quantity, cost')
      .ilike('item_name', itemName)
      .eq('batch_id', batchId)
      .eq('organization_id', organizationId)
    const rows = data || []
    if (rows.length > 0) {
      const totalQty  = rows.reduce((s, r) => s + Number(r.quantity || 0), 0)
      const totalCost = rows.reduce((s, r) => s + Number(r.cost || 0), 0)
      if (totalQty > 0) return roundCurrency(totalCost / totalQty)
    }
  }

  // 2. Date-scoped (works for existing data without batch_id on procurement)
  if (startDate) {
    const { data } = await supabase
      .from('procurement')
      .select('quantity, cost')
      .ilike('item_name', itemName)
      .gte('date', startDate)
      .eq('organization_id', organizationId)
    const rows = data || []
    if (rows.length > 0) {
      const totalQty  = rows.reduce((s, r) => s + Number(r.quantity || 0), 0)
      const totalCost = rows.reduce((s, r) => s + Number(r.cost || 0), 0)
      if (totalQty > 0) return roundCurrency(totalCost / totalQty)
    }
  }

  // 3. Global fallback — should rarely be reached; cross-batch average is inaccurate
  const { data } = await supabase
    .from('procurement')
    .select('quantity, cost')
    .ilike('item_name', itemName)
    .eq('organization_id', organizationId)
  const totalQty  = (data || []).reduce((s, r) => s + Number(r.quantity || 0), 0)
  const totalCost = (data || []).reduce((s, r) => s + Number(r.cost || 0), 0)
  return totalQty > 0 ? roundCurrency(totalCost / totalQty) : 0
}

/**
 * Greedily allocate `qty` across `lots` (oldest-first — pass lots already sorted that way),
 * taking as much as available from each lot's `remaining` before moving to the next.
 * Returns { [lot.id]: quantityTaken }.
 */
export function allocateFifoLots(lots, qty) {
  const allocs = {}
  let rem = Number(qty) || 0
  for (const lot of lots) {
    if (rem <= 0) break
    const take = Math.min(Number(lot.remaining) || 0, rem)
    if (take > 0) { allocs[lot.id] = take; rem -= take }
  }
  return allocs
}

/**
 * Weighted-average cost per unit of a FIFO allocation (as returned by allocateFifoLots),
 * using each allocated lot's own costPerUnit — this is the "specific lot cost", not an average
 * across all stock, it's only averaged across the (usually one, occasionally two) lots that
 * this particular quantity was actually drawn from.
 */
export function fifoAllocCostPerUnit(lots, allocs) {
  const qty = Object.values(allocs).reduce((s, q) => s + q, 0)
  if (qty <= 0) return 0
  const cost = lots.reduce((s, lot) => s + (allocs[lot.id] || 0) * (Number(lot.costPerUnit) || 0), 0)
  return cost / qty
}

/**
 * Return procurement lots for an item with per-lot consumption tracked via procurement_id.
 *
 * Pass itemId (catalog items.id) for precision, or itemName as fallback.
 * Returns lots sorted oldest-first (FIFO order).
 *
 * Each lot: { id, date, supplier, invoice, procured, unit, consumed, remaining }
 */
export async function getProcurementLots({ itemId, itemName, itemTypeName, organizationId }) {
  if (!organizationId) return []

  let query = supabase
    .from('procurement')
    .select('id, date, quantity, unit, cost_per_unit, item_name, invoice_number, contacts(name), has_extra_expense, extra_expense_per_unit')
    .eq('organization_id', organizationId)
    .eq('is_return', false)
    .order('date', { ascending: true })

  if (itemId) {
    query = query.eq('item_id', itemId)
  } else if (itemName) {
    query = query.ilike('item_name', itemName)
  } else if (itemTypeName) {
    // Resolve all item_type IDs matching the type name, then get item IDs for this org
    const { data: types } = await supabase.from('item_types').select('id').ilike('name', itemTypeName)
    const typeIds = (types || []).map(t => t.id)
    if (!typeIds.length) return []
    const { data: typeItems } = await supabase.from('items').select('id').eq('organization_id', organizationId).in('item_type_id', typeIds)
    const itemIds = (typeItems || []).map(i => i.id)
    if (!itemIds.length) return []
    query = query.in('item_id', itemIds)
  } else {
    return []
  }

  const { data: procs } = await query
  if (!procs?.length) return []

  const procIds = procs.map(p => p.id)

  const [{ data: distRows }, { data: batchRows }, { data: returnRows }] = await Promise.all([
    supabase.from('distributions').select('procurement_id, quantity, returned_quantity').in('procurement_id', procIds),
    supabase.from('batch_chick_purchases').select('procurement_id, quantity').in('procurement_id', procIds),
    supabase.from('procurement').select('original_procurement_id, quantity').in('original_procurement_id', procIds).eq('is_return', true),
  ])

  // Per-distribution net is summed WITHOUT clamping here — a single over-returned
  // distribution (returned_quantity > quantity, a data anomaly) must be allowed to
  // contribute negatively so it nets out against this lot's other, healthy
  // distributions. Clamping per-distribution instead of per-lot silently drops the
  // excess, making the lot (and the whole breakdown) under-report remaining stock
  // by exactly that anomaly's amount.
  const consumedMap = {}
  for (const r of (distRows || [])) {
    const net = Number(r.quantity) - Number(r.returned_quantity || 0)
    consumedMap[r.procurement_id] = (consumedMap[r.procurement_id] || 0) + net
  }
  for (const r of (batchRows || [])) consumedMap[r.procurement_id] = (consumedMap[r.procurement_id] || 0) + Number(r.quantity)
  for (const r of (returnRows || [])) consumedMap[r.original_procurement_id] = (consumedMap[r.original_procurement_id] || 0) + Number(r.quantity)
  for (const key of Object.keys(consumedMap)) consumedMap[key] = Math.max(0, roundQty(consumedMap[key]))

  // Build lots (procs already sorted date ascending = FIFO order)
  const rawLots = procs.map(p => {
    const consumed = consumedMap[p.id] || 0
    const procured = Number(p.quantity)
    return {
      id:                  p.id,
      itemName:            p.item_name || null,
      date:                p.date,
      supplier:            p.contacts?.name || null,
      invoice:             p.invoice_number || null,
      procured,
      unit:                p.unit,
      costPerUnit:         Number(p.cost_per_unit || 0),
      extraExpensePerUnit: p.has_extra_expense ? Number(p.extra_expense_per_unit || 0) : 0,
      consumed,
      remaining:           Math.max(0, roundQty(procured - consumed)),
    }
  })

  // Subtract stock_ledger OUT entries that bypass procurement tracking
  // (adjustments and goods_sales) from FIFO lots, oldest-first.
  const itemNames = [...new Set(rawLots.map(l => l.itemName).filter(Boolean))]
  if (itemNames.length > 0) {
    const { data: adjRows } = await supabase.from('stock_ledger')
      .select('item_name, change_type, quantity')
      .eq('organization_id', organizationId)
      .in('reference_type', ['adjustment', 'goods_sale'])
      .in('item_name', itemNames)

    const netAdjMap = {} // item_name → net out (positive = stock removed via adjustment)
    for (const r of (adjRows || [])) {
      const sign = r.change_type === 'out' ? 1 : -1
      netAdjMap[r.item_name] = (netAdjMap[r.item_name] || 0) + sign * Number(r.quantity)
    }

    for (const lot of rawLots) {
      const adj = netAdjMap[lot.itemName] || 0
      if (adj <= 0) continue
      const reduce = Math.min(lot.remaining, adj)
      lot.remaining = roundQty(lot.remaining - reduce)
      netAdjMap[lot.itemName] -= reduce
    }
  }

  return rawLots
}
