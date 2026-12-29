import { useEffect, useState, useMemo, useRef } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../contexts/AuthContext'
import { toDateStr } from '../utils/dateFormat'

function fmt(n) {
  if (n == null || n === 0) return ''
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fyRange() {
  const now = new Date()
  const yr  = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1
  return { start: `${yr}-04-01`, end: toDateStr(now), label: `FY : ${String(yr).slice(-2)}-${String(yr + 1).slice(-2)}` }
}

// Supabase/PostgREST caps a single request at 1000 rows and truncates silently — no error,
// just fewer rows than actually exist. Any transactional table here can cross that threshold
// as the business grows, so fetch every page instead of trusting a single request.
async function fetchAll(builder) {
  const pageSize = 1000
  let all = []
  let from = 0
  while (true) {
    const { data, error } = await builder.range(from, from + pageSize - 1)
    if (error) return { data: null, error }
    all = all.concat(data || [])
    if (!data || data.length < pageSize) break
    from += pageSize
  }
  return { data: all, error: null }
}

// ─── Print styles injected once ──────────────────────────────────────────────
const PRINT_STYLE = `
@media print {
  body * { visibility: hidden !important; }
  #tb-print-area, #tb-print-area * { visibility: visible !important; }
  #tb-print-area { position: absolute; top: 0; left: 0; width: 100%; }
  #tb-no-print { display: none !important; }
}
`

export default function TrialBalance() {
  const { organization } = useAuth()
  const [loading,   setLoading]   = useState(false)
  const [fromDate,  setFromDate]  = useState(fyRange().start)
  const [asOf,      setAsOf]      = useState(toDateStr())
  const [fyLabel,   setFyLabel]   = useState(fyRange().label)

  // Raw data
  const [chickenSales,   setChickenSales]   = useState([])
  const [goodsSales,     setGoodsSales]     = useState([])
  const [chickPurch,     setChickPurch]     = useState([])
  const [farmExp,        setFarmExp]        = useState([])
  const [farmExpRet,     setFarmExpRet]     = useState([])
  const [expenses,       setExpenses]       = useState([])
  const [gfLedger,       setGfLedger]       = useState([])
  const [vendors,        setVendors]        = useState([])
  const [suppliers,      setSuppliers]      = useState([])
  const [accounts,       setAccounts]       = useState([])
  const [farms,          setFarms]          = useState([])
  const [batchFarmMap,   setBatchFarmMap]   = useState({})
  // Running balances (Customers/Supplier/Cash/Farm-Accounts), computed server-side from the
  // full transaction history via RPC — one row per vendor/supplier/account/farm — instead of
  // fetching every historical sales/collection/procurement/payment/transaction/growing-fee row
  // and reducing it client-side, which grew without bound as each organization's history grows.
  const [vendorBalances,   setVendorBalances]   = useState([])
  const [supplierBalances, setSupplierBalances] = useState([])
  const [accountBalances,  setAccountBalances]  = useState([])
  const [farmGFBalances,   setFarmGFBalances]   = useState([])
  const [stockItems,        setStockItems]        = useState([])

  useEffect(() => {
    fetchData(fromDate, asOf)
  }, [organization, fromDate, asOf])

  async function fetchData(start, end) {
    if (!organization?.id) return
    setLoading(true)
    const oid = organization.id

    // Income / expense (FY period)
    const [
      { data: cs }, { data: gs },
      { data: fe }, { data: fer }, { data: ex },
      { data: soldB },
    ] = await Promise.all([
      fetchAll(supabase.from('sales').select('total_amount, final_amount').eq('organization_id', oid).eq('status', 'confirmed').eq('sale_type', 'chicken').gte('date', start).lte('date', end).order('id')),
      fetchAll(supabase.from('sales').select('total_amount, final_amount, item_quantity, purchase_cost_per_unit').eq('organization_id', oid).eq('status', 'confirmed').eq('sale_type', 'goods').gte('date', start).lte('date', end).order('id')),
      fetchAll(supabase.from('farm_expenses').select('farm_id, item_type, total_cost, extra_total_cost').eq('organization_id', oid).gte('date', start).lte('date', end).order('id')),
      // handling_charges is included because a return's credit amount sometimes lands there
      // instead of total_cost (an app-side save bug) — summing both is correct either way,
      // since a row never has a real value in both at once.
      fetchAll(supabase.from('farm_expense_returns').select('farm_id, item_type, total_cost, handling_charges').eq('organization_id', oid).gte('date', start).lte('date', end).order('id')),
      fetchAll(supabase.from('expenses').select('category, amount, batch_id').eq('organization_id', oid).gte('date', start).lte('date', end).order('id')),
      fetchAll(supabase.from('batches').select('id').eq('organization_id', oid).eq('status', 'sold').gte('sold_at', start).lte('sold_at', end).order('id')),
    ])

    // Chick purchases for batches started in period
    const { data: stB } = await fetchAll(supabase.from('batches').select('id, farm_id').eq('organization_id', oid).gte('start_date', start).lte('start_date', end).order('id'))
    const bfMap = Object.fromEntries((stB || []).map(b => [b.id, b.farm_id]))

    // Resolve farm for any batch-tagged expense whose batch didn't start within this FY
    // period (e.g. an older/still-active batch) — bfMap above only covers batches started in-period.
    const expBatchIds = [...new Set((ex || []).filter(e => e.batch_id && !(e.batch_id in bfMap)).map(e => e.batch_id))]
    if (expBatchIds.length > 0) {
      const { data: extraBatches } = await fetchAll(supabase.from('batches').select('id, farm_id').in('id', expBatchIds).order('id'))
      for (const b of (extraBatches || [])) bfMap[b.id] = b.farm_id
    }

    let cpData = []
    if ((stB || []).length > 0) {
      const { data } = await fetchAll(supabase.from('batch_chick_purchases').select('batch_id, quantity, price_per_chick, ancillary_per_chick, total_cost').eq('organization_id', oid).in('batch_id', stB.map(b => b.id)).order('id'))
      cpData = data || []
    }

    // Growing fees for batches closed in period
    let gfl = []
    const soldIds = (soldB || []).map(b => b.id)
    if (soldIds.length > 0) {
      const { data } = await fetchAll(supabase.from('growing_fee_ledger').select('total_fee').eq('organization_id', oid).in('batch_id', soldIds).order('id'))
      gfl = data || []
    }

    // Balance sheet — cumulative up to `end`. The running balances (vendor/supplier/account/
    // farm) are computed server-side via RPC (one row per entity) instead of fetching every
    // historical sales/collection/procurement/payment/transaction/growing-fee row — see
    // migration 059_trial_balance_balance_functions.sql.
    const [
      { data: vs },   { data: vb },
      { data: sups }, { data: sb },
      { data: accts },{ data: ab },
      { data: fms },  { data: fgb },
      { data: stockValuation },
    ] = await Promise.all([
      supabase.from('contacts').select('id, name').eq('organization_id', oid).eq('is_vendor', true).order('name'),
      supabase.rpc('get_vendor_balances', { p_organization_id: oid, p_as_of: end }),
      supabase.from('contacts').select('id, name, opening_balance').eq('organization_id', oid).eq('is_supplier', true).order('name'),
      supabase.rpc('get_supplier_balances', { p_organization_id: oid, p_as_of: end }),
      supabase.from('accounts').select('id, name, type, opening_balance').eq('organization_id', oid).eq('is_active', true).order('name'),
      supabase.rpc('get_account_balances', { p_organization_id: oid, p_as_of: end }),
      supabase.from('farms').select('id, name').eq('organization_id', oid).order('name'),
      supabase.rpc('get_farm_growing_fee_balances', { p_organization_id: oid, p_as_of: end }),
      // Stock balance + value, both from FIFO/specific-lot procurement cost (not a moving
      // average) — same source as the Stock page for quantity, valued lot-by-lot for money.
      supabase.rpc('get_stock_lot_valuation', { p_organization_id: oid }),
    ])

    setChickenSales(cs || [])
    setGoodsSales(gs || [])
    setChickPurch(cpData)
    setFarmExp(fe || [])
    setFarmExpRet(fer || [])
    setExpenses(ex || [])
    setGfLedger(gfl)
    setVendors(vs || [])
    setVendorBalances(vb || [])
    setSuppliers(sups || [])
    setSupplierBalances(sb || [])
    setAccounts(accts || [])
    setAccountBalances(ab || [])
    setFarms(fms || [])
    setFarmGFBalances(fgb || [])
    setBatchFarmMap(bfMap)
    setStockItems((stockValuation || []).map(b => ({
      item_name: b.item_name,
      balance:   Number(b.balance || 0),
      value:     Number(b.value || 0),
    })))

    setLoading(false)
  }

  // ─── Computed values ──────────────────────────────────────────────────────

  const chickenSalesAmt  = useMemo(() => chickenSales.reduce((s, r) => s + Number(r.final_amount || r.total_amount), 0), [chickenSales])
  const goodsSalesAmt    = useMemo(() => goodsSales.reduce((s, r) => s + Number(r.final_amount || r.total_amount), 0), [goodsSales])
  const ancillaryAmt     = useMemo(() => chickPurch.reduce((s, r) => s + Number(r.ancillary_per_chick || 0) * Number(r.quantity || 0), 0), [chickPurch])

  // Feed/medicine "extra expense per unit" (farm_expenses.extra_total_cost) is a markup charged
  // to the farm on top of true feed cost — same nature as the chick ancillary fee above, so it
  // needs the same income-side credit line. NOT netted against farm_expense_returns.handling_charges:
  // that field is already used (in farmExpRows below) to credit back the *base* feed/medicine cost on
  // a return, and also doubles as a workaround for an app-side bug where a return's base credit lands
  // in handling_charges instead of total_cost — subtracting it again here would double-count that.
  const ancillaryFeedMedAmt = useMemo(() =>
    farmExp.reduce((s, r) => s + Number(r.extra_total_cost || 0), 0),
  [farmExp])

  const chickCostAmt = useMemo(() => chickPurch.reduce((s, r) => s + Number(r.price_per_chick || 0) * Number(r.quantity || 0), 0), [chickPurch])

  const feedCostAmt = useMemo(() => {
    const g = farmExp.filter(r => r.item_type?.toLowerCase().includes('feed')).reduce((s, r) => s + Number(r.total_cost), 0)
    const c = farmExpRet.filter(r => r.item_type?.toLowerCase().includes('feed')).reduce((s, r) => s + Number(r.total_cost) + Number(r.handling_charges || 0), 0)
    return Math.max(0, g - c)
  }, [farmExp, farmExpRet])

  const medCostAmt = useMemo(() => {
    const g = farmExp.filter(r => r.item_type?.toLowerCase().includes('medicine')).reduce((s, r) => s + Number(r.total_cost), 0)
    const c = farmExpRet.filter(r => r.item_type?.toLowerCase().includes('medicine')).reduce((s, r) => s + Number(r.total_cost) + Number(r.handling_charges || 0), 0)
    return Math.max(0, g - c)
  }, [farmExp, farmExpRet])

  const otherFarmAmt = useMemo(() => {
    const g = farmExp.filter(r => !r.item_type?.toLowerCase().includes('feed') && !r.item_type?.toLowerCase().includes('medicine')).reduce((s, r) => s + Number(r.total_cost), 0)
    const c = farmExpRet.filter(r => !r.item_type?.toLowerCase().includes('feed') && !r.item_type?.toLowerCase().includes('medicine')).reduce((s, r) => s + Number(r.total_cost) + Number(r.handling_charges || 0), 0)
    return Math.max(0, g - c)
  }, [farmExp, farmExpRet])

  // Expenses tagged to a batch belong to that farm's cost, not generic Indirect Expense —
  // they're folded into FARM EXPENSES below instead (unless the batch can't be resolved to a farm).
  const expByCategory = useMemo(() => {
    const map = {}
    for (const e of expenses) {
      // Damage/waste write-offs always land here, even when tagged with a batch_id —
      // that batch_id is for traceability only, not a reason to fold it into that farm's cost.
      if (e.category !== 'damage' && e.batch_id && batchFarmMap[e.batch_id]) continue
      const cat = (e.category || 'Other').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
      map[cat] = (map[cat] || 0) + Number(e.amount)
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1])
  }, [expenses, batchFarmMap])

  const growingFeeAmt = useMemo(() => gfLedger.reduce((s, r) => s + Number(r.total_fee || 0), 0), [gfLedger])

  const vendorRows = useMemo(() => {
    const balMap = Object.fromEntries(vendorBalances.map(b => [b.vendor_id, Number(b.balance)]))
    return vendors.map(v => ({ ...v, balance: balMap[v.id] || 0 })).filter(v => Math.abs(v.balance) > 0.01)
  }, [vendors, vendorBalances])

  const supplierRows = useMemo(() => {
    // `get_supplier_balances` sums procurement.cost (already correctly signed — negative for
    // a return, see ReturnProcurementModal.jsx), minus supplier_payments, plus expenses charged
    // to a supplier as a liability. opening_balance stays client-side (it lives on `contacts`,
    // already fetched here, not worth a round trip of its own).
    const balMap = Object.fromEntries(supplierBalances.map(b => [b.supplier_id, Number(b.balance)]))
    return suppliers.map(s => ({ ...s, balance: Number(s.opening_balance || 0) + (balMap[s.id] || 0) })).filter(s => Math.abs(s.balance) > 0.01)
  }, [suppliers, supplierBalances])

  const accountRows = useMemo(() => {
    const balMap = Object.fromEntries(accountBalances.map(b => [b.account_id, Number(b.balance)]))
    return accounts.map(a => ({ ...a, balance: Number(a.opening_balance || 0) + (balMap[a.id] || 0) })).filter(a => Math.abs(a.balance) > 0.01)
  }, [accounts, accountBalances])

  // Closing stock = real ledger balance (get_stock_lot_valuation RPC) valued at the specific
  // procurement lot(s) still remaining (FIFO), not a moving average — not the stock.quantity
  // cache (which can drift) and not a derived procurement-minus-distribution estimate (which
  // drifts whenever distribution/return entries lag behind procurement entries).
  const stockValue = useMemo(() =>
    stockItems.reduce((s, item) => s + Math.max(0, item.value), 0),
  [stockItems])

  const farmRows = useMemo(() => {
    const balMap = Object.fromEntries(farmGFBalances.map(b => [b.farm_id, Number(b.balance)]))
    return farms
      .map(f => ({ ...f, balance: balMap[f.id] || 0 }))
      .filter(f => Math.abs(f.balance) > 0.01)
  }, [farms, farmGFBalances])

  const farmExpRows = useMemo(() => {
    const farmMap = Object.fromEntries(farms.map(f => [f.id, f.name]))
    const expMap = {}
    for (const r of farmExp) {
      if (!r.farm_id) continue
      // extra_total_cost (handling/ancillary charges added at distribution time) is a real farm
      // cost shown in Batch Detail, Farm Detail and the Batch Report — include it here too.
      expMap[r.farm_id] = (expMap[r.farm_id] || 0) + Number(r.total_cost || 0) + Number(r.extra_total_cost || 0)
    }
    for (const r of farmExpRet) {
      if (!r.farm_id) continue
      expMap[r.farm_id] = (expMap[r.farm_id] || 0) - Number(r.total_cost || 0) - Number(r.handling_charges || 0)
    }
    // Add chick purchase cost per farm
    for (const r of chickPurch) {
      const farmId = batchFarmMap[r.batch_id]
      if (!farmId) continue
      expMap[farmId] = (expMap[farmId] || 0) + Number(r.total_cost || r.price_per_chick * r.quantity || 0)
    }
    // Add batch-tagged general expenses (travel, vet, etc.) — a cost tied to a batch is a
    // farm cost, not a generic Indirect Expense line (see expByCategory above). Damage/waste
    // write-offs are the exception — they keep batch_id for traceability but always belong
    // in Indirect Expense, not this farm's cost, so they're excluded here too.
    for (const r of expenses) {
      if (r.category === 'damage') continue
      const farmId = r.batch_id && batchFarmMap[r.batch_id]
      if (!farmId) continue
      expMap[farmId] = (expMap[farmId] || 0) + Number(r.amount || 0)
    }
    return Object.entries(expMap)
      .filter(([, amt]) => amt > 0.01)
      .map(([farmId, amt]) => ({ id: farmId, name: farmMap[farmId] || farmId, balance: amt }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [farms, farmExp, farmExpRet, chickPurch, batchFarmMap, expenses])

  // ─── Build sections ───────────────────────────────────────────────────────

  const sections = useMemo(() => {
    const list = []

    // 1. DIRECT INCOME
    const incItems = [
      { name: 'Chicken Sales Account', debit: 0, credit: chickenSalesAmt },
      { name: 'Goods Sales Account',   debit: 0, credit: goodsSalesAmt },
      ...(ancillaryAmt > 0 ? [{ name: 'Ancillary Income Account (Chicks)', debit: 0, credit: ancillaryAmt }] : []),
      ...(ancillaryFeedMedAmt > 0 ? [{ name: 'Ancillary Income Account (Feed/Medicine)', debit: 0, credit: ancillaryFeedMedAmt }] : []),
    ].filter(i => i.credit > 0)
    if (incItems.length > 0) list.push({ code: 'INC', title: 'DIRECT INCOME', items: incItems })

    // 3. INDIRECT EXPENSE
    const indItems = [
      ...expByCategory.filter(([, amt]) => amt > 0).map(([cat, amt]) => ({ name: cat, debit: amt, credit: 0 })),
      ...(growingFeeAmt > 0 ? [{ name: 'Growing Fee', debit: growingFeeAmt, credit: 0 }] : []),
    ]
    if (indItems.length > 0) list.push({ code: 'IEXP', title: 'INDIRECT EXPENSE', items: indItems })

    // 4. CUSTOMERS (vendor receivables)
    if (vendorRows.length > 0) {
      list.push({
        code: 'AA',
        title: 'CUSTOMERS',
        items: vendorRows.map(v => ({
          name:   v.name,
          debit:  v.balance > 0 ? v.balance : 0,
          credit: v.balance < 0 ? Math.abs(v.balance) : 0,
        })),
      })
    }

    // 5. SUPPLIERS
    if (supplierRows.length > 0) {
      list.push({
        code: 'SUP',
        title: 'SUPPLIER ACCOUNT',
        items: supplierRows.map(s => ({
          name:   s.name,
          debit:  s.balance < 0 ? Math.abs(s.balance) : 0,
          credit: s.balance > 0 ? s.balance : 0,
        })),
      })
    }

    // 6. FARM EXPENSES (feed/medicine/other distributed to each farm in FY)
    if (farmExpRows.length > 0) {
      list.push({
        code: 'FEXP',
        title: 'FARM EXPENSES',
        items: farmExpRows.map(f => ({ name: f.name, debit: f.balance, credit: 0 })),
      })
    }

    // 6b. STOCK ACCOUNT (closing inventory — cumulative procurement minus distributions)
    if (stockValue > 0.01) {
      list.push({
        code: 'STCK',
        title: 'STOCK ACCOUNT',
        items: [{ name: 'Closing Stock (Inventory)', debit: stockValue, credit: 0 }],
      })
    }

    // 7. FARM ACCOUNTS (growing fee outstanding — cumulative)
    if (farmRows.length > 0) {
      list.push({
        code: 'FARM',
        title: 'FARM ACCOUNTS',
        items: farmRows.map(f => ({
          name:   f.name,
          debit:  f.balance < 0 ? Math.abs(f.balance) : 0,
          credit: f.balance > 0 ? f.balance : 0,
        })),
      })
    }

    // 8. CASH / BANK
    if (accountRows.length > 0) {
      list.push({
        code: 'CASH',
        title: 'CASH / BANK ACCOUNT',
        items: accountRows.map(a => ({
          name:   a.name,
          debit:  a.balance > 0 ? a.balance : 0,
          credit: a.balance < 0 ? Math.abs(a.balance) : 0,
        })),
      })
    }

    return list
  }, [chickenSalesAmt, goodsSalesAmt, ancillaryAmt, ancillaryFeedMedAmt, chickCostAmt, feedCostAmt, medCostAmt, otherFarmAmt, expByCategory, growingFeeAmt, vendorRows, supplierRows, farmExpRows, stockValue, farmRows, accountRows])

  const grandDebit  = useMemo(() => sections.reduce((s, sec) => s + sec.items.reduce((a, i) => a + i.debit,  0), 0), [sections])
  const grandCredit = useMemo(() => sections.reduce((s, sec) => s + sec.items.reduce((a, i) => a + i.credit, 0), 0), [sections])

  // Sequential Sl numbering across all sections
  let slCounter = 0

  return (
    <>
      <style>{PRINT_STYLE}</style>

      <div className="max-w-4xl mx-auto px-4 py-8 space-y-4">

        {/* Controls */}
        <div id="tb-no-print" className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4">
          <div className="flex items-center gap-3 flex-wrap">
            <label className="text-sm font-medium text-gray-700">From:</label>
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" />
            <label className="text-sm font-medium text-gray-700">To:</label>
            <input type="date" value={asOf} onChange={e => setAsOf(e.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" />
            {loading && <span className="text-sm text-indigo-500 animate-pulse">Loading…</span>}
          </div>
          <button onClick={() => window.print()}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-800 text-white text-sm font-semibold hover:bg-gray-700 transition">
            🖨️ Print
          </button>
        </div>

        {/* Trial Balance Table */}
        <div id="tb-print-area" className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">

          {/* Header */}
          <div className="text-center py-4 border-b border-gray-200 px-6">
            <div className="flex items-start justify-between">
              <div className="text-left">
                <p className="text-xl font-extrabold text-gray-900 tracking-wide">{organization?.name || 'Organization'}</p>
                <p className="text-sm text-gray-500">{organization?.business_name || ''}</p>
              </div>
              <div className="border-2 border-gray-800 px-4 py-2 rounded text-sm font-bold text-gray-800 text-center">
                {fyLabel}
              </div>
            </div>
            <p className="text-lg font-bold text-gray-800 mt-3">
              Trial Balance: {new Date(fromDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })} — {new Date(asOf).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })}
            </p>
          </div>

          {/* Table */}
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-gray-800 text-white">
                <th className="text-center py-2.5 px-3 font-bold w-12">Sl</th>
                <th className="text-left py-2.5 px-4 font-bold">Name</th>
                <th className="text-right py-2.5 px-4 font-bold w-36 tabular-nums">Debit</th>
                <th className="text-right py-2.5 px-4 font-bold w-36 tabular-nums">Credit</th>
              </tr>
            </thead>
            <tbody>
              {sections.map((sec, si) => {
                const secDebit  = sec.items.reduce((a, i) => a + i.debit,  0)
                const secCredit = sec.items.reduce((a, i) => a + i.credit, 0)
                return (
                  <>
                    {/* Group code row */}
                    <tr key={`code-${si}`} className="bg-gray-50">
                      <td colSpan={4} className="px-4 py-1.5 text-xs font-bold text-gray-500 tracking-widest">{sec.code}</td>
                    </tr>
                    {/* Group title row */}
                    <tr key={`title-${si}`}>
                      <td colSpan={4} className="px-4 py-1 text-sm font-bold text-gray-800 border-b border-gray-100">{sec.title}</td>
                    </tr>
                    {/* Item rows */}
                    {sec.items.map((item, ii) => {
                      slCounter++
                      const sl = slCounter
                      return (
                        <tr key={`${si}-${ii}`} className="hover:bg-gray-50 border-b border-gray-50">
                          <td className="text-center py-1.5 px-3 text-gray-500">{sl}</td>
                          <td className="py-1.5 px-4 text-gray-700">{item.name}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums text-gray-800">{fmt(item.debit)}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums text-gray-800">{fmt(item.credit)}</td>
                        </tr>
                      )
                    })}
                    {/* Section subtotal row */}
                    <tr key={`sub-${si}`} className="bg-gray-50 border-t border-gray-200">
                      <td colSpan={2}></td>
                      <td className="py-1.5 px-4 text-right font-bold tabular-nums text-gray-900">{fmt(secDebit)}</td>
                      <td className="py-1.5 px-4 text-right font-bold tabular-nums text-gray-900">{fmt(secCredit)}</td>
                    </tr>
                  </>
                )
              })}

              {/* Grand Total */}
              <tr className="bg-gray-800 text-white border-t-2 border-gray-400">
                <td colSpan={2} className="py-3 px-4 font-bold text-sm"></td>
                <td className="py-3 px-4 text-right font-bold tabular-nums text-base">{fmt(grandDebit)}</td>
                <td className="py-3 px-4 text-right font-bold tabular-nums text-base">{fmt(grandCredit)}</td>
              </tr>

              {/* Difference note if books don't balance */}
              {Math.abs(grandDebit - grandCredit) > 0.01 && (
                <tr className="bg-amber-50 border-t border-amber-200">
                  <td colSpan={2} className="py-2 px-4 text-xs text-amber-700 font-medium">
                    Difference (Net Profit / Closing Balance)
                  </td>
                  <td className="py-2 px-4 text-right tabular-nums text-xs font-bold text-amber-700">
                    {grandCredit > grandDebit ? fmt(grandCredit - grandDebit) : ''}
                  </td>
                  <td className="py-2 px-4 text-right tabular-nums text-xs font-bold text-amber-700">
                    {grandDebit > grandCredit ? fmt(grandDebit - grandCredit) : ''}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
