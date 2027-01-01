/*
 * EncoreProof configuration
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
 *                      "Checkout / Product ID pending configuration".
 * checkoutUrlMonthly   Gumroad checkout link for the $9/month option.
 * checkoutUrlAnnual    Gumroad checkout link for the $59/year option.
 * supportEmail         Where customer support and refund requests go.
 */
window.ENCOREPROOF_CONFIG = {
  productName: "EncoreProof",

  productId: "SCgKehXxyK4C5stpUqkvEQ==",

  // Monthly/Annual share one Gumroad product URL until published; user picks recurrence on checkout page.
  checkoutUrlMonthly: "https://inol.gumroad.com/l/encoreproofpro",
  checkoutUrlAnnual: "https://inol.gumroad.com/l/encoreproofpro",

  supportEmail: "inol198807@gmail.com",

  // Gumroad license verification endpoint (POST, form-encoded).
  gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",

  // Published prices (USD). Keep in sync with your Gumroad checkout links.
  priceMonthlyUsd: 9,
  priceAnnualUsd: 59,

  // Product rules.
  freeVenueLimit: 1,
  expiringWindowDays: 60,
  sharpIncreasePct: 10,
  refundDays: 14
};
