-- Lets a general expense be treated as a liability owed to a supplier/contact
-- instead of a cash expense — for orgs (e.g. STAR) that route all purchases
-- through a single supplier and never track real cash payments/collections
-- in this app. Mutually exclusive with linking a real account/transaction.

ALTER TABLE expenses
  ADD COLUMN supplier_id uuid REFERENCES contacts(id) ON DELETE SET NULL;

CREATE INDEX idx_expenses_supplier_id ON expenses(supplier_id) WHERE supplier_id IS NOT NULL;

COMMENT ON COLUMN expenses.supplier_id IS 'When set, this expense is treated as a liability owed to this supplier/contact rather than a cash expense. Mutually exclusive with linking a real account/transaction.';
