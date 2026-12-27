# Dynamic Roles & Permissions

Built first on UAT only (`khbuypzugydxvejjcoam`), then rolled out to
production (`thekzwqdjlfssjshffto`) and deployed to `app.kokarako.com`. This
document explains what was built, why it was built that way, and what's left
for a deliberate follow-up.

## Rolling out to production — what was different from UAT

Before applying anything to production, its actual `pg_policies` were read
fresh rather than assumed to match UAT, since the two have drifted before.
Two real differences turned up:

- **`growing_fee_payments`** (all of insert/update/delete) and
  **`farm_visits`** (update/delete only) were open to *any* org member in
  production — not restricted to owner/manager the way UAT, and every other
  table, already was. This looks like a historical gap (these two simply
  never got the same restriction the rest of the schema has) rather than a
  deliberate choice.
- Production also has a working **`fixed_assets`** table that doesn't exist
  in UAT at all — so `FixedAssets.jsx` staying on the legacy `base_role`
  tier is a bigger exclusion on production than it looked from UAT, though
  still the correct call (no `assets.*` permission domain exists yet).

Flagged to the user before touching anything; the decision was to tighten
`growing_fee_payments` and `farm_visits` to match the rest of the app (owner-
only delete, owner+manager edit) rather than leave the gap in place. Verified
against production's real data (5 organizations, 7 users: 6 Owner, 1
Manager) before and after — the one real Manager account keeps create/edit
on both, loses only delete, exactly like every other table already works for
them.

## What you asked for, in one paragraph

A role system where an organisation can create roles freely, pick exactly
which permissions each role has, with Owner / Manager / Accountant / Farm
Supervisor pre-created for every organisation; every action in the app
(adding a distribution, deleting a sale, etc.) and every menu/page is gated
by a permission; and a clean UI to manage it all. All of that is built and
working end-to-end — including real enforcement in the database, not just a
hidden button in the UI.

## The data model

Four new tables, plus two columns on existing tables:

| Table | Purpose |
|---|---|
| `permissions` | Global catalog of every permission that exists in the app — 46 actions + 21 menus/pages, 67 total. Not org-scoped; every organisation shares the same catalog of *possible* permissions. |
| `roles` | Org-scoped. `name`, `description`, `base_role`, `is_system`. Every organisation gets its own copies of 4 rows (Owner/Manager/Accountant/Farm Supervisor) on creation — they are **not** shared rows, so editing one organisation's "Manager" role never touches another's. |
| `role_permissions` | Which permissions a role grants. `(role_id, permission_id)`. This is the table the Roles & Permissions screen edits. |
| `organization_users.role_id` / `invitations.role_id` | New nullable FK column linking a team member (or a pending invite) to a row in `roles`. |

### The "base_role" compromise — read this first

Before this feature, every access-control check in the app (RLS policies and
the five `canEdit`/`canDelete`/`canViewFinancials`/`canRecordOperations`/
`canManageUsers` booleans used across ~19 page components) was driven by one
hardcoded string: `organization_users.role`, constrained to `owner`,
`manager`, `farm_supervisor`, `accountant`, `viewer`.

Rewriting all of that to be permission-driven in one night — across every
page component, every RLS policy on every table, with no one available to
test it live — was too large and too risky to do safely. So the design
keeps **two tiers** instead:

1. **`base_role`** — every role (system or custom) still declares one of the
   5 legacy archetypes. A trigger (`sync_organization_user_base_role`) keeps
   `organization_users.role` in sync with whatever role a member is assigned,
   so every pre-existing RLS policy and all 19 existing page components keep
   working exactly as before, with zero code changes and zero regressions.
   When you create a custom role, you pick which of the 5 tiers it's closest
   to — this only matters for the few "infra" tables below and for those 19
   components' coarse edit/delete buttons.
2. **Fine-grained permissions** (`role_permissions`) — the new, fully
   dynamic layer. This is what the Roles & Permissions screen actually
   edits, and it's what drives menu visibility and the RLS policies on the
   ~20 "primary" business tables listed below.

In short: the base tier is the safety net that guarantees nothing broke
tonight; the permission table is the new dynamic layer you asked for. A
custom role gets real, independently-configurable control over farms,
batches, distributions, sales, procurement, expenses, growing fees, catalog,
contacts, supplier payments, cash collection, accounts, and farm visits —
and over every menu. It inherits its base tier's behaviour only for a
handful of internal bookkeeping tables that a user never edits directly
(see below).

## `has_permission()`

```sql
has_permission('distributions.create') -- returns true/false for the current request's user
```

Mirrors the existing `get_user_role()` / `get_user_organization_id()`
helpers (same JWT-claims lookup pattern), so it slots into RLS policies the
same way. A bulk variant, `get_my_permissions()`, returns every permission
key the current user's role grants in one round trip — that's what the
frontend calls once per session instead of checking permission-by-permission.

## What's enforced where (migrations `062` / `063`)

**RLS now checks `has_permission()`** (replacing the old hardcoded role
array) on INSERT/UPDATE/DELETE for: `farms`, `batches`, `distributions`,
`stock_returns` + `farm_expense_returns` (share `returns.*`), `sales`,
`procurement`, `expenses` + `farm_expenses` (share `expenses.*`),
`growing_fee_ledger` + `growing_fee_advances` + `growing_fee_payments`
(share `growing_fees.*`), `growing_fee_config` (its own
`settings.growing_fee_config`), `items` + `item_types` + `sale_categories`
(share `catalog.*`), `contacts` + `vendors` + `suppliers` (share
`contacts.*`), `supplier_payments`, `cash_collection` (keeps its existing
"you can edit your own pending entry" carve-out, OR'd with the permission),
`accounts`, `farm_visits`, `organizations` (→ `settings.organization`),
`organization_users` + `invitations` (→ `team.manage`).

Where several tables share one permission key, it's because they're always
written together by the same user action (e.g. a stock return always writes
both `stock_returns` and `farm_expense_returns` in one submit) or because
their role arrays were already byte-for-byte identical before tonight
(e.g. `expenses` and `farm_expenses`).

**Deliberately NOT migrated** — left on the legacy `get_user_role()` check,
unchanged: `attachments`, `batch_chick_purchases`, `farm_stock`,
`farm_visit_mortality`, `stock`, `stock_ledger`, `transactions`, `plans`,
`super_admins`, `subscription_events`. These are internal side-effect /
bookkeeping tables — nothing in the UI writes to them directly; they're
always a side effect of one of the primary actions above, which *is* fully
permissioned. (`batch_chick_purchases` was already fully open to any
org member with no role check at all, even before this feature — that's a
pre-existing gap, not something introduced tonight; flagging it here rather
than silently tightening it, since that wasn't asked for.)

**One deliberate tightening**: `farm_visits` INSERT previously had *no* role
check at all (any active org member could log a visit). It now requires
`visits.create`, matching who could already edit/delete a visit. This is a
tiny security improvement, not a behaviour change for the 4 default roles.

## Default permission grants (exactly replicates pre-existing behaviour)

Seeded so that, for the 4 system roles, access on day one is **identical**
to what it was before this feature — the new system is purely additive
until someone actually edits a role or creates a custom one.

| Role | Permissions | What changed for them today |
|---|---|---|
| Owner | All 67 | Nothing |
| Manager | 45 | Nothing |
| Accountant | 15 | Nothing |
| Farm Supervisor | 10 | Nothing |

Verified directly against the actual `pg_policies` role arrays and the
`Sidebar.jsx` menu role arrays before writing the seed — not guessed.

## The UI: Settings → Config → Roles & Permissions

New page at `/settings/roles` (gated by `menu.roles`, granted only to Owner
by default). For each role: name, description, "base tier", member count,
and a permission editor — Menus & Pages as toggle chips, Actions grouped by
category (Farms / Batches / Distributions / ... each with Create/Edit/Delete
chips, click the category name to toggle all three at once). Create a new
role from scratch or by cloning an existing role's permissions; duplicate
any role; delete any non-system role (blocked with a clear message if
members are still assigned to it — move them first from the Team tab).

The Team tab (`src/pages/Profile.jsx`) and the invite flow now pick a role
from this same dynamic list instead of the old hardcoded 5-option dropdown,
so inviting someone or changing a member's role assigns one of the
organisation's actual roles (including custom ones).

## Frontend wiring

- `AuthContext` fetches the current user's permission set once via
  `get_my_permissions()` and exposes `can(key)`, `roleId`, `permissionKeys`.
- `Sidebar.jsx` — every menu item now carries a `perm` key instead of a
  `roles` array; filters with `can(perm)`.
- `ProtectedRoute` — new `requirePerm` prop; every route in `App.jsx` is
  tagged with its menu permission, so navigating directly to a URL you
  don't have access to redirects to `/dashboard` (verified — see Testing).
- **Every page that showed Edit/Delete/Record buttons has been rewired** to
  the new fine-grained permissions (see "Action-level wiring" below) — the
  5 legacy booleans are no longer the default; they're now only used in the
  handful of spots that are genuinely still coarse (see that section).

## Action-level wiring (every page, done)

All 17 page components that used the 5 legacy booleans
(`canEdit`/`canDelete`/`canViewFinancials`/`canRecordOperations`/
`canManageUsers`) were gone through one by one and rewired to call
`can('<domain>.create'|'edit'|'delete')` directly, matching each button to
the actual table/action it performs — not a blanket swap. This surfaced and
fixed several real mismatches along the way:

- **Sales.jsx and BatchDetail.jsx** had a local `canManageSales` /
  `canManageSales` ad-hoc check that included `accountant`, but the `sales`
  table's RLS never allowed accountant to update/delete — so an accountant
  clicking Edit or Delete on a sale was always silently rejected by the
  database. Now correctly split into `sales.edit` (Confirm + Edit) and
  `sales.delete` (Delete), which accountant genuinely doesn't have.
- **BatchDetail.jsx's "Recalculate Growing Fee"** button (for a batch that
  already has a ledger entry) actually deletes-then-reinserts the ledger row,
  requiring both `growing_fees.create` and `growing_fees.delete` — but the
  first-time "Calculate Growing Fee" button (no existing ledger) only
  inserts, so it needed `growing_fees.create` alone. These are now gated
  differently even though they're the same button label.
- Buttons that write to a table deliberately **not** migrated to
  `has_permission()` (the "infra" tables: `stock`, `farm_stock`,
  `batch_chick_purchases`, `transactions`) were left on the legacy
  `base_role`-driven booleans, aliased as `canEditLegacy`/`canDeleteLegacy`
  where needed alongside the new ones in the same file (e.g. `FarmDetail.jsx`
  uses both: `batches.edit` for the Edit Batch button, `canEditLegacy` for
  the farm-stock "Adjust" button and the chick-placement edit).
- A few pages had an internal page-level guard
  (`if (!canViewFinancials) return <Navigate>`) that was stricter than the
  route's own `menu.*` permission — meaning a custom role granted the menu
  but not matching the old `base_role` set would see the sidebar link but
  get redirected away immediately. Fixed by swapping those internal guards
  to check the matching `menu.*` permission instead (`Expenses.jsx`,
  `CatalogSettings.jsx`, `GrowingFees.jsx`, `GrowingFeeSettings.jsx`,
  `AccountsPage.jsx`, `Suppliers.jsx`, `SupplierDetail.jsx`,
  `VendorDetail.jsx`).
- `FixedAssets.jsx` was **left untouched** — there is no `assets.*`
  permission domain, and the underlying `fixed_assets` table doesn't exist
  in UAT at all (confirmed; likely a stale/incomplete feature), so there was
  nothing safe to wire it to without guessing at a production-only schema.
- `src/pages/OrgSettings.jsx` and `src/pages/TeamSettings.jsx` are dead code
  — not imported or routed anywhere (superseded by the tabs inside
  `Profile.jsx`) — left alone.
- `CashCollection.jsx`'s "Receivables" sub-tab visibility still uses
  `canViewFinancials` rather than a new permission, because it's a view
  *within* a page (not a separate route) and the roles that could see it
  (owner/manager/accountant) don't line up with any single existing
  permission's default grant — a `cash_collection.view_receivables`-style
  permission would be the clean fix, left as a follow-up rather than
  guessed at.

Verified live (not just read from source) with the same Playwright +
direct-REST approach as before: granted the "Minimal QA" test role
`farms.edit` only (no `farms.create`, no `batches.create`) and confirmed on
the real Farms page — logged in as that user — that the page-level "+ Add
Farm" button was hidden, the per-farm "Edit" button was shown, and the
per-farm "+ Add Batch" button was hidden, exactly matching the three
different permissions those three buttons now check.

## What's NOT done — a real, scoped list

1. **Reporting/P&L breakdown by sale category** and **mobile app parity**
   for the sale-categories feature — these were already-known follow-ups
   from the previous feature, untouched tonight, still pending.
2. The handful of infra tables listed above stay on the coarse `base_role`
   tier rather than fine-grained permissions (by design — see above), and
   `FixedAssets.jsx` / the dead `OrgSettings.jsx` / `TeamSettings.jsx` files
   as noted above.
3. `CashCollection.jsx`'s Receivables sub-tab visibility (see above) — a
   minor, identified gap, not a guess.

## Testing performed (this session, on UAT)

No human was available, so this was tested with Playwright against the live
UAT app (`localhost` dev server, UAT Supabase) plus direct REST calls,
not just read from the database:

- Created a throwaway org ("QA Roles Test Org") via actual signup/
  `create_organization()` → confirmed it auto-seeded all 4 system roles with
  the right permission counts (67/45/15/10).
- Created a custom role ("Minimal QA", left in place as a working example —
  menu.dashboard + menu.farms only) and assigned a second test user to it.
  Logged in as that user: sidebar showed **only** Dashboard, Farms and
  Profile; navigating directly to `/settings/roles` or `/batches` by URL
  redirected to `/dashboard`; `/farms` loaded correctly with no "Add Farm"
  button (view-only banner shown).
- **Direct REST API call** (bypassing the UI entirely) as that same
  low-privilege user, attempting `POST .../rest/v1/farms` → rejected with a
  genuine Postgres RLS error (`42501`, "new row violates row-level security
  policy"). The same call as the Owner passed the permission check (failed
  only on an unrelated NOT NULL column I didn't fill in the test payload) —
  confirming the block is a real permission check, not a coincidence.
- Edited a role's permissions through the actual Roles & Permissions UI,
  saved, reloaded the page, and confirmed via direct DB read that the change
  persisted (not just sitting in React state).
- `npx vite build` stayed clean throughout; `npx eslint` on every touched
  file was diffed against each file's pre-existing baseline — no new lint
  issues introduced anywhere.

The "QA Roles Test Org" / its two test logins
(`qa.roles.owner@kokarako-test.local`, `qa.roles.limited@kokarako-test.local`,
password `QaTest123!` for both) were left in UAT as a working example you
can poke at — delete them whenever, they're clearly named.

## Deployment

- Migrations `062_dynamic_roles_schema.sql` and `063_dynamic_roles_rls.sql`
  are applied to **both UAT and production**.
- Code was built on `feature/dynamic-roles-permissions`, fast-forward merged
  into `production`, and pushed — live on both `uat.app.kokarako.com` and
  `app.kokarako.com`.
- Verified directly against production after rollout: all 5 real
  organizations seeded with the correct 67/45/15/10 permission counts, all 7
  real `organization_users` rows backfilled with a `role_id`, and
  `has_permission()` checked for a real Owner and the real Manager account
  to confirm each has exactly the access described above.
