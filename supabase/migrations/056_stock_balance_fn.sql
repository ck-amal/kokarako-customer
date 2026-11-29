-- Aggregate stock balances server-side to avoid Supabase 1000-row API limit
-- when fetching raw stock_ledger rows on the client.
--
-- Groups by LOWER(TRIM(item_name)) only (matching the original client-side
-- grouping logic), NOT by unit/item_type, because the same item_name can
-- have inconsistent unit/item_type recorded across entries (data quality
-- issue, e.g. "birds" vs "Number" for the same chick brand). Grouping by
-- unit as well would split one item's history into multiple phantom rows
-- with incorrect balances. The displayed item_name/item_type/unit come
-- from the most recently dated entry for that key, while totals are
-- summed across ALL entries regardless of unit.

CREATE OR REPLACE FUNCTION get_stock_balances(p_organization_id uuid)
RETURNS TABLE (
  item_name  text,
  item_type  text,
  unit       text,
  total_in   numeric,
  total_out  numeric,
  balance    numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  WITH keyed AS (
    SELECT
      LOWER(TRIM(item_name)) AS key,
      item_name,
      item_type,
      unit,
      change_type,
      quantity,
      ROW_NUMBER() OVER (PARTITION BY LOWER(TRIM(item_name)) ORDER BY date DESC, created_at DESC) AS rn
    FROM stock_ledger
    WHERE organization_id = p_organization_id
  )
  SELECT
    MAX(item_name) FILTER (WHERE rn = 1) AS item_name,
    MAX(item_type) FILTER (WHERE rn = 1) AS item_type,
    MAX(unit)      FILTER (WHERE rn = 1) AS unit,
    SUM(CASE WHEN change_type = 'in'  THEN quantity ELSE 0 END) AS total_in,
    SUM(CASE WHEN change_type = 'out' THEN quantity ELSE 0 END) AS total_out,
    SUM(CASE WHEN change_type = 'in'  THEN quantity ELSE -quantity END) AS balance
  FROM keyed
  GROUP BY key
  ORDER BY MAX(item_name) FILTER (WHERE rn = 1);
$$;
