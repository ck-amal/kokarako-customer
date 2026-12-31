// ─── Global formatting utilities ─────────────────────────────────────────────
// ALL currency displays in the app must use these functions.
// Never use raw number interpolation for money values.

/**
 * Format any number as currency — always exactly 2 decimal places.
 * Uses Indian locale (en-IN) for lakh/crore comma placement.
 * e.g. 25555.556 → ₹25,555.56
 */
export function formatCurrency(value) {
  if (value === null || value === undefined || isNaN(Number(value))) return '₹0.00'
  return '₹' + Number(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/**
 * Format currency with no decimal places (for large round numbers in badges/pills).
 * e.g. 25555 → ₹25,555
 */
export function formatCurrencyRound(value) {
  if (value === null || value === undefined || isNaN(Number(value))) return '₹0'
  return '₹' + Math.round(Number(value)).toLocaleString('en-IN')
}

/**
 * Round a number to exactly 2 decimal places for calculations.
 * Prevents floating point drift before storing or displaying.
 * e.g. 25555.5555... → 25555.56
 */
export function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

/**
 * Format FCR to exactly 2 decimal places.
 * e.g. 1.8499... → "1.85"
 */
export function formatFCR(value) {
  if (value === null || value === undefined || isNaN(Number(value))) return '—'
  return Number(value).toFixed(2)
}

/**
 * Round a quantity to 4 decimal places (matches stock_ledger's numeric precision).
 * Plain JS subtraction/summation of decimal quantities (e.g. 3.90 - 3.80) produces
 * IEEE754 noise like 3.8000000000000003 — left unrounded, that noise then fails a
 * "typed value >= remaining/consumed" comparison even when the typed value is the
 * exact correct minimum/maximum, silently blocking valid input in distribution,
 * return and procurement-edit forms.
 */
export function roundQty(value) {
  return Math.round((Number(value) + Number.EPSILON) * 10000) / 10000
}
