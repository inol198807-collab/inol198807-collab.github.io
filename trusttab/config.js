/*
 * TrustTab configuration
 * ---------------------------------------------------------------------------
 * Edit this file before deploying. Nothing else needs to change for Gumroad
 * checkout or license verification to work.
 *
 * Use ONE Gumroad membership product with both a monthly and a yearly option,
 * then paste its product ID here. (License verification looks up keys for that
 * single product only; two separate products would need code changes.)
 *
 * productId            Gumroad product ID (also called "product_id").
 *                      Keep empty until the Gumroad product is published. While
 *                      empty the app honestly shows:
 *                      "Checkout not configured yet."
 * checkoutUrlMonthly   Gumroad checkout link for the $9/month option.
 * checkoutUrlAnnual    Gumroad checkout link for the $69/year option.
 * supportEmail         Where customer support and refund requests go.
 */
window.TRUSTTAB_CONFIG = {
  productName: "TrustTab",

  // Live Gumroad membership product "TrustTab Pro" (published 2027-01-02).
  productId: "vWKqITbwv8HG0UbfBOWUHQ==",

  // Monthly and annual share one Gumroad product URL; the buyer picks the
  // recurrence (Monthly $9 / Yearly $69) on the Gumroad checkout page.
  checkoutUrlMonthly: "https://inol.gumroad.com/l/trusttabpro",
  checkoutUrlAnnual: "https://inol.gumroad.com/l/trusttabpro",

  supportEmail: "inol198807@gmail.com",

  // Gumroad license verification endpoint (POST, form-encoded).
  gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",

  // Published prices (USD). Keep in sync with your Gumroad checkout links.
  priceMonthlyUsd: 9,
  priceAnnualUsd: 69,

  // Product rules.
  freeLedgerLimit: 3,
  freeReconciliationLimit: 1,
  refundDays: 14
};
