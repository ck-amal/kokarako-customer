-- Values remaining stock using FIFO/specific-lot procurement cost instead of a moving average.
--
-- Note this deliberately does NOT attribute consumption via distributions.procurement_id /
-- batch_chick_purchases.procurement_id the way getProcurementLots() (src/lib/stockLedger.js)
-- does for its per-lot "remaining" breakdown UI. That attribution can be wrong at the individual
-- lot level in real data (e.g. a lot's recorded quantity edited down after distributions were
-- already linked against it, or a user manually picking a specific lot out of FIFO order),
-- which — if summed lot-by-lot with each lot floored at zero — silently inflates the total value
-- (an over-consumed lot's negative remainder is discarded instead of offsetting an
-- under-consumed lot's surplus elsewhere). Here, the TOTAL remaining quantity per item instead
-- comes from get_stock_balances() (the trusted stock_ledger balance, already correct and used
-- everywhere else), and that single total is depleted across procurement lots in strict
-- chronological order (oldest lot consumed first) purely to decide which lots' cost_per_unit
-- values the remainder — so one lot's bad attribution can't distort the grand total.
CREATE OR REPLACE FUNCTION get_stock_lot_valuation(p_organization_id uuid)
RETURNS TABLE (
  item_name text,
  item_type text,
  unit      text,
  balance   numeric,
  value     numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  WITH balances AS (
    SELECT * FROM get_stock_balances(p_organization_id)
  ),
  proc_returns AS (
    SELECT original_procurement_id, SUM(quantity) AS ret_qty
    FROM procurement
    WHERE organization_id = p_organization_id AND is_return = true AND original_procurement_id IS NOT NULL
    GROUP BY original_procurement_id
  ),
  lots AS (
    SELECT
      p.id, p.item_name, p.type AS item_type, p.unit, p.date, p.cost_per_unit,
      GREATEST(0, p.quantity - COALESCE(pr.ret_qty, 0)) AS net_qty
    FROM procurement p
    LEFT JOIN proc_returns pr ON pr.original_procurement_id = p.id
    WHERE p.organization_id = p_organization_id AND p.is_return = false
  ),
  lots_calc AS (
    SELECT
      id, item_name, item_type, unit, date, cost_per_unit, net_qty,
      SUM(net_qty) OVER (
        PARTITION BY LOWER(TRIM(item_name))
        ORDER BY date, id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS cum_before
    FROM lots
  ),
  total_procured AS (
    SELECT LOWER(TRIM(item_name)) AS key, SUM(net_qty) AS total_net
    FROM lots
    GROUP BY LOWER(TRIM(item_name))
  ),
  joined AS (
    SELECT
      lc.item_name, lc.item_type, lc.unit, lc.cost_per_unit, lc.net_qty, COALESCE(lc.cum_before, 0) AS cum_before,
      -- Total consumed for this item, clamped to [0, total procured] so a ledger balance
      -- anomaly can't push depletion negative or beyond what was ever procured.
      LEAST(tp.total_net, GREATEST(0, tp.total_net - COALESCE(b.balance, 0))) AS total_consumed
    FROM lots_calc lc
    JOIN total_procured tp ON tp.key = LOWER(TRIM(lc.item_name))
    LEFT JOIN balances b ON LOWER(TRIM(b.item_name)) = LOWER(TRIM(lc.item_name))
  )
  SELECT
    MAX(item_name) AS item_name,
    MAX(item_type) AS item_type,
    MAX(unit)      AS unit,
    SUM(net_qty - GREATEST(0, LEAST(net_qty, total_consumed - cum_before))) AS balance,
    SUM((net_qty - GREATEST(0, LEAST(net_qty, total_consumed - cum_before))) * cost_per_unit) AS value
  FROM joined
  GROUP BY LOWER(TRIM(item_name))
  ORDER BY MAX(item_name)
$$;
