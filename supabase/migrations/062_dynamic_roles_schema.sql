-- ════════════════════════════════════════════════════════════════════════════
-- Dynamic role & permission management (Phase 1 — schema, catalog, functions)
--
--   permissions       — global catalog of every action & menu in the app
--   roles             — org-scoped, fully dynamic; 4 system roles seeded per org
--   role_permissions  — which permissions a role grants
--   organization_users.role_id / invitations.role_id — link to the new roles
--
-- Design: each role still carries a `base_role` (owner/manager/farm_supervisor/
-- accountant/viewer). That value keeps flowing into the legacy
-- organization_users.role text column (via trigger), so every RLS policy and
-- frontend check that existed before this migration keeps working exactly as
-- it did. The new role_permissions table is additive: it drives (a) RLS on
-- the "primary" business tables migrated in 063_dynamic_roles_rls.sql, and
-- (b) menu/page visibility in the frontend, both via has_permission().
-- ════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text NOT NULL UNIQUE,
  label       text NOT NULL,
  category    text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('action','menu')),
  description text,
  sort_order  integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS roles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL,
  description     text,
  base_role       text NOT NULL CHECK (base_role IN ('owner','manager','farm_supervisor','accountant','viewer')),
  is_system       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);
CREATE INDEX IF NOT EXISTS idx_roles_org_id ON roles (organization_id);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role_id ON role_permissions (role_id);

ALTER TABLE organization_users ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES roles(id);
ALTER TABLE invitations        ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES roles(id);
CREATE INDEX IF NOT EXISTS idx_organization_users_role_id ON organization_users (role_id);

-- Keep the legacy `role` text column in sync with whatever role_id now points
-- at, so every pre-existing RLS policy and the AuthContext booleans keep
-- working unchanged, for system AND custom roles alike.
CREATE OR REPLACE FUNCTION public.sync_organization_user_base_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.role_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.role_id IS DISTINCT FROM OLD.role_id) THEN
    SELECT base_role INTO NEW.role FROM roles WHERE id = NEW.role_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_ou_base_role ON organization_users;
CREATE TRIGGER trg_sync_ou_base_role
  BEFORE INSERT OR UPDATE OF role_id ON organization_users
  FOR EACH ROW EXECUTE FUNCTION sync_organization_user_base_role();

-- ── has_permission() ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.has_permission(p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
  v_role_id uuid;
  v_found   boolean;
BEGIN
  v_user_id := (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid;
  IF v_user_id IS NULL THEN RETURN false; END IF;

  v_org_id := get_user_organization_id();
  IF v_org_id IS NULL THEN RETURN false; END IF;

  SELECT role_id INTO v_role_id
  FROM organization_users
  WHERE user_id = v_user_id AND organization_id = v_org_id AND is_active = true;

  IF v_role_id IS NULL THEN RETURN false; END IF;

  SELECT EXISTS (
    SELECT 1 FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    WHERE rp.role_id = v_role_id AND p.key = p_key
  ) INTO v_found;

  RETURN COALESCE(v_found, false);
END;
$function$;

-- Bulk variant used by the frontend to fetch the whole permission set in one
-- round trip instead of one call per key.
CREATE OR REPLACE FUNCTION public.get_my_permissions()
 RETURNS TABLE (key text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
  v_role_id uuid;
BEGIN
  v_user_id := (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid;
  IF v_user_id IS NULL THEN RETURN; END IF;

  v_org_id := get_user_organization_id();
  IF v_org_id IS NULL THEN RETURN; END IF;

  SELECT ou.role_id INTO v_role_id
  FROM organization_users ou
  WHERE ou.user_id = v_user_id AND ou.organization_id = v_org_id AND ou.is_active = true;

  IF v_role_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    SELECT p.key FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    WHERE rp.role_id = v_role_id;
END;
$function$;

-- ── RLS for the new tables themselves ────────────────────────────────────────
ALTER TABLE permissions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles            ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "permissions_select" ON permissions FOR SELECT USING (true);

CREATE POLICY "roles_select" ON roles FOR SELECT
  USING (organization_id = get_user_organization_id());
CREATE POLICY "roles_insert" ON roles FOR INSERT
  WITH CHECK (organization_id = get_user_organization_id() AND has_permission('roles.manage'));
CREATE POLICY "roles_update" ON roles FOR UPDATE
  USING (organization_id = get_user_organization_id() AND has_permission('roles.manage'));
CREATE POLICY "roles_delete" ON roles FOR DELETE
  USING (organization_id = get_user_organization_id() AND has_permission('roles.manage') AND is_system = false);

CREATE POLICY "role_permissions_select" ON role_permissions FOR SELECT
  USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id AND r.organization_id = get_user_organization_id()));
CREATE POLICY "role_permissions_insert" ON role_permissions FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id AND r.organization_id = get_user_organization_id()) AND has_permission('roles.manage'));
CREATE POLICY "role_permissions_delete" ON role_permissions FOR DELETE
  USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id AND r.organization_id = get_user_organization_id()) AND has_permission('roles.manage'));

-- ── Permission catalog ────────────────────────────────────────────────────────
INSERT INTO permissions (key, label, category, kind, description, sort_order) VALUES
  -- Menus & pages
  ('menu.dashboard',        'Dashboard',            'Menus & Pages', 'menu', 'See the dashboard overview',              10),
  ('menu.farms',            'Farms',                'Menus & Pages', 'menu', 'See the Farms list & detail pages',       20),
  ('menu.batches',          'Batches',              'Menus & Pages', 'menu', 'See the Batches list & detail pages',     30),
  ('menu.sales',            'Sales',                'Menus & Pages', 'menu', 'See the Sales page',                      40),
  ('menu.cash_collection',  'Cash Collection',      'Menus & Pages', 'menu', 'See the Cash Collection page',            50),
  ('menu.expenses',         'Expenses',             'Menus & Pages', 'menu', 'See the Expenses page',                   60),
  ('menu.growing_fees',     'Growing Fees',         'Menus & Pages', 'menu', 'See the Growing Fees page',               70),
  ('menu.assets',           'Fixed Assets',         'Menus & Pages', 'menu', 'See the Fixed Assets page',               80),
  ('menu.visits',           'Farm Visits',          'Menus & Pages', 'menu', 'See the Farm Visits page',                90),
  ('menu.stock',            'Stock',                'Menus & Pages', 'menu', 'See the Stock page',                     100),
  ('menu.procurement',      'Procurement',          'Menus & Pages', 'menu', 'See the Procurement page',               110),
  ('menu.vendors',          'Vendors',              'Menus & Pages', 'menu', 'See the Vendors directory',              120),
  ('menu.suppliers',        'Suppliers',            'Menus & Pages', 'menu', 'See the Suppliers directory',            130),
  ('menu.accounts',         'Cash & Bank',          'Menus & Pages', 'menu', 'See the Cash & Bank accounts page',      140),
  ('menu.reports_pl',       'P&L Report',           'Menus & Pages', 'menu', 'See the Profit & Loss report',           150),
  ('menu.reports_fcr',      'FCR Report',           'Menus & Pages', 'menu', 'See the FCR report',                     160),
  ('menu.trial_balance',    'Trial Balance',        'Menus & Pages', 'menu', 'See the Trial Balance report',           170),
  ('menu.catalog_settings', 'Item Catalog',         'Menus & Pages', 'menu', 'See Item Catalog settings',              180),
  ('menu.growing_fee_config','Growing Fee Config',  'Menus & Pages', 'menu', 'See Growing Fee configuration settings', 190),
  ('menu.roles',            'Roles & Permissions',  'Menus & Pages', 'menu', 'See the Roles & Permissions settings page', 200),
  ('menu.team',             'Team',                 'Menus & Pages', 'menu', 'See the Team settings tab',              210),

  -- Farms
  ('farms.create', 'Create', 'Farms', 'action', 'Add a new farm', 300),
  ('farms.edit',   'Edit',   'Farms', 'action', 'Edit an existing farm', 301),
  ('farms.delete', 'Delete', 'Farms', 'action', 'Delete a farm', 302),

  -- Batches
  ('batches.create', 'Create', 'Batches', 'action', 'Start a new batch', 310),
  ('batches.edit',   'Edit',   'Batches', 'action', 'Edit an existing batch', 311),
  ('batches.delete', 'Delete', 'Batches', 'action', 'Delete a batch', 312),

  -- Distributions
  ('distributions.create', 'Create', 'Distributions', 'action', 'Record feed/medicine distributed to a batch', 320),
  ('distributions.edit',   'Edit',   'Distributions', 'action', 'Edit a distribution record', 321),
  ('distributions.delete', 'Delete', 'Distributions', 'action', 'Delete a distribution record', 322),

  -- Stock Returns
  ('returns.create', 'Create', 'Stock Returns', 'action', 'Return distributed stock back to the warehouse', 330),
  ('returns.edit',   'Edit',   'Stock Returns', 'action', 'Edit a stock return', 331),
  ('returns.delete', 'Delete', 'Stock Returns', 'action', 'Delete a stock return', 332),

  -- Sales
  ('sales.create', 'Create', 'Sales', 'action', 'Record a chicken or goods sale', 340),
  ('sales.edit',   'Edit',   'Sales', 'action', 'Edit a sale', 341),
  ('sales.delete', 'Delete', 'Sales', 'action', 'Delete a sale', 342),

  -- Procurement
  ('procurement.create', 'Create', 'Procurement', 'action', 'Record a new procurement / purchase', 350),
  ('procurement.edit',   'Edit',   'Procurement', 'action', 'Edit a procurement record', 351),
  ('procurement.delete', 'Delete', 'Procurement', 'action', 'Delete a procurement record', 352),

  -- Expenses
  ('expenses.create', 'Create', 'Expenses', 'action', 'Record a general or farm expense', 360),
  ('expenses.edit',   'Edit',   'Expenses', 'action', 'Edit an expense', 361),
  ('expenses.delete', 'Delete', 'Expenses', 'action', 'Delete an expense', 362),

  -- Growing Fees
  ('growing_fees.create', 'Create', 'Growing Fees', 'action', 'Record a growing-fee ledger entry, advance or payment', 370),
  ('growing_fees.edit',   'Edit',   'Growing Fees', 'action', 'Edit a growing-fee ledger entry, advance or payment', 371),
  ('growing_fees.delete', 'Delete', 'Growing Fees', 'action', 'Delete a growing-fee ledger entry, advance or payment', 372),

  -- Catalog
  ('catalog.create', 'Create', 'Catalog', 'action', 'Add an item, item type or sale category', 380),
  ('catalog.edit',   'Edit',   'Catalog', 'action', 'Edit an item, item type or sale category', 381),
  ('catalog.delete', 'Delete', 'Catalog', 'action', 'Delete an item, item type or sale category', 382),

  -- Contacts
  ('contacts.create', 'Create', 'Contacts', 'action', 'Add a vendor / supplier / contact', 390),
  ('contacts.edit',   'Edit',   'Contacts', 'action', 'Edit a vendor / supplier / contact', 391),
  ('contacts.delete', 'Delete', 'Contacts', 'action', 'Delete a vendor / supplier / contact', 392),

  -- Supplier Payments
  ('supplier_payments.create', 'Create', 'Supplier Payments', 'action', 'Record a payment to a supplier', 400),
  ('supplier_payments.edit',   'Edit',   'Supplier Payments', 'action', 'Edit a supplier payment', 401),
  ('supplier_payments.delete', 'Delete', 'Supplier Payments', 'action', 'Delete a supplier payment', 402),

  -- Cash Collection
  ('cash_collection.create', 'Create', 'Cash Collection', 'action', 'Record a cash collection', 410),
  ('cash_collection.edit',   'Edit',   'Cash Collection', 'action', 'Approve / edit a cash collection', 411),
  ('cash_collection.delete', 'Delete', 'Cash Collection', 'action', 'Delete a cash collection', 412),

  -- Accounts
  ('accounts.create', 'Create', 'Cash & Bank Accounts', 'action', 'Add a cash/bank account', 420),
  ('accounts.edit',   'Edit',   'Cash & Bank Accounts', 'action', 'Edit a cash/bank account', 421),
  ('accounts.delete', 'Delete', 'Cash & Bank Accounts', 'action', 'Delete a cash/bank account', 422),

  -- Farm Visits
  ('visits.create', 'Create', 'Farm Visits', 'action', 'Log a farm visit', 430),
  ('visits.edit',   'Edit',   'Farm Visits', 'action', 'Edit a farm visit', 431),
  ('visits.delete', 'Delete', 'Farm Visits', 'action', 'Delete a farm visit', 432),

  -- Settings & administration
  ('settings.organization',      'Edit organization profile', 'Settings & Admin', 'action', 'Edit the organization''s name/address/phone', 440),
  ('settings.growing_fee_config','Configure growing fees',    'Settings & Admin', 'action', 'Edit the growing-fee rate configuration', 441),
  ('team.manage',                'Manage team',               'Settings & Admin', 'action', 'Invite, deactivate or change the role of team members', 442),
  ('roles.manage',                'Manage roles & permissions','Settings & Admin', 'action', 'Create, edit and delete roles and their permissions', 443)
ON CONFLICT (key) DO NOTHING;

-- ── seed_org_roles() — creates/refreshes the 4 system roles for one org ──────
CREATE OR REPLACE FUNCTION public.seed_org_roles(p_org_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_owner_id      uuid;
  v_manager_id    uuid;
  v_accountant_id uuid;
  v_fs_id         uuid;
BEGIN
  INSERT INTO roles (organization_id, name, description, base_role, is_system)
  VALUES (p_org_id, 'Owner', 'Full access to everything, including billing, team and role management.', 'owner', true)
  ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_owner_id;

  INSERT INTO roles (organization_id, name, description, base_role, is_system)
  VALUES (p_org_id, 'Manager', 'Full day-to-day operational access. Cannot delete records, manage the team, or change roles.', 'manager', true)
  ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_manager_id;

  INSERT INTO roles (organization_id, name, description, base_role, is_system)
  VALUES (p_org_id, 'Accountant', 'Read-only access to all financial data, plus cash-collection approvals.', 'accountant', true)
  ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_accountant_id;

  INSERT INTO roles (organization_id, name, description, base_role, is_system)
  VALUES (p_org_id, 'Farm Supervisor', 'Can record distributions, sales and expenses at the farm. No financial visibility.', 'farm_supervisor', true)
  ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_fs_id;

  -- Owner — every permission in the catalog
  INSERT INTO role_permissions (role_id, permission_id)
  SELECT v_owner_id, id FROM permissions
  ON CONFLICT DO NOTHING;

  -- Manager
  INSERT INTO role_permissions (role_id, permission_id)
  SELECT v_manager_id, id FROM permissions WHERE key = ANY(ARRAY[
    'menu.dashboard','menu.farms','menu.batches','menu.sales','menu.cash_collection','menu.expenses',
    'menu.growing_fees','menu.assets','menu.visits','menu.stock','menu.procurement','menu.vendors',
    'menu.suppliers','menu.accounts','menu.reports_pl','menu.reports_fcr','menu.trial_balance','menu.catalog_settings',
    'farms.create','farms.edit','batches.create','batches.edit',
    'distributions.create','distributions.edit','returns.create','returns.edit',
    'sales.create','sales.edit','procurement.create','procurement.edit',
    'expenses.create','expenses.edit','growing_fees.create','growing_fees.edit',
    'catalog.create','catalog.edit','contacts.create','contacts.edit',
    'supplier_payments.create','supplier_payments.edit','cash_collection.create',
    'accounts.create','accounts.edit','visits.create','visits.edit'
  ])
  ON CONFLICT DO NOTHING;

  -- Accountant
  INSERT INTO role_permissions (role_id, permission_id)
  SELECT v_accountant_id, id FROM permissions WHERE key = ANY(ARRAY[
    'menu.dashboard','menu.farms','menu.batches','menu.sales','menu.cash_collection','menu.expenses',
    'menu.growing_fees','menu.assets','menu.stock','menu.accounts','menu.reports_pl','menu.reports_fcr','menu.trial_balance',
    'cash_collection.create','cash_collection.edit'
  ])
  ON CONFLICT DO NOTHING;

  -- Farm Supervisor
  INSERT INTO role_permissions (role_id, permission_id)
  SELECT v_fs_id, id FROM permissions WHERE key = ANY(ARRAY[
    'menu.dashboard','menu.farms','menu.batches','menu.sales','menu.stock',
    'distributions.create','distributions.edit','sales.create','expenses.create','returns.create'
  ])
  ON CONFLICT DO NOTHING;
END;
$function$;

-- ── Backfill: seed roles for every existing org, then point each member at
--    the system role matching their current legacy role ──────────────────────
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT id FROM organizations LOOP
    PERFORM seed_org_roles(r.id);
  END LOOP;
END $$;

UPDATE organization_users ou
SET role_id = r.id
FROM roles r
WHERE ou.role_id IS NULL
  AND r.organization_id = ou.organization_id
  AND r.base_role = ou.role
  AND r.is_system = true;

-- Any organization_users row whose legacy role has no matching system role
-- (e.g. a stray 'viewer') gets a one-off Viewer role so nobody loses access.
DO $$
DECLARE
  r record;
  v_role_id uuid;
BEGIN
  FOR r IN SELECT * FROM organization_users WHERE role_id IS NULL LOOP
    INSERT INTO roles (organization_id, name, description, base_role, is_system)
    VALUES (r.organization_id, 'Viewer', 'Read-only access to everything.', 'viewer', true)
    ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
    RETURNING id INTO v_role_id;

    INSERT INTO role_permissions (role_id, permission_id)
    SELECT v_role_id, id FROM permissions WHERE key LIKE 'menu.%'
      AND key IN ('menu.dashboard','menu.farms','menu.batches','menu.sales','menu.cash_collection','menu.expenses',
                  'menu.growing_fees','menu.assets','menu.stock','menu.accounts','menu.reports_pl','menu.reports_fcr','menu.trial_balance')
    ON CONFLICT DO NOTHING;

    UPDATE organization_users SET role_id = v_role_id WHERE id = r.id;
  END LOOP;
END $$;

-- ── Wire role seeding + assignment into org creation & invitation acceptance ─
CREATE OR REPLACE FUNCTION public.create_organization(p_name text, p_user_id uuid, p_phone text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_org_id   uuid;
  v_owner_id uuid;
BEGIN
  INSERT INTO organizations (name, phone)
  VALUES (p_name, NULLIF(p_phone, ''))
  RETURNING id INTO v_org_id;

  PERFORM seed_org_roles(v_org_id);
  SELECT id INTO v_owner_id FROM roles WHERE organization_id = v_org_id AND base_role = 'owner' AND is_system = true;

  INSERT INTO organization_users (organization_id, user_id, role, role_id, is_active)
  VALUES (v_org_id, p_user_id, 'owner', v_owner_id, true);

  -- Seed Feed, Medicine, and Chick item types for the new org
  PERFORM seed_system_item_types(v_org_id);

  RETURN v_org_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.accept_invitation(p_token text, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_phone text;
  inv     record;
  v_role_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('error', 'You must be signed in to accept an invitation.');
  END IF;

  -- 1. Look up the invitation by token
  SELECT id, organization_id, phone, role, role_id, expires_at, accepted_at
    INTO inv
    FROM invitations
   WHERE token = p_token;

  IF inv.id IS NULL THEN
    RETURN jsonb_build_object('error', 'This invitation code is invalid.');
  END IF;
  IF inv.accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'This invitation has already been used.');
  END IF;
  IF inv.expires_at < now() THEN
    RETURN jsonb_build_object('error', 'This invitation has expired.');
  END IF;

  -- 2. The signed-in phone must match the invited phone.
  --    Stops a logged-in user from claiming someone else's invitation.
  SELECT phone INTO v_phone FROM auth.users WHERE id = v_uid;

  IF inv.phone IS NOT NULL AND v_phone IS DISTINCT FROM inv.phone THEN
    RETURN jsonb_build_object(
      'error',
      'This invitation is for a different phone number. Please sign in with the number this invitation was sent to.'
    );
  END IF;

  -- Fall back to the matching system role if the invitation predates role_id
  v_role_id := inv.role_id;
  IF v_role_id IS NULL THEN
    SELECT id INTO v_role_id FROM roles
    WHERE organization_id = inv.organization_id AND base_role = inv.role AND is_system = true
    LIMIT 1;
  END IF;

  -- 3. Add — or re-activate — the membership for the org.
  IF EXISTS (
    SELECT 1 FROM organization_users
     WHERE organization_id = inv.organization_id AND user_id = v_uid
  ) THEN
    UPDATE organization_users
       SET role = inv.role, role_id = v_role_id, is_active = true, joined_at = now()
     WHERE organization_id = inv.organization_id AND user_id = v_uid;
  ELSE
    INSERT INTO organization_users (organization_id, user_id, role, role_id, is_active, joined_at)
    VALUES (inv.organization_id, v_uid, inv.role, v_role_id, true, now());
  END IF;

  -- 4. Consume the invitation
  UPDATE invitations SET accepted_at = now() WHERE id = inv.id;

  RETURN jsonb_build_object('success', true, 'organization_id', inv.organization_id);
END;
$function$;
