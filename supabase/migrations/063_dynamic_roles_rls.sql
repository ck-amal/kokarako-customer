-- ════════════════════════════════════════════════════════════════════════════
-- Dynamic role & permission management (Phase 2 — RLS migration)
--
-- Replaces the hardcoded `get_user_role() = ANY(...)` checks on INSERT/UPDATE/
-- DELETE policies of every "primary" business table with has_permission(key)
-- checks, so access is now driven by the org's roles/role_permissions rather
-- than a fixed 5-value role string. Permission catalog + default grants for
-- the 4 system roles were seeded in 062_dynamic_roles_schema.sql to exactly
-- replicate current behaviour, so this migration changes no default access
-- for any existing user — it only makes that access editable per role.
--
-- NOT migrated (left on legacy get_user_role(), unchanged): attachments,
-- batch_chick_purchases, farm_stock, farm_visit_mortality, stock, stock_ledger,
-- transactions, plans, super_admins, subscription_events. These are internal
-- bookkeeping/side-effect tables never written to directly by a user action —
-- they're always a side effect of one of the primary actions below, which IS
-- fully permissioned. See ROLE_PERMISSIONS.md for the full rationale.
-- ════════════════════════════════════════════════════════════════════════════

-- Farms
DROP POLICY IF EXISTS "farms_insert" ON farms;
CREATE POLICY "farms_insert" ON farms FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('farms.create'));
DROP POLICY IF EXISTS "farms_update" ON farms;
CREATE POLICY "farms_update" ON farms FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('farms.edit'));
DROP POLICY IF EXISTS "farms_delete" ON farms;
CREATE POLICY "farms_delete" ON farms FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('farms.delete'));

-- Batches
DROP POLICY IF EXISTS "batches_insert" ON batches;
CREATE POLICY "batches_insert" ON batches FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('batches.create'));
DROP POLICY IF EXISTS "batches_update" ON batches;
CREATE POLICY "batches_update" ON batches FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('batches.edit'));
DROP POLICY IF EXISTS "batches_delete" ON batches;
CREATE POLICY "batches_delete" ON batches FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('batches.delete'));

-- Distributions
DROP POLICY IF EXISTS "dist_insert" ON distributions;
CREATE POLICY "dist_insert" ON distributions FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('distributions.create'));
DROP POLICY IF EXISTS "dist_update" ON distributions;
CREATE POLICY "dist_update" ON distributions FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('distributions.edit'));
DROP POLICY IF EXISTS "dist_delete" ON distributions;
CREATE POLICY "dist_delete" ON distributions FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('distributions.delete'));

-- Stock Returns (shares the "returns" permission with farm_expense_returns below —
-- StockReturnModal always writes both tables in the same user action)
DROP POLICY IF EXISTS "sr_insert" ON stock_returns;
CREATE POLICY "sr_insert" ON stock_returns FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('returns.create'));
DROP POLICY IF EXISTS "sr_update" ON stock_returns;
CREATE POLICY "sr_update" ON stock_returns FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('returns.edit'));
DROP POLICY IF EXISTS "sr_delete" ON stock_returns;
CREATE POLICY "sr_delete" ON stock_returns FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('returns.delete'));

DROP POLICY IF EXISTS "fer_insert" ON farm_expense_returns;
CREATE POLICY "fer_insert" ON farm_expense_returns FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('returns.create'));
DROP POLICY IF EXISTS "fer_update" ON farm_expense_returns;
CREATE POLICY "fer_update" ON farm_expense_returns FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('returns.edit'));
DROP POLICY IF EXISTS "fer_delete" ON farm_expense_returns;
CREATE POLICY "fer_delete" ON farm_expense_returns FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('returns.delete'));

-- Sales
DROP POLICY IF EXISTS "sales_insert" ON sales;
CREATE POLICY "sales_insert" ON sales FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('sales.create'));
DROP POLICY IF EXISTS "sales_update" ON sales;
CREATE POLICY "sales_update" ON sales FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('sales.edit'));
DROP POLICY IF EXISTS "sales_delete" ON sales;
CREATE POLICY "sales_delete" ON sales FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('sales.delete'));

-- Procurement
DROP POLICY IF EXISTS "proc_insert" ON procurement;
CREATE POLICY "proc_insert" ON procurement FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('procurement.create'));
DROP POLICY IF EXISTS "proc_update" ON procurement;
CREATE POLICY "proc_update" ON procurement FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('procurement.edit'));
DROP POLICY IF EXISTS "proc_delete" ON procurement;
CREATE POLICY "proc_delete" ON procurement FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('procurement.delete'));

-- Expenses (shares the "expenses" permission with farm_expenses — identical role arrays today)
DROP POLICY IF EXISTS "exp_insert" ON expenses;
CREATE POLICY "exp_insert" ON expenses FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('expenses.create'));
DROP POLICY IF EXISTS "exp_update" ON expenses;
CREATE POLICY "exp_update" ON expenses FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('expenses.edit'));
DROP POLICY IF EXISTS "exp_delete" ON expenses;
CREATE POLICY "exp_delete" ON expenses FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('expenses.delete'));

DROP POLICY IF EXISTS "fe_insert" ON farm_expenses;
CREATE POLICY "fe_insert" ON farm_expenses FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('expenses.create'));
DROP POLICY IF EXISTS "fe_update" ON farm_expenses;
CREATE POLICY "fe_update" ON farm_expenses FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('expenses.edit'));
DROP POLICY IF EXISTS "fe_delete" ON farm_expenses;
CREATE POLICY "fe_delete" ON farm_expenses FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('expenses.delete'));

-- Growing Fees (ledger / advances / payments share one "growing_fees" permission)
DROP POLICY IF EXISTS "gfl_insert" ON growing_fee_ledger;
CREATE POLICY "gfl_insert" ON growing_fee_ledger FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('growing_fees.create'));
DROP POLICY IF EXISTS "gfl_update" ON growing_fee_ledger;
CREATE POLICY "gfl_update" ON growing_fee_ledger FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.edit'));
DROP POLICY IF EXISTS "gfl_delete" ON growing_fee_ledger;
CREATE POLICY "gfl_delete" ON growing_fee_ledger FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.delete'));

DROP POLICY IF EXISTS "gfa_insert" ON growing_fee_advances;
CREATE POLICY "gfa_insert" ON growing_fee_advances FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('growing_fees.create'));
DROP POLICY IF EXISTS "gfa_update" ON growing_fee_advances;
CREATE POLICY "gfa_update" ON growing_fee_advances FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.edit'));
DROP POLICY IF EXISTS "gfa_delete" ON growing_fee_advances;
CREATE POLICY "gfa_delete" ON growing_fee_advances FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.delete'));

DROP POLICY IF EXISTS "gfp_insert" ON growing_fee_payments;
CREATE POLICY "gfp_insert" ON growing_fee_payments FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('growing_fees.create'));
DROP POLICY IF EXISTS "gfp_update" ON growing_fee_payments;
CREATE POLICY "gfp_update" ON growing_fee_payments FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.edit'));
DROP POLICY IF EXISTS "gfp_delete" ON growing_fee_payments;
CREATE POLICY "gfp_delete" ON growing_fee_payments FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('growing_fees.delete'));

-- Growing Fee Config (org-level fee structure — its own Settings permission)
DROP POLICY IF EXISTS "gfc_insert" ON growing_fee_config;
CREATE POLICY "gfc_insert" ON growing_fee_config FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('settings.growing_fee_config'));
DROP POLICY IF EXISTS "gfc_update" ON growing_fee_config;
CREATE POLICY "gfc_update" ON growing_fee_config FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('settings.growing_fee_config'));
DROP POLICY IF EXISTS "gfc_delete" ON growing_fee_config;
CREATE POLICY "gfc_delete" ON growing_fee_config FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('settings.growing_fee_config'));

-- Catalog (items / item_types / sale_categories share one "catalog" permission)
DROP POLICY IF EXISTS "items_insert" ON items;
CREATE POLICY "items_insert" ON items FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('catalog.create'));
DROP POLICY IF EXISTS "items_update" ON items;
CREATE POLICY "items_update" ON items FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('catalog.edit'));
DROP POLICY IF EXISTS "items_delete" ON items;
CREATE POLICY "items_delete" ON items FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('catalog.delete'));

DROP POLICY IF EXISTS "it_insert" ON item_types;
CREATE POLICY "it_insert" ON item_types FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('catalog.create'));
DROP POLICY IF EXISTS "it_update" ON item_types;
CREATE POLICY "it_update" ON item_types FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('catalog.edit'));
DROP POLICY IF EXISTS "it_delete" ON item_types;
CREATE POLICY "it_delete" ON item_types FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('catalog.delete'));

DROP POLICY IF EXISTS "sale_cat_insert" ON sale_categories;
CREATE POLICY "sale_cat_insert" ON sale_categories FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('catalog.create'));
DROP POLICY IF EXISTS "sale_cat_update" ON sale_categories;
CREATE POLICY "sale_cat_update" ON sale_categories FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('catalog.edit'));
DROP POLICY IF EXISTS "sale_cat_delete" ON sale_categories;
CREATE POLICY "sale_cat_delete" ON sale_categories FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('catalog.delete'));

-- Contacts (contacts / vendors / suppliers share one "contacts" permission)
DROP POLICY IF EXISTS "contacts_insert" ON contacts;
CREATE POLICY "contacts_insert" ON contacts FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('contacts.create'));
DROP POLICY IF EXISTS "contacts_update" ON contacts;
CREATE POLICY "contacts_update" ON contacts FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('contacts.edit'));
DROP POLICY IF EXISTS "contacts_delete" ON contacts;
CREATE POLICY "contacts_delete" ON contacts FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('contacts.delete'));

DROP POLICY IF EXISTS "vendors_insert" ON vendors;
CREATE POLICY "vendors_insert" ON vendors FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('contacts.create'));
DROP POLICY IF EXISTS "vendors_update" ON vendors;
CREATE POLICY "vendors_update" ON vendors FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('contacts.edit'));
DROP POLICY IF EXISTS "vendors_delete" ON vendors;
CREATE POLICY "vendors_delete" ON vendors FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('contacts.delete'));

DROP POLICY IF EXISTS "sup_insert" ON suppliers;
CREATE POLICY "sup_insert" ON suppliers FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('contacts.create'));
DROP POLICY IF EXISTS "sup_update" ON suppliers;
CREATE POLICY "sup_update" ON suppliers FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('contacts.edit'));
DROP POLICY IF EXISTS "sup_delete" ON suppliers;
CREATE POLICY "sup_delete" ON suppliers FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('contacts.delete'));

-- Supplier Payments
DROP POLICY IF EXISTS "sp_insert" ON supplier_payments;
CREATE POLICY "sp_insert" ON supplier_payments FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('supplier_payments.create'));
DROP POLICY IF EXISTS "sp_update" ON supplier_payments;
CREATE POLICY "sp_update" ON supplier_payments FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('supplier_payments.edit'));
DROP POLICY IF EXISTS "sp_delete" ON supplier_payments;
CREATE POLICY "sp_delete" ON supplier_payments FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('supplier_payments.delete'));

-- Cash Collection (self-service OR clauses for the collector's own pending entry are preserved)
DROP POLICY IF EXISTS "cc_insert" ON cash_collection;
CREATE POLICY "cc_insert" ON cash_collection FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('cash_collection.create'));
DROP POLICY IF EXISTS "cc_update" ON cash_collection;
CREATE POLICY "cc_update" ON cash_collection FOR UPDATE USING (
  organization_id = get_user_organization_id()
  AND (((collected_by_id = (SELECT auth.uid())) AND status = 'pending') OR has_permission('cash_collection.edit'))
);
DROP POLICY IF EXISTS "cc_delete" ON cash_collection;
CREATE POLICY "cc_delete" ON cash_collection FOR DELETE USING (
  organization_id = get_user_organization_id()
  AND (((collected_by_id = (SELECT auth.uid())) AND status = 'pending') OR has_permission('cash_collection.delete'))
);

-- Accounts
DROP POLICY IF EXISTS "acc_insert" ON accounts;
CREATE POLICY "acc_insert" ON accounts FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('accounts.create'));
DROP POLICY IF EXISTS "acc_update" ON accounts;
CREATE POLICY "acc_update" ON accounts FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('accounts.edit'));
DROP POLICY IF EXISTS "acc_delete" ON accounts;
CREATE POLICY "acc_delete" ON accounts FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('accounts.delete'));

-- Farm Visits (insert previously had NO role restriction at all — this is a
-- deliberate tightening to owner/manager/farm_supervisor by default, matching
-- who could already update a visit; see ROLE_PERMISSIONS.md)
DROP POLICY IF EXISTS "farm_visits_insert" ON farm_visits;
CREATE POLICY "farm_visits_insert" ON farm_visits FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('visits.create'));
DROP POLICY IF EXISTS "farm_visits_update" ON farm_visits;
CREATE POLICY "farm_visits_update" ON farm_visits FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('visits.edit'));
DROP POLICY IF EXISTS "farm_visits_delete" ON farm_visits;
CREATE POLICY "farm_visits_delete" ON farm_visits FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('visits.delete'));

-- Organization profile (business name/address/phone)
DROP POLICY IF EXISTS "org_update" ON organizations;
CREATE POLICY "org_update" ON organizations FOR UPDATE USING (id = get_user_organization_id() AND has_permission('settings.organization'));

-- Team management
DROP POLICY IF EXISTS "ou_update" ON organization_users;
CREATE POLICY "ou_update" ON organization_users FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('team.manage'));

DROP POLICY IF EXISTS "inv_insert" ON invitations;
CREATE POLICY "inv_insert" ON invitations FOR INSERT WITH CHECK (organization_id = get_user_organization_id() AND has_permission('team.manage'));
DROP POLICY IF EXISTS "inv_update" ON invitations;
CREATE POLICY "inv_update" ON invitations FOR UPDATE USING (organization_id = get_user_organization_id() AND has_permission('team.manage'));
DROP POLICY IF EXISTS "inv_delete" ON invitations;
CREATE POLICY "inv_delete" ON invitations FOR DELETE USING (organization_id = get_user_organization_id() AND has_permission('team.manage'));
