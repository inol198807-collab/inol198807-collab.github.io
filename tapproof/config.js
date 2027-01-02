/*
 * TapProof configuration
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
 *                      "Payment setup pending."
 * checkoutUrlMonthly   Gumroad checkout link for the $9/month option.
 * checkoutUrlAnnual    Gumroad checkout link for the $59/year option.
 * supportEmail         Where customer support and refund requests go.
 *
 * Prices (USD) are shown in the app; keep them in sync with your checkout
 * links. Free plan limits are enforced client-side (see README).
 *
 * enableTestHook       MUST stay false in a published build. It exposes the
 *                      window.__tapproof test hook that the automated QA suite
 *                      uses. QA runs swap it to true on its own copy only.
 */
window.TAPPROOF_CONFIG = {
  productName: "TapProof",

  // Gumroad membership product "TapProof Pro" — published 2027-01-02.
  productId: "8ORMjv_LOwU-lz5WypuI0g==",
  checkoutUrlMonthly: "https://inol.gumroad.com/l/tapproofpro",
  checkoutUrlAnnual: "https://inol.gumroad.com/l/tapproofpro",

  supportEmail: "inol198807@gmail.com",

  // Gumroad license verification endpoint (POST, form-encoded).
  gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",

  // Published prices (USD). Keep in sync with your Gumroad checkout links.
  priceMonthlyUsd: 9,
  priceAnnualUsd: 59,

  // Free plan limit: the first water system is fully editable on Free.
  // Pro removes the 1-system limit (a browser file can hold up to 100 systems).
  freeSystemLimit: 1,

  // Refund window shown in Help and Terms (days).
  refundDays: 14,

  // Leave false in production. QA builds set this to true on a copy.
  enableTestHook: false
};
