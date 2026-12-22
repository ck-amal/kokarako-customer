-- Trial Balance's Customers/Supplier/Cash/Farm-Accounts sections used to fetch every
-- historical sales/collection/procurement/payment/transaction/growing-fee row since the
-- organization started (paginated client-side) and reduce them in the browser. That grows
-- without bound every month, regardless of data size being small today. These functions move
-- the same arithmetic server-side, returning one row per vendor/supplier/account/farm instead
-- of the full transaction history — same pattern as get_stock_lot_valuation (migration 058).

create or replace function get_vendor_balances(p_organization_id uuid, p_as_of date)
returns table (vendor_id uuid, balance numeric)
language sql stable security definer
as $$
  with sales_amt as (
    -- Matches the app's existing `s.final_amount || s.total_amount` JS fallback exactly:
    -- null OR zero final_amount falls back to total_amount.
    select vendor_id,
      case when final_amount is not null and final_amount <> 0 then final_amount else total_amount end as amt
    from sales
    where organization_id = p_organization_id and status = 'confirmed' and date <= p_as_of and vendor_id is not null
  ),
  combined as (
    select vendor_id, amt from sales_amt
    union all
    select vendor_id, -amount_paid as amt
    from cash_collection
    where organization_id = p_organization_id and date <= p_as_of and vendor_id is not null
  )
  select vendor_id, sum(amt) as balance
  from combined
  group by vendor_id
$$;

create or replace function get_supplier_balances(p_organization_id uuid, p_as_of date)
returns table (supplier_id uuid, balance numeric)
language sql stable security definer
as $$
  with combined as (
    -- procurement.cost is already correctly signed (negative for a return row) — see
    -- ReturnProcurementModal.jsx and the TrialBalance.jsx sign-flip fix from this same session.
    select supplier_id, cost as amt
    from procurement
    where organization_id = p_organization_id and date <= p_as_of and supplier_id is not null
    union all
    select supplier_id, -amount as amt
    from supplier_payments
    where organization_id = p_organization_id and payment_date <= p_as_of and supplier_id is not null
    union all
    select supplier_id, amount as amt
    from expenses
    where organization_id = p_organization_id and supplier_id is not null and date <= p_as_of
  )
  select supplier_id, sum(amt) as balance
  from combined
  group by supplier_id
$$;

create or replace function get_account_balances(p_organization_id uuid, p_as_of date)
returns table (account_id uuid, balance numeric)
language sql stable security definer
as $$
  select account_id,
    sum(case when transaction_type = 'in' then amount when transaction_type = 'out' then -amount else 0 end) as balance
  from transactions
  where organization_id = p_organization_id and transaction_date <= p_as_of and account_id is not null
  group by account_id
$$;

create or replace function get_farm_growing_fee_balances(p_organization_id uuid, p_as_of date)
returns table (farm_id uuid, balance numeric)
language sql stable security definer
as $$
  with combined as (
    select farm_id, total_fee as amt
    from growing_fee_ledger
    -- growing_fee_ledger has no plain date column — the app filters on created_at up to the
    -- end of p_as_of's day (`end + 'T23:59:59Z'`); using an exclusive next-day UTC midnight
    -- bound is equivalent to within a fraction of a second, which no real row will straddle.
    where organization_id = p_organization_id and created_at < (p_as_of + 1)::timestamptz and farm_id is not null
    union all
    select farm_id, -amount as amt
    from growing_fee_advances
    where organization_id = p_organization_id and payment_date <= p_as_of and farm_id is not null
    union all
    select farm_id, -amount as amt
    from growing_fee_payments
    where organization_id = p_organization_id and payment_date <= p_as_of and farm_id is not null
  )
  select farm_id, sum(amt) as balance
  from combined
  group by farm_id
$$;
