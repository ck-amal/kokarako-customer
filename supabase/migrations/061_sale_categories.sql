-- Migration 061: Sale categories for chicken sales
--
-- Chicken is sold in different quality/market tiers (e.g. Al Faham, First
-- Quality, Second Quality). This adds an org-managed lookup table for those
-- categories and a nullable FK on `sales` so each chicken sale can be tagged
-- with one. Nullable at the DB level because `sales` also holds goods sales
-- (which never have a category) and historical chicken sales predate this
-- column — the app enforces "required" for new chicken sales client-side,
-- backed by a NOT VALID check constraint so no new/edited row can skip it.

CREATE TABLE sale_categories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_sale_categories_org_id ON sale_categories (organization_id);

ALTER TABLE sale_categories ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sale_cat_select" ON sale_categories FOR SELECT
  USING (organization_id = get_user_organization_id());

CREATE POLICY "sale_cat_insert" ON sale_categories FOR INSERT
  WITH CHECK (organization_id = get_user_organization_id() AND get_user_role() = ANY (ARRAY['owner','manager']));

CREATE POLICY "sale_cat_update" ON sale_categories FOR UPDATE
  USING (organization_id = get_user_organization_id() AND get_user_role() = ANY (ARRAY['owner','manager']));

CREATE POLICY "sale_cat_delete" ON sale_categories FOR DELETE
  USING (organization_id = get_user_organization_id() AND get_user_role() = 'owner');

-- ── sales.category_id ────────────────────────────────────────────────────────

ALTER TABLE sales ADD COLUMN category_id uuid REFERENCES sale_categories(id);

CREATE INDEX idx_sales_category_id ON sales (category_id);

-- Future-proofing only — doesn't touch existing rows (NOT VALID skips them).
ALTER TABLE sales ADD CONSTRAINT sales_chicken_category_required
  CHECK (sale_type <> 'chicken' OR category_id IS NOT NULL) NOT VALID;

-- ── Starter categories for existing organizations ────────────────────────────
INSERT INTO sale_categories (organization_id, name)
SELECT o.id, c.name
FROM organizations o
CROSS JOIN (VALUES ('Al Faham'), ('First Quality'), ('Second Quality')) AS c(name);
