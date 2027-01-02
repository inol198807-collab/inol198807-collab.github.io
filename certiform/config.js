/*
 * CertiForm configuration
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
 *                      "Checkout is not configured yet."
 * checkoutUrlMonthly   Gumroad checkout link for the $9/month option.
 * checkoutUrlAnnual    Gumroad checkout link for the $69/year option.
 * supportEmail         Where customer support and refund requests go.
 *
 * Prices (USD) are shown in the app; keep them in sync with your checkout
 * links. Free plan limits are enforced client-side (see README).
 */
window.CERTIFORM_CONFIG = {
  productName: "CertiForm",

  // Gumroad membership product "CertiForm Pro" (published 2027-01-02).
  productId: "k8zwO4ext2K8j9lSMNb24Q==",
  checkoutUrlMonthly: "https://inol.gumroad.com/l/certiformpro",
  checkoutUrlAnnual: "https://inol.gumroad.com/l/certiformpro",

  supportEmail: "inol198807@gmail.com",

  // Gumroad license verification endpoint (POST, form-encoded).
  gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",

  // Published prices (USD). Keep in sync with your Gumroad checkout links.
  priceMonthlyUsd: 9,
  priceAnnualUsd: 69,

  // Free plan limits (Pro removes all three).
  freeProjectLimit: 1,
  freeWorkerLimit: 5,
  freeWeekLimit: 4,

  // Refund window shown in Help (days).
  refundDays: 14
};
