/*
 * TrustTab — IOLTA client trust ledger and monthly three-way reconciliation.
 * Static, serverless web app. All data stays in this browser (localStorage).
 * No HTML string injection is used anywhere: every value is rendered with text nodes.
 * All money is stored and calculated as integer cents (100 = $1.00) — no floating point.
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* 1. Configuration and constants                                      */
  /* ------------------------------------------------------------------ */

  var CFG = Object.assign({
    productName: "TrustTab",
    productId: "",
    checkoutUrlMonthly: "",
    checkoutUrlAnnual: "",
    supportEmail: "",
    gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",
    priceMonthlyUsd: 9,
    priceAnnualUsd: 69,
    freeLedgerLimit: 3,
    freeReconciliationLimit: 1,
    refundDays: 14
  }, window.TRUSTTAB_CONFIG || {});

  var STORAGE_KEY = "trusttab.v1";
  var SCHEMA_VERSION = 1;
  var MAX_CLIENTS = 500;
  var MAX_MATTERS = 1000;
  var MAX_TRANSACTIONS = 20000;
  var MAX_RECONCILIATIONS = 240;
  var MAX_AUDIT = 50000;
  var MAX_AMOUNT_CENTS = 99999999999; // $999,999,999.99
  var DAY_MS = 86400000;

  // Version of the Terms & Limitation of Liability text shown in index.html (#modal-terms).
  // Recorded with the acceptance time when a user ticks the box on their first matter.
  var TERMS_VERSION = "2027-01-02";

  var TX_TYPES = ["deposit", "disbursement", "fee_transfer", "bank_fee", "refund", "returned_deposit"];
  var TX_TYPE_LABEL = {
    deposit: "Deposit",
    disbursement: "Disbursement",
    fee_transfer: "Earned fee transfer",
    bank_fee: "Bank fee",
    refund: "Refund",
    returned_deposit: "Returned deposit (NSF)"
  };
  var OUTFLOW_TYPES = { disbursement: true, fee_transfer: true, refund: true };
  // Types the bank posts on its own date (always cleared, never outstanding).
  var BANK_INITIATED_TYPES = { bank_fee: true, returned_deposit: true };
  var METHODS = ["check", "ach", "wire", "card", "other"];
  var METHOD_LABEL = { check: "Check", ach: "ACH", wire: "Wire", card: "Card", other: "Other" }; // "cash" removed: cash withdrawals from trust are not permitted
  var MATTER_STATUSES = ["active", "closed"];

  var ACTION_LABEL = {
    "client.create": "Client created",
    "client.update": "Client renamed",
    "matter.create": "Matter created",
    "matter.update": "Matter updated",
    "transaction.create": "Transaction posted",
    "transaction.void": "Transaction voided",
    "transaction.clear": "Entry marked cleared",
    "transaction.unclear": "Entry marked outstanding",
    "reconciliation.save": "Reconciliation saved",
    "reconciliation.lock": "Period locked",
    "reconciliation.unlock": "Period unlocked",
    "backup.export": "Backup exported",
    "backup.restore": "Backup restored",
    "recovery.raw_export": "Unreadable data exported",
    "data.reset": "All data deleted",
    "firm.update": "Firm details updated",
    "pro.activate": "Pro activated",
    "pro.deactivate": "Pro deactivated"
  };

  var DISCLAIMER = "TrustTab is a bookkeeping and reconciliation utility, not legal advice, accounting advice, or bar certification. Always verify your jurisdiction's specific IOLTA / Rule 1.15 requirements.";

  function actionLabel(action) { return hasOwn(ACTION_LABEL, action) ? ACTION_LABEL[action] : action; }

  function quickHash(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ("00000000" + h.toString(16)).slice(-8);
  }

  function daysBetween(fromISO, toISO) {
    var a = parseISODate(fromISO), b = parseISODate(toISO);
    if (a === null || b === null) return null;
    return Math.round((b - a) / DAY_MS);
  }

  /* ------------------------------------------------------------------ */
  /* 2. Small utilities                                                  */
  /* ------------------------------------------------------------------ */

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

  function parseISODate(value) {
    if (typeof value !== "string") return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var ms = Date.UTC(y, mo - 1, d);
    var dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return ms;
  }

  function isISODateString(value) {
    return typeof value === "string" && value.length === 10 && parseISODate(value) !== null;
  }

  function isoFromUTC(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  /** Today's calendar date in the user's own timezone. */
  function todayISO(now) {
    var d = now || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function addDaysISO(dateStr, n) {
    var t = parseISODate(dateStr);
    if (t === null) return null;
    return isoFromUTC(t + n * DAY_MS);
  }

  function lastDayOfMonth(monthKey) {
    var m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ""));
    if (!m) return null;
    return isoFromUTC(Date.UTC(Number(m[1]), Number(m[2]), 0));
  }

  function isValidMonthKey(monthKey) {
    return /^(\d{4})-(0[1-9]|1[0-2])$/.test(String(monthKey || "")) && lastDayOfMonth(monthKey) !== null;
  }

  function prevMonthKey(now) {
    var d = now || new Date();
    var y = d.getFullYear(), m = d.getMonth() - 1;
    if (m < 0) { m = 11; y -= 1; }
    return y + "-" + pad2(m + 1);
  }

  function monthLabel(monthKey) {
    var m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ""));
    if (!m) return String(monthKey || "—");
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))
      .toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
  }

  function monthShortLabel(monthKey) {
    var m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ""));
    if (!m) return String(monthKey || "—");
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))
      .toLocaleDateString("en-US", { timeZone: "UTC", month: "short", year: "numeric" });
  }

  function formatDate(dateStr) {
    var t = parseISODate(dateStr);
    if (t === null) return "—";
    return new Date(t).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
  }

  function formatDateTime(isoString) {
    var d = new Date(isoString);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function newId(prefix) {
    var rnd;
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      rnd = window.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    } else {
      rnd = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    }
    return prefix + "_" + rnd;
  }

  function cleanText(value, maxLength) {
    return String(value === null || value === undefined ? "" : value).replace(/\s+/g, " ").trim().slice(0, maxLength);
  }

  /* ------------------------------------------------------------------ */
  /* 3. Integer-cent money                                               */
  /* ------------------------------------------------------------------ */

  /**
   * Strict dollar-string parser. Accepts "$1,234.56", "1234.56", "0.01", ".50", "42".
   * A dollar sign is allowed only once at the front; commas are allowed only as
   * proper thousands separators (1,234.56). Rejects NaN, scientific notation,
   * misplaced symbols/commas, more than 2 decimal places and overflows.
   * Returns { ok:true, cents } or { ok:false, error }.
   */
  function parseCentsInput(raw, options) {
    var opts = options || {};
    var s;
    if (typeof raw === "string") s = raw;
    else if (typeof raw === "number" && isFinite(raw)) s = String(raw);
    else return { ok: false, error: "Enter an amount." };
    s = s.trim();
    if (s === "") return { ok: false, error: "Enter an amount." };
    var neg = false;
    if (s.charAt(0) === "-") { neg = true; s = s.slice(1); }
    else if (s.charAt(0) === "+") { s = s.slice(1); }
    if (s.charAt(0) === "$") s = s.slice(1);
    if (s.indexOf("$") !== -1) return { ok: false, error: "Use the $ sign only once at the front (for example $1,234.56)." };
    if (/\s/.test(s)) return { ok: false, error: "Enter a dollar amount like 1,234.56 (no spaces)." };
    if (s.charAt(0) === ".") s = "0" + s;
    if (s.indexOf(",") !== -1) {
      if (!/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) {
        return { ok: false, error: "Use commas only as thousands separators (for example 1,234.56)." };
      }
      s = s.replace(/,/g, "");
    }
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) {
      if (/^\d+\.\d{3,}$/.test(s)) return { ok: false, error: "Use at most 2 decimal places (whole cents only)." };
      return { ok: false, error: "Enter a dollar amount like 1,234.56 (digits only, up to 2 decimals)." };
    }
    var parts = s.split(".");
    var dollars = parseInt(parts[0], 10);
    var frac = (parts[1] || "").padEnd(2, "0");
    var cents = dollars * 100 + parseInt(frac, 10);
    if (neg) cents = -cents;
    if (!Number.isSafeInteger(cents) || Math.abs(cents) > MAX_AMOUNT_CENTS) {
      return { ok: false, error: "Amount is too large (maximum $999,999,999.99)." };
    }
    if (opts.positive && cents <= 0) return { ok: false, error: "Enter an amount greater than $0.00." };
    if (opts.nonNegative && cents < 0) return { ok: false, error: "Amount cannot be negative." };
    return { ok: true, cents: cents };
  }

  function centsDigits(cents) {
    var abs = Math.abs(cents);
    var whole = Math.floor(abs / 100);
    var frac = abs % 100;
    return whole.toLocaleString("en-US") + "." + pad2(frac);
  }

  /** 123456 -> "$1,234.56"; -5000 -> "-$50.00". Always two decimals. */
  function formatCents(cents) {
    var c = Number.isSafeInteger(cents) ? cents : 0;
    return (c < 0 ? "-$" : "$") + centsDigits(c);
  }

  /** 123456 -> "+$1,234.56"; -5000 -> "-$50.00"; 0 -> "$0.00". */
  function formatSignedCents(cents) {
    if (cents > 0) return "+$" + centsDigits(cents);
    if (cents < 0) return "-$" + centsDigits(cents);
    return "$0.00";
  }

  /** 123457 -> "1234.57" (for prefilled inputs and CSV; no currency symbol or commas). */
  function centsToInput(cents) {
    var abs = Math.abs(cents);
    return (cents < 0 ? "-" : "") + Math.floor(abs / 100) + "." + pad2(abs % 100);
  }

  /* ------------------------------------------------------------------ */
  /* 4. Ledger and reconciliation domain logic (pure)                    */
  /* ------------------------------------------------------------------ */

  function isOutflowType(type) { return OUTFLOW_TYPES[type] === true; }

  /** Signed cents effect of one transaction on its client ledger and on the firm trust book. */
  function txSignedCents(tx) {
    return tx.type === "deposit" ? tx.amountCents : -tx.amountCents;
  }

  function compareTx(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  }

  function findMatter(data, matterId) {
    var list = data.matters || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === matterId) return list[i];
    return null;
  }

  function findClient(data, clientId) {
    var list = data.clients || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === clientId) return list[i];
    return null;
  }

  function matterLabel(data, matter) {
    if (!matter) return "Unknown matter";
    var client = findClient(data, matter.clientId);
    return (client ? client.name : "Unknown client") + " — " + matter.name + " (" + matter.reference + ")";
  }

  /**
   * Is this entry live in the ledger as of date d?
   * - Normal entries: always live.
   * - Corrected "entered in error" voids (no voidEffectiveDate): never live (retroactive correction).
   * - Stop-payment / cancelled voids: live for statement dates before voidEffectiveDate,
   *   removed from voidEffectiveDate onward (so locked earlier months do not change).
   */
  function isTxLiveAsOf(tx, d) {
    if (!tx.voided) return true;
    return typeof tx.voidEffectiveDate === "string" && tx.voidEffectiveDate > d;
  }

  /** Running ledger rows for one matter (chronological), current view (as of today). */
  function ledgerRows(data, matterId) {
    var today = todayISO();
    var list = (data.transactions || []).filter(function (t) { return t.matterId === matterId; }).slice().sort(compareTx);
    var running = 0;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var live = isTxLiveAsOf(t, today) && t.date <= today;
      var effect = live ? txSignedCents(t) : 0;
      running += effect;
      out.push({ tx: t, balance: running, effect: effect });
    }
    return out;
  }

  /** Current ledger balance for a matter (as of today). */
  function ledgerBalance(data, matterId) {
    return ledgerBalanceAsOf(data, matterId, todayISO());
  }

  /** Ledger balance for a matter using only entries live on or before statementDate. */
  function ledgerBalanceAsOf(data, matterId, statementDate) {
    var sum = 0;
    (data.transactions || []).forEach(function (t) {
      if (t.matterId === matterId && t.date <= statementDate && isTxLiveAsOf(t, statementDate)) sum += txSignedCents(t);
    });
    return sum;
  }

  /**
   * Collected (cleared) funds for a matter as of a date: deposits cleared by that date
   * minus every live outflow dated on or before that date. Deposits still outstanding
   * are not available until they clear (state rules differ; TrustTab warns, not blocks).
   */
  function collectedBalanceAsOf(data, matterId, d) {
    var sum = 0;
    (data.transactions || []).forEach(function (t) {
      if (t.matterId !== matterId || t.date > d || !isTxLiveAsOf(t, d)) return;
      if (t.type === "deposit") {
        if (clearedAsOf(t, d)) sum += t.amountCents;
      } else {
        sum -= t.amountCents;
      }
    });
    return sum;
  }

  /** Sum of individual client ledger balances through statementDate (computed per matter). */
  function clientLedgerSumAsOf(data, statementDate) {
    var sum = 0;
    (data.matters || []).forEach(function (m) { sum += ledgerBalanceAsOf(data, m.id, statementDate); });
    return sum;
  }

  /** Company-wide trust book balance through statementDate (all entries live as of then, cleared or not). */
  function bookBalanceAsOf(data, statementDate) {
    var sum = 0;
    (data.transactions || []).forEach(function (t) {
      if (t.date <= statementDate && isTxLiveAsOf(t, statementDate)) sum += txSignedCents(t);
    });
    return sum;
  }

  /** Current firm-wide trust book balance as of today. */
  function firmTrustBalance(data) {
    return bookBalanceAsOf(data, todayISO());
  }

  /** Was this entry cleared on or before the statement date? */
  function clearedAsOf(tx, statementDate) {
    return tx.status === "cleared" && typeof tx.clearedDate === "string" && tx.clearedDate <= statementDate;
  }

  /**
   * Three-way reconciliation math as of statementDate.
   * - Book balance and ledger sum include every non-void entry dated <= statementDate.
   * - Deposits in transit: deposits dated <= statementDate not cleared as of that date.
   * - Outstanding outflows: disbursement / fee_transfer / refund dated <= statementDate
   *   not cleared as of that date. Bank fees are always cleared on their date.
   */
  function computeReconciliation(data, statementDate, statementEndingCents) {
    var txs = data.transactions || [];
    var transitIds = [];
    var outstandingIds = [];
    var dit = 0;
    var out = 0;
    var txsInPeriod = txs.filter(function (t) { return t.date <= statementDate && isTxLiveAsOf(t, statementDate); }).slice().sort(compareTx);
    txsInPeriod.forEach(function (t) {
      if (t.type === "deposit") {
        if (!clearedAsOf(t, statementDate)) { transitIds.push(t.id); dit += t.amountCents; }
      } else if (isOutflowType(t.type)) {
        if (!clearedAsOf(t, statementDate)) { outstandingIds.push(t.id); out += t.amountCents; }
      }
    });
    var book = bookBalanceAsOf(data, statementDate);
    var ledgerSum = clientLedgerSumAsOf(data, statementDate);
    var ending = statementEndingCents;
    var adjusted = ending + dit - out;
    var diff = adjusted - book;
    var negativeLedgers = [];
    (data.matters || []).forEach(function (m) {
      var cents = ledgerBalanceAsOf(data, m.id, statementDate);
      if (cents < 0) negativeLedgers.push({ matterId: m.id, cents: cents });
    });
    var balanced = diff === 0 && book === ledgerSum && adjusted === ledgerSum;
    return {
      statementDate: statementDate,
      statementEndingCents: ending,
      depositsInTransit: transitIds,
      outstanding: outstandingIds,
      depositsInTransitCents: dit,
      outstandingCents: out,
      adjustedBankCents: adjusted,
      bookBalanceCents: book,
      ledgerSumCents: ledgerSum,
      differenceCents: diff,
      bookVsLedgerCents: book - ledgerSum,
      balanced: balanced,
      negativeLedgers: negativeLedgers,
      reconciled: balanced && negativeLedgers.length === 0
    };
  }

  /** Compact fingerprint of everything that affects the reconciliation as of statementDate. */
  function fingerprintOf(data, statementDate) {
    var parts = [];
    (data.transactions || []).forEach(function (t) {
      if (t.date > statementDate) return;
      if (!isTxLiveAsOf(t, statementDate)) return;
      parts.push(t.id + "|" + t.date + "|" + t.type + "|" + t.amountCents + "|" + (clearedAsOf(t, statementDate) ? "1" : "0"));
    });
    parts.sort();
    return quickHash(parts.join(";")) + "-" + parts.length;
  }

  /** Chronological cash-event simulation for one matter (with effective-void reversals). */
  function ledgerEvents(data, matterId) {
    var events = [];
    (data.transactions || []).forEach(function (t) {
      if (t.matterId !== matterId) return;
      if (!t.voided) {
        events.push({ date: t.date, delta: txSignedCents(t), createdAt: t.createdAt, id: t.id, reversal: false, txId: t.id });
      } else if (typeof t.voidEffectiveDate === "string" && t.voidEffectiveDate > t.date) {
        events.push({ date: t.date, delta: txSignedCents(t), createdAt: t.createdAt, id: t.id, reversal: false, txId: t.id });
        events.push({ date: t.voidEffectiveDate, delta: -txSignedCents(t), createdAt: t.voidedAt || t.voidEffectiveDate, id: t.id + "_rev", reversal: true, txId: t.id });
      }
    });
    events.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.reversal !== b.reversal) return a.reversal ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
    return events;
  }

  /** Lowest running balance and final balance for a matter (chronological). */
  function simulateLedger(data, matterId) {
    var events = ledgerEvents(data, matterId);
    var running = 0, min = 0, minDate = null;
    for (var i = 0; i < events.length; i++) {
      running += events[i].delta;
      if (running < min) { min = running; minDate = events[i].date; }
    }
    return { min: min, minDate: minDate, finalBalance: running };
  }

  /**
   * Checks whether posting candidate (an outflow) would ever take the matter's ledger
   * below $0.00 from the candidate's position onward, in chronological order.
   * Existing stop-payment voids are replayed as reversal events on their effective date.
   */
  function checkOutflowAllowed(data, candidate) {
    var events = ledgerEvents(data, candidate.matterId).filter(function (e) { return e.txId !== candidate.id; });
    events.push({ date: candidate.date, delta: txSignedCents(candidate), createdAt: candidate.createdAt, id: candidate.id, reversal: false, txId: candidate.id, isCandidate: true });
    events.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.reversal !== b.reversal) return a.reversal ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
    var running = 0;
    var started = false;
    var hit = null;
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      running += e.delta;
      if (e.isCandidate) started = true;
      if (started && running < 0 && hit === null) hit = { date: e.date, balance: running };
    }
    return { ok: hit === null, date: hit ? hit.date : null, balanceAtHit: hit ? hit.balance : null, finalBalance: running };
  }

  /** Projected ledger after voiding txId (mode "correction" retroactive, or "stop" effective on effDate). */
  function projectionAfterVoid(data, txId, mode, effDate) {
    var tx = null;
    for (var i = 0; i < data.transactions.length; i++) if (data.transactions[i].id === txId) tx = data.transactions[i];
    if (!tx) return null;
    var copy = { transactions: (data.transactions || []).map(function (t) { return Object.assign({}, t); }) };
    var target = null;
    for (var j = 0; j < copy.transactions.length; j++) if (copy.transactions[j].id === txId) target = copy.transactions[j];
    target.voided = true;
    target.voidEffectiveDate = mode === "stop" ? effDate : null;
    return simulateLedger(copy, tx.matterId);
  }

  /** Highest statement date among locked reconciliations, with the month that set it. */
  function lockEndInfo(data) {
    var info = null;
    (data.reconciliations || []).forEach(function (r) {
      if (r.locked && r.statementDate && (info === null || r.statementDate > info.date)) info = { date: r.statementDate, month: r.month };
    });
    return info;
  }

  /** Highest statement date among locked reconciliations (entries on or before it are locked). */
  function effectiveLockEnd(data) {
    var info = lockEndInfo(data);
    return info ? info.date : null;
  }

  function isDateLocked(data, dateStr) {
    var end = effectiveLockEnd(data);
    return end !== null && dateStr <= end;
  }

  function findReconciliation(data, month) {
    var list = data.reconciliations || [];
    for (var i = 0; i < list.length; i++) if (list[i].month === month) return list[i];
    return null;
  }

  /** True when the stored snapshot no longer matches the entries as of its statement date. */
  function isSnapshotStale(r) {
    return !!r && r.fingerprint !== fingerprintOf(state, r.statementDate);
  }

  function voidModeText(tx) {
    if (!tx.voided) return "";
    return tx.voidEffectiveDate ? ("stopped payment / cancelled, effective " + tx.voidEffectiveDate) : "entered in error — retroactive correction";
  }

  /* ------------------------------------------------------------------ */
  /* 5. Text builders                                                    */
  /* ------------------------------------------------------------------ */

  function describeTx(tx) {
    var parts = [];
    if (tx.method) parts.push(METHOD_LABEL[tx.method] || tx.method);
    if (tx.checkNumber) {
      if (tx.method === "check" && parts.length) parts[parts.length - 1] += " #" + tx.checkNumber;
      else parts.push("#" + tx.checkNumber);
    }
    if (tx.payee) parts.push(tx.payee);
    if (tx.memo) parts.push(tx.memo);
    return parts.join(" · ") || "—";
  }

  function txStatusText(tx) {
    if (tx.voided) return "Voided";
    if (tx.status === "cleared") return "Cleared " + (tx.clearedDate || "");
    if (tx.type === "deposit") return "Outstanding (deposit in transit)";
    return "Outstanding";
  }

  function txAuditSummary(tx, matter, client) {
    var who = (client ? client.name : "Unknown client") + " — " + (matter ? matter.name + " (" + matter.reference + ")" : "Unknown matter");
    return (TX_TYPE_LABEL[tx.type] || tx.type) + " " + formatSignedCents(txSignedCents(tx)) + " dated " + tx.date +
      " · " + who + " · " + txStatusText(tx) + " · " + describeTx(tx);
  }

  /* ------------------------------------------------------------------ */
  /* 6. CSV (formula-injection safe)                                     */
  /* ------------------------------------------------------------------ */

  /**
   * Any text cell that begins with =, +, -, @, tab or carriage return is prefixed with
   * an apostrophe so spreadsheet apps never evaluate it as a formula. Then RFC 4180 quoting.
   */
  function csvCell(value) {
    var s = value === null || value === undefined ? "" : String(value);
    // Neutralize spreadsheet formulas: trigger characters after optional whitespace/control prefix,
    // leading tab/CR/LF, and full-width variants that some spreadsheet apps normalize.
    var bad = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/.test(s) || /^[\t\r\n]/.test(s);
    if (!bad && s.indexOf(";") >= 0) { s.split(";").forEach(function (part) { if (/^[\s\u0000-\u001f"']*[=+\-@＝＋－＠]/.test(part)) bad = true; }); }
    if (bad) s = "'" + s;
    if (/[",\r\n\t]/.test(s)) s = "\"" + s.replace(/"/g, "\"\"") + "\"";
    return s;
  }

  function csvRow(cells) {
    return cells.map(csvCell).join(",");
  }

  function buildTransactionsCSV(data) {
    var header = ["Date", "Matter ID", "Client", "Matter", "Type", "Direction", "Amount (USD)", "Status",
      "Cleared Date", "Method", "Check #", "Payee", "Memo", "Voided", "Void Reason", "Entry ID"];
    var rows = [csvRow(header)];
    var sorted = (data.transactions || []).slice().sort(compareTx);
    sorted.forEach(function (t) {
      var matter = findMatter(data, t.matterId);
      var client = matter ? findClient(data, matter.clientId) : null;
      rows.push(csvRow([
        t.date,
        matter ? matter.reference : "",
        client ? client.name : "",
        matter ? matter.name : "",
        TX_TYPE_LABEL[t.type] || t.type,
        t.type === "deposit" ? "In" : "Out",
        centsToInput(t.amountCents),
        t.voided ? "Voided" : (t.status === "cleared" ? "Cleared" : "Outstanding"),
        t.clearedDate || "",
        METHOD_LABEL[t.method] || t.method || "",
        t.checkNumber || "",
        t.payee || "",
        t.memo || "",
        t.voided ? "Yes" : "No",
        t.voidReason || "",
        t.id
      ]));
    });
    return rows.join("\r\n") + "\r\n";
  }

  function buildAuditCSV(data) {
    var rows = [csvRow(["Timestamp (ISO 8601)", "Action", "Details", "Entry ID"])];
    (data.auditLog || []).forEach(function (e) {
      rows.push(csvRow([e.timestamp, e.action, e.detail, e.id]));
    });
    return rows.join("\r\n") + "\r\n";
  }

  /* ------------------------------------------------------------------ */
  /* 7. Validation (forms, backup, stored data)                          */
  /* ------------------------------------------------------------------ */

  function isSafeInt(v) { return typeof v === "number" && Number.isSafeInteger(v); }
  function isIntCents(v) { return isSafeInt(v) && Math.abs(v) <= MAX_AMOUNT_CENTS; }
  function isPosCents(v) { return isSafeInt(v) && v > 0 && v <= MAX_AMOUNT_CENTS; }
  function isIdString(v) { return typeof v === "string" && /^[A-Za-z0-9_\-]{1,80}$/.test(v); }
  function isNonEmptyStr(v, max) { return typeof v === "string" && v.trim().length > 0 && v.length <= max; }
  function isOptStr(v, max) { return typeof v === "string" && v.length <= max; }

  function emptyFirm() {
    return { name: "", trustAccountName: "", trustAccountLast4: "", attorneyName: "", barNumber: "" };
  }

  /**
   * Validates a backup payload or stored record and returns normalized data.
   * Rejects wrong app/schemaVersion, wrong types, non-integer cents, dangling references,
   * invalid dates, reversed cleared dates and anything over the storage caps.
   */
  function validateBackup(raw) {
    var errors = [];
    function fail(msg) { if (errors.length < 200) errors.push(msg); }
    if (!isPlainObject(raw)) return { ok: false, errors: ["The file is not a TrustTab backup."], data: null };
    if (raw.app !== "TrustTab") fail("This is not a TrustTab file (app must be \"TrustTab\").");
    if (raw.schemaVersion !== SCHEMA_VERSION) fail("Unsupported schemaVersion (expected " + SCHEMA_VERSION + ").");

    // Firm
    var firm = emptyFirm();
    if (raw.firm !== undefined) {
      if (!isPlainObject(raw.firm)) fail("firm must be an object.");
      else {
        ["name", "trustAccountName", "attorneyName"].forEach(function (k) {
          if (raw.firm[k] !== undefined) {
            if (typeof raw.firm[k] !== "string" || raw.firm[k].length > 120) fail("firm." + k + " must be text up to 120 characters.");
            else firm[k] = raw.firm[k];
          }
        });
        if (raw.firm.barNumber !== undefined) {
          if (typeof raw.firm.barNumber !== "string" || raw.firm.barNumber.length > 40) fail("firm.barNumber must be text up to 40 characters.");
          else firm.barNumber = raw.firm.barNumber;
        }
        if (raw.firm.trustAccountLast4 !== undefined) {
          if (typeof raw.firm.trustAccountLast4 !== "string" || !/^\d{0,4}$/.test(raw.firm.trustAccountLast4)) fail("firm.trustAccountLast4 must be 0 to 4 digits.");
          else firm.trustAccountLast4 = raw.firm.trustAccountLast4;
        }
      }
    }

    // Clients (dictionaries are prototype-free so keys like "constructor" are safe)
    var clients = [];
    var clientIds = Object.create(null);
    if (!Array.isArray(raw.clients)) fail("clients must be a list.");
    else if (raw.clients.length > MAX_CLIENTS) fail("clients exceed the limit of " + MAX_CLIENTS + ".");
    else {
      raw.clients.forEach(function (c, i) {
        var label = "clients[" + i + "]";
        if (!isPlainObject(c)) { fail(label + " must be an object."); return; }
        if (!isIdString(c.id)) { fail(label + " has an invalid id."); return; }
        if (clientIds[c.id]) { fail(label + " duplicates client id " + c.id + "."); return; }
        if (!isNonEmptyStr(c.name, 120)) { fail(label + " needs a client name up to 120 characters."); return; }
        if (typeof c.createdAt !== "string" || c.createdAt.length > 40) { fail(label + " has an invalid createdAt."); return; }
        clientIds[c.id] = true;
        clients.push({ id: c.id, name: c.name.trim(), createdAt: c.createdAt });
      });
    }

    // Matters
    var matters = [];
    var matterIds = Object.create(null);
    var references = Object.create(null);
    if (!Array.isArray(raw.matters)) fail("matters must be a list.");
    else if (raw.matters.length > MAX_MATTERS) fail("matters exceed the limit of " + MAX_MATTERS + ".");
    else {
      raw.matters.forEach(function (m, i) {
        var label = "matters[" + i + "]";
        if (!isPlainObject(m)) { fail(label + " must be an object."); return; }
        if (!isIdString(m.id)) { fail(label + " has an invalid id."); return; }
        if (matterIds[m.id]) { fail(label + " duplicates matter id " + m.id + "."); return; }
        if (typeof m.clientId !== "string" || !clientIds[m.clientId]) { fail(label + " refers to a client that is not in the file."); return; }
        if (!isNonEmptyStr(m.name, 120)) { fail(label + " needs a matter name up to 120 characters."); return; }
        if (!isNonEmptyStr(m.reference, 60)) { fail(label + " needs a Matter ID up to 60 characters."); return; }
        var refKey = m.reference.trim().toLowerCase();
        if (references[refKey]) { fail(label + " reuses Matter ID \"" + m.reference + "\"."); return; }
        if (MATTER_STATUSES.indexOf(m.status) === -1) { fail(label + " has an invalid status."); return; }
        if (m.openedDate !== "" && m.openedDate !== null && m.openedDate !== undefined && !isISODateString(m.openedDate)) { fail(label + " has an invalid opening date."); return; }
        if (typeof m.createdAt !== "string" || m.createdAt.length > 40) { fail(label + " has an invalid createdAt."); return; }
        references[refKey] = true;
        matterIds[m.id] = true;
        matters.push({
          id: m.id, clientId: m.clientId, name: m.name.trim(), reference: m.reference.trim(),
          status: m.status, openedDate: m.openedDate || "", createdAt: m.createdAt
        });
      });
    }

    // Transactions
    var transactions = [];
    var txIds = Object.create(null);
    if (!Array.isArray(raw.transactions)) fail("transactions must be a list.");
    else if (raw.transactions.length > MAX_TRANSACTIONS) fail("transactions exceed the limit of " + MAX_TRANSACTIONS + ".");
    else {
      raw.transactions.forEach(function (t, i) {
        var label = "transactions[" + i + "]";
        if (!isPlainObject(t)) { fail(label + " must be an object."); return; }
        if (!isIdString(t.id)) { fail(label + " has an invalid id."); return; }
        if (txIds[t.id]) { fail(label + " duplicates transaction id " + t.id + "."); return; }
        if (typeof t.matterId !== "string" || !matterIds[t.matterId]) { fail(label + " refers to a matter that is not in the file."); return; }
        if (!isISODateString(t.date)) { fail(label + " has an invalid date."); return; }
        if (TX_TYPES.indexOf(t.type) === -1) { fail(label + " has an invalid type."); return; }
        if (!isPosCents(t.amountCents)) { fail(label + " must store the amount as a positive whole number of cents."); return; }
        if (t.status !== "cleared" && t.status !== "outstanding") { fail(label + " has an invalid status."); return; }
        var clearedDate = t.clearedDate === undefined ? null : t.clearedDate;
        if (clearedDate !== null && !isISODateString(clearedDate)) { fail(label + " has an invalid cleared date."); return; }
        if (t.status === "cleared") {
          if (clearedDate === null) { fail(label + " is cleared but has no cleared date."); return; }
          if (clearedDate < t.date) { fail(label + " cleared date is before its transaction date."); return; }
        } else if (clearedDate !== null) {
          fail(label + " is outstanding but has a cleared date."); return;
        }
        if (BANK_INITIATED_TYPES[t.type] === true && (t.status !== "cleared" || clearedDate !== t.date)) {
          fail(label + " is a bank fee or returned deposit and must be cleared on its transaction date."); return;
        }
        var method = t.method === undefined || t.method === null ? "" : t.method;
        if (method !== "" && METHODS.indexOf(method) === -1) { fail(label + " has an invalid method."); return; }
        if (!isOptStr(t.checkNumber === undefined || t.checkNumber === null ? "" : t.checkNumber, 20)) { fail(label + " check number is too long."); return; }
        if (!isOptStr(t.payee === undefined || t.payee === null ? "" : t.payee, 120)) { fail(label + " payee is too long."); return; }
        if (!isOptStr(t.memo === undefined || t.memo === null ? "" : t.memo, 200)) { fail(label + " memo is too long."); return; }
        if (typeof t.voided !== "boolean") { fail(label + " voided must be true or false."); return; }
        var voidedAt = t.voidedAt === undefined ? null : t.voidedAt;
        if (voidedAt !== null && (typeof voidedAt !== "string" || voidedAt.length > 40)) { fail(label + " has an invalid voidedAt."); return; }
        if (!isOptStr(t.voidReason === undefined || t.voidReason === null ? "" : t.voidReason, 300)) { fail(label + " void reason is too long."); return; }
        var voidEffectiveDate = t.voidEffectiveDate === undefined || t.voidEffectiveDate === null ? null : t.voidEffectiveDate;
        if (voidEffectiveDate !== null) {
          if (!isISODateString(voidEffectiveDate)) { fail(label + " has an invalid void effective date."); return; }
          if (voidEffectiveDate < t.date) { fail(label + " void effective date is before its transaction date."); return; }
          if (voidEffectiveDate > todayISO()) { fail(label + " void effective date cannot be in the future."); return; }
          if (t.voided !== true) { fail(label + " has a void effective date but is not voided."); return; }
        }
        if (t.voided) {
          if (!voidedAt) { fail(label + " is voided but has no void timestamp."); return; }
          if (!isNonEmptyStr(t.voidReason || "", 300)) { fail(label + " is voided but has no void reason."); return; }
        }
        if (t.type === "returned_deposit") {
          if (!isNonEmptyStr(t.memo || "", 200)) { fail(label + " is a returned deposit and needs a memo explaining the reversal."); return; }
          if (method !== "" && method !== "other") { /* allowed, informational */ }
        }
        if (typeof t.createdAt !== "string" || t.createdAt.length > 40) { fail(label + " has an invalid createdAt."); return; }
        txIds[t.id] = true;
        transactions.push({
          id: t.id, matterId: t.matterId, date: t.date, type: t.type, amountCents: t.amountCents,
          status: t.status, clearedDate: clearedDate, method: method, checkNumber: t.checkNumber || "",
          payee: t.payee || "", memo: t.memo || "", voided: t.voided, voidedAt: voidedAt,
          voidReason: t.voidReason || "", voidEffectiveDate: voidEffectiveDate, createdAt: t.createdAt
        });
      });
    }

    // Reconciliations
    var reconciliations = [];
    var recIds = Object.create(null);
    var recMonths = Object.create(null);
    if (!Array.isArray(raw.reconciliations)) fail("reconciliations must be a list.");
    else if (raw.reconciliations.length > MAX_RECONCILIATIONS) fail("reconciliations exceed the limit of " + MAX_RECONCILIATIONS + ".");
    else {
      raw.reconciliations.forEach(function (r, i) {
        var label = "reconciliations[" + i + "]";
        if (!isPlainObject(r)) { fail(label + " must be an object."); return; }
        if (!isIdString(r.id)) { fail(label + " has an invalid id."); return; }
        if (recIds[r.id]) { fail(label + " duplicates reconciliation id " + r.id + "."); return; }
        if (!isValidMonthKey(r.month)) { fail(label + " has an invalid month."); return; }
        if (recMonths[r.month]) { fail(label + " duplicates reconciliation month " + r.month + "."); return; }
        if (!isISODateString(r.statementDate) || r.statementDate !== lastDayOfMonth(r.month)) { fail(label + " statement date must be the last day of the month."); return; }
        if (r.statementDate >= todayISO()) { fail(label + " statement date must be a month that has already ended."); return; }
        var moneyKeys = ["statementEndingBalanceCents", "depositsInTransitCents", "outstandingCents", "adjustedBankCents", "bookBalanceCents", "ledgerSumCents", "differenceCents"];
        for (var k = 0; k < moneyKeys.length; k++) {
          if (!isSafeInt(r[moneyKeys[k]])) { fail(label + "." + moneyKeys[k] + " must be a whole number of cents."); return; }
        }
        if (r.depositsInTransitCents < 0 || r.outstandingCents < 0) { fail(label + " totals cannot be negative."); return; }
        if (r.adjustedBankCents !== r.statementEndingBalanceCents + r.depositsInTransitCents - r.outstandingCents) { fail(label + ".adjustedBankCents does not equal statement ending + deposits in transit - outstanding."); return; }
        if (r.differenceCents !== r.adjustedBankCents - r.bookBalanceCents) { fail(label + ".differenceCents does not equal adjusted bank minus book balance."); return; }
        if (r.reconciled !== true && r.reconciled !== false) { fail(label + " reconciled must be true or false."); return; }
        if (r.reconciled && r.differenceCents !== 0) { fail(label + " is marked reconciled but has a non-zero difference."); return; }
        if (r.locked !== true && r.locked !== false) { fail(label + " locked must be true or false."); return; }
        if (!Array.isArray(r.depositsInTransit) || !Array.isArray(r.outstanding)) { fail(label + " item lists must be arrays."); return; }
        if (r.depositsInTransit.some(function (x) { return typeof x !== "string"; }) || r.outstanding.some(function (x) { return typeof x !== "string"; })) { fail(label + " item lists must contain entry ids."); return; }
        if (!isOptStr(r.note === undefined ? "" : r.note, 300)) { fail(label + " note is too long."); return; }
        if (typeof r.fingerprint !== "string" || r.fingerprint.length > 64) { fail(label + " has an invalid fingerprint."); return; }
        var lockedAt = r.lockedAt === undefined ? null : r.lockedAt;
        var lockedThrough = r.lockedThrough === undefined ? null : r.lockedThrough;
        var unlockedAt = r.unlockedAt === undefined ? null : r.unlockedAt;
        if (lockedAt !== null && typeof lockedAt !== "string") { fail(label + " has an invalid lockedAt."); return; }
        if (lockedThrough !== null && !isISODateString(lockedThrough)) { fail(label + " has an invalid lockedThrough."); return; }
        if (unlockedAt !== null && typeof unlockedAt !== "string") { fail(label + " has an invalid unlockedAt."); return; }
        if (r.locked && (lockedAt === null || lockedThrough !== r.statementDate)) { fail(label + " is locked without a lock timestamp or matching lockedThrough date."); return; }
        if (!r.locked && lockedThrough !== null) { fail(label + " is unlocked but still has lockedThrough."); return; }
        if (r.locked && (r.differenceCents !== 0 || r.reconciled !== true)) { fail(label + " cannot be locked without a $0.00 reconciled result."); return; }
        if (!isOptStr(r.unlockReason === undefined ? "" : r.unlockReason, 300)) { fail(label + " unlock reason is too long."); return; }
        if (typeof r.createdAt !== "string" || r.createdAt.length > 40) { fail(label + " has an invalid createdAt."); return; }
        if (typeof r.updatedAt !== "string" || r.updatedAt.length > 40) { fail(label + " has an invalid updatedAt."); return; }
        // Version history (previous saved results of this month)
        var versions = [];
        if (r.versions !== undefined) {
          if (!Array.isArray(r.versions)) { fail(label + ".versions must be a list."); return; }
          if (r.versions.length > 200) { fail(label + ".versions exceeds the limit of 200."); return; }
          for (var vi = 0; vi < r.versions.length; vi++) {
            var vv = r.versions[vi];
            if (!isPlainObject(vv)) { fail(label + ".versions[" + vi + "] must be an object."); return; }
            for (var vk = 0; vk < moneyKeys.length; vk++) {
              if (!isSafeInt(vv[moneyKeys[vk]])) { fail(label + ".versions[" + vi + "]." + moneyKeys[vk] + " must be a whole number of cents."); return; }
            }
            if (typeof vv.reconciled !== "boolean" || typeof vv.locked !== "boolean") { fail(label + ".versions[" + vi + "] flags must be true or false."); return; }
            if (typeof vv.updatedAt !== "string" || vv.updatedAt.length > 40) { fail(label + ".versions[" + vi + "] has an invalid updatedAt."); return; }
            versions.push({
              statementEndingBalanceCents: vv.statementEndingBalanceCents,
              depositsInTransitCents: vv.depositsInTransitCents, outstandingCents: vv.outstandingCents,
              adjustedBankCents: vv.adjustedBankCents, bookBalanceCents: vv.bookBalanceCents,
              ledgerSumCents: vv.ledgerSumCents, differenceCents: vv.differenceCents,
              reconciled: vv.reconciled, locked: vv.locked,
              lockedAt: typeof vv.lockedAt === "string" ? vv.lockedAt : null,
              updatedAt: vv.updatedAt, note: isOptStr(vv.note === undefined ? "" : vv.note, 300) ? (vv.note || "") : ""
            });
          }
        }
        // Per-item verification checklist
        var checked = {};
        if (r.checked !== undefined) {
          if (!isPlainObject(r.checked)) { fail(label + ".checked must be an object."); return; }
          var ckKeys = Object.keys(r.checked);
          if (ckKeys.length > 20000) { fail(label + ".checked has too many keys."); return; }
          for (var ci = 0; ci < ckKeys.length; ci++) {
            if (typeof r.checked[ckKeys[ci]] !== "boolean") { fail(label + ".checked values must be true or false."); return; }
            checked[ckKeys[ci]] = r.checked[ckKeys[ci]];
          }
        }
        recIds[r.id] = true;
        recMonths[r.month] = true;
        reconciliations.push({
          id: r.id, month: r.month, statementDate: r.statementDate,
          statementEndingBalanceCents: r.statementEndingBalanceCents,
          depositsInTransitCents: r.depositsInTransitCents, outstandingCents: r.outstandingCents,
          adjustedBankCents: r.adjustedBankCents, bookBalanceCents: r.bookBalanceCents,
          ledgerSumCents: r.ledgerSumCents, differenceCents: r.differenceCents,
          reconciled: r.reconciled, locked: r.locked, lockedAt: lockedAt, lockedThrough: lockedThrough,
          unlockedAt: unlockedAt, unlockReason: r.unlockReason || "",
          depositsInTransit: r.depositsInTransit.slice(), outstanding: r.outstanding.slice(),
          checked: checked, versions: versions,
          note: r.note || "", fingerprint: r.fingerprint, createdAt: r.createdAt, updatedAt: r.updatedAt
        });
      });
    }

    // Audit log
    var auditLog = [];
    if (!Array.isArray(raw.auditLog)) fail("auditLog must be a list.");
    else if (raw.auditLog.length > MAX_AUDIT) fail("auditLog exceeds the limit of " + MAX_AUDIT + " entries.");
    else {
      raw.auditLog.forEach(function (e, i) {
        var label = "auditLog[" + i + "]";
        if (!isPlainObject(e)) { fail(label + " must be an object."); return; }
        if (typeof e.id !== "string" || e.id.length === 0 || e.id.length > 80) { fail(label + " has an invalid id."); return; }
        if (typeof e.timestamp !== "string" || e.timestamp.length > 40 || isNaN(Date.parse(e.timestamp))) { fail(label + " has an invalid ISO timestamp."); return; }
        if (typeof e.action !== "string" || e.action.length === 0 || e.action.length > 60 || !hasOwn(ACTION_LABEL, e.action)) { fail(label + " has an unknown action."); return; }
        if (typeof e.detail !== "string" || e.detail.length > 2000) { fail(label + " detail must be text up to 2000 characters."); return; }
        auditLog.push({ id: e.id, timestamp: e.timestamp, action: e.action, detail: e.detail });
      });
    }

    if (errors.length) return { ok: false, errors: errors, data: null };
    return {
      ok: true, errors: [],
      data: { firm: firm, clients: clients, matters: matters, transactions: transactions, reconciliations: reconciliations, auditLog: auditLog }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 8. Sample (demo) data — in memory only                              */
  /* ------------------------------------------------------------------ */

  function buildDemoData(now) {
    var d = now || new Date();
    var tUTC = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    var cur = new Date(tUTC);
    var py = cur.getUTCFullYear(), pm = cur.getUTCMonth(); // pm is 0-based index of current month → previous month index
    var prevYear = pm === 0 ? py - 1 : py;
    var prevMonthIdx = pm === 0 ? 11 : pm - 1;
    var lastDay = new Date(Date.UTC(prevYear, prevMonthIdx + 1, 0)).getUTCDate();
    var monthKey = prevYear + "-" + pad2(prevMonthIdx + 1);
    function dPrev(day) { return isoFromUTC(Date.UTC(prevYear, prevMonthIdx, Math.min(Math.max(1, day), lastDay))); }
    function stamp(day, hour) { return new Date(Date.UTC(prevYear, prevMonthIdx, Math.min(day, lastDay), hour || 16, 0, 0)).toISOString(); }
    function addDays(iso, n) { return addDaysISO(iso, n); }
    var statementDate = dPrev(lastDay);

    var firm = {
      name: "Riverbend Law PLLC",
      trustAccountName: "IOLTA Trust Account",
      trustAccountLast4: "4821",
      attorneyName: "Jordan A. Reyes",
      barNumber: "OR-081234"
    };

    var clients = [
      { id: "demo-cl-1", name: "Margaret Whitfield", createdAt: stamp(2, 15) },
      { id: "demo-cl-2", name: "Daniel Okafor", createdAt: stamp(1, 15) },
      { id: "demo-cl-3", name: "Priya Raman", createdAt: stamp(8, 15) },
      { id: "demo-cl-4", name: "Thomas Becker", createdAt: stamp(5, 15) }
    ];
    var matters = [
      { id: "demo-mt-1", clientId: "demo-cl-1", name: "Estate Administration", reference: prevYear + "-0142", status: "active", openedDate: dPrev(2), createdAt: stamp(2, 15) },
      { id: "demo-mt-2", clientId: "demo-cl-2", name: "Commercial Lease Review", reference: prevYear + "-0157", status: "active", openedDate: dPrev(1), createdAt: stamp(1, 15) },
      { id: "demo-mt-3", clientId: "demo-cl-3", name: "Residential Purchase — Maple St", reference: prevYear + "-0163", status: "active", openedDate: dPrev(8), createdAt: stamp(8, 15) },
      { id: "demo-mt-4", clientId: "demo-cl-4", name: "Small Estate Probate", reference: prevYear + "-0170", status: "active", openedDate: dPrev(5), createdAt: stamp(5, 15) }
    ];

    var seed = [
      // Whitfield: 12,500.00 − 455.00 − 2,500.00 = 9,545.00
      ["demo-tx-101", "demo-mt-1", dPrev(3), "deposit", 1250000, "cleared", dPrev(5), "wire", "", "", "Retainer — estate administration"],
      ["demo-tx-102", "demo-mt-1", dPrev(10), "disbursement", 45500, "cleared", dPrev(12), "check", "1042", "County Probate Court", "Filing fee"],
      ["demo-tx-103", "demo-mt-1", dPrev(24), "fee_transfer", 250000, "cleared", dPrev(26), "ach", "", "Firm operating account", "Earned fee — invoice 1042"],
      // Okafor: 5,000.00 − 650.00 (outstanding check #1043) − 1,750.00 = 2,600.00
      ["demo-tx-201", "demo-mt-2", dPrev(2), "deposit", 500000, "cleared", dPrev(4), "ach", "", "Daniel Okafor", "Advance fee retainer"],
      ["demo-tx-202", "demo-mt-2", dPrev(18), "disbursement", 65000, "outstanding", null, "check", "1043", "Lakeshore Title Search Co.", "Title search"],
      ["demo-tx-203", "demo-mt-2", dPrev(22), "fee_transfer", 175000, "cleared", dPrev(23), "ach", "", "Firm operating account", "Earned fee — invoice 1051"],
      // Raman: 25,000.00 − 24,200.00 + 2,400.00 (deposit in transit) = 3,200.00
      ["demo-tx-301", "demo-mt-3", dPrev(9), "deposit", 2500000, "cleared", dPrev(11), "wire", "", "Priya Raman", "Purchase funds"],
      ["demo-tx-302", "demo-mt-3", dPrev(16), "disbursement", 2420000, "cleared", dPrev(18), "wire", "", "Lakeshore Title Escrow", "Closing funds"],
      ["demo-tx-303", "demo-mt-3", dPrev(lastDay - 1), "deposit", 240000, "outstanding", null, "check", "2210", "Priya Raman", "Additional closing costs — in transit"],
      // Becker: 3,200.00 − 850.00 = 2,350.00
      ["demo-tx-401", "demo-mt-4", dPrev(6), "deposit", 320000, "cleared", dPrev(8), "check", "8841", "Thomas Becker", "Retainer"],
      ["demo-tx-402", "demo-mt-4", dPrev(20), "fee_transfer", 85000, "cleared", dPrev(21), "ach", "", "Firm operating account", "Earned fee — invoice 1058"]
    ];

    var transactions = seed.map(function (row, idx) {
      var day = Number(row[2].slice(-2));
      return {
        id: row[0], matterId: row[1], date: row[2], type: row[3], amountCents: row[4],
        status: row[5], clearedDate: row[6], method: row[7], checkNumber: row[8],
        payee: row[9], memo: row[10], voided: false, voidedAt: null, voidReason: "",
        createdAt: stamp(Math.max(1, Math.min(day, lastDay) - 1), 16) + "-" + pad2(idx)
      };
    });
    // make createdAt strictly increasing & ISO-sortable
    transactions.forEach(function (tx, idx) {
      tx.createdAt = new Date(Date.UTC(prevYear, prevMonthIdx, Math.min(Math.max(1, Number(tx.date.slice(-2))), lastDay), 14, 0, idx)).toISOString();
    });

    var data = { firm: firm, clients: clients, matters: matters, transactions: transactions, reconciliations: [], auditLog: [] };

    // Audit trail for the sample
    var audit = [];
    var seq = 0;
    function addAudit(day, hour, action, detail) {
      seq += 1;
      audit.push({
        id: "demo-au-" + pad2(seq),
        timestamp: new Date(Date.UTC(prevYear, prevMonthIdx, Math.min(day, lastDay), hour, seq % 60, 0)).toISOString(),
        action: action, detail: detail
      });
    }
    clients.forEach(function (c) { addAudit(Number(c.createdAt.slice(8, 10)), 15, "client.create", "Client created: " + c.name); });
    matters.forEach(function (m) {
      var c = findClient(data, m.clientId);
      addAudit(Number(m.createdAt.slice(8, 10)), 15, "matter.create", "Matter created: " + c.name + " — " + m.name + " (Matter ID " + m.reference + ")");
    });
    transactions.forEach(function (tx) {
      var m = findMatter(data, tx.matterId);
      var c = m ? findClient(data, m.clientId) : null;
      addAudit(Number(tx.date.slice(-2)), 16, "transaction.create", "Posted " + txAuditSummary(tx, m, c));
    });

    // Sample reconciliation for the previous month (reconciled to $0.00)
    var ending = 1594500; // 17,695.00 book − 2,400.00 in transit + 650.00 outstanding
    var calc = computeReconciliation(data, statementDate, ending);
    var fp = fingerprintOf(data, statementDate);
    addAudit(lastDay, 17, "reconciliation.save",
      monthLabel(monthKey) + ": statement ending " + formatCents(ending) + ", deposits in transit " + formatCents(calc.depositsInTransitCents) +
      ", outstanding " + formatCents(calc.outstandingCents) + " → adjusted bank " + formatCents(calc.adjustedBankCents) +
      "; trust book " + formatCents(calc.bookBalanceCents) + "; client ledger sum " + formatCents(calc.ledgerSumCents) +
      "; difference " + formatCents(calc.differenceCents) + (calc.reconciled ? " — RECONCILED" : " — OUT OF BALANCE"));
    var nowIso = new Date().toISOString();
    data.reconciliations.push({
      id: "recon_" + monthKey, month: monthKey, statementDate: statementDate,
      statementEndingBalanceCents: ending,
      depositsInTransitCents: calc.depositsInTransitCents, outstandingCents: calc.outstandingCents,
      adjustedBankCents: calc.adjustedBankCents, bookBalanceCents: calc.bookBalanceCents,
      ledgerSumCents: calc.ledgerSumCents, differenceCents: calc.differenceCents,
      reconciled: calc.reconciled, locked: false, lockedAt: null, lockedThrough: null,
      unlockedAt: null, unlockReason: "",
      depositsInTransit: calc.depositsInTransit.slice(), outstanding: calc.outstanding.slice(),
      checked: {}, versions: [],
      note: "Sample reconciliation", fingerprint: fp, createdAt: nowIso, updatedAt: nowIso
    });
    data.auditLog = audit;
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* 9. State and storage                                                */
  /* ------------------------------------------------------------------ */

  var state = {
    demoMode: true,
    demoDirty: false,
    demoReturn: null, // real data set aside while viewing the sample
    firm: emptyFirm(),
    clients: [],
    matters: [],
    transactions: [],
    reconciliations: [],
    auditLog: [],
    pro: { unlocked: false, key: "", verifiedAt: "" },
    terms: { acceptedAt: "", version: "" },
    revision: 0,
    meta: { lastBackupAt: "", dirtySinceBackup: false },
    storageError: null,
    conflict: false,
    activeTab: "ledgers",
    selectedMatterId: "",
    reconMonth: prevMonthKey(),
    reconStatementInput: "",
    reconNote: "",
    reconConfirm: false,
    reconConfirmKey: "",
    reconChecked: {},
    reconMessage: null,
    pendingVoidId: null,
    pendingClearId: null,
    pendingClearAction: null,
    pendingUnlockId: null,
    editingMatterId: null,
    txMatterId: null,
    txAck: { key: "", kind: "" },
    lastRenderedDay: ""
  };

  var persistRequested = false;

  function emptyPro() { return { unlocked: false, key: "", verifiedAt: "" }; }

  function setData(data) {
    state.firm = data.firm;
    state.clients = data.clients;
    state.matters = data.matters;
    state.transactions = data.transactions;
    state.reconciliations = data.reconciliations;
    state.auditLog = data.auditLog;
  }

  function captureData() {
    return {
      firm: state.firm, clients: state.clients, matters: state.matters,
      transactions: state.transactions, reconciliations: state.reconciliations, auditLog: state.auditLog
    };
  }

  /** Returns null (first visit), {failed:true, blocked?, raw, errors}, or stored record. */
  function loadStored() {
    var raw;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (accessErr) {
      return { failed: true, blocked: true, raw: "", errors: ["This browser is blocking site storage."] };
    }
    if (raw === null) return null;
    try {
      var parsed;
      try { parsed = JSON.parse(raw); } catch (parseErr) { return { failed: true, raw: raw, errors: ["Saved data is not valid JSON."] }; }
      var result = validateBackup(parsed);
      if (!result.ok) return { failed: true, raw: raw, errors: result.errors };
      var pro = isPlainObject(parsed.pro) ? parsed.pro : {};
      var meta = isPlainObject(parsed.meta) ? parsed.meta : {};
      var terms = isPlainObject(parsed.terms) ? parsed.terms : {};
      var proKey = typeof pro.key === "string" ? pro.key : "";
      // Pro only counts as unlocked when a verified key is actually stored with it.
      var proUnlocked = pro.unlocked === true && proKey.trim() !== "";
      return {
        data: result.data,
        pro: { unlocked: proUnlocked, key: proUnlocked ? proKey : "", verifiedAt: typeof pro.verifiedAt === "string" ? pro.verifiedAt : "" },
        terms: {
          acceptedAt: typeof terms.acceptedAt === "string" ? terms.acceptedAt : "",
          version: typeof terms.version === "string" ? terms.version : ""
        },
        revision: Number.isInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
        meta: { lastBackupAt: typeof meta.lastBackupAt === "string" ? meta.lastBackupAt : "", dirtySinceBackup: meta.dirtySinceBackup === true }
      };
    } catch (err) {
      return { failed: true, raw: raw, errors: [String(err && err.message ? err.message : err)] };
    }
  }

  /** Refuse new changes while another tab has saved a newer revision. */
  function guardConflict() {
    if (!state.conflict) return false;
    toast("This ledger changed in another tab. Reload before making changes.", "danger");
    return true;
  }

  function showSaveFailure() {
    var el = $("#save-banner");
    if (el) el.hidden = false;
  }

  function showConflictBanner() {
    state.conflict = true;
    var el = $("#conflict-banner");
    if (el) el.hidden = false;
  }

  function requestPersist() {
    if (persistRequested) return;
    persistRequested = true;
    if (window.navigator && navigator.storage && typeof navigator.storage.persist === "function") {
      try { navigator.storage.persist().catch(function () {}); } catch (e) { /* ignore */ }
    }
  }

  /**
   * Persists the ledger. Returns true on success (or in the unsaved sample sandbox).
   * Returns false when the browser refused the write, another tab saved first, or data
   * needs recovery — a persistent banner is shown in each case.
   */
  function save(options) {
    var opts = options || {};
    if (state.demoMode) {
      if (!opts.backup) state.demoDirty = true;
      return true;
    }
    if (state.storageError) return false;
    if (state.conflict) { showConflictBanner(); return false; }
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw !== null && !opts.force) {
        var existingRev = state.revision;
        try {
          var parsed = JSON.parse(raw);
          existingRev = Number.isInteger(parsed.revision) ? parsed.revision : state.revision;
        } catch (parseErr) { showConflictBanner(); return false; }
        if (existingRev !== state.revision) { showConflictBanner(); return false; }
      }
      if (!opts.backup) state.meta.dirtySinceBackup = true;
      var nextRevision = (state.revision || 0) + 1;
      var record = {
        app: "TrustTab",
        schemaVersion: SCHEMA_VERSION,
        revision: nextRevision,
        savedAt: new Date().toISOString(),
        firm: state.firm,
        clients: state.clients,
        matters: state.matters,
        transactions: state.transactions,
        reconciliations: state.reconciliations,
        auditLog: state.auditLog,
        pro: state.pro,
        terms: state.terms,
        meta: state.meta
      };
      // Never write a record this app could not open again (keeps reload-safe).
      var check = validateBackup(record);
      if (!check.ok) {
        showSaveFailure();
        try { console.warn("TrustTab refused to save: " + check.errors[0]); } catch (e) { /* ignore */ }
        return false;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
      state.revision = nextRevision;
      var saveBanner = $("#save-banner");
      if (saveBanner) saveBanner.hidden = true;
      requestPersist();
      return true;
    } catch (err) {
      showSaveFailure();
      return false;
    }
  }

  function initState() {
    state.storageError = null;
    state.conflict = false;
    state.demoDirty = false;
    state.demoReturn = null;
    state.revision = 0;
    state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    state.terms = { acceptedAt: "", version: "" };

    var stored = loadStored();
    if (stored && stored.failed) {
      // Never overwrite or replace unreadable data: keep the raw copy and show a recovery notice.
      state.storageError = { raw: stored.raw, errors: stored.errors, blocked: stored.blocked === true };
      setData({ firm: emptyFirm(), clients: [], matters: [], transactions: [], reconciliations: [], auditLog: [] });
      state.pro = emptyPro();
      state.demoMode = false;
    } else if (stored) {
      setData(stored.data);
      state.pro = stored.pro;
      state.revision = stored.revision;
      state.meta = stored.meta;
      state.terms = stored.terms || { acceptedAt: "", version: "" };
      state.demoMode = false;
    } else {
      state.demoMode = true;
      setData(buildDemoData(new Date()));
      state.pro = emptyPro();
    }
    state.activeTab = "ledgers";
    resetViewState();
  }

  function resetViewState() {
    state.selectedMatterId = state.matters.length ? state.matters[0].id : "";
    state.reconMonth = prevMonthKey();
    state.reconMessage = null;
    state.editingMatterId = null;
    state.txMatterId = null;
    loadReconDraft();
  }

  function loadReconDraft() {
    var snap = findReconciliation(state, state.reconMonth);
    state.reconStatementInput = snap ? centsToInput(snap.statementEndingBalanceCents) : "";
    state.reconNote = snap ? snap.note : "";
    state.reconConfirm = false;
    state.reconConfirmKey = "";
    state.reconChecked = {};
    if (snap && snap.checked && typeof snap.checked === "object") {
      Object.keys(snap.checked).forEach(function (k) { if (snap.checked[k] === true) state.reconChecked[k] = true; });
    }
    state.reconMessage = null;
  }

  /* ------------------------------------------------------------------ */
  /* 10. Audit trail                                                     */
  /* ------------------------------------------------------------------ */

  function auditHasRoom(extra) {
    var need = extra || 1;
    if (state.auditLog.length + need > MAX_AUDIT) {
      toast("The audit log has reached its storage limit (" + MAX_AUDIT + " entries). Export a backup and start a new ledger.", "danger");
      return false;
    }
    return true;
  }

  var lastStampMs = 0;
  /** Strictly increasing ISO timestamp so same-millisecond entries keep their posting order. */
  function monotonicNow() {
    var ms = Date.now();
    if (ms <= lastStampMs) ms = lastStampMs + 1;
    lastStampMs = ms;
    return new Date(ms).toISOString();
  }

  function logAudit(action, detail) {
    state.auditLog.push({
      id: newId("au"),
      timestamp: new Date().toISOString(),
      action: action,
      detail: detail
    });
  }

  /* ------------------------------------------------------------------ */
  /* 11. DOM helpers (text-only rendering)                               */
  /* ------------------------------------------------------------------ */

  function appendChildren(el, children) {
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) appendChildren(el, c);
      else if (c instanceof Node) el.appendChild(c);
      else el.appendChild(document.createTextNode(String(c)));
    }
  }

  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === "class") el.className = value;
        else if (key === "dataset") Object.keys(value).forEach(function (d) { el.dataset[d] = value[d]; });
        else if (key.slice(0, 2) === "on" && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
        else if (value === true) el.setAttribute(key, "");
        else el.setAttribute(key, String(value));
      });
    }
    appendChildren(el, Array.prototype.slice.call(arguments, 2));
    return el;
  }

  var toastTimer = null;
  function toast(message, kind) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.className = "toast" + (kind === "danger" ? " is-danger" : "");
    el.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.hidden = true; }, 4200);
  }

  function showError(selector, message) {
    var el = $(selector);
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function hideError(selector) {
    var el = $(selector);
    if (el) { el.textContent = ""; el.hidden = true; }
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function moneySpan(cents, signed) {
    var text = signed ? formatSignedCents(cents) : formatCents(cents);
    return h("span", { class: "money" + (cents < 0 ? " neg" : "") }, text);
  }

  function statusBadgeForMatter(status) {
    return h("span", { class: "badge " + (status === "active" ? "badge-active" : "badge-closed") }, status === "active" ? "Active" : "Closed");
  }

  function statCard(label, value, sub, valueClass) {
    return h("div", { class: "stat-card" },
      h("div", { class: "stat-label" }, label),
      h("div", { class: "stat-value" + (valueClass ? " " + valueClass : "") }, value),
      h("div", { class: "stat-sub" }, sub)
    );
  }

  /* ------------------------------------------------------------------ */
  /* 12. Rendering — overall                                             */
  /* ------------------------------------------------------------------ */

  function dateChanged() {
    var today = todayISO();
    var changed = !!(state.lastRenderedDay && state.lastRenderedDay !== today);
    state.lastRenderedDay = today;
    return changed;
  }

  function renderStorageErrorBanner() {
    var el = $("#storage-error-inner");
    if (!el) return;
    el.replaceChildren();
    if (state.storageError.blocked) {
      el.appendChild(h("p", null,
        h("strong", null, "This browser is blocking site storage. "),
        "TrustTab cannot read or save your ledger because local storage is blocked for this site. Allow site data (cookies) for this site, then reload."
      ));
      var retry = h("button", { class: "btn btn-sm", type: "button", id: "btn-banner-reload" }, "Reload");
      retry.addEventListener("click", function () { window.location.reload(); });
      el.appendChild(retry);
      return;
    }
    el.appendChild(h("p", null,
      h("strong", null, "We couldn't open your saved trust ledger. Nothing was deleted. "),
      "Your data is still in this browser. Download the raw copy, or restore a backup file."
    ));
    var rawBtn = h("button", { class: "btn btn-sm", type: "button", id: "btn-banner-recovery-raw" }, "Download raw data");
    rawBtn.addEventListener("click", downloadRawRecovery);
    el.appendChild(rawBtn);
  }

  function needsBackupReminder() {
    if (state.demoMode || state.storageError || state.matters.length === 0) return false;
    var last = state.meta.lastBackupAt ? Date.parse(state.meta.lastBackupAt) : NaN;
    if (!isFinite(last)) return true;
    var latestRecon = 0;
    state.reconciliations.forEach(function (r) {
      var t = Date.parse(r.updatedAt || r.createdAt || "");
      if (isFinite(t) && t > latestRecon) latestRecon = t;
    });
    if (latestRecon > last) return true;
    return state.meta.dirtySinceBackup && (Date.now() - last) > 7 * DAY_MS;
  }

  function renderBanners() {
    var saveBanner = $("#save-banner");
    if (saveBanner && state.demoMode) saveBanner.hidden = true;
    var conflictBanner = $("#conflict-banner");
    if (conflictBanner) conflictBanner.hidden = !state.conflict;
    var storageBanner = $("#storage-error-banner");
    if (storageBanner) {
      storageBanner.hidden = !state.storageError;
      if (state.storageError) renderStorageErrorBanner();
    }
    var termsBanner = $("#terms-banner");
    if (termsBanner) termsBanner.hidden = !(!state.demoMode && !state.storageError && !termsAccepted() && (state.matters.length > 0 || state.clients.length > 0));
    var reminder = $("#backup-reminder");
    if (reminder) reminder.hidden = !needsBackupReminder();
    var startBtn = $("#btn-start-blank");
    if (startBtn) startBtn.textContent = state.demoReturn ? "Back to my ledger" : "Start my ledger";
  }

  function renderBackupMeta() {
    var el = $("#storage-usage");
    if (!el) return;
    if (state.demoMode) { el.textContent = "Sample data is held in memory only and is not saved."; el.className = "storage-usage"; return; }
    var raw = null;
    try { raw = window.localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    var chars = raw ? raw.length : 0;
    var kb = Math.round(chars / 1024);
    var pct = Math.min(100, Math.round((chars / 5000000) * 100));
    el.textContent = "Storage used: " + kb + " KB (about " + pct + "% of the typical 5 MB browser limit)." +
      (pct >= 70 ? " You are close to the limit: download a backup and consider starting a new ledger file for the next year." : "") +
      (state.meta.lastBackupAt ? " Last backup: " + formatDateTime(state.meta.lastBackupAt) + "." : " No backup downloaded yet.");
    el.className = "storage-usage" + (pct >= 70 ? " is-warn" : "");
  }

  function render() {
    var pill = $("#plan-pill");
    pill.textContent = state.demoMode ? "Demo data" : (state.pro.unlocked ? "Pro" : "Free plan");
    pill.className = "plan-pill" + (state.demoMode ? " is-demo" : state.pro.unlocked ? " is-pro" : "");
    pill.title = "Current plan on this browser";

    var banner = $("#demo-banner");
    if (banner) banner.hidden = !state.demoMode;

    var acceptBtn = $("#btn-terms-accept");
    if (acceptBtn) { acceptBtn.hidden = termsAccepted(); acceptBtn.style.display = termsAccepted() ? "none" : ""; }

    document.body.classList.remove("print-recon", "print-ledger");
    renderBanners();

    $$(".tab").forEach(function (btn) { btn.setAttribute("aria-selected", btn.dataset.tab === state.activeTab ? "true" : "false"); });
    $$(".tab-panel").forEach(function (panel) { panel.hidden = panel.id !== "panel-" + state.activeTab; });

    dateChanged();
    renderLedgers();
    renderReconcile();
    renderAudit();
    if (state.activeTab === "backup") renderBackupMeta();
  }

  function rerender() {
    var y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  function switchTab(tab) {
    state.activeTab = tab;
    render();
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------------ */
  /* 13. Rendering — Ledgers                                             */
  /* ------------------------------------------------------------------ */

  function activeMatterCount() {
    return state.matters.filter(function (m) { return m.status === "active"; }).length;
  }

  function unclearedSummary() {
    var count = 0, total = 0;
    state.transactions.forEach(function (t) {
      if (!t.voided && t.status === "outstanding") { count += 1; total += t.amountCents; }
    });
    return { count: count, total: total };
  }

  function lastReconciliationSummary() {
    if (!state.reconciliations.length) return null;
    var list = state.reconciliations.slice().sort(function (a, b) { return a.month < b.month ? 1 : -1; });
    return list[0];
  }

  function renderLedgers() {
    // Stats
    var statsEl = $("#stats-grid");
    statsEl.replaceChildren();
    if (!state.storageError) {
      var firmBalance = firmTrustBalance(state);
      var uncleared = unclearedSummary();
      var activeCount = activeMatterCount();
      var lastRecon = lastReconciliationSummary();
      statsEl.appendChild(statCard("Firm trust ledger balance", formatCents(firmBalance),
        "All posted trust entries, cleared and outstanding", firmBalance < 0 ? "is-neg" : ""));
      statsEl.appendChild(statCard("Uncleared items", String(uncleared.count),
        uncleared.count ? formatCents(uncleared.total) + " awaiting clearance" : "All entries cleared"));
      var subText = state.demoMode ? "Sample matters — not saved" : state.pro.unlocked ? "Pro — up to " + MAX_MATTERS + " matters" : ("Free plan includes " + CFG.freeLedgerLimit + (activeCount > Number(CFG.freeLedgerLimit) ? " · over limit" : ""));
      statsEl.appendChild(statCard("Active client ledgers", String(activeCount), subText));
      var lastReconSub = "No saved reconciliation yet";
      if (lastRecon) {
        if (isSnapshotStale(lastRecon)) lastReconSub = "Changed since saved — recalculate";
        else lastReconSub = formatCents(lastRecon.differenceCents) + (lastRecon.locked ? " · Locked" : lastRecon.reconciled ? " · Reconciled" : " · Out of balance");
      }
      statsEl.appendChild(statCard("Last reconciliation", lastRecon ? monthShortLabel(lastRecon.month) : "—", lastReconSub));
    }

    // Alert (over free ledger limit)
    var alertEl = $("#ledgers-alert");
    alertEl.replaceChildren();
    if (!state.storageError && !state.demoMode && !state.pro.unlocked && activeMatterCount() > Number(CFG.freeLedgerLimit)) {
      alertEl.appendChild(h("div", { class: "inline-alert" },
        h("strong", null, "Free plan limit."),
        "You have " + activeMatterCount() + " active client ledgers; the Free plan includes " + CFG.freeLedgerLimit + ". Your records stay viewable, printable and exportable, but adding or reopening another active matter needs Pro."
      ));
    }

    var intro = $("#ledgers-intro");
    if (intro) intro.hidden = !state.demoMode;

    var body = $("#ledgers-body");
    body.replaceChildren();

    if (state.storageError) {
      body.appendChild(buildRecoveryCard());
      renderMatterDetail();
      return;
    }

    if (!state.matters.length) {
      var emptyCard = h("div", { class: "empty-state", id: "empty-ledgers" },
        h("h2", null, "No client matters yet"),
        h("p", null, "Start by adding your firm details (for printed reports) and your first client matter. Each matter gets its own trust ledger with a running balance."),
        h("div", { class: "button-row button-row-center" },
          h("button", { class: "btn btn-primary", type: "button", "data-action": "add-matter" }, "Add your first matter"),
          h("button", { class: "btn", type: "button", "data-action": "open-firm" }, "Firm details")
        )
      );
      body.appendChild(emptyCard);
      renderMatterDetail();
      return;
    }

    if (!state.demoMode && !state.firm.name) {
      body.appendChild(h("div", { class: "inline-note" },
        h("p", null, "Add your firm name and trust account details so printed reconciliation reports and ledger statements are complete."),
        h("button", { class: "btn btn-sm", type: "button", "data-action": "open-firm" }, "Add firm details")
      ));
    }

    var table = h("table", { class: "data-table", id: "matters-table" },
      h("thead", null, h("tr", null,
        h("th", null, "Client"), h("th", null, "Matter"), h("th", null, "Matter ID"), h("th", null, "Status"),
        h("th", { class: "num" }, "Ledger balance"), h("th", { class: "num" }, "Uncleared"), h("th", { class: "actions" }, "")
      )),
      h("tbody", null, state.matters.map(function (m) {
        var client = findClient(state, m.clientId);
        var bal = ledgerBalance(state, m.id);
        var unclearedCount = state.transactions.filter(function (t) { return t.matterId === m.id && !t.voided && t.status === "outstanding"; }).length;
        var isSel = m.id === state.selectedMatterId;
        return h("tr", { class: isSel ? "is-selected" : null, "data-matter-row": true, "data-matter-id": m.id },
          h("td", null, client ? client.name : "—"),
          h("td", null, h("span", { class: "matter-link" }, m.name)),
          h("td", { class: "mono" }, m.reference),
          h("td", null, statusBadgeForMatter(m.status)),
          h("td", { class: "num" },
            h("span", { class: "money" + (bal < 0 ? " neg" : "") }, formatCents(bal)),
            bal < 0 ? " " : null, bal < 0 ? h("span", { class: "badge badge-deficit" }, "DEFICIT") : null
          ),
          h("td", { class: "num" }, String(unclearedCount)),
          h("td", { class: "actions" },
            h("button", { class: "link-btn", type: "button", "data-action": "open-matter", "data-id": m.id }, "Open ledger"),
            h("button", { class: "link-btn", type: "button", "data-action": "edit-matter", "data-id": m.id }, "Edit")
          )
        );
      }))
    );
    body.appendChild(h("div", { class: "table-wrap" }, table));
    renderMatterDetail();
  }

  function buildRecoveryCard() {
    if (state.storageError.blocked) {
      var retryBtn = h("button", { class: "btn", type: "button", id: "btn-recovery-reload" }, "Reload");
      retryBtn.addEventListener("click", function () { window.location.reload(); });
      return h("div", { class: "card card-danger", id: "recovery-card" },
        h("h2", { class: "card-title" }, "This browser is blocking site storage"),
        h("p", { class: "card-text" }, "TrustTab cannot read or save your ledger because local storage is blocked for this site. Allow site data (cookies) for this site and reload. If a ledger was saved here before, it has not been deleted; it cannot be read while storage is blocked."),
        h("div", { class: "button-row" }, retryBtn)
      );
    }
    var errs = state.storageError.errors || [];
    var rawBtn = h("button", { class: "btn", type: "button", id: "btn-recovery-raw" }, "Download raw data");
    rawBtn.addEventListener("click", downloadRawRecovery);
    var freshBtn = h("button", { class: "btn btn-danger", type: "button", id: "btn-recovery-fresh" }, "Start fresh (deletes unreadable data)");
    freshBtn.addEventListener("click", startFreshFromRecovery);
    return h("div", { class: "card card-danger", id: "recovery-card" },
      h("h2", { class: "card-title" }, "We couldn't open your saved trust ledger"),
      h("p", { class: "card-text" }, "Nothing was deleted. The saved record in this browser could not be read as a TrustTab ledger, so TrustTab has not changed it and will not save over it. Download the raw copy first in case you need it, or restore a valid backup file from the Backup tab."),
      errs.length ? h("ul", { class: "recovery-errors" }, errs.slice(0, 8).map(function (e) { return h("li", null, e); })) : null,
      h("div", { class: "button-row" }, rawBtn, freshBtn)
    );
  }

  function renderMatterDetail() {
    var host = $("#matter-detail");
    host.replaceChildren();
    if (state.storageError) return;
    var matter = findMatter(state, state.selectedMatterId);
    if (!matter) return;
    var client = findClient(state, matter.clientId);
    var rows = ledgerRows(state, matter.id);
    var bal = ledgerBalance(state, matter.id);
    var unclearedCount = state.transactions.filter(function (t) { return t.matterId === matter.id && !t.voided && t.status === "outstanding"; }).length;

    var head = h("div", { class: "detail-head" },
      h("div", null,
        h("h2", null, (client ? client.name : "Unknown client") + " — " + matter.name),
        h("div", { class: "detail-meta" },
          h("span", null, "Matter ID " + matter.reference),
          h("span", null, statusBadgeForMatter(matter.status).textContent),
          matter.openedDate ? h("span", null, "Opened " + formatDate(matter.openedDate)) : null
        )
      ),
      h("div", { class: "head-actions" },
        h("button", { class: "btn", type: "button", "data-action": "rename-client", "data-client": matter.clientId, id: "btn-rename-client" }, "Rename client"),
        h("button", { class: "btn", type: "button", "data-action": "edit-matter", "data-id": matter.id, id: "btn-edit-matter-detail" }, "Edit matter"),
        h("button", { class: "btn", type: "button", "data-action": "print-ledger", "data-id": matter.id, id: "btn-print-ledger" }, "Print statement"),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-tx", "data-id": matter.id, id: "btn-add-tx" }, "Add transaction")
      )
    );
    host.appendChild(head);

    var collected = collectedBalanceAsOf(state, matter.id, todayISO());
    host.appendChild(h("div", { class: "detail-balance-row" },
      h("div", null,
        h("div", { class: "detail-balance-label" }, "Ledger balance"),
        h("div", { class: "detail-balance-value" + (bal < 0 ? " is-neg" : ""), id: "detail-balance" }, formatCents(bal))
      ),
      h("div", null,
        h("div", { class: "detail-balance-label" }, "Collected balance"),
        h("div", { class: "detail-balance-value" + (collected < 0 ? " is-neg" : ""), id: "detail-collected" }, formatCents(collected))
      ),
      h("div", null,
        h("div", { class: "detail-balance-label" }, "Uncleared entries"),
        h("div", { class: "detail-balance-value" }, String(unclearedCount))
      )
    ));
    if (matter.status === "closed") {
      host.appendChild(h("p", { class: "inline-note", id: "closed-matter-note" }, "This matter is closed. Reopen it (Edit matter → Active) before recording new transactions."));
    }

    if (bal < 0) {
      host.appendChild(h("div", { class: "deficit-banner", id: "deficit-banner" },
        h("strong", null, "DEFICIT — REPLENISH FROM OPERATING"),
        h("p", null, "This client ledger is below $0.00 by " + formatCents(-bal) + ". Deposit firm funds from the operating account to cover the shortfall (for example a bank fee charged to trust) so that no other client's entrusted funds are used to cover it. ABA Model Rule 1.15.")
      ));
    }

    var tbody = h("tbody", null, rows.map(function (row) {
      var tx = row.tx;
      return buildTxRow(matter, tx, row.balance);
    }));

    if (!rows.length) {
      host.appendChild(h("p", { class: "table-empty", id: "ledger-empty" }, "No transactions recorded for this matter yet. Record the client's deposit first, then any disbursements."));
      return;
    }
    var lockedEnd = effectiveLockEnd(state);
    var table = h("table", { class: "data-table ledger-table", id: "ledger-table" },
      h("thead", null, h("tr", null,
        h("th", null, "Date"), h("th", null, "Type"), h("th", null, "Description"), h("th", null, "Status"),
        h("th", { class: "num" }, "Amount"), h("th", { class: "num" }, "Balance"), h("th", { class: "actions" }, "")
      )),
      tbody
    );
    host.appendChild(h("div", { class: "table-wrap" }, table));
    if (lockedEnd !== null) {
      host.appendChild(h("p", { class: "hint" }, "Periods through " + formatDate(lockedEnd) + " are locked. Entries dated on or before that date cannot be added, voided, or changed until the period is unlocked."));
    }
  }

  function buildTxRow(matter, tx, runningBalance) {
    var isVoid = tx.voided;
    var desc = describeTx(tx);
    var amountText = formatSignedCents(txSignedCents(tx));
    var statusNode;
    if (isVoid) statusNode = h("span", { class: "badge badge-void" }, "VOIDED");
    else if (tx.status === "cleared") statusNode = h("span", { class: "badge badge-cleared" }, "Cleared · " + formatDate(tx.clearedDate));
    else if (tx.type === "deposit") statusNode = h("span", { class: "badge badge-outstanding" }, "Outstanding · in transit");
    else statusNode = h("span", { class: "badge badge-outstanding" }, "Outstanding");

    var actionsCell;
    if (isVoid) {
      actionsCell = h("td", { class: "actions" }, h("span", { class: "muted small" }, "—"));
    } else {
      actionsCell = h("td", { class: "actions" },
        h("button", { class: "link-btn", type: "button", "data-action": "void-tx", "data-id": tx.id }, "Void"),
        BANK_INITIATED_TYPES[tx.type] === true ? null : h("button", { class: "link-btn", type: "button", "data-action": "toggle-clear", "data-id": tx.id },
          tx.status === "cleared" ? "Mark outstanding" : "Mark cleared")
      );
    }

    return h("tr", { class: isVoid ? "is-voided" : null, "data-tx-row": true, "data-tx-id": tx.id, "data-tx-type": tx.type },
      h("td", null, formatDate(tx.date)),
      h("td", null, TX_TYPE_LABEL[tx.type] || tx.type),
      h("td", null,
        h("span", null, desc),
        isVoid ? h("span", { class: "void-note" }, "VOIDED " + formatDateTime(tx.voidedAt) + " — " + tx.voidReason + (tx.voidEffectiveDate ? " · stopped payment / cancelled effective " + formatDate(tx.voidEffectiveDate) : " · entered-in-error correction, reversal recorded in the audit log")) : null
      ),
      h("td", null, statusNode),
      h("td", { class: "num amount-cell" }, amountText),
      h("td", { class: "num" }, isVoid ? "—" : formatCents(runningBalance)),
      actionsCell
    );
  }

  /* ------------------------------------------------------------------ */
  /* 14. Rendering — Reconcile                                           */
  /* ------------------------------------------------------------------ */

  function currentReconCalc() {
    var month = state.reconMonth;
    var statementDate = lastDayOfMonth(month);
    var snap = findReconciliation(state, month);
    if (snap && snap.locked) return { locked: true, error: "This period is locked. Unlock it first." };
    if (statementDate >= todayISO()) {
      return { error: "Only completed months can be reconciled. " + monthLabel(month) + " ends on " + formatDate(statementDate) + " — reconcile it after the month has ended." };
    }
    var p = parseCentsInput(state.reconStatementInput);
    if (!p.ok) return { error: p.error || "Enter the bank statement ending balance.", parsedError: p.error };
    var calc = computeReconciliation(state, statementDate, p.cents);
    return { month: month, statementDate: statementDate, endingCents: p.cents, calc: calc, snap: snap };
  }

  function reconConfirmKeyFor(month, endingCents, statementDate) {
    return month + "|" + endingCents + "|" + fingerprintOf(state, statementDate);
  }

  function buildClientScheduleTable(data, statementDate, forPrint) {
    var rows = [];
    (data.matters || []).forEach(function (m) {
      var cents = ledgerBalanceAsOf(data, m.id, statementDate);
      if (cents === 0) return;
      var c = findClient(data, m.clientId);
      rows.push({ client: c ? c.name : "—", matter: m.name, ref: m.reference, cents: cents });
    });
    if (!rows.length) return h("p", { class: forPrint ? "print-none" : "table-empty" }, "No client ledger has a balance as of " + formatDate(statementDate) + ".");
    var total = 0;
    rows.forEach(function (r) { total += r.cents; });
    rows.sort(function (a, b) { return a.cents - b.cents; });
    return h("div", { class: forPrint ? null : "table-wrap" },
      h("table", { class: forPrint ? null : "data-table", id: forPrint ? null : "recon-schedule-table" },
        h("thead", null, h("tr", null,
          h("th", null, "Client"), h("th", null, "Matter"), h("th", null, "Matter ID"), h("th", { class: "num" }, "Balance as of " + formatDate(statementDate))
        )),
        h("tbody", null, rows.map(function (r) {
          return h("tr", { class: r.cents < 0 ? "is-deficit" : null },
            h("td", null, r.client),
            h("td", null, r.matter),
            h("td", null, r.ref),
            h("td", { class: "num" }, h("span", { class: "money" + (r.cents < 0 ? " neg" : "") }, formatCents(r.cents)), r.cents < 0 ? " " : null, r.cents < 0 ? h("span", { class: "badge badge-deficit" }, "DEFICIT — REPLENISH FROM OPERATING") : null)
          );
        })),
        h("tfoot", null, h("tr", { class: "total" }, h("td", { colspan: "3" }, "Total client ledgers"), h("td", { class: "num" }, formatCents(total))))
      )
    );
  }

  function renderReconcile() {
    var monthInput = $("#recon-month");
    if (monthInput) {
      monthInput.value = state.reconMonth;
      monthInput.max = prevMonthKey();
    }

    var host = $("#recon-body");
    host.replaceChildren();

    var month = state.reconMonth;
    var statementDate = lastDayOfMonth(month);
    var snap = findReconciliation(state, month);
    var locked = !!(snap && snap.locked);
    var stale = !!(snap && isSnapshotStale(snap));
    var lockInfo = lockEndInfo(state);
    var frozenBy = (!locked && lockInfo && statementDate <= lockInfo.date) ? lockInfo : null;
    var completed = statementDate < todayISO();

    var badge = null;
    if (locked) badge = h("span", { class: "badge badge-locked" }, stale ? "LOCKED — INTEGRITY MISMATCH" : "LOCKED");
    else if (snap) {
      if (stale) badge = h("span", { class: "badge badge-stale" }, snap.reconciled ? "Changed since saved — recalculate" : "Out of balance — changed since saved");
      else badge = h("span", { class: "badge " + (snap.reconciled ? "badge-reconciled" : "badge-unreconciled") }, snap.reconciled ? "Saved · Reconciled" : "Saved · Out of balance");
    }

    var headRow = h("div", { class: "worksheet-head" },
      h("div", null,
        h("h2", { class: "worksheet-title" }, monthLabel(month) + " reconciliation"),
        h("div", { class: "worksheet-sub" }, "Statement date: " + formatDate(statementDate))
      ),
      h("div", { class: "badge-row" },
        frozenBy ? h("span", { class: "badge badge-outstanding" }, "FROZEN BY " + monthShortLabel(frozenBy.month).toUpperCase() + " LOCK") : null,
        badge
      )
    );
    host.appendChild(headRow);

    if (!completed) {
      host.appendChild(h("div", { class: "inline-alert", id: "recon-not-ended" },
        h("strong", null, "Month not finished."),
        "Only completed months can be reconciled. " + monthLabel(month) + " ends on " + formatDate(statementDate) + "; TrustTab will accept it once the month has ended."
      ));
    }
    if (frozenBy) {
      host.appendChild(h("div", { class: "inline-note", id: "recon-frozen-note" },
        "Entries dated on or before " + formatDate(frozenBy.date) + " are frozen by the " + monthLabel(frozenBy.month) + " lock. A reconciliation for " + monthLabel(month) + " can still be calculated from those locked entries."
      ));
    }

    if (locked) {
      var unlockBtn = h("button", { class: "btn", type: "button", id: "btn-unlock-period", "data-action": "unlock-period", "data-month": month }, "Unlock period…");
      host.appendChild(h("div", { class: "locked-panel", id: "locked-panel" },
        h("div", { class: "locked-panel-text" },
          h("h3", null, "Period locked through " + formatDate(statementDate)),
          h("p", null, "Reconciled and locked on " + formatDateTime(snap.lockedAt) + ". Entries dated on or before " + formatDate(statementDate) + " cannot be added, voided, or un-cleared. An outstanding item from this period can still be marked cleared with a posting date after " + formatDate(statementDate) + " (as happens when a check clears the next month); the locked numbers do not change. Unlocking requires a reason, recorded in the audit log.")
        ),
        unlockBtn
      ));
    } else {
      var input = h("input", { type: "text", id: "recon-statement-ending", inputmode: "decimal", autocomplete: "off", placeholder: "0.00" });
      input.value = state.reconStatementInput;
      input.addEventListener("input", function () {
        state.reconStatementInput = input.value;
        updateReconDynamic();
      });
      var noteInput = h("input", { type: "text", id: "recon-note", maxlength: "300", autocomplete: "off", placeholder: "Optional note saved with this reconciliation" });
      noteInput.value = state.reconNote;
      noteInput.addEventListener("input", function () { state.reconNote = noteInput.value; });
      host.appendChild(h("div", { class: "field-row" },
        h("div", { class: "field" },
          h("label", { for: "recon-statement-ending" }, "Bank statement ending balance ($)"),
          input
        ),
        h("div", { class: "field" },
          h("label", { for: "recon-note" }, "Note (optional)"),
          noteInput
        )
      ));
      host.appendChild(h("p", { class: "hint", id: "recon-hint" },
        "Enter the ending balance printed on your trust account bank statement for " + monthLabel(month) + ". A negative ending balance (overdrawn trust account) can be entered too — TrustTab will flag it. Deposits in transit and outstanding items dated on or before " + formatDate(statementDate) + " are calculated automatically from the ledger."));
    }

    host.appendChild(h("div", { id: "recon-numbers" }));

    // Deposits in transit list
    var transitList = [];
    var outstandingList = [];
    state.transactions.forEach(function (t) {
      if (t.date > statementDate || !isTxLiveAsOf(t, statementDate)) return;
      if (t.type === "deposit" && !clearedAsOf(t, statementDate)) transitList.push(t);
      if (isOutflowType(t.type) && !clearedAsOf(t, statementDate)) outstandingList.push(t);
    });
    transitList.sort(compareTx);
    outstandingList.sort(compareTx);

    var transitTable = buildReconItemTable(transitList, "transit", locked, statementDate);
    host.appendChild(h("div", { class: "recon-section" },
      h("h3", null, "Deposits in transit — as of " + formatDate(statementDate)),
      h("p", { class: "hint" }, "Deposits recorded in the trust ledger dated on or before the statement date that the bank has not posted yet. They are added to the bank balance."),
      transitTable
    ));

    var outTable = buildReconItemTable(outstandingList, "outstanding", locked, statementDate);
    host.appendChild(h("div", { class: "recon-section" },
      h("h3", null, "Outstanding checks & disbursements — as of " + formatDate(statementDate)),
      h("p", { class: "hint" }, "Disbursements, earned fee transfers and refunds dated on or before the statement date that the bank has not cleared yet. They are subtracted from the bank balance."),
      outTable
    ));

    host.appendChild(h("div", { id: "recon-diagnostics" }));

    // Client ledger balance schedule
    host.appendChild(h("div", { class: "recon-section", id: "recon-schedule" },
      h("h3", null, "Client ledger balances — as of " + formatDate(statementDate)),
      h("p", { class: "hint" }, "Each client's trust ledger balance at the statement date. A ledger below $0.00 must be replenished from operating before the month can be locked."),
      buildClientScheduleTable(state, statementDate, false)
    ));

    if (!locked) {
      var parsedNow = parseCentsInput(state.reconStatementInput);
      var keyNow = (parsedNow.ok && completed) ? reconConfirmKeyFor(month, parsedNow.cents, statementDate) : "";
      if (state.reconConfirm && state.reconConfirmKey !== keyNow) { state.reconConfirm = false; state.reconConfirmKey = ""; }
      var confirmBox = h("input", { type: "checkbox", id: "recon-confirm" });
      confirmBox.checked = state.reconConfirm === true && keyNow !== "";
      confirmBox.disabled = !keyNow;
      confirmBox.addEventListener("change", function () {
        var p2 = parseCentsInput(state.reconStatementInput);
        var k2 = (p2.ok && completed) ? reconConfirmKeyFor(month, p2.cents, statementDate) : "";
        state.reconConfirm = confirmBox.checked;
        state.reconConfirmKey = confirmBox.checked ? k2 : "";
      });
      var confirmLine = h("label", { class: "recon-confirm-line", for: "recon-confirm" }, confirmBox,
        h("span", null, "I reviewed the deposits in transit and outstanding items above against the bank statement.")
      );
      host.appendChild(confirmLine);
    }

    var saveBtn = h("button", { class: "btn", type: "button", id: "btn-save-recon" }, "Save reconciliation");
    var lockBtn = h("button", { class: "btn btn-primary", type: "button", id: "btn-lock-recon" }, "Mark reconciled & lock period");
    var printBtn = h("button", { class: "btn", type: "button", id: "btn-print-recon" }, "Print / Save PDF report");
    saveBtn.disabled = locked;
    lockBtn.hidden = locked;
    saveBtn.addEventListener("click", handleSaveReconClick);
    lockBtn.addEventListener("click", handleLockReconClick);
    printBtn.addEventListener("click", function () { printReconciliation(state.reconMonth); });
    host.appendChild(h("div", { class: "recon-actions" },
      saveBtn, lockBtn, printBtn,
      h("span", { class: "recon-action-hint", id: "recon-lock-hint" })
    ));
    host.appendChild(h("p", { class: "recon-msg" + (state.reconMessage ? (state.reconMessage.kind === "error" ? " is-error" : " is-ok") : ""), id: "recon-msg" }, state.reconMessage ? state.reconMessage.text : ""));

    updateReconDynamic();
    renderReconHistory();
  }

  function buildReconItemTable(items, kind, locked, statementDate) {
    if (!items.length) {
      return h("p", { class: "table-empty", id: "recon-empty-" + kind + "-" }, "None as of " + formatDate(statementDate) + ".");
    }
    var total = 0;
    var rows = items.map(function (t) {
      total += t.amountCents;
      var matter = findMatter(state, t.matterId);
      var client = matter ? findClient(state, matter.clientId) : null;
      var checked = state.reconChecked[t.id] === true;
      var cb = h("input", { type: "checkbox", class: "recon-item-check", "data-recon-item": t.id, "aria-label": "Verified on statement" });
      cb.checked = checked;
      cb.disabled = locked;
      cb.addEventListener("change", function () { state.reconChecked[t.id] = cb.checked; });
      var details = describeTx(t);
      if (t.status === "cleared" && t.clearedDate && t.clearedDate > statementDate) {
        details += " · cleared " + t.clearedDate + " (after statement date)";
      }
      if (kind === "outstanding") {
        var age = daysBetween(t.date, statementDate);
        if (age !== null) details += " · " + age + " day" + (age === 1 ? "" : "s") + " outstanding" + (age >= 90 ? " (over 90 days — review stale checks)" : "");
      }
      return h("tr", rowPropsFor(kind, t.id),
        h("td", null, cb),
        h("td", null, formatDate(t.date)),
        h("td", null, (client ? client.name : "—") + " — " + (matter ? matter.name : "—")),
        h("td", null, (kind === "outstanding" ? (TX_TYPE_LABEL[t.type] || t.type) + " · " : "") + details),
        h("td", { class: "num" }, formatCents(t.amountCents))
      );
    });
    return h("div", { class: "table-wrap" },
      h("table", { class: "data-table", id: "recon-table-" + kind },
        h("thead", null, h("tr", null,
          h("th", null, "Verified"), h("th", null, "Date"), h("th", null, "Client — Matter"), h("th", null, "Details"), h("th", { class: "num" }, "Amount")
        )),
        h("tbody", null, rows),
        h("tfoot", null, h("tr", null,
          h("td", { colspan: "4" }, "Total " + (kind === "transit" ? "deposits in transit" : "outstanding items") + " (" + items.length + ")"),
          h("td", { class: "num", id: "recon-total-" + kind }, formatCents(total))
        ))
      )
    );
  }

  function rowPropsFor(kind, txId) {
    var props = { "data-tx-id": txId };
    props["data-recon-" + kind] = true;
    return props;
  }

  function updateReconDynamic() {
    var numbersEl = $("#recon-numbers");
    if (!numbersEl) return;
    numbersEl.replaceChildren();
    var diagEl = $("#recon-diagnostics");
    diagEl.replaceChildren();

    var month = state.reconMonth;
    var statementDate = lastDayOfMonth(month);
    var snap = findReconciliation(state, month);
    var locked = !!(snap && snap.locked);
    var completed = statementDate < todayISO();

    var endingCents = null;
    var endingError = null;
    if (locked) endingCents = snap.statementEndingBalanceCents;
    else {
      var p = parseCentsInput(state.reconStatementInput);
      if (p.ok) endingCents = p.cents;
      else if (state.reconStatementInput.trim() !== "") endingError = p.error;
    }
    var hasAmount = endingCents !== null;
    var calc = computeReconciliation(state, statementDate, hasAmount ? endingCents : 0);
    var keyNow = (hasAmount && completed) ? reconConfirmKeyFor(month, endingCents, statementDate) : "";
    if (state.reconConfirm && state.reconConfirmKey !== keyNow) { state.reconConfirm = false; state.reconConfirmKey = ""; }
    var cbNow = $("#recon-confirm");
    if (cbNow) { cbNow.disabled = locked || !keyNow; cbNow.checked = state.reconConfirm === true && state.reconConfirmKey === keyNow; }

    if (endingError) {
      numbersEl.appendChild(h("p", { class: "form-error", id: "recon-input-error" }, endingError));
    }

    numbersEl.appendChild(h("div", { class: "recon-cards" },
      h("div", { class: "recon-card", id: "recon-card-bank" },
        h("div", { class: "recon-card-label" }, "1 · Adjusted bank balance"),
        h("div", { class: "recon-card-value" }, hasAmount ? formatCents(calc.adjustedBankCents) : "—"),
        h("div", { class: "recon-card-sub" }, hasAmount
          ? "Statement ending " + formatCents(endingCents) + " + in transit " + formatCents(calc.depositsInTransitCents) + " − outstanding " + formatCents(calc.outstandingCents)
          : "Enter the statement ending balance above")
      ),
      h("div", { class: "recon-card", id: "recon-card-book" },
        h("div", { class: "recon-card-label" }, "2 · Trust book balance (check register)"),
        h("div", { class: "recon-card-value" }, formatCents(calc.bookBalanceCents)),
        h("div", { class: "recon-card-sub" }, "All trust entries live as of " + formatDate(statementDate) + ", cleared and outstanding")
      ),
      h("div", { class: "recon-card", id: "recon-card-ledger" },
        h("div", { class: "recon-card-label" }, "3 · Sum of client ledgers"),
        h("div", { class: "recon-card-value" }, formatCents(calc.ledgerSumCents)),
        h("div", { class: "recon-card-sub" }, "Total of " + state.matters.length + " individual client ledger" + (state.matters.length === 1 ? "" : "s") + " as of " + formatDate(statementDate))
      )
    ));

    if (hasAmount && endingCents < 0) {
      numbersEl.appendChild(h("p", { class: "lock-warning", id: "recon-negative-note" },
        "The bank statement ending balance is negative — the trust account is overdrawn. It is recorded, but investigate with the bank immediately: IOLTA overdrafts are reported to the bar in many states."));
    }

    var diffWrap = h("div", { class: "recon-verdict-row" });
    if (!hasAmount) {
      diffWrap.appendChild(h("span", { class: "recon-diff-line is-pending", id: "recon-verdict" }, "Enter the bank statement ending balance to see the three-way difference."));
    } else if (calc.reconciled) {
      diffWrap.appendChild(h("span", { class: "recon-verdict is-ok", id: "recon-verdict" }, "$0.00 — RECONCILED"));
      diffWrap.appendChild(h("span", { class: "recon-diff-line is-ok", id: "recon-diff-bank" }, "Adjusted bank − trust book: $0.00 — RECONCILED"));
    } else if (calc.balanced) {
      var nDef = calc.negativeLedgers.length;
      diffWrap.appendChild(h("span", { class: "recon-verdict is-warn", id: "recon-verdict" }, "BALANCED — " + nDef + " CLIENT LEDGER" + (nDef === 1 ? "" : "S") + " IN DEFICIT"));
      diffWrap.appendChild(h("span", { class: "recon-diff-line is-ok", id: "recon-diff-bank" }, "Adjusted bank − trust book: $0.00 — BALANCED"));
    } else {
      diffWrap.appendChild(h("span", { class: "recon-verdict is-bad", id: "recon-verdict" }, "OUT OF BALANCE"));
      diffWrap.appendChild(h("span", { class: "recon-diff-line is-bad", id: "recon-diff-bank" }, "Adjusted bank − trust book: " + formatCents(calc.differenceCents) + " — OUT OF BALANCE"));
    }
    var bookVsLedger = calc.bookBalanceCents - calc.ledgerSumCents;
    diffWrap.appendChild(h("span", { class: "recon-diff-line " + (bookVsLedger === 0 ? "is-ok" : "is-bad"), id: "recon-diff-ledger" },
      bookVsLedger === 0 ? "Trust book − client ledger sum: $0.00 — MATCHED" : "Trust book − client ledger sum: " + formatCents(bookVsLedger) + " — LEDGER MISMATCH"));
    numbersEl.appendChild(diffWrap);
    numbersEl.appendChild(h("p", { class: "recon-source-note", id: "recon-source-note" },
      "The trust book and the client ledger sum are both computed from the same posted entries. Check the client ledger balance schedule below for amounts posted to the wrong matter."));

    if (hasAmount && !calc.balanced) {
      var causes = [
        "Is every deposit that appears on the bank statement recorded in the trust ledger?",
        "Is every ledger deposit that has not yet posted on the statement marked Outstanding (deposit in transit)?",
        "Is every check, ACH or wire that cleared the bank marked Cleared with the bank's posting date?",
        "Are older outstanding checks from prior months still uncleared on this statement?",
        "Did you record bank service charges or other bank fees shown on the statement as a Bank fee?",
        "Does the statement ending balance above match the statement exactly, including cents?",
        "Compare each statement line with the ledger for keying or transposition errors."
      ];
      var hints = [];
      var absDiff = Math.abs(calc.differenceCents);
      if (absDiff > 0 && absDiff % 9 === 0) {
        hints.push("The difference (" + formatCents(absDiff) + ") is divisible by 9. That often points to a transposed or mistyped digit.");
      }
      if (calc.depositsInTransitCents > 0 && absDiff === calc.depositsInTransitCents) {
        hints.push("The difference equals the total deposits in transit (" + formatCents(calc.depositsInTransitCents) + ") — a deposit may be marked cleared or outstanding incorrectly.");
      }
      if (calc.outstandingCents > 0 && absDiff === calc.outstandingCents) {
        hints.push("The difference equals the total outstanding items (" + formatCents(calc.outstandingCents) + ") — a check may be marked cleared or outstanding incorrectly.");
      }
      calc.depositsInTransit.concat(calc.outstanding).forEach(function (id) {
        var t = findTx(id);
        if (t && t.amountCents === absDiff) {
          var m = findMatter(state, t.matterId);
          var c = m ? findClient(state, m.clientId) : null;
          hints.push("The difference equals the " + (TX_TYPE_LABEL[t.type] || t.type).toLowerCase() + " of " + formatCents(t.amountCents) + " on " + formatDate(t.date) + " (" + (c ? c.name : "unknown") + "). Check whether that item is marked correctly or duplicated.");
        }
      });
      diagEl.appendChild(h("div", { class: "diagnostics", id: "recon-diagnostics-box" },
        h("h3", null, "Out of balance by " + formatCents(calc.differenceCents) + " — check these:"),
        h("ul", null, causes.map(function (c) { return h("li", null, c); })),
        hints.length ? h("ul", { class: "diag-hints" }, hints.map(function (x) { return h("li", null, x); })) : null
      ));
    } else if (hasAmount && calc.balanced && calc.negativeLedgers.length) {
      diagEl.appendChild(h("div", { class: "diagnostics", id: "recon-deficit-box" },
        h("h3", null, "Balanced — but " + calc.negativeLedgers.length + " client ledger" + (calc.negativeLedgers.length === 1 ? " is" : "s are") + " in DEFICIT"),
        h("ul", null, calc.negativeLedgers.map(function (x) {
          var m = findMatter(state, x.matterId);
          return h("li", null, (m ? matterLabel(state, m) : x.matterId) + ": " + formatCents(x.cents) + " — DEFICIT — REPLENISH FROM OPERATING");
        })),
        h("p", { class: "diag-note" }, "A client's trust ledger cannot be below $0.00 at the statement date (ABA Model Rule 1.15 and your state's version of it). Deposit firm funds from the operating account to replenish the deficit, or correct the entries, then reconcile again. This month cannot be locked while a client ledger is negative.")
      ));
    }

    var saveBtn = $("#btn-save-recon");
    var lockBtn = $("#btn-lock-recon");
    var printBtn = $("#btn-print-recon");
    var hint = $("#recon-lock-hint");
    var fpNow = fingerprintOf(state, statementDate);
    if (saveBtn) saveBtn.disabled = locked || !hasAmount || !completed;
    if (printBtn) printBtn.disabled = !hasAmount;
    if (lockBtn && !locked) {
      lockBtn.disabled = !(hasAmount && calc.reconciled && completed);
      lockBtn.title = lockBtn.disabled ? "A $0.00 three-way match with no negative client ledger is required before locking." : "";
    }
    if (hint) {
      if (locked) hint.textContent = "";
      else if (!completed) hint.textContent = "Only completed months can be reconciled and locked.";
      else if (!hasAmount) hint.textContent = "Enter the bank statement ending balance to continue.";
      else if (!calc.balanced) hint.textContent = "Locking requires a $0.00 three-way match.";
      else if (calc.negativeLedgers.length) hint.textContent = "A client ledger is below $0.00 at the statement date. Replenish it from operating before locking this period.";
      else if (snap && snap.fingerprint !== fpNow) hint.textContent = "Entries for this period changed since the saved snapshot. Save the reconciliation again before locking.";
      else hint.textContent = state.pro.unlocked ? "Ready to lock: mark each item verified, confirm the review box, then Mark reconciled & lock period." : "Period locking is a Pro feature. Saving the reconciliation is free.";
    }
    var msg = $("#recon-msg");
    if (msg) {
      msg.textContent = state.reconMessage ? state.reconMessage.text : "";
      msg.className = "recon-msg" + (state.reconMessage ? (state.reconMessage.kind === "error" ? " is-error" : " is-ok") : "");
    }
  }

  function setReconMessage(text, kind) {
    state.reconMessage = text ? { text: text, kind: kind || "ok" } : null;
    var msg = $("#recon-msg");
    if (msg) {
      msg.textContent = text || "";
      msg.className = "recon-msg" + (kind === "error" ? " is-error" : " is-ok");
    }
  }

  function renderReconHistory() {
    var host = $("#recon-history");
    host.replaceChildren();
    host.appendChild(h("h2", null, "Reconciliation history"));
    if (!state.reconciliations.length) {
      host.appendChild(h("p", { class: "table-empty", id: "recon-history-empty" }, "No saved reconciliations yet. Enter the bank statement balance above and save your first month."));
      return;
    }
    var list = state.reconciliations.slice().sort(function (a, b) { return a.month < b.month ? 1 : a.month > b.month ? -1 : 0; });
    var rows = list.map(function (r) {
      var stale = isSnapshotStale(r);
      var badge;
      if (r.locked) badge = h("span", { class: "badge " + (stale ? "badge-stale" : "badge-locked") }, stale ? "Locked — integrity mismatch" : "Locked");
      else if (stale) badge = h("span", { class: "badge badge-stale" }, "Changed since saved — recalculate");
      else if (r.reconciled) badge = h("span", { class: "badge badge-reconciled" }, "Reconciled");
      else badge = h("span", { class: "badge badge-unreconciled" }, "Out of balance");
      var rev = 1 + ((r.versions && r.versions.length) || 0);
      return h("tr", { "data-recon-row": true, "data-month": r.month },
        h("td", null, h("strong", null, monthShortLabel(r.month)), rev > 1 ? h("span", { class: "muted small" }, " · Rev " + rev) : null),
        h("td", null, formatDate(r.statementDate)),
        h("td", { class: "num" }, formatCents(r.statementEndingBalanceCents)),
        h("td", { class: "num" }, formatCents(r.adjustedBankCents)),
        h("td", { class: "num" }, formatCents(r.bookBalanceCents)),
        h("td", { class: "num" }, formatCents(r.ledgerSumCents)),
        h("td", { class: "num" + (r.differenceCents === 0 ? "" : " neg") }, formatCents(r.differenceCents)),
        h("td", null, badge),
        h("td", { class: "actions" },
          h("button", { class: "link-btn", type: "button", "data-action": "open-recon", "data-month": r.month }, "Open"),
          h("button", { class: "link-btn", type: "button", "data-action": "print-recon", "data-month": r.month }, "Print"),
          r.locked ? h("button", { class: "link-btn", type: "button", "data-action": "unlock-period", "data-month": r.month }, "Unlock…") : null
        )
      );
    });
    var table = h("table", { class: "data-table", id: "recon-history-table" },
      h("thead", null, h("tr", null,
        h("th", null, "Month"), h("th", null, "Statement date"), h("th", { class: "num" }, "Statement ending"),
        h("th", { class: "num" }, "Adjusted bank"), h("th", { class: "num" }, "Trust book"), h("th", { class: "num" }, "Client ledgers"),
        h("th", { class: "num" }, "Difference"), h("th", null, "Status"), h("th", { class: "actions" }, "")
      )),
      h("tbody", null, rows)
    );
    host.appendChild(h("div", { class: "table-wrap" }, table));
  }

  /* ------------------------------------------------------------------ */
  /* 15. Rendering — Audit log & Backup                                  */
  /* ------------------------------------------------------------------ */

  function renderAudit() {
    var host = $("#audit-body");
    if (!host) return;
    host.replaceChildren();
    if (state.storageError) {
      host.appendChild(h("p", { class: "table-empty" }, "The saved ledger could not be opened, so the audit log cannot be shown. Recover the saved data on the Ledgers tab."));
      return;
    }
    host.appendChild(h("p", { class: "audit-count", id: "audit-count" }, state.auditLog.length + " event" + (state.auditLog.length === 1 ? "" : "s") + " recorded. Newest first. TrustTab does not offer a way to edit or delete individual entries. Records are stored in this browser and are not tamper-proof."));
    if (!state.auditLog.length) {
      host.appendChild(h("p", { class: "table-empty", id: "audit-empty" }, "No activity recorded yet."));
      return;
    }
    var rows = state.auditLog.slice().reverse().map(function (e) {
      return h("tr", { "data-audit-row": true, "data-audit-action": e.action },
        h("td", { class: "audit-time" },
          h("span", { class: "audit-iso-time" }, e.timestamp),
          h("span", { class: "cell-sub" }, formatDateTime(e.timestamp))
        ),
        h("td", { class: "audit-action" }, actionLabel(e.action)),
        h("td", { class: "audit-detail" }, e.detail)
      );
    });
    var table = h("table", { class: "data-table audit-table", id: "audit-table" },
      h("thead", null, h("tr", null, h("th", null, "Time (ISO 8601 UTC · local)"), h("th", null, "Action"), h("th", null, "Details"))),
      h("tbody", null, rows)
    );
    host.appendChild(h("div", { class: "table-wrap" }, table));
  }

  /* ------------------------------------------------------------------ */
  /* 16. Modals (generic)                                                */
  /* ------------------------------------------------------------------ */

  var lastFocusedBeforeModal = null;

  function openModal(id) {
    var el = document.getElementById(id);
    if (!el) return;
    if (!lastFocusedBeforeModal && document.activeElement && document.activeElement !== document.body) {
      lastFocusedBeforeModal = document.activeElement;
    }
    el.hidden = false;
  }

  function closeModal(id) {
    var el = document.getElementById(id);
    if (!el || el.hidden) return;
    el.hidden = true;
    if (lastFocusedBeforeModal && document.body.contains(lastFocusedBeforeModal)) {
      try { lastFocusedBeforeModal.focus(); } catch (e) { /* ignore */ }
    }
    lastFocusedBeforeModal = null;
  }

  function hideAllModals() {
    $$(".modal-overlay").forEach(function (ov) { if (!ov.hidden) closeModal(ov.id); });
  }

  /* ------------------------------------------------------------------ */
  /* 17. Firm details                                                    */
  /* ------------------------------------------------------------------ */

  function openFirmModal() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    $("#firm-name").value = state.firm.name || "";
    $("#firm-trust-name").value = state.firm.trustAccountName || "";
    $("#firm-last4").value = state.firm.trustAccountLast4 || "";
    $("#firm-attorney").value = state.firm.attorneyName || "";
    $("#firm-bar").value = state.firm.barNumber || "";
    hideError("#firm-error");
    openModal("modal-firm");
    $("#firm-name").focus();
  }

  function submitFirmForm(event) {
    event.preventDefault();
    hideError("#firm-error");
    if (state.conflict) { showError("#firm-error", "This ledger changed in another tab. Reload before making changes."); return; }
    var name = $("#firm-name").value.trim();
    var trustName = $("#firm-trust-name").value.trim();
    var last4 = $("#firm-last4").value.trim();
    var attorney = $("#firm-attorney").value.trim();
    var bar = $("#firm-bar").value.trim();
    if (!name) { showError("#firm-error", "Enter your firm name."); return; }
    if (name.length > 120) { showError("#firm-error", "Firm name is too long (max 120 characters)."); return; }
    if (trustName.length > 80) { showError("#firm-error", "Trust account nickname is too long (max 80 characters)."); return; }
    if (!/^\d{0,4}$/.test(last4)) { showError("#firm-error", "Enter only the last 4 digits of the trust account (or leave it blank)."); return; }
    if (attorney.length > 120) { showError("#firm-error", "Attorney name is too long (max 120 characters)."); return; }
    if (bar.length > 40) { showError("#firm-error", "Bar number is too long (max 40 characters)."); return; }
    if (!auditHasRoom()) return;
    var prevFirm = state.firm || {};
    var firmChanges = [];
    if ((prevFirm.name || "") !== name) firmChanges.push("name: " + (prevFirm.name || "—") + " → " + name);
    if ((prevFirm.trustAccountName || "") !== trustName) firmChanges.push("trust account: " + (prevFirm.trustAccountName || "—") + " → " + (trustName || "—"));
    if ((prevFirm.trustAccountLast4 || "") !== last4) firmChanges.push("last4: " + (prevFirm.trustAccountLast4 || "—") + " → " + (last4 || "—"));
    if ((prevFirm.attorneyName || "") !== attorney) firmChanges.push("attorney: " + (prevFirm.attorneyName || "—") + " → " + (attorney || "—"));
    if ((prevFirm.barNumber || "") !== bar) firmChanges.push("bar no.: " + (prevFirm.barNumber || "—") + " → " + (bar || "—"));
    state.firm = { name: name, trustAccountName: trustName, trustAccountLast4: last4, attorneyName: attorney, barNumber: bar };
    logAudit("firm.update", "Firm details updated: " + name + (last4 ? " · trust account ····" + last4 : "") + (attorney ? " · attorney " + attorney : "") + " · " + (firmChanges.length ? firmChanges.join("; ") : "no field changes"));
    var saved = save();
    closeModal("modal-firm");
    render();
    if (saved) toast("Firm details saved.");
  }

  /* ------------------------------------------------------------------ */
  /* 18. Matters                                                         */
  /* ------------------------------------------------------------------ */

  function restoreRealFromDemo() {
    var r = state.demoReturn;
    state.demoReturn = null;
    state.demoMode = false;
    state.demoDirty = false;
    state.conflict = false;
    var stored = loadStored();
    if (stored && !stored.failed) {
      // Reload the saved ledger from storage so changes made in another tab are picked up.
      setData(stored.data);
      state.pro = stored.pro;
      state.revision = stored.revision;
      state.meta = stored.meta;
      state.terms = stored.terms || { acceptedAt: "", version: "" };
    } else if (r) {
      state.firm = r.firm; state.clients = r.clients; state.matters = r.matters;
      state.transactions = r.transactions; state.reconciliations = r.reconciliations; state.auditLog = r.auditLog;
      state.pro = r.pro; state.revision = r.revision; state.meta = r.meta;
      state.terms = r.terms || { acceptedAt: "", version: "" };
    } else {
      setData({ firm: emptyFirm(), clients: [], matters: [], transactions: [], reconciliations: [], auditLog: [] });
      state.pro = emptyPro();
      state.terms = { acceptedAt: "", version: "" };
      state.revision = 0;
      state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    }
    resetViewState();
    return true;
  }

  function startOwnRegisterFromDemo() {
    state.demoMode = false;
    state.demoDirty = false;
    state.demoReturn = null;
    setData({ firm: emptyFirm(), clients: [], matters: [], transactions: [], reconciliations: [], auditLog: [] });
    state.pro = emptyPro();
    state.terms = { acceptedAt: "", version: "" };
    state.revision = 0;
    state.conflict = false;
    state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    resetViewState();
  }

  function handleStartBlank() {
    if (state.storageError) return;
    if (state.demoReturn) {
      if (state.demoDirty && !window.confirm("Discard changes to the sample data and return to your saved trust ledger?")) return;
      restoreRealFromDemo();
      render();
      window.scrollTo(0, 0);
      toast("Back to your saved trust ledger.");
      return;
    }
    if (state.demoDirty && !window.confirm("Discard changes to the sample data and start your own trust ledger?")) return;
    startOwnRegisterFromDemo();
    var saved = save();
    render();
    window.scrollTo(0, 0);
    if (saved) toast("Your trust ledger is ready. Changes now save in this browser.");
  }

  function handleAddMatter() {
    if (state.storageError) { toast("Your saved data needs recovery before you can add a matter.", "danger"); return; }
    if (state.demoMode) {
      if (state.demoReturn) {
        if (!window.confirm("Return to your saved trust ledger? Changes to the sample data are not kept.")) return;
        restoreRealFromDemo();
        render();
      } else {
        var start = window.confirm("Start your own trust ledger? The sample matters are removed and your own ledger is saved in this browser.");
        if (!start) return;
        startOwnRegisterFromDemo();
        render();
      }
    }
    if (guardConflict()) return;
    if (!state.pro.unlocked && activeMatterCount() >= Number(CFG.freeLedgerLimit)) {
      openProModal("ledger-limit");
      return;
    }
    if (state.matters.length >= MAX_MATTERS) { toast("Matter limit reached (" + MAX_MATTERS + ").", "danger"); return; }
    openMatterModal(null);
  }

  /* ---- Terms acceptance ---- */

  function termsAccepted() {
    if (!state.terms || !state.terms.acceptedAt || state.terms.version !== TERMS_VERSION) return false;
    var t = Date.parse(state.terms.acceptedAt);
    return isFinite(t);
  }

  function acceptTerms() {
    if (!termsAccepted()) {
      state.terms = { acceptedAt: new Date().toISOString(), version: TERMS_VERSION };
    }
  }

  function syncTermsCheckbox(editing) {
    var wrap = $("#matter-terms-wrap");
    if (wrap) wrap.hidden = termsAccepted() || !!editing;
    var box = $("#matter-terms");
    if (box) box.checked = false;
  }

  function openMatterModal(matter) {
    state.editingMatterId = matter ? matter.id : null;
    $("#matter-modal-title").textContent = matter ? "Edit matter" : "Add matter";
    var sel = $("#matter-client");
    sel.replaceChildren();
    state.clients.forEach(function (c) {
      sel.appendChild(h("option", { value: c.id }, c.name));
    });
    sel.appendChild(h("option", { value: "__new__" }, "+ New client…"));
    if (matter) sel.value = matter.clientId;
    else if (state.clients.length) sel.value = state.clients[0].id;
    else sel.value = "__new__";

    $("#matter-client-new").value = "";
    $("#matter-name").value = matter ? matter.name : "";
    $("#matter-id").value = matter ? matter.reference : "";
    $("#matter-status").value = matter ? matter.status : "active";
    $("#matter-opened").value = matter && matter.openedDate ? matter.openedDate : "";
    hideError("#matter-form-error");
    syncTermsCheckbox(!!matter);
    toggleNewClientField();
    openModal("modal-matter");
    if (sel.value === "__new__") $("#matter-client-new").focus(); else $("#matter-name").focus();
  }

  function toggleNewClientField() {
    var sel = $("#matter-client");
    var wrap = $("#matter-client-new-wrap");
    if (wrap) wrap.hidden = sel.value !== "__new__";
  }

  function submitMatterForm(event) {
    event.preventDefault();
    hideError("#matter-form-error");
    if (state.storageError) { showError("#matter-form-error", "Your saved data needs recovery first."); return; }
    if (state.conflict) { showError("#matter-form-error", "This ledger changed in another tab. Reload before making changes."); return; }
    var selVal = $("#matter-client").value;
    var newName = $("#matter-client-new").value.trim();
    var clientNameForAudit = "";
    var clientId = null;
    if (selVal === "__new__") {
      if (!newName) { showError("#matter-form-error", "Enter the client's name."); return; }
      if (newName.length > 120) { showError("#matter-form-error", "Client name is too long (max 120 characters)."); return; }
      var existing = state.clients.filter(function (c) { return c.name.toLowerCase() === newName.toLowerCase(); })[0];
      if (existing) { clientId = existing.id; clientNameForAudit = existing.name; }
      else clientNameForAudit = newName;
    } else {
      clientId = selVal;
      var found = findClient(state, clientId);
      if (!found) { showError("#matter-form-error", "Choose a client."); return; }
      clientNameForAudit = found.name;
    }
    var name = $("#matter-name").value.trim();
    if (!name) { showError("#matter-form-error", "Enter a matter name."); return; }
    if (name.length > 120) { showError("#matter-form-error", "Matter name is too long (max 120 characters)."); return; }
    var ref = $("#matter-id").value.trim();
    if (!ref) { showError("#matter-form-error", "Enter a Matter ID (for example 2027-0142)."); return; }
    if (ref.length > 60) { showError("#matter-form-error", "Matter ID is too long (max 60 characters)."); return; }
    var dup = state.matters.filter(function (m) { return m.reference.toLowerCase() === ref.toLowerCase() && m.id !== state.editingMatterId; })[0];
    if (dup) { showError("#matter-form-error", "Matter ID \"" + ref + "\" is already used by another matter."); return; }
    var status = $("#matter-status").value;
    if (MATTER_STATUSES.indexOf(status) === -1) status = "active";
    var opened = $("#matter-opened").value;
    if (opened && !isISODateString(opened)) { showError("#matter-form-error", "Enter a valid opening date or leave it blank."); return; }
    if (opened && opened > todayISO()) { showError("#matter-form-error", "Opening date cannot be in the future."); return; }

    var now = new Date().toISOString();
    var matter = state.editingMatterId ? findMatter(state, state.editingMatterId) : null;
    var creatingNewClient = selVal === "__new__" && !clientId;
    if (!auditHasRoom(creatingNewClient ? 2 : 1)) return;

    if (matter) {
      var oldClient = findClient(state, matter.clientId);
      var oldClientName = oldClient ? oldClient.name : "—";
      if (matter.clientId !== clientId) {
        var hasTx = state.transactions.some(function (t) { return t.matterId === matter.id; });
        if (hasTx) {
          showError("#matter-form-error", "Cannot move a matter to another client once it has transactions. Create a new matter for that client instead.");
          return;
        }
      }
      if (matter.status === "active" && status === "closed") {
        var bal = ledgerBalance(state, matter.id);
        if (bal !== 0) {
          showError("#matter-form-error", "Cannot close a matter with a remaining trust balance of " + formatCents(bal) + ". Refund or transfer the remaining funds first.");
          return;
        }
        var unclearedClose = state.transactions.filter(function (t) { return t.matterId === matter.id && !t.voided && t.status === "outstanding"; }).length;
        if (unclearedClose > 0) {
          showError("#matter-form-error", "Cannot close a matter with " + unclearedClose + " uncleared entr" + (unclearedClose === 1 ? "y" : "ies") + ". Mark cleared or void them first.");
          return;
        }
      }
      if (matter.status === "closed" && status === "active" && !state.pro.unlocked && activeMatterCount() >= Number(CFG.freeLedgerLimit)) {
        closeModal("modal-matter");
        openProModal("ledger-limit");
        return;
      }
      var newClientId = clientId;
      if (creatingNewClient) {
        if (state.clients.length >= MAX_CLIENTS) { showError("#matter-form-error", "Client limit reached (" + MAX_CLIENTS + ")."); return; }
        var nc = { id: newId("cl"), name: newName, createdAt: now };
        state.clients.push(nc);
        newClientId = nc.id;
        logAudit("client.create", "Client created: " + newName);
      }
      var changes = [];
      if (matter.clientId !== newClientId) changes.push("client: " + oldClientName + " → " + clientNameForAudit);
      if (matter.name !== name) changes.push("name: " + matter.name + " → " + name);
      if (matter.reference !== ref) changes.push("Matter ID: " + matter.reference + " → " + ref);
      if (matter.status !== status) changes.push("status: " + matter.status + " → " + status);
      if (matter.openedDate !== (opened || "")) changes.push("opened: " + (matter.openedDate || "—") + " → " + (opened || "—"));
      matter.clientId = newClientId;
      matter.name = name;
      matter.reference = ref;
      matter.status = status;
      matter.openedDate = opened || "";
      logAudit("matter.update", "Matter updated: " + clientNameForAudit + " — " + name + " (" + ref + ") · " + (changes.length ? changes.join("; ") : "no field changes"));
      var savedEdit = save();
      closeModal("modal-matter");
      render();
      if (savedEdit) toast("Matter updated.");
      return;
    }

    if (!termsAccepted()) {
      var termsBox = $("#matter-terms");
      if (!termsBox || !termsBox.checked) {
        showError("#matter-form-error", "Read and accept the Terms & Limitation of Liability to add a matter.");
        if (termsBox) termsBox.focus();
        return;
      }
      acceptTerms();
    }
    if (state.clients.length >= MAX_CLIENTS && creatingNewClient) { showError("#matter-form-error", "Client limit reached (" + MAX_CLIENTS + ")."); return; }
    if (creatingNewClient) {
      var created = { id: newId("cl"), name: newName, createdAt: now };
      state.clients.push(created);
      clientId = created.id;
      logAudit("client.create", "Client created: " + newName);
    }
    var newMatter = {
      id: newId("mt"), clientId: clientId, name: name, reference: ref,
      status: status, openedDate: opened || "", createdAt: now
    };
    state.matters.push(newMatter);
    logAudit("matter.create", "Matter created: " + clientNameForAudit + " — " + name + " (Matter ID " + ref + ")");
    state.selectedMatterId = newMatter.id;
    var saved = save();
    closeModal("modal-matter");
    render();
    if (saved) toast("Matter added.");
  }

  function handleRenameClient(clientId) {
    if (state.storageError) return;
    if (guardConflict()) return;
    var client = findClient(state, clientId);
    if (!client) return;
    var oldName = client.name;
    var input = window.prompt("Rename client \"" + oldName + "\" to:", oldName);
    if (input === null) return;
    var newName = String(input).replace(/\s+/g, " ").trim();
    if (!newName) { toast("Client name cannot be empty.", "danger"); return; }
    if (newName.length > 120) { toast("Client name is too long (max 120 characters).", "danger"); return; }
    if (newName === oldName) return;
    var dup = state.clients.some(function (c) { return c.id !== client.id && c.name.toLowerCase() === newName.toLowerCase(); });
    if (dup) { toast("Another client already has that name.", "danger"); return; }
    if (!auditHasRoom(1)) return;
    client.name = newName;
    logAudit("client.update", "Client renamed: " + oldName + " → " + newName);
    var saved = save();
    render();
    if (saved) toast("Client renamed.");
  }

  /* ------------------------------------------------------------------ */
  /* 19. Transactions                                                    */
  /* ------------------------------------------------------------------ */

  function txTypeHint(type) {
    switch (type) {
      case "deposit": return "Deposit adds the client's funds to this trust ledger. Mark it Outstanding if the deposit has not yet posted at the bank (deposit in transit).";
      case "disbursement": return "Disbursement pays money out of trust to a third party by check, ACH or wire. It cannot take this client's ledger below $0.00 (your state's version of Rule 1.15 / ABA Model Rule 1.15).";
      case "fee_transfer": return "Earned fee transfer moves fees the firm has earned from this client's trust funds to the operating account. It cannot exceed this client's available trust balance.";
      case "bank_fee": return "Bank fee charged by the bank against the trust account. Bank charges belong to the firm: whenever possible, deposit firm funds from operating to cover them. If a fee takes this client's ledger below $0.00 the ledger shows DEFICIT — REPLENISH FROM OPERATING.";
      case "refund": return "Refund returns unearned or unused funds to the client. It cannot take the client's ledger below $0.00.";
      case "returned_deposit": return "Returned deposit (NSF) / bank reversal: the bank reversed a deposit it had credited earlier (for example a bounced client check). It reduces this client's ledger and may create a DEFICIT — REPLENISH FROM OPERATING. Describe the reversal in the Memo.";
    }
    return "";
  }

  function updateTxFormHints(fromTypeChange) {
    var type = $("#tx-type").value;
    var statusSel = $("#tx-status");
    var clearedWrap = $("#tx-cleared-wrap");
    var methodSel = $("#tx-method");
    if (BANK_INITIATED_TYPES[type] === true) {
      statusSel.value = "cleared";
      statusSel.disabled = true;
      clearedWrap.hidden = true;
      methodSel.value = "other";
      methodSel.disabled = true;
    } else {
      statusSel.disabled = false;
      methodSel.disabled = false;
      if (fromTypeChange) statusSel.value = (type === "deposit") ? "cleared" : "outstanding";
      clearedWrap.hidden = statusSel.value !== "cleared";
    }
    $("#tx-hint").textContent = txTypeHint(type);
  }

  function showTxNotice(message, warn) {
    var el = $("#tx-form-error");
    if (!el) return;
    el.textContent = message;
    el.className = "form-error" + (warn ? " is-warn" : "");
    el.hidden = false;
  }

  function clearTxNotice() {
    var el = $("#tx-form-error");
    if (!el) return;
    el.textContent = "";
    el.className = "form-error";
    el.hidden = true;
  }

  function handleAddTx(matterId) {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (guardConflict()) return;
    var matter = findMatter(state, matterId);
    if (!matter) return;
    if (matter.status === "closed") {
      toast("This matter is closed. Reopen it (Edit matter → Active) before recording new transactions.", "danger");
      return;
    }
    state.txMatterId = matterId;
    state.txAck = { key: "", kind: "" };
    var client = findClient(state, matter.clientId);
    $("#tx-context").textContent = (client ? client.name : "Client") + " — " + matter.name + " (Matter ID " + matter.reference + ") · current ledger balance " + formatCents(ledgerBalance(state, matterId)) + " · collected " + formatCents(collectedBalanceAsOf(state, matterId, todayISO())) + ".";
    $("#tx-type").value = "deposit";
    $("#tx-date").value = todayISO();
    $("#tx-date").max = todayISO();
    $("#tx-amount").value = "";
    $("#tx-status").value = "cleared";
    $("#tx-cleared-date").value = "";
    $("#tx-cleared-date").max = todayISO();
    $("#tx-method").value = "ach";
    $("#tx-check-number").value = "";
    $("#tx-payee").value = "";
    $("#tx-memo").value = "";
    clearTxNotice();
    var lockEnd = effectiveLockEnd(state);
    var warn = $("#tx-lock-warning");
    if (lockEnd !== null) {
      warn.textContent = "Periods through " + formatDate(lockEnd) + " are locked. Entries dated on or before that date are blocked until the period is unlocked.";
      warn.hidden = false;
    } else {
      warn.hidden = true;
    }
    updateTxFormHints(true);
    openModal("modal-tx");
    $("#tx-amount").focus();
  }

  function submitTxForm(event) {
    event.preventDefault();
    clearTxNotice();
    if (state.conflict) { showTxNotice("This ledger changed in another tab. Reload before making changes.", false); return; }
    var matter = findMatter(state, state.txMatterId);
    if (!matter) return;
    if (matter.status === "closed") { showError("#tx-form-error", "This matter is closed. Reopen it (Edit matter → Active) before recording new transactions."); return; }
    var type = $("#tx-type").value;
    if (TX_TYPES.indexOf(type) === -1) { showError("#tx-form-error", "Choose a transaction type."); return; }
    var bankInitiated = BANK_INITIATED_TYPES[type] === true;

    var date = $("#tx-date").value;
    if (!isISODateString(date)) { showError("#tx-form-error", "Enter a valid transaction date (YYYY-MM-DD)."); return; }
    if (date > todayISO()) { showError("#tx-form-error", "Transaction date cannot be in the future."); return; }
    var lockEnd = effectiveLockEnd(state);
    if (lockEnd !== null && date <= lockEnd) {
      showError("#tx-form-error", "Transaction date " + formatDate(date) + " falls in a locked period (through " + formatDate(lockEnd) + "). Unlock the period first or choose a date after " + formatDate(lockEnd) + ".");
      return;
    }

    var amountRes = parseCentsInput($("#tx-amount").value, { positive: true });
    if (!amountRes.ok) { showError("#tx-form-error", amountRes.error); return; }
    var amountCents = amountRes.cents;

    var status;
    if (bankInitiated) status = "cleared";
    else status = $("#tx-status").value === "outstanding" ? "outstanding" : "cleared";

    var clearedDate = null;
    if (status === "cleared") {
      if (bankInitiated) {
        clearedDate = date;
      } else {
        var cdRaw = $("#tx-cleared-date").value;
        if (!cdRaw) {
          if (type === "deposit") clearedDate = date;
          else { showError("#tx-form-error", "Enter the cleared date (the date the bank posted it). A cleared disbursement, fee transfer or refund needs its bank posting date."); return; }
        } else {
          if (!isISODateString(cdRaw)) { showError("#tx-form-error", "Enter a valid cleared date (YYYY-MM-DD)."); return; }
          clearedDate = cdRaw;
        }
      }
      if (clearedDate < date) { showError("#tx-form-error", "Cleared date cannot be before the transaction date (" + formatDate(date) + ")."); return; }
      if (clearedDate > todayISO()) { showError("#tx-form-error", "Cleared date cannot be in the future."); return; }
    }

    var method = bankInitiated ? "other" : $("#tx-method").value;
    if (METHODS.indexOf(method) === -1) method = "other";
    var checkNumber = $("#tx-check-number").value.trim();
    var payee = $("#tx-payee").value.trim();
    var memo = $("#tx-memo").value.trim();
    if (checkNumber.length > 20) { showError("#tx-form-error", "Check number is too long (max 20 characters)."); return; }
    if (payee.length > 120) { showError("#tx-form-error", "Payee is too long (max 120 characters)."); return; }
    if (memo.length > 200) { showError("#tx-form-error", "Memo is too long (max 200 characters)."); return; }
    if (!payee) { showError("#tx-form-error", type === "deposit" ? "Enter the source of the deposit (who it came from)." : "Enter the payee (who the funds are going to)."); return; }
    if (isOutflowType(type) && method === "check" && !checkNumber) {
      showError("#tx-form-error", "Enter the check number for a check disbursement, or choose another method.");
      return;
    }
    if (isOutflowType(type) && method === "check") {
      var dupCheck = state.transactions.filter(function (t) {
        return t.matterId === matter.id && !t.voided && t.method === "check" && t.checkNumber === checkNumber;
      })[0];
      if (dupCheck) {
        showError("#tx-form-error", "Check #" + checkNumber + " is already used on this matter (" + formatDate(dupCheck.date) + "). Check the check number.");
        return;
      }
    }
    if (type === "returned_deposit" && !memo) {
      showError("#tx-form-error", "Describe the returned deposit / bank reversal in the Memo.");
      return;
    }
    if (state.transactions.length >= MAX_TRANSACTIONS) { showError("#tx-form-error", "Transaction limit reached (" + MAX_TRANSACTIONS + ")."); return; }

    var tx = {
      id: newId("tx"), matterId: matter.id, date: date, type: type, amountCents: amountCents,
      status: status, clearedDate: clearedDate, method: method, checkNumber: checkNumber,
      payee: payee, memo: memo, voided: false, voidedAt: null, voidReason: "", voidEffectiveDate: null,
      createdAt: monotonicNow()
    };

    if (isOutflowType(type)) {
      var check = checkOutflowAllowed(state, tx);
      if (!check.ok) {
        var labelText = (TX_TYPE_LABEL[type] || type).toLowerCase();
        if (check.finalBalance < 0) {
          showError("#tx-form-error", "Blocked — Rule 1.15 (ABA Model Rule 1.15; your state's version governs): this " + labelText + " of " + formatCents(amountCents) + " would take this client's trust ledger balance to " + formatCents(check.finalBalance) + ". Using one client's funds to cover another client's payment can be treated as misappropriation or conversion. Record the client's deposit first or reduce the amount.");
        } else {
          showError("#tx-form-error", "Blocked — Rule 1.15 (ABA Model Rule 1.15; your state's version governs): this " + labelText + " of " + formatCents(amountCents) + " dated " + formatDate(date) + " would take the ledger to " + formatCents(check.balanceAtHit) + " on " + formatDate(check.date) + ", before later deposits are available. Record the client's deposit first or change the date.");
        }
        return;
      }
    }

    var ackKey = [matter.id, type, date, amountCents].join("|");
    var auditNote = "";

    // Uncollected (not yet cleared) deposit warning for outflows — confirm twice, never silent.
    if (isOutflowType(type)) {
      var collected = collectedBalanceAsOf(state, matter.id, date);
      if (collected - amountCents < 0) {
        if (!(state.txAck.kind === "uncollected" && state.txAck.key === ackKey)) {
          state.txAck = { key: ackKey, kind: "uncollected" };
          showTxNotice("Uncollected funds warning: the collected (cleared) balance for this client on " + formatDate(date) + " is " + formatCents(collected) + ", but this " + (TX_TYPE_LABEL[type] || type).toLowerCase() + " is " + formatCents(amountCents) + ". Paying against deposits that have not cleared can use other clients' money and may violate your state's version of Rule 1.15. Click “Post transaction” again to record it anyway (the warning is noted in the audit log), or wait until the deposit clears.", true);
          return;
        }
        auditNote += " · Uncollected-funds warning acknowledged (collected balance " + formatCents(collected) + ")";
      }
    }

    // Bank fee / returned deposit that overdraws a client ledger — confirm twice, never silent.
    if (bankInitiated) {
      var newBalToday = ledgerBalance(state, matter.id) + txSignedCents(tx);
      if (newBalToday < 0) {
        if (!(state.txAck.kind === "deficit" && state.txAck.key === ackKey)) {
          state.txAck = { key: ackKey, kind: "deficit" };
          showTxNotice("Warning: this " + (TX_TYPE_LABEL[type] || type).toLowerCase() + " of " + formatCents(amountCents) + " will take this client ledger to " + formatCents(newBalToday) + " — DEFICIT — REPLENISH FROM OPERATING. Bank charges and reversals may be covered only by firm funds deposited from the operating account. Click “Post transaction” again to record it and flag the deficit.", true);
          return;
        }
        auditNote += " · DEFICIT acknowledged at posting (balance " + formatCents(newBalToday) + ")";
      }
    }

    if (!auditHasRoom(1)) return;

    var client = findClient(state, matter.clientId);
    state.transactions.push(tx);
    logAudit("transaction.create", "Posted " + txAuditSummary(tx, matter, client) + auditNote);
    var saved = save();
    closeModal("modal-tx");
    render();
    if (saved) {
      var newBal = ledgerBalance(state, matter.id);
      if (bankInitiated && newBal < 0) {
        toast((TX_TYPE_LABEL[type] || type) + " posted. This client ledger is now in deficit of " + formatCents(-newBal) + " — DEFICIT — REPLENISH FROM OPERATING.", "danger");
      } else {
        toast("Transaction posted.");
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 20. Void / clear / unlock                                           */
  /* ------------------------------------------------------------------ */

  function findTx(txId) {
    for (var i = 0; i < state.transactions.length; i++) if (state.transactions[i].id === txId) return state.transactions[i];
    return null;
  }

  function selectedVoidMode() {
    var radios = $$("input[name='void-mode']");
    for (var i = 0; i < radios.length; i++) if (radios[i].checked) return radios[i].value;
    return "correction";
  }

  function handleVoidClick(txId) {
    var tx = findTx(txId);
    if (!tx || tx.voided) return;
    if (state.storageError) return;
    if (guardConflict()) return;
    var lockEnd = effectiveLockEnd(state);
    var txLocked = lockEnd !== null && tx.date <= lockEnd;
    var minStop = tx.date;
    if (lockEnd !== null && lockEnd >= tx.date) minStop = addDaysISO(lockEnd, 1);
    var stopPossible = minStop <= todayISO();
    if (txLocked && !stopPossible) {
      toast("This entry is dated in a locked period through " + formatDate(lockEnd) + ". A stopped-payment void can only be recorded with an effective date after " + formatDate(lockEnd) + ", and that date has not arrived yet. Unlock the period to correct it in place.", "danger");
      return;
    }
    state.pendingVoidId = txId;
    var matter = findMatter(state, tx.matterId);
    var client = matter ? findClient(state, matter.clientId) : null;
    $("#void-summary").textContent = "Void " + (TX_TYPE_LABEL[tx.type] || tx.type) + " " + formatSignedCents(txSignedCents(tx)) + " dated " + formatDate(tx.date) + " — " + (client ? client.name : "client") + ", " + (matter ? matter.name : "matter") + ". The original entry stays in the ledger marked VOIDED with your reason and timestamp; balances are recalculated and the reversal is recorded in the audit log.";

    var corr = $("#void-mode-correction");
    var stop = $("#void-mode-stop");
    corr.disabled = txLocked;
    stop.disabled = !stopPossible;
    var mode = txLocked ? "stop" : "correction";
    corr.checked = mode === "correction";
    stop.checked = mode === "stop";
    $("#void-mode-correction-label").className = txLocked ? "void-mode-opt is-disabled" : "void-mode-opt";
    $("#void-mode-stop-label").className = stopPossible ? "void-mode-opt" : "void-mode-opt is-disabled";
    $("#void-effective-date").value = todayISO() >= tx.date ? (todayISO() >= minStop ? todayISO() : minStop) : "";

    var clearedWarn = $("#void-cleared-warning");
    if (tx.status === "cleared") {
      clearedWarn.textContent = "The bank already posted this item as cleared. Void it only if it was entered in error, or choose “Stopped payment / cancelled” to remove it from the date the payment was stopped.";
      clearedWarn.hidden = false;
    } else {
      clearedWarn.hidden = true;
    }
    $("#void-reason").value = "";
    hideError("#void-error");
    updateVoidModal();
    openModal("modal-void");
    $("#void-reason").focus();
  }

  function updateVoidModal() {
    var tx = findTx(state.pendingVoidId);
    if (!tx) return;
    var mode = selectedVoidMode();
    var lockEnd = effectiveLockEnd(state);
    var effWrap = $("#void-effective-wrap");
    effWrap.hidden = mode !== "stop";
    if (mode === "stop") {
      var minStop = tx.date;
      if (lockEnd !== null && lockEnd >= tx.date) minStop = addDaysISO(lockEnd, 1);
      var effInput = $("#void-effective-date");
      effInput.min = minStop;
      effInput.max = todayISO();
      var cur = effInput.value;
      if (!cur || cur < minStop || cur > todayISO()) effInput.value = (minStop <= todayISO() ? todayISO() : minStop);
      $("#void-effective-hint").textContent = "The item stays outstanding through the day before this date and is removed from the ledger on this date and after, so already-locked months do not change." +
        (lockEnd !== null && lockEnd >= tx.date ? " Must be after the locked period end (" + formatDate(lockEnd) + ")." : "");
    }
    var effVal = $("#void-effective-date").value;
    var proj = null;
    if (mode === "correction") proj = projectionAfterVoid(state, tx.id, "correction", null);
    else if (isISODateString(effVal)) proj = projectionAfterVoid(state, tx.id, "stop", effVal);
    var impact = $("#void-impact");
    if (proj && proj.min < 0) {
      var msg = "After voiding, this client's ledger will reach " + formatCents(proj.min) + " on " + formatDate(proj.minDate) + " (a negative balance). A negative client ledger is a Rule 1.15 deficiency — correct the ledger or replenish it from operating before any further disbursement.";
      if (proj.finalBalance < 0 && proj.finalBalance !== proj.min) msg += " Current balance after voiding would be " + formatCents(proj.finalBalance) + ".";
      impact.textContent = msg;
      impact.hidden = false;
    } else {
      impact.hidden = true;
    }
  }

  function submitVoid(event) {
    event.preventDefault();
    hideError("#void-error");
    if (state.conflict) { showError("#void-error", "This ledger changed in another tab. Reload before making changes."); return; }
    var tx = findTx(state.pendingVoidId);
    if (!tx || tx.voided) { closeModal("modal-void"); return; }
    var lockEnd = effectiveLockEnd(state);
    var mode = selectedVoidMode();
    var reason = $("#void-reason").value.trim();
    if (reason.length < 2) { showError("#void-error", "Enter a reason for voiding this entry. It is recorded in the audit log."); return; }
    if (reason.length > 300) { showError("#void-error", "Reason is too long (max 300 characters)."); return; }
    var effDate = null;
    if (mode === "correction") {
      if (lockEnd !== null && tx.date <= lockEnd) {
        showError("#void-error", "This entry is dated in a locked period (through " + formatDate(lockEnd) + "). A retroactive correction is not allowed there: choose “Stopped payment / cancelled” with an effective date after the locked period, or unlock the period.");
        return;
      }
    } else {
      var d = $("#void-effective-date").value;
      if (!isISODateString(d)) { showError("#void-error", "Enter the effective date for the stopped payment / cancellation (YYYY-MM-DD)."); return; }
      if (d < tx.date) { showError("#void-error", "The effective date cannot be before the transaction date (" + formatDate(tx.date) + ")."); return; }
      if (d > todayISO()) { showError("#void-error", "The effective date cannot be in the future."); return; }
      if (lockEnd !== null && d <= lockEnd) { showError("#void-error", "The effective date falls in a locked period (through " + formatDate(lockEnd) + "). Choose a date after " + formatDate(lockEnd) + "."); return; }
      effDate = d;
    }
    if (!auditHasRoom(1)) return;
    var matter = findMatter(state, tx.matterId);
    var client = matter ? findClient(state, matter.clientId) : null;
    var hadCleared = tx.status;
    var priorClearedDate = tx.clearedDate;
    // Preserve the original entry's fields; only mark it voided with audit metadata.
    tx.voided = true;
    tx.voidedAt = new Date().toISOString();
    tx.voidReason = reason;
    tx.voidEffectiveDate = effDate;
    var modeLabel = effDate ? ("stopped payment / cancelled, effective " + effDate) : "entered in error — retroactive correction";
    logAudit("transaction.void", "Voided (" + modeLabel + "): " + txAuditSummary(tx, matter, client) + " · Original status " + hadCleared + (priorClearedDate ? " " + priorClearedDate : "") + " · Reason: " + reason + " · Balance effect reversed " + formatSignedCents(-txSignedCents(tx)));
    var saved = save();
    closeModal("modal-void");
    render();
    if (saved) toast("Entry voided (" + (effDate ? "stopped payment effective " + formatDate(effDate) : "entered-in-error correction") + "). The original entry remains in the ledger marked VOIDED.");
  }

  function handleToggleClear(txId) {
    var tx = findTx(txId);
    if (!tx || tx.voided) return;
    if (state.storageError) return;
    if (guardConflict()) return;
    if (BANK_INITIATED_TYPES[tx.type] === true) { toast("Bank fees and returned deposits are always cleared on the date the bank posted them.", "danger"); return; }
    var lockEnd = effectiveLockEnd(state);
    state.pendingClearId = txId;
    var matter = findMatter(state, tx.matterId);
    var client = matter ? findClient(state, matter.clientId) : null;
    var desc = (client ? client.name : "Client") + " — " + (matter ? matter.name : "matter") + ": " + (TX_TYPE_LABEL[tx.type] || tx.type) + " " + formatCents(tx.amountCents) + " dated " + formatDate(tx.date) + ".";
    var dateWrap = $("#clear-date-wrap");
    if (tx.status === "cleared") {
      if (lockEnd !== null && tx.clearedDate && tx.clearedDate <= lockEnd) {
        toast("This entry was cleared on " + formatDate(tx.clearedDate) + ", inside a locked period (through " + formatDate(lockEnd) + "). Unlock the period before marking it outstanding.", "danger");
        return;
      }
      state.pendingClearAction = "unclear";
      $("#clear-title").textContent = "Mark entry outstanding";
      $("#clear-desc").textContent = desc + " Remove the cleared date (" + (tx.clearedDate ? formatDate(tx.clearedDate) : "—") + ")? It will be treated as outstanding (or a deposit in transit) in reconciliations until it is marked cleared again.";
      dateWrap.hidden = true;
      $("#clear-confirm").textContent = "Mark outstanding";
    } else {
      var minClear = tx.date;
      if (lockEnd !== null && lockEnd >= tx.date) minClear = addDaysISO(lockEnd, 1);
      if (minClear > todayISO()) {
        toast("This entry is dated in a locked period through " + formatDate(lockEnd) + ". It can only be marked cleared with a posting date after " + formatDate(lockEnd) + ", which is not possible yet. Unlock the period or wait until after " + formatDate(lockEnd) + ".", "danger");
        return;
      }
      state.pendingClearAction = "clear";
      $("#clear-title").textContent = "Mark entry cleared";
      $("#clear-desc").textContent = desc + " Enter the date the bank posted this entry on your statement. It must be on or after the entry date (" + formatDate(tx.date) + ")." +
        (lockEnd !== null && lockEnd >= tx.date ? " Because " + formatDate(tx.date) + " is in a locked period, the posting date must be after " + formatDate(lockEnd) + "." : "");
      dateWrap.hidden = false;
      var cd = $("#clear-date");
      cd.value = todayISO();
      cd.min = minClear;
      cd.max = todayISO();
      $("#clear-confirm").textContent = "Mark cleared";
    }
    hideError("#clear-error");
    openModal("modal-clear");
    if (state.pendingClearAction === "clear") $("#clear-date").focus(); else $("#clear-confirm").focus();
  }

  function submitClear(event) {
    event.preventDefault();
    hideError("#clear-error");
    if (state.conflict) { showError("#clear-error", "This ledger changed in another tab. Reload before making changes."); return; }
    var tx = findTx(state.pendingClearId);
    if (!tx || tx.voided) { closeModal("modal-clear"); return; }
    var lockEnd = effectiveLockEnd(state);
    var matter = findMatter(state, tx.matterId);
    var client = matter ? findClient(state, matter.clientId) : null;
    if (state.pendingClearAction === "clear") {
      var d = $("#clear-date").value;
      if (!isISODateString(d)) { showError("#clear-error", "Enter the cleared date (YYYY-MM-DD)."); return; }
      if (d < tx.date) { showError("#clear-error", "Cleared date cannot be before the transaction date (" + formatDate(tx.date) + ")."); return; }
      if (d > todayISO()) { showError("#clear-error", "Cleared date cannot be in the future."); return; }
      if (lockEnd !== null && d <= lockEnd) { showError("#clear-error", "Cleared date falls in a locked period (through " + formatDate(lockEnd) + "). Use the date the bank posted it after that period."); return; }
      if (!auditHasRoom()) return;
      tx.status = "cleared";
      tx.clearedDate = d;
      logAudit("transaction.clear", "Marked cleared: " + txAuditSummary(tx, matter, client) + " · cleared date " + d);
    } else {
      if (lockEnd !== null && tx.clearedDate && tx.clearedDate <= lockEnd) { showError("#clear-error", "This entry was cleared inside a locked period (through " + formatDate(lockEnd) + "). Unlock the period before marking it outstanding."); return; }
      if (!auditHasRoom()) return;
      var prev = tx.clearedDate;
      tx.status = "outstanding";
      tx.clearedDate = null;
      logAudit("transaction.unclear", "Marked outstanding: " + txAuditSummary(tx, matter, client) + " · previous cleared date " + (prev || "—"));
    }
    var saved = save();
    closeModal("modal-clear");
    render();
    if (saved) toast(state.pendingClearAction === "clear" ? "Entry marked cleared." : "Entry marked outstanding.");
  }

  function handleUnlockClick(month) {
    if (state.storageError) return;
    if (guardConflict()) return;
    var snap = findReconciliation(state, month || state.reconMonth);
    if (!snap || !snap.locked) return;
    state.pendingUnlockId = snap.id;
    $("#unlock-summary").textContent = "Unlock " + monthLabel(snap.month) + " (locked through " + formatDate(snap.statementDate) + " on " + formatDateTime(snap.lockedAt) + ")? Entries dated on or before that date become editable again — unless a later locked period still covers them. The reason is recorded in the audit log.";
    $("#unlock-reason").value = "";
    hideError("#unlock-error");
    openModal("modal-unlock");
    $("#unlock-reason").focus();
  }

  function submitUnlock(event) {
    event.preventDefault();
    hideError("#unlock-error");
    if (state.conflict) { showError("#unlock-error", "This ledger changed in another tab. Reload before making changes."); return; }
    var snap = null;
    for (var i = 0; i < state.reconciliations.length; i++) if (state.reconciliations[i].id === state.pendingUnlockId) snap = state.reconciliations[i];
    if (!snap || !snap.locked) { closeModal("modal-unlock"); return; }
    var reason = $("#unlock-reason").value.trim();
    if (reason.length < 3) { showError("#unlock-error", "Enter a reason for unlocking this period. It is recorded in the audit log."); return; }
    if (reason.length > 300) { showError("#unlock-error", "Reason is too long (max 300 characters)."); return; }
    if (!auditHasRoom()) return;
    snap.locked = false;
    snap.lockedThrough = null;
    snap.unlockedAt = new Date().toISOString();
    snap.unlockReason = reason;
    snap.updatedAt = new Date().toISOString();
    logAudit("reconciliation.unlock", "Period unlocked: " + monthLabel(snap.month) + " (" + snap.statementDate + ") · Reason: " + reason);
    state.reconMonth = snap.month;
    loadReconDraft();
    var saved = save();
    closeModal("modal-unlock");
    render();
    if (saved) {
      var info = lockEndInfo(state);
      if (info && info.date >= snap.statementDate) {
        toast("Period unlocked, but entries through " + formatDate(info.date) + " remain locked by the " + monthLabel(info.month) + " lock.");
      } else {
        toast("Period unlocked. Entries dated on or before " + formatDate(snap.statementDate) + " can be edited again.");
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 21. Reconciliation actions                                          */
  /* ------------------------------------------------------------------ */

  function handleSaveReconClick() {
    saveReconciliation(false);
  }

  function snapshotVersionCopy(snap) {
    return {
      statementEndingBalanceCents: snap.statementEndingBalanceCents,
      depositsInTransitCents: snap.depositsInTransitCents, outstandingCents: snap.outstandingCents,
      adjustedBankCents: snap.adjustedBankCents, bookBalanceCents: snap.bookBalanceCents,
      ledgerSumCents: snap.ledgerSumCents, differenceCents: snap.differenceCents,
      reconciled: snap.reconciled, locked: snap.locked,
      lockedAt: snap.lockedAt || null, updatedAt: snap.updatedAt || new Date().toISOString(),
      note: snap.note || ""
    };
  }

  function pushSnapshotVersion(snap) {
    if (!snap.versions) snap.versions = [];
    snap.versions.push(snapshotVersionCopy(snap));
    while (snap.versions.length > 200) snap.versions.shift();
  }

  function checkedItemsFromState(calc) {
    var checked = {};
    calc.depositsInTransit.concat(calc.outstanding).forEach(function (id) {
      if (state.reconChecked[id] === true) checked[id] = true;
    });
    return checked;
  }

  function saveReconciliation(andLock) {
    if (state.storageError) { setReconMessage("Recover the saved ledger before reconciling.", "error"); return null; }
    if (state.conflict) { setReconMessage("This ledger changed in another tab. Reload before making changes.", "error"); return null; }
    var context = currentReconCalc();
    if (context.error) { setReconMessage(context.error, "error"); return null; }
    var month = context.month, statementDate = context.statementDate, ending = context.endingCents, calc = context.calc, snap = context.snap;
    if (state.reconNote.trim().length > 300) { setReconMessage("Note is too long (max 300 characters).", "error"); return null; }
    var note = cleanText(state.reconNote, 300);
    if (!snap && state.reconciliations.length >= MAX_RECONCILIATIONS) { setReconMessage("Reconciliation history is full (" + MAX_RECONCILIATIONS + " months).", "error"); return null; }
    if (!snap && !state.pro.unlocked && state.reconciliations.length >= Number(CFG.freeReconciliationLimit)) {
      openProModal("reconciliation-limit");
      return null;
    }
    if (!auditHasRoom(1)) return null;
    var now = new Date().toISOString();
    var fp = fingerprintOf(state, statementDate);
    var checked = checkedItemsFromState(calc);
    if (snap) {
      pushSnapshotVersion(snap);
      snap.statementEndingBalanceCents = ending;
      snap.depositsInTransitCents = calc.depositsInTransitCents;
      snap.outstandingCents = calc.outstandingCents;
      snap.adjustedBankCents = calc.adjustedBankCents;
      snap.bookBalanceCents = calc.bookBalanceCents;
      snap.ledgerSumCents = calc.ledgerSumCents;
      snap.differenceCents = calc.differenceCents;
      snap.reconciled = calc.reconciled;
      snap.depositsInTransit = calc.depositsInTransit.slice();
      snap.outstanding = calc.outstanding.slice();
      snap.checked = checked;
      snap.fingerprint = fp;
      snap.note = note;
      snap.updatedAt = now;
    } else {
      snap = {
        id: "recon_" + month, month: month, statementDate: statementDate,
        statementEndingBalanceCents: ending,
        depositsInTransitCents: calc.depositsInTransitCents, outstandingCents: calc.outstandingCents,
        adjustedBankCents: calc.adjustedBankCents, bookBalanceCents: calc.bookBalanceCents,
        ledgerSumCents: calc.ledgerSumCents, differenceCents: calc.differenceCents,
        reconciled: calc.reconciled, locked: false, lockedAt: null, lockedThrough: null,
        unlockedAt: null, unlockReason: "",
        depositsInTransit: calc.depositsInTransit.slice(), outstanding: calc.outstanding.slice(),
        checked: checked, versions: [],
        note: note, fingerprint: fp, createdAt: now, updatedAt: now
      };
      state.reconciliations.push(snap);
    }
    var rev = 1 + (snap.versions ? snap.versions.length : 0);
    logAudit("reconciliation.save", monthLabel(month) + " (Rev " + rev + "): statement ending " + formatCents(ending) + ", deposits in transit " + formatCents(calc.depositsInTransitCents) + ", outstanding " + formatCents(calc.outstandingCents) + " → adjusted bank " + formatCents(calc.adjustedBankCents) + "; trust book " + formatCents(calc.bookBalanceCents) + "; client ledger sum " + formatCents(calc.ledgerSumCents) + "; difference " + formatCents(calc.differenceCents) + (calc.reconciled ? " — RECONCILED" : calc.balanced ? " — BALANCED WITH CLIENT LEDGER DEFICIT" : " — OUT OF BALANCE"));
    var saved = save();
    state.reconMessage = null;
    state.reconConfirm = false;
    state.reconConfirmKey = "";
    if (saved) toast("Reconciliation saved for " + monthLabel(month) + (calc.reconciled ? " — $0.00 reconciled." : calc.balanced ? " — balanced, but a client ledger is in deficit." : " — out of balance by " + formatCents(calc.differenceCents) + "."));
    if (andLock) return { snap: snap, calc: calc, ending: ending };
    render();
    return { snap: snap, calc: calc, ending: ending };
  }

  function handleLockReconClick() {
    if (state.storageError) { setReconMessage("Recover the saved ledger before reconciling.", "error"); return; }
    if (state.conflict) { setReconMessage("This ledger changed in another tab. Reload before making changes.", "error"); return; }
    var context = currentReconCalc();
    if (context.error) { setReconMessage(context.error, "error"); return; }
    if (context.locked) return;
    var calc = context.calc;
    if (!calc.balanced) { setReconMessage("The three-way reconciliation must show $0.00 difference before the period can be locked.", "error"); return; }
    if (calc.negativeLedgers.length) {
      setReconMessage("Balanced, but " + calc.negativeLedgers.length + " client ledger" + (calc.negativeLedgers.length === 1 ? " is" : "s are") + " below $0.00 at the statement date. Replenish from operating (or correct the entries) before locking this period.", "error");
      return;
    }
    if (!state.pro.unlocked) { openProModal("period-lock"); return; }
    var required = calc.depositsInTransit.concat(calc.outstanding);
    var missing = required.filter(function (id) { return state.reconChecked[id] !== true; });
    if (missing.length) {
      setReconMessage("Mark each deposit in transit and outstanding item as verified on the statement before locking (" + missing.length + " remaining).", "error");
      return;
    }
    var key = reconConfirmKeyFor(context.month, context.endingCents, context.statementDate);
    if (state.reconConfirm !== true || state.reconConfirmKey !== key) {
      setReconMessage("Check the review confirmation box after reviewing this reconciliation (the entries or the statement balance changed since it was checked).", "error");
      return;
    }
    var snap = context.snap;
    var fp = fingerprintOf(state, context.statementDate);
    if (snap && snap.fingerprint !== fp) {
      setReconMessage("Entries for this period changed after the snapshot was saved. Save the reconciliation again before locking.", "error");
      return;
    }
    var earlierUnlocked = state.reconciliations.filter(function (r) { return r.month < context.month && !r.locked; });
    if (earlierUnlocked.length) {
      setReconMessage("Lock earlier reconciled months first: " + earlierUnlocked.map(function (r) { return monthLabel(r.month); }).join(", ") + " " + (earlierUnlocked.length === 1 ? "is" : "are") + " not locked. Locking " + monthLabel(context.month) + " would freeze those dates without a locked reconciliation.", "error");
      return;
    }
    var createdNow = false;
    if (!snap) {
      var res = saveReconciliation(true);
      if (!res) return;
      snap = res.snap;
      createdNow = true;
    }
    if (!auditHasRoom(1)) return;
    var now = new Date().toISOString();
    if (!createdNow) pushSnapshotVersion(snap);
    snap.statementEndingBalanceCents = context.endingCents;
    snap.depositsInTransitCents = calc.depositsInTransitCents;
    snap.outstandingCents = calc.outstandingCents;
    snap.adjustedBankCents = calc.adjustedBankCents;
    snap.bookBalanceCents = calc.bookBalanceCents;
    snap.ledgerSumCents = calc.ledgerSumCents;
    snap.differenceCents = calc.differenceCents;
    snap.reconciled = true;
    snap.depositsInTransit = calc.depositsInTransit.slice();
    snap.outstanding = calc.outstanding.slice();
    snap.checked = checkedItemsFromState(calc);
    snap.note = cleanText(state.reconNote, 300);
    snap.fingerprint = fp;
    snap.locked = true;
    snap.lockedAt = now;
    snap.lockedThrough = context.statementDate;
    snap.updatedAt = now;
    logAudit("reconciliation.lock", monthLabel(context.month) + " locked through " + context.statementDate + ": statement ending " + formatCents(context.endingCents) + ", deposits in transit " + formatCents(calc.depositsInTransitCents) + ", outstanding " + formatCents(calc.outstandingCents) + " → adjusted bank = trust book = client ledgers = " + formatCents(calc.bookBalanceCents) + " · verified items " + required.length);
    var saved = save();
    state.reconMessage = null;
    state.reconConfirm = false;
    state.reconConfirmKey = "";
    render();
    if (saved) toast("Period locked through " + formatDate(context.statementDate) + ". Entries dated on or before that date are now blocked (outstanding items can still be cleared on a date after the lock).");
  }

  /* ------------------------------------------------------------------ */
  /* 22. Print reports                                                   */
  /* ------------------------------------------------------------------ */

  function snapshotCalc(snap) {
    return {
      statementDate: snap.statementDate,
      statementEndingCents: snap.statementEndingBalanceCents,
      depositsInTransit: (snap.depositsInTransit || []).slice(),
      outstanding: (snap.outstanding || []).slice(),
      depositsInTransitCents: snap.depositsInTransitCents,
      outstandingCents: snap.outstandingCents,
      adjustedBankCents: snap.adjustedBankCents,
      bookBalanceCents: snap.bookBalanceCents,
      ledgerSumCents: snap.ledgerSumCents,
      differenceCents: snap.differenceCents,
      balanced: snap.differenceCents === 0 && snap.bookBalanceCents === snap.ledgerSumCents && snap.adjustedBankCents === snap.ledgerSumCents,
      reconciled: snap.reconciled
    };
  }

  function reconReportData(month, opts) {
    var o = opts || {};
    var m = month || state.reconMonth;
    if (!isValidMonthKey(m)) return null;
    var statementDate = lastDayOfMonth(m);
    var snap = findReconciliation(state, m);
    if (o.snapshotBased) {
      if (!snap) return null;
      return { month: m, statementDate: statementDate, endingCents: snap.statementEndingBalanceCents, calc: snapshotCalc(snap), snapshot: snap, draft: false, snapshotBased: true, stale: isSnapshotStale(snap), rev: 1 + ((snap.versions && snap.versions.length) || 0) };
    }
    if (snap && snap.locked) {
      return { month: m, statementDate: statementDate, endingCents: snap.statementEndingBalanceCents, calc: snapshotCalc(snap), snapshot: snap, draft: false, snapshotBased: true, stale: isSnapshotStale(snap), rev: 1 + ((snap.versions && snap.versions.length) || 0) };
    }
    var endingCents = null;
    if (m === state.reconMonth) {
      // The month on screen: print exactly what the worksheet currently shows (even before saving).
      var p = parseCentsInput(state.reconStatementInput);
      if (p.ok) endingCents = p.cents;
    }
    if (endingCents === null && snap) endingCents = snap.statementEndingBalanceCents;
    if (endingCents === null) return null;
    var calc = computeReconciliation(state, statementDate, endingCents);
    var stale = snap ? isSnapshotStale(snap) : false;
    var draft = !(snap && snap.statementEndingBalanceCents === endingCents && !stale);
    return { month: m, statementDate: statementDate, endingCents: endingCents, calc: calc, snapshot: snap, draft: draft, snapshotBased: false, stale: stale, rev: snap ? 1 + ((snap.versions && snap.versions.length) || 0) : 0 };
  }

  function firmDisplayName() { return state.firm.name || "Firm name not set (add in Firm details)"; }
  function trustAccountDisplay() {
    var n = state.firm.trustAccountName || "IOLTA trust account";
    return n + (state.firm.trustAccountLast4 ? " ····" + state.firm.trustAccountLast4 : "");
  }

  function buildReconSheet(report) {
    var calc = report.calc;
    var statementDate = report.statementDate;
    var sheet = h("div", { class: "sheet" });
    if (state.demoMode) sheet.appendChild(h("div", { class: "print-sample" }, "SAMPLE — NOT A REAL TRUST RECORD"));
    sheet.appendChild(h("h1", null, firmDisplayName()));
    sheet.appendChild(h("div", { class: "print-subtitle" }, "Trust Account Three-Way Reconciliation"));
    sheet.appendChild(h("p", { class: "print-meta" },
      h("span", null, "Account: " + trustAccountDisplay()),
      h("span", null, "Statement period end: " + formatDate(statementDate)),
      h("span", null, "Prepared: " + formatDateTime(new Date().toISOString()))
    ));
    var statusText;
    if (report.snapshotBased && report.snapshot) {
      statusText = report.snapshot.locked ? ("Reconciled & locked " + formatDateTime(report.snapshot.lockedAt)) : ("Saved reconciliation, updated " + formatDateTime(report.snapshot.updatedAt));
      if (report.rev > 1) statusText += " · Rev " + report.rev;
      if (report.stale) statusText += " · INTEGRITY MISMATCH: entries changed since saved";
    } else {
      statusText = report.draft ? "DRAFT — not saved, or changed since the saved snapshot" : "Saved reconciliation";
    }
    sheet.appendChild(h("p", { class: "print-meta" }, h("span", null, "Status: " + statusText)));

    var mathTable = h("table", { class: "report-table" },
      h("tbody", null,
        h("tr", null, h("td", null, "Bank statement ending balance"), h("td", { class: "num" }, formatCents(report.endingCents))),
        h("tr", null, h("td", null, "Plus: deposits in transit"), h("td", { class: "num" }, formatCents(calc.depositsInTransitCents))),
        h("tr", null, h("td", null, "Less: outstanding checks & disbursements"), h("td", { class: "num" }, calc.outstandingCents === 0 ? "$0.00" : "-$" + centsDigits(calc.outstandingCents))),
        h("tr", { class: "emphasis total" }, h("td", null, "Adjusted bank balance"), h("td", { class: "num" }, formatCents(calc.adjustedBankCents))),
        h("tr", { class: "emphasis" }, h("td", null, "Trust book balance (check register)"), h("td", { class: "num" }, formatCents(calc.bookBalanceCents))),
        h("tr", { class: "emphasis" }, h("td", null, "Sum of individual client ledgers"), h("td", { class: "num" }, formatCents(calc.ledgerSumCents))),
        h("tr", { class: "total" }, h("td", null, "Difference (adjusted bank − trust book)"), h("td", { class: "num" }, formatCents(calc.differenceCents) + (calc.reconciled ? " — RECONCILED" : calc.balanced ? " — BALANCED" : " — OUT OF BALANCE")))
      )
    );
    sheet.appendChild(mathTable);

    if (report.stale && report.snapshotBased) {
      sheet.appendChild(h("p", { class: "print-warning" }, "ENTRIES CHANGED SINCE THIS SNAPSHOT WAS SAVED. The figures shown are the saved snapshot, not your current ledger."));
    }
    if (report.draft) {
      sheet.appendChild(h("p", { class: "print-warning", id: "print-draft-warning" }, "DRAFT — NOT YET SAVED OR CHANGED SINCE SAVED. This report reflects the worksheet as currently entered. Not for certification."));
    }
    if (!calc.balanced) {
      sheet.appendChild(h("p", { class: "print-warning" }, "THIS STATEMENT IS NOT RECONCILED. Difference: " + formatCents(calc.differenceCents) + ". Review the worksheet before signing."));
    } else if (calc.reconciled !== true) {
      sheet.appendChild(h("p", { class: "print-warning" }, "BALANCED BUT NOT RECONCILED — one or more client ledgers are below $0.00 at the statement date (see the client ledger schedule below). Not for certification."));
    }

    sheet.appendChild(h("h2", null, "Deposits in transit"));
    if (!calc.depositsInTransit.length) sheet.appendChild(h("p", { class: "print-none" }, "None."));
    else {
      var transitRows = calc.depositsInTransit.map(function (id) {
        var t = findTx(id);
        if (!t) return h("tr", null, h("td", null, "—"), h("td", null, "Entry not found in current ledger"), h("td", null, "—"), h("td", { class: "num" }, "—"));
        var m = findMatter(state, t.matterId);
        var c = m ? findClient(state, m.clientId) : null;
        return h("tr", null,
          h("td", null, formatDate(t.date)),
          h("td", null, (c ? c.name : "") + " — " + (m ? m.name : "")),
          h("td", null, describeTx(t)),
          h("td", { class: "num" }, formatCents(t.amountCents))
        );
      });
      sheet.appendChild(h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Date"), h("th", null, "Client — Matter"), h("th", null, "Description"), h("th", { class: "num" }, "Amount"))),
        h("tbody", null, transitRows),
        h("tfoot", null, h("tr", { class: "total" }, h("td", { colspan: "3" }, "Total deposits in transit"), h("td", { class: "num" }, formatCents(calc.depositsInTransitCents))))
      ));
    }

    sheet.appendChild(h("h2", null, "Outstanding checks & disbursements"));
    if (!calc.outstanding.length) sheet.appendChild(h("p", { class: "print-none" }, "None."));
    else {
      var outRows = calc.outstanding.map(function (id) {
        var t = findTx(id);
        if (!t) return h("tr", null, h("td", null, "—"), h("td", null, "Entry not found in current ledger"), h("td", null, "—"), h("td", { class: "num" }, "—"));
        var m = findMatter(state, t.matterId);
        var c = m ? findClient(state, m.clientId) : null;
        return h("tr", null,
          h("td", null, formatDate(t.date)),
          h("td", null, (c ? c.name : "") + " — " + (m ? m.name : "")),
          h("td", null, (TX_TYPE_LABEL[t.type] || t.type) + " · " + describeTx(t)),
          h("td", { class: "num" }, formatCents(t.amountCents))
        );
      });
      sheet.appendChild(h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Date"), h("th", null, "Client — Matter"), h("th", null, "Type and details"), h("th", { class: "num" }, "Amount"))),
        h("tbody", null, outRows),
        h("tfoot", null, h("tr", { class: "total" }, h("td", { colspan: "3" }, "Total outstanding checks & disbursements"), h("td", { class: "num" }, formatCents(calc.outstandingCents))))
      ));
    }

    sheet.appendChild(h("h2", null, "Client ledger balances — as of " + formatDate(statementDate)));
    var schedule = buildClientScheduleTable(state, statementDate, true);
    schedule.id = "print-client-schedule";
    sheet.appendChild(schedule);

    var certOk = calc.reconciled === true && !report.draft && !report.stale;
    if (certOk) {
      sheet.appendChild(h("div", { class: "print-cert-block" },
        h("p", { class: "print-cert" }, "I have reviewed the trust account records and this three-way reconciliation for the period ending " + formatDate(statementDate) + ". The adjusted bank balance agrees with the trust book balance and the sum of the individual client ledgers."),
        h("div", { class: "print-sign" },
          h("div", null, "Attorney signature"),
          h("div", null, "Date")
        ),
        h("p", { class: "print-meta" }, h("span", null, "Printed name: " + (state.firm.attorneyName || "____________________") + (state.firm.barNumber ? " · Bar No. " + state.firm.barNumber : "")))
      ));
    } else {
      var reason = !calc.reconciled
        ? (!calc.balanced ? "the three-way reconciliation is out of balance by " + formatCents(calc.differenceCents) : "one or more client ledgers are below $0.00 at the statement date")
        : (report.stale ? "entries changed since this snapshot was saved" : "this report has not been saved as a reconciled snapshot");
      sheet.appendChild(h("p", { class: "print-warning", id: "print-no-cert" }, "NOT FOR CERTIFICATION — " + reason + ". No attorney signature line is provided on a draft or unreconciled report."));
    }

    sheet.appendChild(h("p", { class: "print-note" }, "If this report prints on more than one page, the schedules continue on the following pages and the certification applies to the complete schedule."));
    sheet.appendChild(h("p", { class: "print-disclaimer" }, DISCLAIMER));
    return sheet;
  }

  function buildLedgerSheet(matterId) {
    var matter = findMatter(state, matterId);
    if (!matter) return null;
    var client = findClient(state, matter.clientId);
    var rows = ledgerRows(state, matter.id);
    var bal = ledgerBalance(state, matter.id);
    var sheet = h("div", { class: "sheet" });
    if (state.demoMode) sheet.appendChild(h("div", { class: "print-sample" }, "SAMPLE — NOT A REAL TRUST RECORD"));
    sheet.appendChild(h("h1", null, firmDisplayName()));
    sheet.appendChild(h("div", { class: "print-subtitle" }, "Client Trust Ledger Statement"));
    sheet.appendChild(h("p", { class: "print-meta" },
      h("span", null, "Client: " + (client ? client.name : "—")),
      h("span", null, "Matter: " + matter.name + " (Matter ID " + matter.reference + ")"),
      h("span", null, "Status: " + (matter.status === "active" ? "Active" : "Closed")),
      h("span", null, "All activity through " + formatDate(todayISO()))
    ));
    var table = h("table", null,
      h("thead", null, h("tr", null,
        h("th", null, "Date"), h("th", null, "Type"), h("th", null, "Description"), h("th", null, "Cleared / outstanding"),
        h("th", { class: "num" }, "Amount"), h("th", { class: "num" }, "Balance")
      )),
      h("tbody", null, rows.map(function (row) {
        var tx = row.tx;
        var statusText;
        if (tx.voided) statusText = "VOIDED " + formatDateTime(tx.voidedAt) + " — " + tx.voidReason + (tx.voidEffectiveDate ? " · stopped payment / cancelled effective " + formatDate(tx.voidEffectiveDate) : " · entered-in-error correction");
        else if (tx.status === "cleared") statusText = "Cleared " + formatDate(tx.clearedDate);
        else statusText = tx.type === "deposit" ? "Outstanding (deposit in transit)" : "Outstanding";
        return h("tr", null,
          h("td", null, formatDate(tx.date)),
          h("td", null, TX_TYPE_LABEL[tx.type] || tx.type),
          h("td", null, describeTx(tx)),
          h("td", null, statusText),
          h("td", { class: "num" + (tx.voided ? " print-voided" : "") }, formatSignedCents(txSignedCents(tx))),
          h("td", { class: "num" }, (!isTxLiveAsOf(tx, todayISO()) || tx.date > todayISO()) ? "—" : formatCents(row.balance))
        );
      }))
    );
    sheet.appendChild(table);
    sheet.appendChild(h("p", { class: "print-close" }, "Current trust ledger balance: " + formatCents(bal) + " · Collected (cleared) balance: " + formatCents(collectedBalanceAsOf(state, matter.id, todayISO()))));
    if (bal < 0) sheet.appendChild(h("p", { class: "print-deficit" }, "DEFICIT — REPLENISH FROM OPERATING: this ledger is below $0.00 by " + formatCents(-bal) + "."));
    sheet.appendChild(h("p", { class: "print-meta" }, h("span", null, "Prepared: " + formatDateTime(new Date().toISOString()) + " · " + trustAccountDisplay())));
    sheet.appendChild(h("p", { class: "print-disclaimer" }, DISCLAIMER));
    return sheet;
  }

  function printReconciliation(month, opts) {
    var report = reconReportData(month, opts);
    if (!report) { toast("Enter the bank statement ending balance before printing the reconciliation report.", "danger"); return; }
    var region = $("#print-region");
    var sheet = buildReconSheet(report);
    sheet.id = "print-recon-sheet";
    region.replaceChildren(sheet);
    document.body.classList.remove("print-ledger");
    document.body.classList.add("print-recon");
    window.print();
  }

  function printLedger(matterId) {
    var sheet = buildLedgerSheet(matterId);
    if (!sheet) return;
    var region = $("#print-region");
    sheet.id = "print-ledger-sheet";
    region.replaceChildren(sheet);
    document.body.classList.remove("print-recon");
    document.body.classList.add("print-ledger");
    window.print();
  }

  function clearPrintState() {
    document.body.classList.remove("print-recon", "print-ledger");
  }

  /* ------------------------------------------------------------------ */
  /* 23. Pro plan and Gumroad license                                    */
  /* ------------------------------------------------------------------ */

  function maskKey(key) {
    var k = String(key || "");
    if (k.length <= 8) return "••••";
    return k.slice(0, 4) + "…" + k.slice(-4);
  }

  function setProMessage(text, kind) {
    var el = $("#pro-message");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; el.className = "form-message"; return; }
    el.hidden = false;
    el.textContent = text;
    el.className = "form-message" + (kind === "ok" ? " is-ok" : kind === "info" ? " is-info" : "");
  }

  function isCheckoutConfigured() {
    return !!CFG.productId && !!CFG.checkoutUrlMonthly && !!CFG.checkoutUrlAnnual;
  }

  function openProModal(context) {
    var keyInput = $("#license-key");
    if (keyInput) keyInput.value = "";
    setProMessage("", null);

    var configured = isCheckoutConfigured();
    $("#config-pending").hidden = configured;
    if (!configured) {
      try { console.warn("TrustTab setup: set productId, checkoutUrlMonthly and checkoutUrlAnnual in config.js to enable checkout and license verification."); } catch (e) { /* ignore */ }
    }

    var monthlyBtn = $("#btn-checkout-monthly");
    var annualBtn = $("#btn-checkout-annual");
    monthlyBtn.disabled = !configured || !CFG.checkoutUrlMonthly;
    monthlyBtn.dataset.url = CFG.checkoutUrlMonthly || "";
    annualBtn.disabled = !configured || !CFG.checkoutUrlAnnual;
    annualBtn.dataset.url = CFG.checkoutUrlAnnual || "";

    var monthly = Number(CFG.priceMonthlyUsd) || 0;
    var annual = Number(CFG.priceAnnualUsd) || 0;
    $("#price-monthly").textContent = "$" + monthly;
    $("#price-annual").textContent = "$" + annual;
    var fullYear = monthly * 12;
    var saveAmount = Math.max(0, fullYear - annual);
    var savePct = fullYear > 0 ? Math.round((saveAmount / fullYear) * 100) : 0;
    var saveBadge = $("#annual-save-badge");
    saveBadge.textContent = "Save " + savePct + "%";
    saveBadge.hidden = savePct <= 0;
    $("#monthly-note").textContent = "Renews every month at " + formatCents(monthly * 100) + " until you cancel. Billed by Gumroad.";
    $("#annual-note").textContent = "Renews every year at " + formatCents(annual * 100) + " until you cancel. " +
      (saveAmount > 0 ? formatCents(saveAmount * 100) + " less than 12 monthly payments." : "One payment for a full year.");

    var ctx = $("#pro-context");
    if (context === "ledger-limit") {
      ctx.textContent = "The Free plan includes " + CFG.freeLedgerLimit + " active client ledgers. Pro raises the limit to up to " + MAX_MATTERS + " matters in total, or verify a license key below if you already purchased.";
      ctx.hidden = false;
    } else if (context === "reconciliation-limit") {
      ctx.textContent = "The Free plan saves " + CFG.freeReconciliationLimit + " reconciliation month in history (your first saved month). Later months can still be calculated and printed, but saving more months needs Pro. Or verify a license key below if you already purchased.";
      ctx.hidden = false;
    } else if (context === "period-lock") {
      ctx.textContent = "Period locking (reconciled & locked months with an audited unlock) is a Pro feature, or verify a license key below if you already purchased.";
      ctx.hidden = false;
    } else if (context === "audit-csv") {
      ctx.textContent = "Audit log CSV export is a Pro feature, or verify a license key below if you already purchased.";
      ctx.hidden = false;
    } else if (context) {
      ctx.textContent = String(context);
      ctx.hidden = false;
    } else {
      ctx.hidden = true;
    }

    var active = !!state.pro.unlocked;
    $("#pro-active").hidden = !active;
    $("#pro-offer").hidden = active;
    if (active) {
      $("#pro-active-detail").textContent = state.pro.verifiedAt
        ? "License " + maskKey(state.pro.key) + " checked " + formatDateTime(state.pro.verifiedAt) + "."
        : "Pro is unlocked on this browser.";
    }
    var deact = $("#btn-deactivate-pro");
    if (deact) {
      deact.disabled = state.demoMode;
      deact.title = state.demoMode ? "Return to your own ledger to manage Pro." : "";
    }

    openModal("modal-pro");
    if (!active && keyInput) keyInput.focus();
  }

  /** True when a Gumroad membership has actually ended (future end dates keep access until they pass). */
  function membershipEnded(purchase, now) {
    var stamp = (now || new Date()).getTime();
    var keys = ["subscription_ended_at", "subscription_cancelled_at", "subscription_failed_at"];
    return keys.some(function (key) {
      var t = Date.parse(purchase && purchase[key] ? purchase[key] : "");
      return !isNaN(t) && t <= stamp;
    });
  }

  async function verifyLicenseKey(key, options) {
    var opts = options || {};
    var trimmed = String(key || "").trim();
    if (!trimmed) return { ok: false, message: "Enter the license key from your Gumroad receipt." };
    if (!CFG.productId) {
      return { ok: false, pendingConfig: true, message: "Checkout / Product ID pending configuration. Pro is not available yet." };
    }
    var body = new URLSearchParams();
    body.set("product_id", CFG.productId);
    body.set("license_key", trimmed);
    body.set("increment_uses_count", opts.increment === true ? "true" : "false");

    var controller = null;
    var timer = null;
    try {
      if (typeof AbortController !== "undefined") {
        controller = new AbortController();
        timer = window.setTimeout(function () { controller.abort(); }, 15000);
      }
      var res = await fetch(CFG.gumroadVerifyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: controller ? controller.signal : undefined
      });
      var data = null;
      try { data = await res.json(); } catch (parseErr) { data = null; }

      if (data && data.success === true) {
        var purchase = data.purchase;
        if (!purchase || typeof purchase !== "object") {
          return { ok: false, expired: true, message: "Gumroad did not return purchase details for this license key, so Pro was not unlocked." };
        }
        if (purchase.product_id !== CFG.productId) {
          return { ok: false, expired: true, message: "This license key belongs to a different product, so it cannot unlock TrustTab." };
        }
        if (purchase.refunded === true || purchase.chargebacked === true || (purchase.disputed === true && purchase.dispute_won !== true)) {
          return { ok: false, expired: true, message: "This purchase was refunded or disputed, so Pro cannot be activated with this key." };
        }
        if (membershipEnded(purchase, new Date())) {
          return { ok: false, expired: true, message: "This subscription has ended. Renew it in Gumroad and verify your key again." };
        }
        return { ok: true, message: "License verified." };
      }
      if (res.status === 429 || res.status >= 500) {
        return { ok: false, transient: true, message: "Gumroad is temporarily unavailable. Your key may be fine. Try again in a few minutes." };
      }
      var reason = data && (data.message || data.error);
      return { ok: false, message: reason ? "License not accepted: " + reason : "That license key was not accepted. Check the key in your Gumroad receipt and try again." };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { ok: false, transient: true, message: "Gumroad is temporarily unavailable. Your key may be fine. Try again in a few minutes." };
      }
      return { ok: false, transient: true, message: "Could not reach Gumroad to verify. Check your connection and try again." };
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }

  function lockProAfterRecheck(detail) {
    if (state.auditLog.length < MAX_AUDIT) logAudit("pro.deactivate", detail);
    state.pro = emptyPro();
    save();
    render();
    toast("Your Pro license is no longer active. Records stay viewable and exportable; Pro features need an active subscription.", "danger");
  }

  async function recheckProLicense() {
    if (state.demoMode || state.storageError || !state.pro.unlocked || !state.pro.key) return;
    var verifiedAt = Date.parse(state.pro.verifiedAt || "");
    var nowMs = Date.now();
    // Re-check weekly. A missing or future-dated verification time is treated as due now.
    if (isFinite(verifiedAt) && verifiedAt <= nowMs && (nowMs - verifiedAt) < 7 * DAY_MS) return;
    if (!CFG.productId) return;
    var result = await verifyLicenseKey(state.pro.key, { increment: false });
    if (result.ok) {
      state.pro.verifiedAt = new Date().toISOString();
      save();
      render();
      return;
    }
    if (result.transient) {
      if (!isFinite(verifiedAt) || verifiedAt > nowMs || (nowMs - verifiedAt) > 14 * DAY_MS) {
        lockProAfterRecheck("Pro license could not be confirmed with Gumroad for more than 14 days; Pro locked on this browser (records kept).");
      }
      return;
    }
    // Any non-transient rejection (ended subscription, refund, dispute, removed/unknown key) locks Pro; records stay.
    lockProAfterRecheck(result.expired ? "Pro subscription ended at re-check; Pro locked on this browser (records kept)." : "Pro license was not accepted at re-check (" + result.message + "); Pro locked on this browser (records kept).");
  }

  async function handleVerifySubmit(event) {
    event.preventDefault();
    if (state.pro.unlocked) return;
    if (state.conflict) { setProMessage("This ledger changed in another tab. Reload before verifying.", "error"); return; }
    var key = $("#license-key").value.trim();
    if (!key) { setProMessage("Enter the license key from your Gumroad receipt.", "error"); $("#license-key").focus(); return; }
    if (!CFG.productId) { setProMessage("Checkout / Product ID pending configuration. Pro is not available yet.", "info"); return; }

    var btn = $("#btn-verify");
    var original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Verifying...";
    setProMessage("", null);

    var result = await verifyLicenseKey(key, { increment: true });

    btn.disabled = false;
    btn.textContent = original;

    if (result.ok) {
      if (state.demoMode) {
        // Unlocking is a real action: leave the sample sandbox (returning to the saved ledger if one exists behind it).
        if (state.demoReturn) restoreRealFromDemo();
        else startOwnRegisterFromDemo();
      }
      if (state.auditLog.length < MAX_AUDIT) logAudit("pro.activate", "Pro activated on this browser · license " + maskKey(key));
      state.pro = { unlocked: true, key: key, verifiedAt: new Date().toISOString() };
      var saved = save();
      render();
      if (saved) {
        closeModal("modal-pro");
        toast("Pro unlocked on this browser.");
      } else {
        setProMessage("License verified, but this browser refused to save it (storage may be full or blocked). Reload and verify again, or free some space first.", "error");
      }
    } else {
      setProMessage(result.message, "error");
    }
  }

  function handleDeactivatePro() {
    if (!state.pro.unlocked) return;
    if (state.demoMode) { toast("Return to your own ledger before deactivating Pro. Changes made in the sample are not saved.", "danger"); return; }
    if (guardConflict()) return;
    if (!window.confirm("Deactivate Pro on this browser? The license key is removed from this browser. Your ledger data stays.")) return;
    if (state.auditLog.length < MAX_AUDIT) logAudit("pro.deactivate", "Pro deactivated on this browser · license key removed");
    state.pro = emptyPro();
    var saved = save();
    render();
    openProModal(null);
    if (saved) toast("Pro deactivated on this browser.");
  }

  function handleCheckoutClick(kind) {
    var configured = isCheckoutConfigured();
    var url = kind === "monthly" ? CFG.checkoutUrlMonthly : CFG.checkoutUrlAnnual;
    if (!configured || !url) return;
    window.open(url, "_blank", "noopener");
  }

  /* ------------------------------------------------------------------ */
  /* 24. Backup, restore, CSV export, recovery                           */
  /* ------------------------------------------------------------------ */

  function showBackupStatus(kind, title, lines) {
    var el = $("#backup-status");
    if (!el) return;
    el.className = "backup-status" + (kind === "error" ? " is-error" : kind === "ok" ? " is-ok" : "");
    el.replaceChildren(h("strong", null, title));
    if (lines && lines.length) el.appendChild(h("ul", null, lines.map(function (line) { return h("li", null, line); })));
    el.hidden = false;
  }

  function currentLedgerSummary() {
    return state.clients.length + " clients, " + state.matters.length + " matters, " + state.transactions.length + " transactions, " + state.reconciliations.length + " reconciliations, " + state.auditLog.length + " audit events";
  }

  function downloadBackup() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (state.demoMode) { toast("Backups are available after you start your own trust ledger. Select Start my ledger first.", "danger"); return; }
    if (!auditHasRoom()) return;
    var now = new Date().toISOString();
    var txCount = state.transactions.length, mattersCount = state.matters.length, clientsCount = state.clients.length;
    logAudit("backup.export", "Backup exported: " + clientsCount + " clients, " + mattersCount + " matters, " + txCount + " transactions, " + state.reconciliations.length + " reconciliations, " + state.auditLog.length + " audit events." + (state.conflict ? " UNSAVED-CONFLICT copy: this tab has unsaved changes from a stale session." : ""));
    var payload = {
      app: "TrustTab", schemaVersion: SCHEMA_VERSION, exportedAt: now,
      firm: state.firm, clients: state.clients, matters: state.matters,
      transactions: state.transactions, reconciliations: state.reconciliations, auditLog: state.auditLog
    };
    var conflict = state.conflict;
    if (!conflict) {
      state.meta.lastBackupAt = now;
      state.meta.dirtySinceBackup = false;
      save({ backup: true });
    }
    downloadFile((conflict ? "UNSAVED-CONFLICT-" : "") + "trusttab-backup-" + todayISO().replace(/-/g, "") + ".json", JSON.stringify(payload, null, 2), "application/json");
    renderBanners();
    toast((conflict ? "Unsaved-conflict copy downloaded (" : "Backup downloaded (") + mattersCount + " matter" + (mattersCount === 1 ? "" : "s") + ", " + txCount + " transaction" + (txCount === 1 ? "" : "s") + ")." + (conflict ? " This tab's changes are NOT saved in the browser." : ""));
  }

  function handleRestoreFile(event) {
    var input = event.target;
    var file = input.files && input.files[0];
    if (!file) return;
    var finish = function () { input.value = ""; };
    if (state.demoMode) {
      showBackupStatus("info", "Restoring is unavailable while viewing sample data. Select Start my ledger first.", []);
      toast("Start your own ledger before restoring a backup.", "danger");
      finish();
      return;
    }
    if (state.conflict) {
      showBackupStatus("error", "This ledger changed in another tab. Reload before restoring a backup. Nothing was changed.", []);
      toast("Reload before restoring: this ledger changed in another tab.", "danger");
      finish();
      return;
    }
    file.text().then(function (text) {
      var parsed;
      try { parsed = JSON.parse(text); }
      catch (err) {
        showBackupStatus("error", "That file is not valid JSON, so nothing was changed.", [String(err && err.message ? err.message : err)]);
        toast("Backup not restored: invalid JSON.", "danger");
        finish();
        return;
      }
      var result = validateBackup(parsed);
      if (!result.ok) {
        showBackupStatus("error", "Backup not restored. " + result.errors.length + " problem" + (result.errors.length === 1 ? "" : "s") + " found:", result.errors.slice(0, 10));
        toast("Backup not restored. See the problems listed.", "danger");
        finish();
        return;
      }
      var wasRecovery = !!state.storageError;
      var oldLock = wasRecovery ? null : lockEndInfo(state);
      var lockedCount = wasRecovery ? 0 : state.reconciliations.filter(function (r) { return r.locked; }).length;
      var oldSummary = wasRecovery ? "the unreadable saved data" : currentLedgerSummary();
      var oldHash = wasRecovery ? "—" : quickHash(JSON.stringify({ firm: state.firm, clients: state.clients, matters: state.matters, transactions: state.transactions, reconciliations: state.reconciliations, auditLog: state.auditLog }));
      var summary = result.data.clients.length + " client" + (result.data.clients.length === 1 ? "" : "s") + ", " + result.data.matters.length + " matter" + (result.data.matters.length === 1 ? "" : "s") + ", " + result.data.transactions.length + " transaction" + (result.data.transactions.length === 1 ? "" : "s") + ", " + result.data.reconciliations.length + " reconciliation" + (result.data.reconciliations.length === 1 ? "" : "s");
      var ok = window.confirm("Replace " + oldSummary + " in this browser with this backup (" + summary + ")? Your current ledger will be overwritten and cannot be undone. Download a backup of your current data first if you need it." + (oldLock ? " This also discards " + lockedCount + " locked period" + (lockedCount === 1 ? "" : "s") + " (locked through " + formatDate(oldLock.date) + ")." : ""));
      if (!ok) {
        showBackupStatus("info", "Restore canceled. Nothing was changed.", []);
        finish();
        return;
      }
      // Keep a copy of the ledger being replaced before anything is overwritten.
      var hadData = !wasRecovery && (state.matters.length > 0 || state.transactions.length > 0 || state.reconciliations.length > 0 || state.auditLog.length > 0);
      if (hadData) {
        var prePayload = {
          app: "TrustTab", schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(),
          firm: state.firm, clients: state.clients, matters: state.matters,
          transactions: state.transactions, reconciliations: state.reconciliations, auditLog: state.auditLog
        };
        var stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
        downloadFile("trusttab-pre-restore-backup-" + stamp + ".json", JSON.stringify(prePayload, null, 2), "application/json");
      }
      var reason = "";
      var needReason = !wasRecovery && (oldLock !== null || lockedCount > 0);
      if (needReason) {
        // Replacing locked periods requires a recorded reason.
        var pr = window.prompt("This restore discards " + lockedCount + " locked period(s) (through " + formatDate(oldLock.date) + "). Enter a reason for the record (at least 3 characters):", "");
        if (pr === null) {
          showBackupStatus("info", "Restore canceled. Nothing was changed.", []);
          finish();
          return;
        }
        reason = String(pr).replace(/\s+/g, " ").trim();
        if (reason.length < 3) {
          showBackupStatus("error", "Backup not restored: a reason is required to replace locked periods. Nothing was changed.", []);
          toast("Restore canceled: a reason is required to replace locked periods.", "danger");
          finish();
          return;
        }
      }
      state.storageError = null;
      setData(result.data);
      state.demoMode = false;
      state.demoDirty = false;
      state.demoReturn = null;
      state.conflict = false;
      if (state.auditLog.length < MAX_AUDIT) {
        logAudit("backup.restore", "Backup restored (exported " + (parsed.exportedAt || "unknown date") + "): " + summary + ". Previous data: " + oldSummary + (oldHash !== "—" ? " (fingerprint " + oldHash + ")" : "") + (lockedCount ? ", " + lockedCount + " locked period" + (lockedCount === 1 ? "" : "s") + " through " + formatDate(oldLock.date) + " discarded" : "") + ". Previous data in this browser was replaced." + (reason ? " · Reason: " + reason : ""));
      }
      resetViewState();
      var saved = save(wasRecovery ? { force: true } : undefined);
      render();
      finish();
      if (saved) {
        showBackupStatus("ok", "Backup restored: " + summary + ".", []);
        toast("Backup restored.");
      } else {
        showBackupStatus("error", "The backup was loaded but this browser refused to save it. Reload before making more changes.", []);
        toast("Backup loaded but not saved.", "danger");
      }
    }).catch(function (err) {
      showBackupStatus("error", "Could not read that file.", [String(err && err.message ? err.message : err)]);
      finish();
    });
  }

  function downloadRawRecovery() {
    if (!state.storageError) return;
    if (state.storageError.blocked) return;
    downloadFile("trusttab-recovery-raw-" + todayISO().replace(/-/g, "") + ".txt", state.storageError.raw || "", "text/plain;charset=utf-8");
    toast("Raw saved data downloaded. It may contain your Pro license key — keep the file private and do not email it unless necessary.");
  }

  function startFreshFromRecovery() {
    if (!state.storageError) return;
    if (state.storageError.blocked) return;
    if (!window.confirm("Replace the unreadable saved data with a blank trust ledger? Download the raw copy first if you might need it.")) return;
    state.storageError = null;
    state.demoMode = false;
    state.demoDirty = false;
    state.demoReturn = null;
    state.pro = emptyPro();
    state.terms = { acceptedAt: "", version: "" };
    state.revision = 0;
    state.conflict = false;
    state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    setData({ firm: emptyFirm(), clients: [], matters: [], transactions: [], reconciliations: [], auditLog: [] });
    logAudit("data.reset", "Unreadable saved data replaced with a blank trust ledger (raw copy was available to download first).");
    resetViewState();
    save({ force: true });
    render();
    toast("Blank trust ledger started.");
  }

  function handleClearAll() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (state.demoMode) {
      if (state.demoReturn) toast("You are viewing sample data. Return to your own ledger before deleting it.", "danger");
      else toast("Sample data is not saved. Start your own ledger to create a ledger you can delete.", "danger");
      return;
    }
    if (guardConflict()) return;
    var counts = state.clients.length + " clients, " + state.matters.length + " matters, " + state.transactions.length + " transactions, " + state.reconciliations.length + " reconciliations";
    var lockInfo = lockEndInfo(state);
    var lockedCount = state.reconciliations.filter(function (r) { return r.locked; }).length;
    if (!window.confirm("Delete all TrustTab data in this browser? This removes every client, matter, transaction, reconciliation and the audit log (" + counts + "), including any Pro license key. This cannot be undone.")) return;
    if (!window.confirm("Last check: permanently delete " + counts + (lockedCount ? " including " + lockedCount + " locked period" + (lockedCount === 1 ? "" : "s") + " through " + formatDate(lockInfo.date) : "") + " and the audit log? Records kept only in this browser cannot be recovered after deletion. Your jurisdiction may require you to keep trust records for several years — keep a backup if you need them.")) return;
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    state.storageError = null;
    state.conflict = false;
    state.demoReturn = null;
    state.pro = emptyPro();
    state.terms = { acceptedAt: "", version: "" };
    state.revision = 0;
    state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    state.demoMode = true;
    state.demoDirty = false;
    setData(buildDemoData(new Date()));
    resetViewState();
    render();
    toast("All saved data was deleted from this browser, including any Pro license key.");
  }

  function exportTransactionsCSV() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (state.demoMode) { toast("Sample data can't be exported. Start your own trust ledger first.", "danger"); return; }
    var csv = buildTransactionsCSV(state);
    downloadFile("trusttab-transactions-" + todayISO().replace(/-/g, "") + ".csv", "\ufeff" + csv, "text/csv;charset=utf-8");
    toast("Exported " + state.transactions.length + " transaction" + (state.transactions.length === 1 ? "" : "s") + " to CSV.");
  }

  function exportAuditCSV() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (state.demoMode) { toast("Sample data can't be exported. Start your own trust ledger first.", "danger"); return; }
    if (!state.pro.unlocked) { openProModal("audit-csv"); return; }
    var csv = buildAuditCSV(state);
    downloadFile("trusttab-audit-" + todayISO().replace(/-/g, "") + ".csv", "\ufeff" + csv, "text/csv;charset=utf-8");
    toast("Audit log exported (" + state.auditLog.length + " events).");
  }

  function loadSampleData() {
    if (state.storageError) { toast("Recover the saved data first.", "danger"); return; }
    if (!state.demoMode && state.matters.length > 0) {
      var ok = window.confirm("Switch to 4 sample matters? Export a backup first if you want to keep your data. Your saved ledger stays in this browser untouched; changes to the sample are not saved.");
      if (!ok) return;
    }
    if (!state.demoMode) {
      state.demoReturn = {
        firm: state.firm, clients: state.clients, matters: state.matters,
        transactions: state.transactions, reconciliations: state.reconciliations, auditLog: state.auditLog,
        pro: state.pro, terms: state.terms, revision: state.revision, meta: state.meta
      };
    }
    state.demoMode = true;
    state.demoDirty = false;
    state.conflict = false;
    setData(buildDemoData(new Date()));
    resetViewState();
    hideAllModals();
    render();
    window.scrollTo(0, 0);
    toast("Sample data loaded. Changes here are not saved.");
  }

  /* ------------------------------------------------------------------ */
  /* 25. Action dispatcher (event delegation)                            */
  /* ------------------------------------------------------------------ */

  function handleAction(action, el) {
    switch (action) {
      case "add-matter": handleAddMatter(); break;
      case "open-firm": openFirmModal(); break;
      case "open-matter":
        state.selectedMatterId = el.dataset.id;
        renderLedgers();
        var detail = $("#matter-detail");
        if (detail && detail.scrollIntoView) { try { detail.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ } }
        break;
      case "edit-matter":
        var m = findMatter(state, el.dataset.id);
        if (m) openMatterModal(m);
        break;
      case "add-tx": handleAddTx(el.dataset.id); break;
      case "void-tx": handleVoidClick(el.dataset.id); break;
      case "toggle-clear": handleToggleClear(el.dataset.id); break;
      case "print-ledger": printLedger(el.dataset.id); break;
      case "rename-client": handleRenameClient(el.dataset.client); break;
      case "open-recon":
        state.reconMonth = el.dataset.month;
        loadReconDraft();
        renderReconcile();
        break;
      case "print-recon": printReconciliation(el.dataset.month, { snapshotBased: true }); break;
      case "unlock-period": handleUnlockClick(el.dataset.month); break;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 26. Config copy and support links                                   */
  /* ------------------------------------------------------------------ */

  function applyConfigCopy() {
    $$("[data-cfg]").forEach(function (el) {
      var key = el.getAttribute("data-cfg");
      if (key === "price-monthly") el.textContent = String(Number(CFG.priceMonthlyUsd) || 0);
      else if (key === "price-annual") el.textContent = String(Number(CFG.priceAnnualUsd) || 0);
      else if (key === "refund-days") el.textContent = String(CFG.refundDays);
      else if (key === "free-ledgers") el.textContent = String(CFG.freeLedgerLimit);
      else if (key === "free-recons") el.textContent = String(CFG.freeReconciliationLimit);
    });
    if ($("#price-monthly")) $("#price-monthly").textContent = "$" + (Number(CFG.priceMonthlyUsd) || 0);
    if ($("#price-annual")) $("#price-annual").textContent = "$" + (Number(CFG.priceAnnualUsd) || 0);
  }

  function setSupportLinks() {
    var email = CFG.supportEmail || "";
    ["link-support-footer", "link-support-pro", "link-support-help", "link-support-terms"].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      if (email) { el.setAttribute("href", "mailto:" + email); el.textContent = email; }
      else { el.setAttribute("href", "#"); el.textContent = "not configured"; }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 27. Event wiring                                                    */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    var tabButtons = $$(".tab");
    tabButtons.forEach(function (btn, index) {
      btn.addEventListener("click", function () { switchTab(btn.dataset.tab); });
      btn.addEventListener("keydown", function (event) {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        var next = (index + (event.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length;
        tabButtons[next].focus();
        switchTab(tabButtons[next].dataset.tab);
      });
    });

    // Terms & Limitation of Liability modal (footer, Help, matter form, Pro modal)
    ["btn-open-terms", "btn-help-terms-link", "btn-matter-terms-link", "btn-pro-terms-link", "btn-terms-banner-open"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener("click", function () { openModal("modal-terms"); });
    });
    var acceptTermsBtn = document.getElementById("btn-terms-accept");
    if (acceptTermsBtn) acceptTermsBtn.addEventListener("click", function () {
      acceptTerms();
      var saved = save();
      closeModal("modal-terms");
      render();
      if (saved) toast("Terms accepted.");
    });

    // Static header actions
    $("#btn-add-matter").addEventListener("click", handleAddMatter);
    $("#btn-firm-details").addEventListener("click", openFirmModal);
    $("#btn-start-blank").addEventListener("click", handleStartBlank);
    $("#btn-reload-conflict").addEventListener("click", function () { window.location.reload(); });
    $("#btn-reminder-backup").addEventListener("click", downloadBackup);
    $("#btn-download-backup").addEventListener("click", downloadBackup);
    $("#restore-file").addEventListener("change", handleRestoreFile);
    $("#btn-export-tx-csv").addEventListener("click", exportTransactionsCSV);
    $("#btn-clear-all").addEventListener("click", handleClearAll);
    $("#btn-audit-csv").addEventListener("click", exportAuditCSV);
    $("#btn-load-demo").addEventListener("click", loadSampleData);
    $("#plan-pill").addEventListener("click", function () {
      if (state.storageError) return;
      openProModal(null);
    });

    // Delegated actions (dynamic buttons)
    document.addEventListener("click", function (event) {
      var actionEl = event.target.closest ? event.target.closest("[data-action]") : null;
      if (actionEl) { handleAction(actionEl.dataset.action, actionEl); return; }
      var gotoEl = event.target.closest ? event.target.closest("[data-goto-tab]") : null;
      if (gotoEl) { switchTab(gotoEl.dataset.gotoTab); return; }
      var closer = event.target.closest ? event.target.closest("[data-close-modal]") : null;
      if (closer) {
        var ov = closer.closest(".modal-overlay");
        if (ov) closeModal(ov.id);
      }
    });

    // Print state clears when the user interacts again or a print finishes
    document.addEventListener("pointerdown", clearPrintState);
    window.addEventListener("afterprint", clearPrintState);

    // Modal overlay close (pointerdown + click both on the overlay) + Escape
    $$(".modal-overlay").forEach(function (ov) {
      var downOnOverlay = false;
      ov.addEventListener("pointerdown", function (event) { downOnOverlay = event.target === ov; });
      ov.addEventListener("click", function (event) {
        if (event.target === ov && downOnOverlay) closeModal(ov.id);
        downOnOverlay = false;
      });
    });
    document.addEventListener("keydown", function (event) {
      var open = $$(".modal-overlay").filter(function (ov) { return !ov.hidden; });
      if (event.key === "Escape") {
        if (open.length) closeModal(open[open.length - 1].id);
        return;
      }
      if (event.key === "Tab" && open.length) {
        // Keep keyboard focus inside the open dialog.
        var dialog = open[open.length - 1].querySelector(".modal");
        if (!dialog) return;
        var focusables = $$("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])", dialog).filter(function (el) {
          return !el.disabled && el.offsetParent !== null;
        });
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });

    // Forms
    $("#matter-form").addEventListener("submit", submitMatterForm);
    $("#matter-client").addEventListener("change", toggleNewClientField);
    $("#tx-form").addEventListener("submit", submitTxForm);
    $("#tx-type").addEventListener("change", function () { state.txAck = { key: "", kind: "" }; updateTxFormHints(true); });
    $("#tx-status").addEventListener("change", function () { state.txAck = { key: "", kind: "" }; updateTxFormHints(false); });
    $("#tx-amount").addEventListener("input", function () { state.txAck = { key: "", kind: "" }; });
    $("#tx-date").addEventListener("change", function () {
      state.txAck = { key: "", kind: "" };
      var dv = $("#tx-date").value;
      var cd = $("#tx-cleared-date");
      if (cd && cd.value && isISODateString(dv) && cd.value < dv) cd.value = dv;
    });
    // Void modal: mode switch and effective-date changes refresh the impact warning
    $$("input[name='void-mode']").forEach(function (r) { r.addEventListener("change", updateVoidModal); });
    $("#void-effective-date").addEventListener("change", updateVoidModal);
    $("#void-effective-date").addEventListener("input", updateVoidModal);
    $("#void-form").addEventListener("submit", submitVoid);
    $("#clear-form").addEventListener("submit", submitClear);
    $("#unlock-form").addEventListener("submit", submitUnlock);
    $("#firm-form").addEventListener("submit", submitFirmForm);
    $("#verify-form").addEventListener("submit", handleVerifySubmit);
    $("#btn-deactivate-pro").addEventListener("click", handleDeactivatePro);
    $("#btn-checkout-monthly").addEventListener("click", function () { handleCheckoutClick("monthly"); });
    $("#btn-checkout-annual").addEventListener("click", function () { handleCheckoutClick("annual"); });

    // Reconcile month picker
    var monthInput = $("#recon-month");
    var onMonth = function () {
      var v = monthInput.value;
      if (!isValidMonthKey(v)) return;
      if (v === state.reconMonth) return;
      state.reconMonth = v;
      loadReconDraft();
      renderReconcile();
    };
    monthInput.addEventListener("change", onMonth);
    monthInput.addEventListener("input", onMonth);

    // Multi-tab conflict via storage events
    window.addEventListener("storage", function (event) {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      if (state.demoMode || state.storageError) return;
      showConflictBanner();
    });

    // Roll the rendered "today" over at midnight / when returning to the tab
    var refreshIfDayChanged = function () {
      if (state.storageError) return;
      var open = $$(".modal-overlay").filter(function (ov) { return !ov.hidden; });
      if (open.length) return;
      var today = todayISO();
      if (state.lastRenderedDay && state.lastRenderedDay !== today) render();
    };
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshIfDayChanged(); });
    window.addEventListener("focus", refreshIfDayChanged);
  }

  /* ------------------------------------------------------------------ */
  /* 28. Local test hook (localhost / file only)                         */
  /* ------------------------------------------------------------------ */

  var IS_LOCAL = window.location.protocol === "file:" || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1" || window.location.hostname === "[::1]" || window.location.hostname === "::1";

  if (IS_LOCAL) {
    window.TrustTab = {
      getState: function () { return state; },
      termsVersion: TERMS_VERSION,
      ui: { termsAccepted: termsAccepted },
      core: {
        STORAGE_KEY: STORAGE_KEY,
        SCHEMA_VERSION: SCHEMA_VERSION,
        parseCentsInput: parseCentsInput,
        formatCents: formatCents,
        formatSignedCents: formatSignedCents,
        centsToInput: centsToInput,
        txSignedCents: txSignedCents,
        isTxLiveAsOf: isTxLiveAsOf,
        collectedBalanceAsOf: collectedBalanceAsOf,
        simulateLedger: simulateLedger,
        projectionAfterVoid: projectionAfterVoid,
        lockEndInfo: lockEndInfo,
        ledgerRows: ledgerRows,
        ledgerBalance: ledgerBalance,
        ledgerBalanceAsOf: ledgerBalanceAsOf,
        clientLedgerSumAsOf: clientLedgerSumAsOf,
        bookBalanceAsOf: bookBalanceAsOf,
        firmTrustBalance: firmTrustBalance,
        clearedAsOf: clearedAsOf,
        computeReconciliation: computeReconciliation,
        fingerprintOf: fingerprintOf,
        checkOutflowAllowed: checkOutflowAllowed,
        effectiveLockEnd: effectiveLockEnd,
        isDateLocked: isDateLocked,
        lastDayOfMonth: lastDayOfMonth,
        prevMonthKey: prevMonthKey,
        monthLabel: monthLabel,
        isISODateString: isISODateString,
        validateBackup: validateBackup,
        buildTransactionsCSV: buildTransactionsCSV,
        buildAuditCSV: buildAuditCSV,
        csvCell: csvCell,
        buildDemoData: buildDemoData,
        todayISO: todayISO
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 29. Init                                                            */
  /* ------------------------------------------------------------------ */

  function init() {
    applyConfigCopy();
    setSupportLinks();
    initState();
    bindEvents();
    render();
    if (!state.demoMode && state.pro.unlocked) {
      recheckProLicense().catch(function () {});
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
