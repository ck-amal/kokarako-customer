-- Aggregate stock balances server-side to avoid Supabase 1000-row API limit
-- when fetching raw stock_ledger rows on the client.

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
  SELECT
    item_name,
    item_type,
    unit,
    SUM(CASE WHEN change_type = 'in'  THEN quantity ELSE 0 END) AS total_in,
    SUM(CASE WHEN change_type = 'out' THEN quantity ELSE 0 END) AS total_out,
    SUM(CASE WHEN change_type = 'in'  THEN quantity ELSE -quantity END) AS balance
  FROM stock_ledger
  WHERE organization_id = p_organization_id
  GROUP BY item_name, item_type, unit
  ORDER BY item_name;
$$;
