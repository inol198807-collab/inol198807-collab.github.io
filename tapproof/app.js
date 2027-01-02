/*
 * TapProof — local worksheet & calendar reminder aid for small water systems.
 * Static, serverless web app. All data stays in this browser (localStorage).
 *
 * - No HTML string injection: every value is rendered with text nodes (h()).
 * - No compliance claims: status labels describe entered dates and results only.
 * - No network calls except the optional Gumroad license verification.
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* 1. Configuration and constants                                      */
  /* ------------------------------------------------------------------ */

  var CFG = Object.assign({
    productName: "TapProof",
    productId: "",
    checkoutUrlMonthly: "",
    checkoutUrlAnnual: "",
    supportEmail: "",
    gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",
    priceMonthlyUsd: 9,
    priceAnnualUsd: 59,
    freeSystemLimit: 1,
    refundDays: 14
  }, (typeof window !== "undefined" && window.TAPPROOF_CONFIG) || {});

  var APP_ID = "TapProof";
  var SCHEMA_VERSION = 1;
  var STORAGE_KEY = "tapproof.data.v1";
  var DUE_SOON_DAYS = 14;
  var STALE_PENDING_DAYS = 30;
  var REMINDER_DAYS = [30, 14, 7];
  var TERMS_VERSION = "2027-01-02";
  var RULES_CHECKED = "2027-01-02";
  var BACKGROUND_CHECK_DAYS = 7;
  var OFFLINE_GRACE_DAYS = 14;

  var DISCLAIMER = "Worksheet & reminder aid only — NOT a certified water operator, accredited lab, or legal/compliance advisor. State primacy agency rules override federal defaults. Verify all limits, deadlines, and submissions directly with your state drinking water agency and certified lab reports.";
  var DRAFT_STAMP = "DRAFT WORKSHEET — NOT FOR DIRECT SUBMISSION WITHOUT STATE/LAB VERIFICATION";
  var SAMPLE_STAMP = "SAMPLE DATA — NOT A REAL RECORD";

  var US_STATES = [
    ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"],
    ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"],
    ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"],
    ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"],
    ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"],
    ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"],
    ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"],
    ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"],
    ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"],
    ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"]
  ];
  var STATE_CODES = {};
  US_STATES.forEach(function (p) { STATE_CODES[p[0]] = p[1]; });

  var SYSTEM_TYPES = {
    CWS: "Community Water System (CWS)",
    NTNCWS: "Non-Transient Non-Community (NTNCWS)",
    TNCWS: "Transient Non-Community (TNCWS)"
  };
  var SYSTEM_TYPE_SHORT = { CWS: "CWS", NTNCWS: "NTNCWS", TNCWS: "TNCWS" };
  var SOURCES = { GW: "Ground water", SW: "Surface water" };
  var FREQUENCIES = {
    monthly: { label: "Monthly", months: 1 },
    quarterly: { label: "Quarterly (every 3 months)", months: 3 },
    semiannual: { label: "Every 6 months (semiannual)", months: 6 },
    annual: { label: "Annual (every 12 months)", months: 12 },
    triennial: { label: "Every 3 years (reduced)", months: 36 },
    custom: { label: "Custom", months: 0 }
  };

  // Starting presets only: an analyte name and a unit. No frequency is
  // pre-selected — the frequency must be chosen from the user's state monitoring
  // schedule, and a 3-year (reduced) interval needs a state approval confirmation.
  var ANALYTES = [
    { key: "total_coliform", label: "Total Coliform (RTCR)", defaultName: "Total Coliform (RTCR)", unit: "" },
    { key: "lead_copper", label: "Lead & Copper", defaultName: "Lead & Copper", unit: "µg/L" },
    { key: "nitrate", label: "Nitrate", defaultName: "Nitrate", unit: "mg/L as N" },
    { key: "disinfectant", label: "Disinfectant Residual", defaultName: "Disinfectant Residual", unit: "mg/L" },
    { key: "dbp", label: "Disinfection Byproducts (TTHM / HAA5)", defaultName: "Disinfection Byproducts (TTHM / HAA5)", unit: "µg/L" },
    { key: "custom", label: "Custom", defaultName: "", unit: "" }
  ];
  var ANALYTE_MAP = {};
  ANALYTES.forEach(function (a) { ANALYTE_MAP[a.key] = a; });

  var STATUS = {
    "on-schedule": { label: "On schedule", tone: "ok" },
    "due-soon": { label: "Due soon", tone: "warn" },
    "outstanding": { label: "Result outstanding", tone: "warn" },
    "overdue": { label: "Overdue", tone: "danger" },
    "action": { label: "Action needed", tone: "danger" }
  };

  var DEFAULT_TARGETS = {
    freeClMin: 0.2, freeClMax: 4.0,
    totalClMin: 0.2, totalClMax: 4.0,
    phMin: 6.5, phMax: 8.5,
    turbidityMax: 1.0
  };
  // Editable defaults only. Not regulatory limits; verify with the state.
  // Certification: 40 CFR 141.155(c) as revised in 2024 (compliance from
  // 2027-01-01) — no later than 10 days after the July 1 delivery date.
  var DEFAULT_DEADLINES = { ccrDelivery: "07-01", ccrCert: "07-11", morDueDay: 10 };

  var LIMITS = {
    systems: 100,
    samples: 2000,
    results: 20000,
    logs: 20000,
    logEdits: 50,
    ccrRows: 1000,
    ccrStatus: 500,
    backupChars: 20 * 1024 * 1024,
    name: 120, pwsId: 30, contact: 120, phone: 30, notes: 1000,
    lab: 120, sampleId: 60, unit: 30, sampleNotes: 500, sampleValue: 40, scheduleRef: 120,
    collector: 20, logNotes: 500,
    ccrContaminant: 120, ccrField: 60, ccrSource: 200
  };

  /* ------------------------------------------------------------------ */
  /* 2. Small utilities                                                  */
  /* ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

  function newId(prefix) {
    var rnd = "";
    var chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (var i = 0; i < 6; i++) rnd += chars.charAt(Math.floor(Math.random() * chars.length));
    return prefix + "_" + Date.now().toString(36) + rnd;
  }
  function makeRev() {
    var rnd = "";
    var chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (var i = 0; i < 12; i++) rnd += chars.charAt(Math.floor(Math.random() * chars.length));
    return "r" + Date.now().toString(36) + rnd;
  }
  function nowIso() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  /* ------------------------------------------------------------------ */
  /* 3. Date helpers (date-only strings, no timezone drift)              */
  /* ------------------------------------------------------------------ */

  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  function isISODate(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
    if (y < 1900 || y > 2200) return false;
    if (m < 1 || m > 12) return false;
    if (d < 1 || d > daysInMonth(y, m)) return false;
    return true;
  }
  function isMonthString(s) {
    return typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s) && Number(s.slice(0, 4)) >= 1900 && Number(s.slice(0, 4)) <= 2200;
  }
  function isoToUTC(iso) {
    return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  }
  function todayISO() {
    var n = new Date();
    return n.getFullYear() + "-" + pad2(n.getMonth() + 1) + "-" + pad2(n.getDate());
  }
  function addDaysISO(iso, n) {
    var d = new Date(isoToUTC(iso) + n * 86400000);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }
  function addMonthsISO(iso, months) {
    var y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
    var total = y * 12 + (m - 1) + months;
    var ny = Math.floor(total / 12);
    var nm = (total % 12) + 1;
    if (nm <= 0) { nm += 12; ny -= 1; }
    var nd = Math.min(d, daysInMonth(ny, nm));
    return ny + "-" + pad2(nm) + "-" + pad2(nd);
  }
  function daysBetween(fromISO, toISO) {
    return Math.round((isoToUTC(toISO) - isoToUTC(fromISO)) / 86400000);
  }
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function fmtDate(iso) {
    if (!iso || !isISODate(iso)) return "—";
    return MONTH_SHORT[Number(iso.slice(5, 7)) - 1] + " " + Number(iso.slice(8, 10)) + ", " + iso.slice(0, 4);
  }
  function fmtDateLong(iso) {
    if (!iso || !isISODate(iso)) return "—";
    return MONTH_NAMES[Number(iso.slice(5, 7)) - 1] + " " + Number(iso.slice(8, 10)) + ", " + iso.slice(0, 4);
  }
  function dayName(iso) { return DAY_NAMES[new Date(isoToUTC(iso)).getUTCDay()]; }
  function monthLabel(ym) {
    if (!isMonthString(ym)) return "—";
    return MONTH_NAMES[Number(ym.slice(5, 7)) - 1] + " " + ym.slice(0, 4);
  }
  function monthShort(ym) {
    if (!isMonthString(ym)) return "—";
    return MONTH_SHORT[Number(ym.slice(5, 7)) - 1] + " " + ym.slice(0, 4);
  }
  function compactDate(iso) { return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10); }
  function utcStamp(date) {
    return date.getUTCFullYear() + pad2(date.getUTCMonth() + 1) + pad2(date.getUTCDate()) + "T" + pad2(date.getUTCHours()) + pad2(date.getUTCMinutes()) + pad2(date.getUTCSeconds()) + "Z";
  }
  function isValidMonthDay(md) {
    if (typeof md !== "string" || !/^\d{2}-\d{2}$/.test(md)) return false;
    var m = Number(md.slice(0, 2)), d = Number(md.slice(3, 5));
    if (m < 1 || m > 12) return false;
    // Validate against a non-leap year so an editable 02-29 cannot create a
    // non-existent date in a normal year (e.g. 2027-02-29 in the .ics file).
    return d >= 1 && d <= daysInMonth(2025, m);
  }

  // Control characters that must never reach text fields, CSVs or .ics values.
  var CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]/;
  function hasControlChars(s) { return CONTROL_RE.test(String(s)); }
  function stripControlChars(s) { return String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]/g, ""); }

  /* ------------------------------------------------------------------ */
  /* 4. Number helpers                                                   */
  /* ------------------------------------------------------------------ */

  /** "" / null / undefined -> null; a strict decimal -> number; anything else -> NaN. */
  function parseNum(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "number") return isFinite(v) ? v : NaN;
    var s = String(v).trim();
    if (s === "") return null;
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }
  function parseStrictInt(v) {
    var s = String(v === null || v === undefined ? "" : v).trim();
    if (!/^\d+$/.test(s)) return NaN;
    return Number(s);
  }
  function fmtNum(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    return String(Math.round(n * 1000) / 1000);
  }
  function fmtAvg(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    return (Math.round(n * 1000) / 1000).toFixed(3);
  }
  function fmtUnrounded(n) {
    if (n === null || n === undefined || isNaN(n)) return "";
    return String(Math.round(n * 1000000) / 1000000);
  }
  function numText(v) {
    // Normalize a numeric field for storage: "" stays "", a valid number becomes a plain string.
    if (v === null || v === undefined) return "";
    var s = String(v).trim();
    if (s === "") return "";
    var n = parseNum(s);
    if (n === null || isNaN(n)) return null;
    return String(n);
  }

  /* ------------------------------------------------------------------ */
  /* 5. CSV / download helpers                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Quote every CSV cell and neutralize spreadsheet formula injection.
   * - leading = + - @ TAB CR (and full-width forms) get a leading apostrophe
   * - a cell containing ';' where any segment begins with = + - @ gets a leading apostrophe
   *   (guards against semicolon-delimited spreadsheet locales)
   */
  function csvCell(value) {
    var s = value === null || value === undefined ? "" : String(value);
    var plainNumber = /^-?\d+(\.\d+)?$/.test(s);
    var bad = false;
    if (!plainNumber && /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(s)) bad = true;
    if (!bad && s.indexOf(";") >= 0) {
      s.split(";").forEach(function (part) {
        if (/^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(part)) bad = true;
      });
    }
    if (bad) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function csvRow(cells) { return cells.map(csvCell).join(","); }
  function csvDocument(rows) {
    return "\ufeff" + rows.map(csvRow).join("\r\n") + "\r\n";
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.className = "sr-only";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) { /* ignore */ }
      try { URL.revokeObjectURL(url); } catch (e2) { /* ignore */ }
    }, 2000);
  }

  /* ------------------------------------------------------------------ */
  /* 6. DOM helpers, toast, modals                                       */
  /* ------------------------------------------------------------------ */

  function appendChildren(el, children) {
    if (children === null || children === undefined || children === false) return;
    if (Array.isArray(children)) { children.forEach(function (c) { appendChildren(el, c); }); return; }
    if (children instanceof Node) { el.appendChild(children); return; }
    el.appendChild(document.createTextNode(String(children)));
  }

  function h(tag, props, children) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k === "on") Object.keys(v).forEach(function (ev) { el.addEventListener(ev, v[ev]); });
        else if (k === "dataset") Object.keys(v).forEach(function (dk) { el.dataset[dk] = v[dk]; });
        else if (k === "hidden") el.hidden = !!v;
        else if (k === "disabled") el.disabled = !!v;
        else if (k === "checked") el.checked = !!v;
        else if (k === "selected") el.selected = !!v;
        else if (k === "value") el.value = v;
        else if (v === true) el.setAttribute(k, "");
        else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, String(v));
      });
    }
    appendChildren(el, children);
    return el;
  }

  function clearNode(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }

  function toast(message, kind) {
    var root = $("#toast-root");
    if (!root) return;
    var el = h("div", { class: "toast" + (kind ? " " + kind : ""), text: message });
    root.appendChild(el);
    setTimeout(function () { try { el.remove(); } catch (e) { /* ignore */ } }, 4200);
  }

  function openModal(selector) {
    var m = typeof selector === "string" ? $(selector) : selector;
    if (!m) return;
    if (anyModalOpen()) {
      var cur = $$(".modal-overlay").filter(function (x) { return !x.hidden; });
      if (cur.length) ui.stack = (ui.stack || []).concat([cur[cur.length - 1].id]);
    } else {
      ui.lastFocus = document.activeElement;
    }
    m.hidden = false;
    try {
      var f = m.querySelector("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])");
      if (f && f.focus) f.focus();
    } catch (e) { /* ignore */ }
  }
  function closeModal(selector) {
    var m = typeof selector === "string" ? $(selector) : selector;
    if (!m) return;
    m.hidden = true;
    restoreFocusAfterModal();
  }
  function anyModalOpen() { return $$(".modal-overlay").some(function (m) { return !m.hidden; }); }
  function restoreFocusAfterModal() {
    if (anyModalOpen()) return;
    var el = ui.lastFocus;
    ui.lastFocus = null;
    try { if (el && document.contains(el) && el.focus) el.focus(); } catch (e) { /* ignore */ }
  }
  function topOpenModal() {
    var open = $$(".modal-overlay").filter(function (m) { return !m.hidden; });
    return open.length ? open[open.length - 1] : null;
  }
  function closeTopModal() {
    var top = topOpenModal();
    if (!top) return;
    if (top.id === "modal-confirm") ui.confirmCb = null;
    top.hidden = true;
    restoreFocusAfterModal();
  }
  function trapTabKey(e) {
    var top = topOpenModal();
    if (!top) return;
    var f = $$("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])", top).filter(function (el) { return el.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function showFormError(selector, message) {
    var el = $(selector);
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }
  function hideFormError(selector) {
    var el = $(selector);
    if (el) el.hidden = true;
  }

  function askConfirm(title, message, okLabel, danger, cb) {
    $("#confirm-title").textContent = title;
    $("#confirm-message").textContent = message;
    var ok = $("#confirm-ok");
    ok.textContent = okLabel || "Confirm";
    ok.className = "btn " + (danger ? "btn-danger" : "btn-primary");
    ui.confirmCb = cb || null;
    openModal("#modal-confirm");
  }

  function escAttr(s) { return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  /* ------------------------------------------------------------------ */
  /* 7. Data shape and strict validation                                 */
  /* ------------------------------------------------------------------ */

  function defaultTargets() { return deepClone(DEFAULT_TARGETS); }
  function defaultDeadlines() { return deepClone(DEFAULT_DEADLINES); }
  function emptyPro() { return { unlocked: false, key: "", email: "", verifiedAt: "", lastCheckedAt: "" }; }

  function freshState() {
    return {
      schema: SCHEMA_VERSION,
      rev: "",
      savedAt: "",
      activeSystemId: "",
      acceptedTermsAt: "",
      termsVersion: "",
      lastBackupAt: "",
      systems: [],
      samples: [],
      results: [],
      logs: [],
      ccrRows: [],
      ccrStatus: [],
      pro: emptyPro()
    };
  }

  function ValidationError(message) { this.name = "ValidationError"; this.message = message; }
  ValidationError.prototype = Object.create(Error.prototype);

  function fail(message) { throw new ValidationError(message); }

  function needStr(v, path, max, required) {
    if (v === undefined || v === null) {
      if (required) fail(path + " is required.");
      return "";
    }
    if (typeof v !== "string") fail(path + " must be text.");
    if (hasControlChars(v)) fail(path + " contains characters that are not allowed.");
    if (v.length > max) fail(path + " is longer than " + max + " characters.");
    if (required && v.trim() === "") fail(path + " is required.");
    return v;
  }
  function needInt(v, path, min, max) {
    if (typeof v !== "number" || !isFinite(v) || Math.floor(v) !== v) fail(path + " must be a whole number.");
    if (v < min || v > max) fail(path + " is out of range.");
    return v;
  }
  function needNum(v, path, min, max) {
    if (typeof v !== "number" || !isFinite(v)) fail(path + " must be a number.");
    if (v < min || v > max) fail(path + " is out of range.");
    return v;
  }
  function needId(v, path) {
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(v)) fail(path + " has an invalid identifier.");
    return v;
  }
  function needOptDate(v, path) {
    if (v === undefined || v === null || v === "") return "";
    if (!isISODate(v)) fail(path + " is not a valid date (YYYY-MM-DD).");
    return v;
  }
  /** Optional or required numeric reading kept as the exact text typed (no exponent reformatting). */
  function needReading(v, path, min, max, required) {
    if (v === undefined || v === null) v = "";
    if (typeof v === "number") v = String(v);
    if (typeof v !== "string") fail(path + " must be a number.");
    if (hasControlChars(v)) fail(path + " contains characters that are not allowed.");
    var s = v.trim();
    if (s === "") {
      if (required) fail(path + " is required.");
      return "";
    }
    if (s.length > 30) fail(path + " is too long.");
    var n = parseNum(s);
    if (n === null || isNaN(n)) fail(path + " must be a number.");
    if (n < min || n > max) fail(path + " is out of range.");
    return s;
  }

  function sanitizeTargets(raw, p) {
    if (!isPlainObject(raw)) fail(p + " alert thresholds are missing.");
    var t = {};
    t.freeClMin = needNum(raw.freeClMin, p + " free chlorine minimum", 0, 100);
    t.freeClMax = needNum(raw.freeClMax, p + " free chlorine maximum", 0, 100);
    if (!(t.freeClMin < t.freeClMax)) fail(p + " free chlorine minimum must be less than its maximum.");
    t.totalClMin = needNum(raw.totalClMin, p + " total chlorine minimum", 0, 100);
    t.totalClMax = needNum(raw.totalClMax, p + " total chlorine maximum", 0, 100);
    if (!(t.totalClMin < t.totalClMax)) fail(p + " total chlorine minimum must be less than its maximum.");
    t.phMin = needNum(raw.phMin, p + " pH minimum", 0, 14);
    t.phMax = needNum(raw.phMax, p + " pH maximum", 0, 14);
    if (!(t.phMin < t.phMax)) fail(p + " pH minimum must be less than its maximum.");
    if (raw.turbidityMax === "" || raw.turbidityMax === null || raw.turbidityMax === undefined) t.turbidityMax = "";
    else t.turbidityMax = needNum(raw.turbidityMax, p + " turbidity warning level", 0, 1000);
    return t;
  }

  function sanitizeDeadlines(raw, p) {
    if (!isPlainObject(raw)) fail(p + " deadline defaults are missing.");
    return {
      ccrDelivery: isValidMonthDay(raw.ccrDelivery) ? raw.ccrDelivery : fail(p + " CCR delivery date must be a valid MM-DD."),
      ccrCert: isValidMonthDay(raw.ccrCert) ? raw.ccrCert : fail(p + " CCR certification date must be a valid MM-DD."),
      morDueDay: needInt(raw.morDueDay, p + " MOR due day", 1, 28)
    };
  }

  function sanitizeSystem(raw, i) {
    var p = "Water system " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var s = {};
    s.id = needId(raw.id, p);
    s.name = needStr(raw.name, p + " name", LIMITS.name, true);
    s.pwsId = needStr(raw.pwsId === undefined ? "" : raw.pwsId, p + " PWS ID", LIMITS.pwsId, false);
    if (typeof raw.state !== "string" || !hasOwn(STATE_CODES, raw.state)) fail(p + " state is not a recognized U.S. state code.");
    s.state = raw.state;
    if (typeof raw.type !== "string" || !hasOwn(SYSTEM_TYPES, raw.type)) fail(p + " system type is not valid.");
    s.type = raw.type;
    if (typeof raw.source !== "string" || !hasOwn(SOURCES, raw.source)) fail(p + " primary source is not valid.");
    s.source = raw.source;
    s.population = needInt(raw.population, p + " population served", 1, 10000000);
    if (raw.disinfected !== undefined && typeof raw.disinfected !== "boolean") fail(p + " disinfection setting is not valid.");
    s.disinfected = raw.disinfected === undefined ? true : raw.disinfected;
    s.contact = needStr(raw.contact === undefined ? "" : raw.contact, p + " contact", LIMITS.contact, false);
    s.phone = needStr(raw.phone === undefined ? "" : raw.phone, p + " phone", LIMITS.phone, false);
    s.notes = needStr(raw.notes === undefined ? "" : raw.notes, p + " notes", LIMITS.notes, false);
    s.targets = sanitizeTargets(raw.targets, p);
    s.deadlines = sanitizeDeadlines(raw.deadlines, p);
    s.createdAt = needStr(raw.createdAt === undefined ? "" : raw.createdAt, p + " created date", 40, false);
    s.updatedAt = needStr(raw.updatedAt === undefined ? "" : raw.updatedAt, p + " updated date", 40, false);
    return s;
  }

  function sanitizeSample(raw, i, sysIds) {
    var p = "Sample " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var s = {};
    s.id = needId(raw.id, p);
    s.systemId = needId(raw.systemId, p);
    if (!hasOwn(sysIds, s.systemId)) fail(p + " refers to a water system that is not in the file.");
    if (typeof raw.analyte !== "string" || !hasOwn(ANALYTE_MAP, raw.analyte)) fail(p + " analyte type is not valid.");
    s.analyte = raw.analyte;
    s.name = needStr(raw.name, p + " name", LIMITS.name, true);
    if (typeof raw.frequency !== "string" || !hasOwn(FREQUENCIES, raw.frequency)) fail(p + " frequency is not valid.");
    s.frequency = raw.frequency;
    if (s.frequency === "custom") s.customMonths = needInt(raw.customMonths, p + " custom interval (months)", 1, 120);
    else s.customMonths = 0;
    if (raw.reducedApproved !== undefined && typeof raw.reducedApproved !== "boolean") fail(p + " reduced monitoring confirmation is not valid.");
    s.reducedApproved = raw.reducedApproved === true;
    if (s.frequency === "triennial" && s.reducedApproved !== true) fail(p + " uses 3-year (reduced) monitoring without a state approval confirmation.");
    s.scheduleRef = needStr(raw.scheduleRef === undefined ? "" : raw.scheduleRef, p + " state schedule reference", LIMITS.scheduleRef, false);
    s.lastCollected = needOptDate(raw.lastCollected, p + " last collected date");
    s.nextDueOverride = needOptDate(raw.nextDueOverride, p + " next due override");
    s.labName = needStr(raw.labName === undefined ? "" : raw.labName, p + " lab name", LIMITS.lab, false);
    s.sampleId = needStr(raw.sampleId === undefined ? "" : raw.sampleId, p + " lab sample ID", LIMITS.sampleId, false);
    if (raw.result !== "pending" && raw.result !== "pass" && raw.result !== "fail") fail(p + " result is not valid.");
    s.result = raw.result;
    // Lab values are kept exactly as reported (for example "1.20", "<0.5", "n.d.").
    s.value = needStr(raw.value === undefined || raw.value === null ? "" : String(raw.value), p + " result value", LIMITS.sampleValue, false);
    s.value = s.value.trim();
    s.unit = needStr(raw.unit === undefined ? "" : raw.unit, p + " unit", LIMITS.unit, false);
    s.notes = needStr(raw.notes === undefined ? "" : raw.notes, p + " notes", LIMITS.sampleNotes, false);
    s.createdAt = needStr(raw.createdAt === undefined ? "" : raw.createdAt, p + " created date", 40, false);
    s.updatedAt = needStr(raw.updatedAt === undefined ? "" : raw.updatedAt, p + " updated date", 40, false);
    return s;
  }

  function sanitizeLogEdit(raw, i, p) {
    if (!isPlainObject(raw)) fail(p + " edit history item " + (i + 1) + " is not an object.");
    return {
      at: needStr(raw.at === undefined ? "" : raw.at, p + " edit time", 40, false),
      freeCl: needReading(raw.freeCl, p + " edit free chlorine", 0, 100, false),
      totalCl: needReading(raw.totalCl, p + " edit total chlorine", 0, 100, false),
      ph: needReading(raw.ph, p + " edit pH", 0, 14, false),
      turbidity: needReading(raw.turbidity, p + " edit turbidity", 0, 1000, false),
      gallons: needReading(raw.gallons, p + " edit gallons", 0, 10000000, false),
      collector: needStr(raw.collector === undefined ? "" : raw.collector, p + " edit collector", LIMITS.collector, false),
      notes: needStr(raw.notes === undefined ? "" : raw.notes, p + " edit notes", LIMITS.logNotes, false)
    };
  }

  function sanitizeLog(raw, i, sysIds, seenKeys) {
    var p = "Daily log " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var l = {};
    l.id = needId(raw.id, p);
    l.systemId = needId(raw.systemId, p);
    if (!hasOwn(sysIds, l.systemId)) fail(p + " refers to a water system that is not in the file.");
    if (!isISODate(raw.date)) fail(p + " date is not valid (YYYY-MM-DD).");
    l.date = raw.date;
    var key = l.systemId + "|" + l.date;
    if (hasOwn(seenKeys, key)) fail(p + " repeats the date " + l.date + " for the same water system.");
    seenKeys[key] = true;
    l.freeCl = needReading(raw.freeCl, p + " free chlorine", 0, 100, false);
    l.totalCl = needReading(raw.totalCl, p + " total chlorine", 0, 100, false);
    l.ph = needReading(raw.ph, p + " pH", 0, 14, false);
    l.turbidity = needReading(raw.turbidity, p + " turbidity", 0, 1000, false);
    l.gallons = needReading(raw.gallons, p + " gallons", 0, 10000000, false);
    if (l.freeCl === "" && l.totalCl === "" && l.ph === "" && l.turbidity === "" && l.gallons === "") {
      fail(p + " has no readings (enter at least one measured value).");
    }
    l.collector = needStr(raw.collector, p + " collector initials", LIMITS.collector, true);
    l.notes = needStr(raw.notes === undefined ? "" : raw.notes, p + " notes", LIMITS.logNotes, false);
    l.enteredAt = needStr(raw.enteredAt === undefined ? "" : raw.enteredAt, p + " entered date", 40, false);
    if (raw.edits !== undefined && !Array.isArray(raw.edits)) fail(p + " edit history is not a list.");
    var edits = raw.edits || [];
    if (edits.length > LIMITS.logEdits) fail(p + " has too many edit history items.");
    l.edits = edits.map(function (e, j) { return sanitizeLogEdit(e, j, p); });
    return l;
  }

  function sanitizeResult(raw, i, sysIds, sampleMap) {
    var p = "Result record " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var r = {};
    r.id = needId(raw.id, p);
    r.systemId = needId(raw.systemId, p);
    if (!hasOwn(sysIds, r.systemId)) fail(p + " refers to a water system that is not in the file.");
    r.sampleId = needId(raw.sampleId, p);
    var sample = hasOwn(sampleMap, r.sampleId) ? sampleMap[r.sampleId] : null;
    if (!sample) fail(p + " refers to a sample that is not in the file.");
    if (sample.systemId !== r.systemId) fail(p + " refers to a sample in a different water system.");
    r.name = needStr(raw.name, p + " sample name", LIMITS.name, true);
    r.collectedDate = needOptDate(raw.collectedDate, p + " collected date");
    if (raw.result !== "pending" && raw.result !== "pass" && raw.result !== "fail") fail(p + " result is not valid.");
    r.result = raw.result;
    r.analyte = (typeof raw.analyte === "string" && hasOwn(ANALYTE_MAP, raw.analyte)) ? raw.analyte : "custom";
    r.value = needStr(raw.value === undefined || raw.value === null ? "" : String(raw.value), p + " value", LIMITS.sampleValue, false).trim();
    r.unit = needStr(raw.unit === undefined ? "" : raw.unit, p + " unit", LIMITS.unit, false);
    r.labName = needStr(raw.labName === undefined ? "" : raw.labName, p + " lab name", LIMITS.lab, false);
    r.labSampleId = needStr(raw.labSampleId === undefined ? "" : raw.labSampleId, p + " lab sample ID", LIMITS.sampleId, false);
    r.notes = needStr(raw.notes === undefined ? "" : raw.notes, p + " notes", LIMITS.sampleNotes, false);
    r.recordedAt = needStr(raw.recordedAt === undefined ? "" : raw.recordedAt, p + " recorded time", 40, false);
    return r;
  }

  function sanitizeCcrRow(raw, i, sysIds) {
    var p = "CCR row " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var r = {};
    r.id = needId(raw.id, p);
    r.systemId = needId(raw.systemId, p);
    if (!hasOwn(sysIds, r.systemId)) fail(p + " refers to a water system that is not in the file.");
    r.year = needInt(raw.year, p + " reporting year", 2000, 2100);
    r.contaminant = needStr(raw.contaminant, p + " contaminant", LIMITS.ccrContaminant, true);
    r.mcl = needStr(raw.mcl === undefined ? "" : raw.mcl, p + " MCL", LIMITS.ccrField, false);
    r.mclg = needStr(raw.mclg === undefined ? "" : raw.mclg, p + " MCLG", LIMITS.ccrField, false);
    r.level = needStr(raw.level === undefined ? "" : raw.level, p + " level detected", LIMITS.ccrField, false);
    r.range = needStr(raw.range === undefined ? "" : raw.range, p + " range", LIMITS.ccrField, false);
    if (raw.violation !== "Y" && raw.violation !== "N" && raw.violation !== "") fail(p + " violation must be Y, N, or blank (not verified).");
    r.violation = raw.violation;
    r.source = needStr(raw.source === undefined ? "" : raw.source, p + " likely source", LIMITS.ccrSource, false);
    return r;
  }

  function sanitizeCcrStatus(raw, i, sysIds, seenKeys) {
    var p = "CCR deadline record " + (i + 1);
    if (!isPlainObject(raw)) fail(p + " is not an object.");
    var r = {};
    r.id = needId(raw.id, p);
    r.systemId = needId(raw.systemId, p);
    if (!hasOwn(sysIds, r.systemId)) fail(p + " refers to a water system that is not in the file.");
    r.year = needInt(raw.year, p + " reporting year", 2000, 2100);
    var key = r.systemId + "|" + r.year;
    if (hasOwn(seenKeys, key)) fail(p + " repeats a reporting year for the same water system.");
    seenKeys[key] = true;
    r.deliveredOn = needOptDate(raw.deliveredOn, p + " delivered date");
    r.certifiedOn = needOptDate(raw.certifiedOn, p + " certification date");
    return r;
  }

  function sanitizePro(raw) {
    if (!isPlainObject(raw)) fail("The plan record is missing.");
    if (typeof raw.unlocked !== "boolean") fail("Plan status is not valid.");
    return {
      unlocked: raw.unlocked,
      key: needStr(raw.key === undefined ? "" : raw.key, "License key", 200, false),
      email: needStr(raw.email === undefined ? "" : raw.email, "License email", 200, false),
      verifiedAt: needStr(raw.verifiedAt === undefined ? "" : raw.verifiedAt, "Verified date", 40, false),
      lastCheckedAt: needStr(raw.lastCheckedAt === undefined ? "" : raw.lastCheckedAt, "Last checked date", 40, false)
    };
  }

  /** Strictly rebuilds the whole data object from known fields only. Throws ValidationError. */
  function sanitizeData(data) {
    if (!isPlainObject(data)) fail("The data is not an object.");
    if (data.schema !== SCHEMA_VERSION) fail("Unsupported data schema version (expected " + SCHEMA_VERSION + ").");
    ["systems", "samples", "results", "logs", "ccrRows", "ccrStatus"].forEach(function (k) {
      if (!Array.isArray(data[k])) fail("Missing or invalid list: " + k + ".");
    });
    if (data.systems.length > LIMITS.systems) fail("Too many water systems (limit " + LIMITS.systems + ").");
    if (data.samples.length > LIMITS.samples) fail("Too many sample records (limit " + LIMITS.samples + ").");
    if (data.results.length > LIMITS.results) fail("Too many result records (limit " + LIMITS.results + ").");
    if (data.logs.length > LIMITS.logs) fail("Too many daily log entries (limit " + LIMITS.logs + ").");
    if (data.ccrRows.length > LIMITS.ccrRows) fail("Too many CCR rows (limit " + LIMITS.ccrRows + ").");
    if (data.ccrStatus.length > LIMITS.ccrStatus) fail("Too many CCR deadline records.");

    var out = freshState();
    out.rev = typeof data.rev === "string" && data.rev.length <= 60 ? data.rev : "";
    out.savedAt = typeof data.savedAt === "string" && data.savedAt.length <= 40 ? data.savedAt : "";
    out.acceptedTermsAt = needStr(data.acceptedTermsAt === undefined ? "" : data.acceptedTermsAt, "Terms acceptance time", 40, false);
    out.termsVersion = needStr(data.termsVersion === undefined ? "" : data.termsVersion, "Terms version", 20, false);
    out.lastBackupAt = needStr(data.lastBackupAt === undefined ? "" : data.lastBackupAt, "Last backup time", 40, false);

    var sysIds = Object.create(null);
    out.systems = data.systems.map(function (raw, i) {
      var s = sanitizeSystem(raw, i);
      if (hasOwn(sysIds, s.id)) fail("Duplicate water system identifier.");
      sysIds[s.id] = true;
      return s;
    });
    out.activeSystemId = typeof data.activeSystemId === "string" && hasOwn(sysIds, data.activeSystemId) ? data.activeSystemId : "";

    var sampleIds = Object.create(null);
    var sampleMap = Object.create(null);
    out.samples = data.samples.map(function (raw, i) {
      var s = sanitizeSample(raw, i, sysIds);
      if (hasOwn(sampleIds, s.id)) fail("Duplicate sample identifier.");
      sampleIds[s.id] = true;
      sampleMap[s.id] = s;
      return s;
    });

    var resultIds = Object.create(null);
    out.results = data.results.map(function (raw, i) {
      var r = sanitizeResult(raw, i, sysIds, sampleMap);
      if (hasOwn(resultIds, r.id)) fail("Duplicate result record identifier.");
      resultIds[r.id] = true;
      return r;
    });

    var logIds = Object.create(null);
    var logKeys = Object.create(null);
    out.logs = data.logs.map(function (raw, i) {
      var l = sanitizeLog(raw, i, sysIds, logKeys);
      if (hasOwn(logIds, l.id)) fail("Duplicate daily log identifier.");
      logIds[l.id] = true;
      return l;
    });

    var rowIds = Object.create(null);
    out.ccrRows = data.ccrRows.map(function (raw, i) {
      var r = sanitizeCcrRow(raw, i, sysIds);
      if (hasOwn(rowIds, r.id)) fail("Duplicate CCR row identifier.");
      rowIds[r.id] = true;
      return r;
    });

    var statusIds = Object.create(null);
    var statusKeys = Object.create(null);
    out.ccrStatus = data.ccrStatus.map(function (raw, i) {
      var r = sanitizeCcrStatus(raw, i, sysIds, statusKeys);
      if (hasOwn(statusIds, r.id)) fail("Duplicate CCR deadline identifier.");
      statusIds[r.id] = true;
      return r;
    });

    out.pro = sanitizePro(data.pro);
    return out;
  }

  function validateData(data) {
    try {
      return { ok: true, data: sanitizeData(data), error: "" };
    } catch (e) {
      if (e instanceof ValidationError) return { ok: false, data: null, error: e.message };
      return { ok: false, data: null, error: "The data could not be validated." };
    }
  }

  function validateBackup(obj) {
    if (!isPlainObject(obj)) return { ok: false, data: null, error: "The file is not a TapProof backup." };
    if (obj.app !== APP_ID) return { ok: false, data: null, error: "This is not a TapProof backup file." };
    if (obj.schema !== SCHEMA_VERSION) return { ok: false, data: null, error: "This backup uses an unsupported schema version." };
    // Only a real backup is marked sample:false. A missing or non-false flag is rejected.
    if (obj.sample !== false) return { ok: false, data: null, error: "This file is not marked as a real TapProof backup (SAMPLE DATA export or missing sample flag) and cannot be restored." };
    if (!isPlainObject(obj.data)) return { ok: false, data: null, error: "The backup file has no data section." };
    if (Array.isArray(obj.data.systems) && obj.data.systems.some(function (s) { return isPlainObject(s) && (s.id === "sys_demo" || s.pwsId === "SAMPLE-PWS-ID"); })) {
      return { ok: false, data: null, error: "This file contains SAMPLE DATA and cannot be restored as your real records." };
    }
    var res = validateData(obj.data);
    if (!res.ok) return { ok: false, data: null, error: "Backup file is not valid: " + res.error };
    return { ok: true, data: res.data, error: "" };
  }

  /** Compact JSON (no indentation, so a backup is never larger than what was saved) with Pro data stripped. */
  function buildBackupJSON(data, sample) {
    var stripped = Object.assign({}, data, { pro: emptyPro() });
    return JSON.stringify({
      app: APP_ID,
      schema: SCHEMA_VERSION,
      exportedAt: nowIso(),
      sample: !!sample,
      data: stripped
    });
  }

  /* ------------------------------------------------------------------ */
  /* 8. Lookups and plan helpers                                         */
  /* ------------------------------------------------------------------ */

  function isPro(data) { return !!(data && data.pro && data.pro.unlocked); }

  function findSystem(data, id) {
    for (var i = 0; i < data.systems.length; i++) if (data.systems[i].id === id) return data.systems[i];
    return null;
  }
  function systemIndex(data, id) {
    for (var i = 0; i < data.systems.length; i++) if (data.systems[i].id === id) return i;
    return -1;
  }
  /**
   * Free plan: the first water system in the file is fully editable. Any further
   * systems stay readable, exportable and printable, but adding or editing their
   * records needs Pro. No record is ever hidden behind the plan.
   */
  function systemLocked(data, sys) {
    if (!sys) return false;
    if (isPro(data)) return false;
    return systemIndex(data, sys.id) > 0;
  }
  function activeSystem(data) {
    if (!data.systems.length) return null;
    return findSystem(data, data.activeSystemId) || data.systems[0];
  }
  function samplesOf(data, systemId) {
    return data.samples.filter(function (s) { return s.systemId === systemId; });
  }
  function resultsOf(data, systemId) {
    return data.results.filter(function (r) { return r.systemId === systemId; });
  }
  function resultsForSample(data, sampleId) {
    return data.results.filter(function (r) { return r.sampleId === sampleId; });
  }
  function logsOf(data, systemId) {
    return data.logs.filter(function (l) { return l.systemId === systemId; });
  }
  function ccrRowsOf(data, systemId, year) {
    return data.ccrRows.filter(function (r) { return r.systemId === systemId && r.year === year; });
  }
  function findCcrStatus(data, systemId, year) {
    for (var i = 0; i < data.ccrStatus.length; i++) {
      var r = data.ccrStatus[i];
      if (r.systemId === systemId && r.year === year) return r;
    }
    return null;
  }
  function findLog(data, id) {
    for (var i = 0; i < data.logs.length; i++) if (data.logs[i].id === id) return data.logs[i];
    return null;
  }
  function findSample(data, id) {
    for (var i = 0; i < data.samples.length; i++) if (data.samples[i].id === id) return data.samples[i];
    return null;
  }
  function findCcrRow(data, id) {
    for (var i = 0; i < data.ccrRows.length; i++) if (data.ccrRows[i].id === id) return data.ccrRows[i];
    return null;
  }
  function findLogByDate(data, systemId, date) {
    for (var i = 0; i < data.logs.length; i++) {
      var l = data.logs[i];
      if (l.systemId === systemId && l.date === date) return l;
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 9. Sampling status math (pure)                                      */
  /* ------------------------------------------------------------------ */

  function freqMonths(sample) {
    if (sample.frequency === "custom") return sample.customMonths || 0;
    return FREQUENCIES[sample.frequency] ? FREQUENCIES[sample.frequency].months : 0;
  }
  function freqText(sample) {
    if (sample.frequency === "custom") return "Every " + sample.customMonths + " month" + (sample.customMonths === 1 ? "" : "s");
    return FREQUENCIES[sample.frequency] ? FREQUENCIES[sample.frequency].label : "—";
  }
  function nextDueDate(sample) {
    if (sample.nextDueOverride) return sample.nextDueOverride;
    if (sample.lastCollected) {
      var m = freqMonths(sample);
      if (m > 0) return addMonthsISO(sample.lastCollected, m);
    }
    return "";
  }
  /** The due date that preceded the last collected date (to show how late a sample was). */
  function priorDueDate(sample) {
    if (!sample.lastCollected) return "";
    var m = freqMonths(sample);
    if (m <= 0) return "";
    return addMonthsISO(sample.lastCollected, -m);
  }
  function lateDays(sample) {
    var pd = priorDueDate(sample);
    if (!pd) return 0;
    var d = daysBetween(pd, sample.lastCollected);
    return d > 0 ? d : 0;
  }

  /** Preset MCL reminder — federal values only, plain numeric entries only. Returns "" or a message. */
  var PRESET_MCL = {
    nitrate: { limit: 10, units: ["mg/l"], text: "10 mg/L as N (federal nitrate MCL)" },
    dbp: { limit: 80, units: ["µg/l", "ug/l", "mcg/l"], text: "80 µg/L (federal TTHM MCL)" },
    lead_copper: { limit: 15, units: ["µg/l", "ug/l", "mcg/l"], text: "15 µg/L (federal lead Action Level)" }
  };
  function presetExceedance(sample) {
    var rule = PRESET_MCL[sample.analyte];
    if (!rule) return "";
    var s = String(sample.value === null || sample.value === undefined ? "" : sample.value).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) return "";
    var unit = String(sample.unit || "").trim().toLowerCase();
    var unitOk = rule.units.some(function (u) { return unit.indexOf(u) === 0; });
    if (!unitOk) return "";
    var n = Number(s);
    if (!(n >= rule.limit)) return "";
    return "Entered value " + s + " " + (sample.unit || "") + " is at or above the preset federal level of " + rule.text + ". Contact your lab and state drinking water agency now. This preset reminder only flags plain numeric entries — verify against the certified lab report.";
  }

  /**
   * Status describes entered dates/values only — not a compliance determination.
   * Order: recorded fail or preset MCL reminder -> Action needed; date missing/past ->
   * Overdue; pending result older than 30 days -> Result outstanding; else Due soon / On schedule.
   */
  function sampleStatus(sample, today) {
    today = today || todayISO();
    if (sample.result === "fail") return "action";
    if (presetExceedance(sample)) return "action";
    var due = nextDueDate(sample);
    if (!due) return "overdue";
    var diff = daysBetween(today, due);
    if (diff < 0) return "overdue";
    if (sample.result === "pending" && sample.lastCollected && daysBetween(sample.lastCollected, today) > STALE_PENDING_DAYS) return "outstanding";
    if (diff <= DUE_SOON_DAYS) return "due-soon";
    return "on-schedule";
  }
  function resultLabel(sample) {
    if (sample.result === "pending") return "Pending";
    if (sample.analyte === "total_coliform") return sample.result === "pass" ? "Absent" : "Present";
    return sample.result === "pass" ? "Pass" : "Fail";
  }
  function sampleResultText(sample) {
    var label = resultLabel(sample);
    if (sample.result === "pending") return "Pending";
    var num = sample.value !== "" ? sample.value + (sample.unit ? " " + sample.unit : "") : "";
    return num ? label + " — " + num : label;
  }
  function sampleAlertText(sample, today) {
    today = today || todayISO();
    var st = sampleStatus(sample, today);
    var due = nextDueDate(sample);
    if (sample.result === "fail") {
      return sample.name + ": result recorded as " + resultLabel(sample) + (sample.lastCollected ? " (collected " + fmtDate(sample.lastCollected) + ")" : "") + ". Federal rules can require repeat or confirmation samples within 24 hours of being notified. Contact your state drinking water agency or your operator today — including after hours — and follow your state's repeat-sampling and assessment rules. TapProof does not give legal, medical, or operational instructions.";
    }
    var exceed = presetExceedance(sample);
    if (exceed) return sample.name + ": " + exceed;
    if (!due) return sample.name + ": no collection date on record — add the last collected date or a next due date.";
    var diff = daysBetween(today, due);
    if (st === "overdue") return sample.name + ": next due " + fmtDate(due) + " — " + (-diff) + " day(s) past due. Contact your lab or state drinking water agency to schedule it.";
    if (st === "outstanding") return sample.name + ": result has been pending for " + daysBetween(sample.lastCollected, today) + " day(s) since collection (" + fmtDate(sample.lastCollected) + "). Contact your lab for the result.";
    if (st === "due-soon") return sample.name + ": due " + fmtDate(due) + " (in " + diff + " day(s)).";
    return sample.name + ": next due " + fmtDate(due) + " (in " + diff + " day(s)).";
  }
  function sampleCounts(samples, today) {
    var c = { "on-schedule": 0, "due-soon": 0, "outstanding": 0, "overdue": 0, "action": 0, total: samples.length };
    samples.forEach(function (s) { c[sampleStatus(s, today)] += 1; });
    return c;
  }

  /* ------------------------------------------------------------------ */
  /* 10. Daily log thresholds and MOR worksheet math                     */
  /* ------------------------------------------------------------------ */

  /** Returns a list of human flag labels. Flags compare with the user's editable alert thresholds only. */
  function rangeFlags(system, log) {
    var flags = [];
    var t = system.targets;
    var v = parseNum(log.freeCl);
    var tv = parseNum(log.totalCl);
    if (system.disinfected !== false) {
      if (v !== null && !isNaN(v)) {
        if (v < t.freeClMin) flags.push("Free Cl below threshold");
        else if (v > t.freeClMax) flags.push("Free Cl above threshold");
      }
      if (tv !== null && !isNaN(tv)) {
        if (tv < t.totalClMin) flags.push("Total Cl below threshold");
        else if (tv > t.totalClMax) flags.push("Total Cl above threshold");
      }
      if (v !== null && !isNaN(v) && tv !== null && !isNaN(tv) && v > tv) flags.push("Free chlorine above total chlorine — check readings");
    }
    v = parseNum(log.ph);
    if (v !== null && !isNaN(v)) {
      if (v < t.phMin) flags.push("pH below threshold");
      else if (v > t.phMax) flags.push("pH above threshold");
    }
    v = parseNum(log.turbidity);
    if (v !== null && !isNaN(v) && t.turbidityMax !== "" && t.turbidityMax !== null && t.turbidityMax !== undefined) {
      if (v > t.turbidityMax) flags.push("Turbidity above threshold");
    }
    return flags;
  }

  function morDueDate(system, month) {
    var next = addMonthsISO(month + "-01", 1).slice(0, 7);
    return next + "-" + pad2(system.deadlines.morDueDay);
  }

  function statOf(field, dates, byDate) {
    var vals = [];
    dates.forEach(function (iso) {
      var n = parseNum(byDate[iso][field]);
      if (n !== null && !isNaN(n)) vals.push(n);
    });
    if (!vals.length) return { n: 0, min: null, max: null, avg: null };
    var mn = vals[0], mx = vals[0], sum = 0;
    vals.forEach(function (v) { if (v < mn) mn = v; if (v > mx) mx = v; sum += v; });
    return { n: vals.length, min: mn, max: mx, avg: sum / vals.length };
  }

  /**
   * Month summary for the MOR worksheet.
   * Missing days and blank optional fields are excluded from every average — never counted as zero.
   */
  function computeMor(system, logs, month, today) {
    today = today || todayISO();
    var y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7));
    var dim = daysInMonth(y, mo);
    var curMonth = today.slice(0, 7);
    var elapsed;
    if (month === curMonth) elapsed = Number(today.slice(8, 10));
    else if (month < curMonth) elapsed = dim;
    else elapsed = 0;

    var byDate = {};
    (logs || []).forEach(function (l) {
      if (l.systemId === system.id && l.date.slice(0, 7) === month) byDate[l.date] = l;
    });

    var presentDates = [], missingDates = [];
    for (var d = 1; d <= elapsed; d++) {
      var iso = month + "-" + pad2(d);
      if (byDate[iso]) presentDates.push(iso);
      else missingDates.push(iso);
    }

    var gallonsN = 0, gallonsTotal = 0;
    presentDates.forEach(function (iso) {
      var g = parseNum(byDate[iso].gallons);
      if (g !== null && !isNaN(g)) { gallonsN += 1; gallonsTotal += g; }
    });

    var flaggedDays = [];
    presentDates.forEach(function (iso) {
      var f = rangeFlags(system, byDate[iso]);
      if (f.length) flaggedDays.push({ date: iso, flags: f });
    });

    var freeCl = statOf("freeCl", presentDates, byDate);
    var totalCl = statOf("totalCl", presentDates, byDate);
    var ph = statOf("ph", presentDates, byDate);
    var turbidity = statOf("turbidity", presentDates, byDate);

    var isFuture = month > curMonth;
    return {
      month: month,
      year: y,
      monthNum: mo,
      daysInMonth: dim,
      elapsed: elapsed,
      recorded: presentDates.length,
      missingDays: missingDates.length,
      missingDates: missingDates,
      presentDates: presentDates,
      byDate: byDate,
      isFuture: isFuture,
      isCurrent: month === curMonth,
      freeCl: freeCl,
      totalCl: totalCl,
      ph: ph,
      turbidity: turbidity,
      gallons: { n: gallonsN, total: gallonsTotal },
      flaggedDays: flaggedDays,
      hasReadings: presentDates.length > 0,
      complete: elapsed > 0 && missingDates.length === 0
    };
  }

  /** CCR deadline dates for a reporting year (delivery and certification fall in year + 1). */
  function ccrDates(system, year) {
    var y = Number(year) + 1;
    return {
      delivery: y + "-" + system.deadlines.ccrDelivery,
      cert: y + "-" + system.deadlines.ccrCert
    };
  }
  function ccrDeadlineInfo(today, deadlineISO, doneISO) {
    var diff = daysBetween(today, deadlineISO);
    if (doneISO) return { state: "done", days: diff };
    if (today > deadlineISO) return { state: "passed", days: diff };
    return { state: "upcoming", days: diff };
  }

  /* ------------------------------------------------------------------ */
  /* 11. RFC 5545 .ics reminders                                         */
  /* ------------------------------------------------------------------ */

  function icsEsc(s) {
    return stripControlChars(String(s === null || s === undefined ? "" : s))
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r\n|\r|\n/g, "\\n");
  }
  function utf8ByteLen(unit) {
    var code = unit.codePointAt(0);
    if (code < 0x80) return 1;
    if (code < 0x800) return 2;
    if (code < 0x10000) return 3;
    return 4;
  }
  /** Fold a content line at 75 octets (RFC 5545 §3.1) with CRLF + single space. */
  function icsFold(line) {
    var out = [];
    var cur = "";
    var curBytes = 0;
    for (var i = 0; i < line.length; i++) {
      var code = line.charCodeAt(i);
      var unit = line.charAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < line.length) { unit = line.substr(i, 2); i++; }
      var b = utf8ByteLen(unit);
      if (curBytes + b > 75) {
        out.push(cur);
        cur = " " + unit;
        curBytes = 1 + b;
      } else {
        cur += unit;
        curBytes += b;
      }
    }
    out.push(cur);
    return out.join("\r\n");
  }

  /**
   * Upcoming reminder events. An overdue sample is NEVER pushed into the future:
   * it gets an OVERDUE event dated today ("OVERDUE since <due date>"), plus its
   * future occurrences within the 12-month horizon.
   */
  function collectIcsEvents(data, system, today) {
    var evs = [];
    var horizon = addDaysISO(today, 366);
    samplesOf(data, system.id).forEach(function (s) {
      var due = nextDueDate(s);
      if (!due) return;
      var st = sampleStatus(s, today);
      var m = freqMonths(s);
      var occ = [];
      if (s.nextDueOverride) {
        if (due < today) occ.push({ date: today, overdueSince: due });
        else if (due <= horizon) occ.push({ date: due });
      } else if (s.lastCollected && m > 0) {
        var d = due, guard = 0, first = true;
        while (d <= horizon && guard < 36) {
          if (d < today) { if (first) occ.push({ date: today, overdueSince: d }); }
          else occ.push({ date: d });
          d = addMonthsISO(d, m);
          guard += 1;
          first = false;
        }
        if (!occ.length && due < today) occ.push({ date: today, overdueSince: due });
      } else if (due >= today && due <= horizon) {
        occ.push({ date: due });
      }
      occ.forEach(function (o) {
        var keyDate = compactDate(o.overdueSince || o.date);
        var isOverdue = !!o.overdueSince;
        evs.push({
          kind: isOverdue ? "sample-overdue" : "sample",
          date: o.date,
          overdueSince: o.overdueSince || "",
          uid: "tapproof-sample-" + s.id + "-" + keyDate + "@tapproof.app",
          summary: isOverdue
            ? ("OVERDUE sample (was due " + fmtDate(o.overdueSince) + "): " + s.name + " — " + system.name)
            : ("Sample due: " + s.name + " — " + system.name),
          description: (isOverdue
            ? "OVERDUE reminder from TapProof. This sample was due " + fmtDateLong(o.overdueSince) + " and no later collection is recorded. Status in TapProof on the export date: " + STATUS[st].label + ". Contact your lab or state drinking water agency to schedule it. This reminder is not a compliance determination."
            : "Worksheet reminder from TapProof. Next due date recorded or calculated for \"" + s.name + "\". Status in TapProof on the export date: " + STATUS[st].label + ". This reminder is not a compliance determination.") +
            "\n\n" + DISCLAIMER
        });
      });
    });

    var curMonth = today.slice(0, 7);
    for (var i = -1; i <= 12; i++) {
      var m2 = addMonthsISO(curMonth + "-01", i).slice(0, 7);
      var due2 = morDueDate(system, m2);
      if (due2 < today || due2 > horizon) continue;
      evs.push({
        kind: "mor",
        date: due2,
        overdueSince: "",
        uid: "tapproof-mor-" + system.id + "-" + m2 + "@tapproof.app",
        summary: "MOR worksheet due (verify state date): " + monthLabel(m2) + " — " + system.name,
        description: "Worksheet reminder from TapProof for the " + monthLabel(m2) + " monthly operating report. " +
          "The due day is an editable default and MOR is a state report — not every state requires the same form or date. Verify with your state drinking water agency." +
          "\n\n" + DISCLAIMER
      });
    }

    if (system.type === "CWS") {
      var cy = Number(today.slice(0, 4));
      for (var y = cy - 1; y <= cy + 1; y++) {
        var d = ccrDates(system, y);
        var rec = findCcrStatus(data, system.id, y);
        if (d.delivery >= today && d.delivery <= horizon && !(rec && rec.deliveredOn)) {
          evs.push({
            kind: "ccr-delivery",
            date: d.delivery,
            overdueSince: "",
            uid: "tapproof-ccr-delivery-" + system.id + "-" + y + "@tapproof.app",
            summary: "CCR delivery date (verify state): " + y + " report — " + system.name,
            description: "Worksheet reminder from TapProof. Federal CCR rule for community water systems (40 CFR 141.155, as revised; compliance from Jan 1, 2027): deliver the " + y +
              " Consumer Confidence Report to customers by " + fmtDateLong(d.delivery) + " (editable default; your state may set an earlier or different date). Verify with your state drinking water agency." +
              "\n\n" + DISCLAIMER
          });
        }
        if (d.cert >= today && d.cert <= horizon && !(rec && rec.certifiedOn)) {
          evs.push({
            kind: "ccr-cert",
            date: d.cert,
            overdueSince: "",
            uid: "tapproof-ccr-cert-" + system.id + "-" + y + "@tapproof.app",
            summary: "CCR certification date (verify state): " + y + " report — " + system.name,
            description: "Worksheet reminder from TapProof. Federal CCR rule for community water systems (40 CFR 141.155(c), as revised; compliance from Jan 1, 2027): certify delivery to your state primacy agency no later than 10 days after the required delivery date — " + fmtDateLong(d.cert) +
              " for the default July 1 delivery date (editable default; your state may set an earlier or different date). Verify with your state drinking water agency." +
              "\n\n" + DISCLAIMER
          });
        }
      }
    }

    evs.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      var ao = a.kind === "sample-overdue" ? 0 : 1, bo = b.kind === "sample-overdue" ? 0 : 1;
      if (ao !== bo) return ao - bo;
      if (a.summary !== b.summary) return a.summary < b.summary ? -1 : 1;
      return a.uid < b.uid ? -1 : 1;
    });
    return evs;
  }

  function buildICS(data, system, today, sample) {
    today = today || todayISO();
    var lines = [];
    lines.push("BEGIN:VCALENDAR");
    lines.push("VERSION:2.0");
    lines.push("PRODID:-//TapProof//TapProof Worksheet Reminders//EN");
    lines.push("CALSCALE:GREGORIAN");
    lines.push("METHOD:PUBLISH");
    lines.push("X-WR-CALNAME:" + icsEsc((sample ? "[SAMPLE] " : "") + "TapProof reminders — " + system.name));
    lines.push("X-WR-CALDESC:" + icsEsc((sample ? SAMPLE_STAMP + " " : "") + DISCLAIMER));
    var stamp = utcStamp(new Date());
    var evs = collectIcsEvents(data, system, today);
    evs.forEach(function (ev) {
      lines.push("BEGIN:VEVENT");
      lines.push("UID:" + ev.uid);
      lines.push("DTSTAMP:" + stamp);
      lines.push("DTSTART;VALUE=DATE:" + compactDate(ev.date));
      lines.push("DTEND;VALUE=DATE:" + compactDate(addDaysISO(ev.date, 1)));
      lines.push("SUMMARY:" + icsEsc((sample ? "[SAMPLE] " : "") + ev.summary));
      lines.push("DESCRIPTION:" + icsEsc((sample ? SAMPLE_STAMP + "\n" : "") + ev.description));
      REMINDER_DAYS.forEach(function (d) {
        lines.push("BEGIN:VALARM");
        lines.push("ACTION:DISPLAY");
        lines.push("DESCRIPTION:" + icsEsc("TapProof reminder (" + d + " days ahead): " + ev.summary));
        lines.push("TRIGGER:-P" + d + "D");
        lines.push("END:VALARM");
      });
      lines.push("END:VEVENT");
    });
    lines.push("END:VCALENDAR");
    return lines.map(icsFold).join("\r\n") + "\r\n";
  }

  /* ------------------------------------------------------------------ */
  /* 12. CSV builders                                                    */
  /* ------------------------------------------------------------------ */

  function sampleRow(rows, isSample) {
    if (isSample) rows.push(["SAMPLE DATA — NOT A REAL RECORD — TapProof demo export"]);
    return rows;
  }

  function buildSamplesCSV(data, system, sample) {
    var rows = [];
    sampleRow(rows, sample);
    rows.push(["System", "Sample / analyte", "Analyte type", "Frequency", "State approval (reduced monitoring)", "Last collected", "Next due", "Status label (not a compliance determination)", "Lab", "Lab sample ID", "Result", "Lab result value", "Unit", "Notes"]);
    samplesOf(data, system.id).forEach(function (s) {
      rows.push([
        system.name, s.name, ANALYTE_MAP[s.analyte] ? ANALYTE_MAP[s.analyte].label : s.analyte, freqText(s),
        s.frequency === "triennial" ? (s.reducedApproved ? "Approved" : "Not confirmed") + (s.scheduleRef ? " — " + s.scheduleRef : "") : "",
        s.lastCollected || "", nextDueDate(s) || "", STATUS[sampleStatus(s)].label,
        s.labName, s.sampleId, resultLabel(s), s.value, s.unit, s.notes
      ]);
    });
    return csvDocument(rows);
  }

  function buildResultsCSV(data, system, sample) {
    var rows = [];
    sampleRow(rows, sample);
    rows.push(["System", "Sample", "Collected date", "Result", "Lab result value", "Unit", "Lab", "Lab sample ID", "Notes", "Recorded at"]);
    resultsOf(data, system.id).slice().sort(function (a, b) {
      if (a.collectedDate !== b.collectedDate) return a.collectedDate < b.collectedDate ? -1 : 1;
      return a.recordedAt < b.recordedAt ? -1 : 1;
    }).forEach(function (r) {
      rows.push([system.name, r.name, r.collectedDate, resultLabel(r), r.value, r.unit, r.labName, r.labSampleId, r.notes, r.recordedAt]);
    });
    return csvDocument(rows);
  }

  function buildLogsCSV(data, system, logs, sample) {
    var rows = [];
    sampleRow(rows, sample);
    rows.push(["System", "Date", "Day", "Free chlorine (mg/L)", "Total chlorine (mg/L)", "pH", "Turbidity (NTU)", "Gallons pumped", "Collector initials", "Outside alert thresholds (not a violation finding)", "Notes", "Edit history entries"]);
    logs.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).forEach(function (l) {
      rows.push([
        system.name, l.date, dayName(l.date), l.freeCl, l.totalCl, l.ph, l.turbidity, l.gallons, l.collector,
        rangeFlags(system, l).join("; "), l.notes, String(l.edits ? l.edits.length : 0)
      ]);
    });
    return csvDocument(rows);
  }

  function buildMorCSV(data, system, month, today, sample) {
    var mor = computeMor(system, data.logs, month, today || todayISO());
    var rows = [];
    sampleRow(rows, sample);
    rows.push(["MOR worksheet (not an official state form) — " + system.name + " — " + monthLabel(month)]);
    rows.push([DISCLAIMER]);
    rows.push([]);
    rows.push(["Date", "Day", "Free chlorine (mg/L)", "Total chlorine (mg/L)", "pH", "Turbidity (NTU)", "Gallons pumped", "Collector initials", "Flag", "Notes"]);
    for (var d = 1; d <= mor.elapsed; d++) {
      var iso = month + "-" + pad2(d);
      var l = mor.byDate[iso];
      if (l) {
        rows.push([iso, dayName(iso), l.freeCl, l.totalCl, l.ph, l.turbidity, l.gallons, l.collector, rangeFlags(system, l).join("; "), l.notes]);
      } else {
        rows.push([iso, dayName(iso), "", "", "", "", "", "", "Missing entry — no data (not zero)", ""]);
      }
    }
    rows.push([]);
    rows.push(["Monthly summary — recorded readings only; days with no entry are excluded, not counted as zero"]);
    rows.push(["Days in month", mor.daysInMonth]);
    rows.push(["Days elapsed", mor.elapsed]);
    rows.push(["Days with an entry", mor.recorded]);
    rows.push(["Days with no entry", mor.missingDays]);
    rows.push(["Missing dates", mor.missingDates.join("; ")]);
    rows.push(["Entries outside alert thresholds", mor.flaggedDays.length]);
    rows.push(["Metric", "Readings (n)", "Min", "Max", "Average (3 dp)", "Average (unrounded)"]);
    rows.push(["Free chlorine (mg/L)", mor.freeCl.n, mor.freeCl.n ? fmtNum(mor.freeCl.min) : "", mor.freeCl.n ? fmtNum(mor.freeCl.max) : "", mor.freeCl.n ? fmtAvg(mor.freeCl.avg) : "", fmtUnrounded(mor.freeCl.avg)]);
    rows.push(["Total chlorine (mg/L)", mor.totalCl.n, mor.totalCl.n ? fmtNum(mor.totalCl.min) : "", mor.totalCl.n ? fmtNum(mor.totalCl.max) : "", mor.totalCl.n ? fmtAvg(mor.totalCl.avg) : "", fmtUnrounded(mor.totalCl.avg)]);
    rows.push(["pH", mor.ph.n, mor.ph.n ? fmtNum(mor.ph.min) : "", mor.ph.n ? fmtNum(mor.ph.max) : "", mor.ph.n ? fmtAvg(mor.ph.avg) : "", fmtUnrounded(mor.ph.avg)]);
    rows.push(["Turbidity (NTU)", mor.turbidity.n, mor.turbidity.n ? fmtNum(mor.turbidity.min) : "", mor.turbidity.n ? fmtNum(mor.turbidity.max) : "", mor.turbidity.n ? fmtAvg(mor.turbidity.avg) : "", fmtUnrounded(mor.turbidity.avg)]);
    rows.push(["Gallons pumped — total over recorded days (n=" + mor.gallons.n + ")", mor.gallons.n ? fmtNum(mor.gallons.total) : ""]);
    return csvDocument(rows);
  }

  function buildCcrCSV(data, system, sample) {
    var rows = [];
    sampleRow(rows, sample);
    rows.push(["System", "Reporting year", "Contaminant", "MCL / MRDL", "MCLG / MRDLG", "Level detected", "Range", "Violation (Y/N/blank = not verified)", "Likely source"]);
    data.ccrRows.filter(function (r) { return r.systemId === system.id; }).slice().sort(function (a, b) {
      if (a.year !== b.year) return b.year - a.year;
      return a.contaminant < b.contaminant ? -1 : 1;
    }).forEach(function (r) {
      rows.push([system.name, r.year, r.contaminant, r.mcl, r.mclg, r.level, r.range, r.violation, r.source]);
    });
    return csvDocument(rows);
  }

  /* ------------------------------------------------------------------ */
  /* 13. In-memory sample data (never persisted)                         */
  /* ------------------------------------------------------------------ */

  function buildDemoData(today) {
    today = today || todayISO();
    var cy = Number(today.slice(0, 4));
    var curMonth = today.slice(0, 7);
    var prevMonth = addMonthsISO(curMonth + "-01", -1).slice(0, 7);
    var todayDay = Number(today.slice(8, 10));
    var ts = nowIso();
    var sysId = "sys_demo";

    var system = {
      id: sysId,
      name: "Cedar Ridge Mobile Home Park (Sample)",
      pwsId: "SAMPLE-PWS-ID",
      state: "OH",
      type: "CWS",
      population: 64,
      source: "GW",
      disinfected: true,
      contact: "Sample Operator (demo only)",
      phone: "",
      notes: "Fictional sample system used only to show how TapProof works. Not a real public water system.",
      targets: defaultTargets(),
      deadlines: defaultDeadlines(),
      createdAt: ts,
      updatedAt: ts
    };

    function mkSample(id, analyte, name, frequency, lastCollected, result, value, unit, labName, sampleId, notes) {
      return {
        id: id, systemId: sysId, analyte: analyte, name: name, frequency: frequency, customMonths: 0,
        reducedApproved: false, scheduleRef: "",
        lastCollected: lastCollected, nextDueOverride: "",
        labName: labName, sampleId: sampleId, result: result, value: value, unit: unit, notes: notes || "",
        createdAt: ts, updatedAt: ts
      };
    }

    var samples = [
      mkSample("smp_demo1", "total_coliform", "Total Coliform (RTCR)", "monthly", addDaysISO(today, -28), "pending", "", "", "Sample Regional Lab", "TC-0412", "Routine monthly sample — result not back yet."),
      mkSample("smp_demo2", "nitrate", "Nitrate", "annual", addDaysISO(today, -200), "pass", "1.2", "mg/L as N", "Sample Regional Lab", "NO3-0087", ""),
      mkSample("smp_demo3", "lead_copper", "Lead & Copper", "semiannual", addMonthsISO(today, -7), "pass", "4", "µg/L", "Sample Regional Lab", "PB-2210", "Sample data only. Semiannual frequency is the standard lead & copper schedule — reduced monitoring needs state approval."),
      mkSample("smp_demo4", "disinfectant", "Disinfectant Residual", "monthly", addDaysISO(today, -10), "pass", "0.6", "mg/L", "", "", ""),
      mkSample("smp_demo5", "dbp", "Disinfection Byproducts (TTHM / HAA5)", "quarterly", addDaysISO(today, -40), "fail", "82", "µg/L", "Sample Regional Lab", "TTHM-0155", "Recorded as a failing result in this sample data to show the Action needed label.")
    ];

    var results = [];
    samples.forEach(function (s, i) {
      if (s.result === "pending") return;
      results.push({
        id: "res_demo" + (i + 1), systemId: sysId, sampleId: s.id, analyte: s.analyte, name: s.name,
        collectedDate: s.lastCollected, result: s.result, value: s.value, unit: s.unit,
        labName: s.labName, labSampleId: s.sampleId, notes: "", recordedAt: ts
      });
    });

    function mkDayLog(ym, d, freeCl, totalCl, ph, turbidity, gallons, collector, notes) {
      return {
        id: "log_demo_" + ym.replace("-", "") + "_" + pad2(d),
        systemId: sysId,
        date: ym + "-" + pad2(d),
        freeCl: freeCl, totalCl: totalCl, ph: ph, turbidity: turbidity, gallons: gallons,
        collector: collector, notes: notes || "", enteredAt: ts, edits: []
      };
    }

    var logs = [];
    var prevDim = daysInMonth(Number(prevMonth.slice(0, 4)), Number(prevMonth.slice(5, 7)));
    for (var d = 1; d <= prevDim; d++) {
      var fclP = d === 9 ? "0.1" : (0.4 + (d % 5) * 0.1).toFixed(1);
      var tclP = d === 9 ? "0.3" : (Number(fclP) + 0.2).toFixed(1);
      var phP = d === 17 ? "8.7" : (7.2 + (d % 4) * 0.1).toFixed(1);
      var turbP = d % 4 === 0 ? "" : (0.05 + (d % 3) * 0.05).toFixed(2);
      logs.push(mkDayLog(prevMonth, d, fclP, tclP, phP, turbP, String(3800 + d * 37), "S.D.", d === 9 ? "Sample data: low chlorine reading example." : ""));
    }
    for (var d2 = 1; d2 <= todayDay; d2++) {
      if (todayDay >= 2 && d2 === todayDay - 1) continue; // one deliberate missing day
      var fcl = (0.4 + (d2 % 5) * 0.1).toFixed(1);
      var tcl = (Number(fcl) + 0.2).toFixed(1);
      var ph = (7.2 + (d2 % 4) * 0.1).toFixed(1);
      var turb = d2 % 4 === 0 ? "" : (0.05 + (d2 % 3) * 0.05).toFixed(2);
      logs.push(mkDayLog(curMonth, d2, fcl, tcl, ph, turb, String(3800 + d2 * 37), "S.D.", ""));
    }

    var ccrYear = cy - 1;
    function mkRow(id, contaminant, mcl, mclg, level, range, violation, source) {
      return { id: id, systemId: sysId, year: ccrYear, contaminant: contaminant, mcl: mcl, mclg: mclg, level: level, range: range, violation: violation, source: source };
    }
    var ccrRows = [
      mkRow("ccr_demo1", "Nitrate", "10 mg/L as N", "10 mg/L as N", "1.2 mg/L as N", "n.d. – 1.2", "N", "Runoff from fertilizer use; leaching from septic tanks, sewage; erosion of natural deposits"),
      mkRow("ccr_demo2", "Lead", "AL 0.015 mg/L", "0", "90th percentile 0.004 mg/L (0 of 5 sites above AL)", "n.d. – 0.006", "N", "Corrosion of household plumbing systems; erosion of natural deposits"),
      mkRow("ccr_demo3", "Total Trihalomethanes (TTHM)", "80 µg/L", "N/A", "LRAA 41 µg/L", "18 – 41", "N", "By-product of drinking water chlorination"),
      mkRow("ccr_demo4", "Chlorine (disinfectant residual)", "MRDL 4.0 mg/L", "MRDLG 4.0 mg/L", "0.6 mg/L", "0.1 – 1.1", "N", "Water additive used to control microbes")
    ];

    return {
      schema: SCHEMA_VERSION,
      rev: "sample",
      savedAt: "",
      activeSystemId: sysId,
      acceptedTermsAt: "",
      termsVersion: "",
      lastBackupAt: "",
      systems: [system],
      samples: samples,
      results: results,
      logs: logs,
      ccrRows: ccrRows,
      ccrStatus: [],
      pro: emptyPro()
    };
  }

  /* ------------------------------------------------------------------ */
  /* 14. App state, persistent storage, chrome                           */
  /* ------------------------------------------------------------------ */

  var state = freshState();
  var ui = {
    tab: "dashboard",
    isDemo: false,
    realState: null,
    logMonth: "",
    morMonth: "",
    ccrYear: 0,
    confirmCb: null,
    printReady: false,
    editingSystemId: null,
    editingSampleId: null,
    editingLogId: null,
    editingCcrRowId: null,
    licenseBusy: false,
    lastDay: "",
    lastFocus: null
  };
  var persist = {
    lastSavedRaw: null,
    conflict: false,
    failed: false,
    savedError: "",
    blocked: false,
    corrupt: false,
    corruptDetail: ""
  };

  function loadInitialState() {
    var raw;
    try { raw = window.localStorage.getItem(STORAGE_KEY); }
    catch (e) { persist.blocked = true; persist.lastSavedRaw = null; return freshState(); }
    if (raw === null || raw === undefined) { persist.lastSavedRaw = null; return freshState(); }
    var parsed;
    try { parsed = JSON.parse(raw); }
    catch (e2) { persist.corrupt = true; persist.corruptDetail = "The saved data in this browser is not valid JSON, so it could not be read."; return null; }
    var res = validateData(parsed);
    if (!res.ok) { persist.corrupt = true; persist.corruptDetail = "The saved data did not pass validation: " + res.error; return null; }
    persist.lastSavedRaw = raw;
    return res.data;
  }

  /**
   * Writes the whole state to localStorage.
   * Refuses to save (and raises a banner) when another tab changed the file,
   * when storage is blocked/full, when the saved data was unreadable, or when
   * the snapshot would not pass the same validation used on load.
   * Demo mode never reaches localStorage.
   */
  function persistState() {
    if (ui.isDemo) return false;
    if (persist.corrupt || persist.blocked || persist.conflict) return false;
    var nextRev = makeRev();
    var snapshot = Object.assign({}, state, { rev: nextRev, savedAt: nowIso() });
    // Self-check: never write something that could not be read back.
    var check = validateData(snapshot);
    if (!check.ok) {
      persist.failed = true;
      persist.savedError = check.error;
      return false;
    }
    var raw;
    try { raw = JSON.stringify(snapshot); }
    catch (e) { persist.failed = true; persist.savedError = "The data could not be prepared for saving."; return false; }
    var cur;
    try { cur = window.localStorage.getItem(STORAGE_KEY); }
    catch (e2) { persist.blocked = true; return false; }
    if (cur !== persist.lastSavedRaw) { persist.conflict = true; return false; }
    try { window.localStorage.setItem(STORAGE_KEY, raw); }
    catch (e3) { persist.failed = true; persist.savedError = "Browser storage is full or blocked."; return false; }
    persist.lastSavedRaw = raw;
    persist.failed = false;
    persist.savedError = "";
    state.rev = nextRev;
    state.savedAt = snapshot.savedAt;
    return true;
  }

  /** Persist and return whether the write actually succeeded. */
  function commit() {
    return persistState();
  }

  /** Honest save feedback: never says "saved" unless the write really happened. */
  function notifySaved(ok, okMessage) {
    if (ui.isDemo) { toast("Sample data only — not saved to your browser.", ""); return; }
    if (ok) { toast(okMessage, "ok"); return; }
    if (persist.conflict) { toast("NOT SAVED — this file was changed in another tab. Download this tab's backup, then reload.", "error"); return; }
    if (persist.blocked) { toast("NOT SAVED — this browser is blocking local storage. Download a backup now.", "error"); return; }
    if (persist.failed && persist.savedError) { toast("NOT SAVED to this browser: " + persist.savedError + " Download a backup now.", "error"); return; }
    toast("NOT SAVED to this browser. Download a backup now.", "error");
  }

  /* ------------------------------------------------------------------ */
  /* 15. Chrome (banners, plan pill, support links)                      */
  /* ------------------------------------------------------------------ */

  function updateCfgText() {
    $$("[data-cfg]").forEach(function (el) {
      var key = el.getAttribute("data-cfg");
      if (key === "price-monthly") el.textContent = String(CFG.priceMonthlyUsd);
      else if (key === "price-annual") el.textContent = String(CFG.priceAnnualUsd);
      else if (key === "refund-days") el.textContent = String(CFG.refundDays);
      else if (key === "rules-checked") el.textContent = RULES_CHECKED;
    });
  }

  function updateSupportLinks() {
    var mail = CFG.supportEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(CFG.supportEmail) ? CFG.supportEmail : "";
    ["#link-support-help", "#link-support-footer", "#link-support-card", "#link-support-terms"].forEach(function (sel) {
      var a = $(sel);
      if (!a) return;
      if (mail) { a.href = "mailto:" + mail; a.textContent = mail; }
      else { a.href = "#"; a.textContent = "support email not configured"; }
    });
  }

  function updateChrome() {
    var pill = $("#plan-pill");
    if (pill) {
      var pro = isPro(state);
      pill.textContent = pro ? "Pro" : "Free plan";
      pill.className = "plan-pill" + (pro ? " pro" : "");
      pill.title = pro ? "Pro is active on this browser — click to manage" : "Free plan on this browser — click to see TapProof Pro";
    }

    var demoBanner = $("#demo-banner");
    if (demoBanner) demoBanner.hidden = !ui.isDemo;

    var conflictBanner = $("#conflict-banner");
    if (conflictBanner) conflictBanner.hidden = !(persist.conflict && !ui.isDemo);

    var saveBanner = $("#save-banner");
    if (saveBanner) saveBanner.hidden = !((persist.failed || persist.blocked) && !ui.isDemo && !persist.corrupt);
    var saveText = $("#save-banner-text");
    if (saveText) {
      if (persist.blocked) saveText.textContent = "This browser is blocking local storage. TapProof is working in memory only — your records will be lost when this tab closes. Allow site data for this page, or download a backup before closing.";
      else if (persist.failed && persist.savedError) saveText.textContent = "Changes could not be saved to this browser's storage (" + persist.savedError + "). Your latest changes exist only in this tab until space is freed or you download a backup.";
      else saveText.textContent = "Changes could not be saved to this browser's storage (it may be full or blocked). Your latest changes exist only in this tab until space is freed or you download a backup.";
    }
    var retryBtn = $("#btn-save-banner-retry");
    if (retryBtn) retryBtn.hidden = !!persist.blocked;

    var corruptPanel = $("#corrupt-panel");
    if (corruptPanel) corruptPanel.hidden = !persist.corrupt;
    if (persist.corrupt) {
      var detail = $("#corrupt-detail");
      if (detail) detail.textContent = persist.corruptDetail || "The saved data could not be read.";
      var mainEl = $("#main");
      if (mainEl) mainEl.hidden = true;
    } else {
      var mainEl2 = $("#main");
      if (mainEl2) mainEl2.hidden = false;
    }
  }

  function renderAll() {
    updateCfgText();
    updateSupportLinks();
    updateChrome();
    if (persist.corrupt) return;

    var today = todayISO();
    ui.lastDay = today;
    if (!isMonthString(ui.logMonth)) ui.logMonth = today.slice(0, 7);
    if (!isMonthString(ui.morMonth)) ui.morMonth = today.slice(0, 7);
    var cy = Number(today.slice(0, 4));
    if (!isFinite(ui.ccrYear) || ui.ccrYear < 2000 || ui.ccrYear > 2100) ui.ccrYear = cy - 1;

    $$(".tab").forEach(function (btn) {
      btn.setAttribute("aria-selected", btn.getAttribute("data-tab") === ui.tab ? "true" : "false");
    });
    $$(".tab-panel").forEach(function (panel) {
      panel.hidden = panel.id !== "panel-" + ui.tab;
    });

    var lm = $("#log-month");
    if (lm) lm.value = ui.logMonth;
    var mm = $("#mor-month");
    if (mm) mm.value = ui.morMonth;

    if (ui.tab === "dashboard") renderDashboard();
    else if (ui.tab === "samples") renderSamples();
    else if (ui.tab === "log") renderLog();
    else if (ui.tab === "mor") renderMor();
    else if (ui.tab === "ccr") renderCcr();
    else if (ui.tab === "systems") renderSystems();
    else if (ui.tab === "backup") renderBackup();
    else if (ui.tab === "help") renderHelp();
  }

  function showTab(tab) { ui.tab = tab; renderAll(); }

  /* ------------------------------------------------------------------ */
  /* 16. Shared render helpers                                           */
  /* ------------------------------------------------------------------ */

  function statusBadge(statusKey) {
    var meta = STATUS[statusKey] || STATUS["on-schedule"];
    return h("span", { class: "badge badge-" + meta.tone }, meta.label);
  }

  function alertBox(kind, title, lines, id) {
    var kids = [h("strong", { text: title })];
    if (lines && lines.length) kids.push(h("ul", {}, lines.map(function (t) { return h("li", { text: t }); })));
    return h("div", { class: "alert alert-" + kind, id: id || null }, kids);
  }

  function noSystemCard(message) {
    return h("div", { class: "card empty-state" }, [
      h("h2", { text: "No water system yet" }),
      h("p", { text: message }),
      h("div", { class: "btn-row" }, [
        h("button", { class: "btn btn-primary", type: "button", on: { click: function () { addSystemOrGate(); } } }, "Add water system"),
        h("button", { class: "btn", type: "button", on: { click: function () { enterDemo(); } } }, "View sample data")
      ])
    ]);
  }

  function readOnlyNotice(sys) {
    return h("div", { class: "alert alert-info", id: "readonly-notice" }, [
      h("strong", { text: "Read-only on the Free plan" }),
      h("p", { text: sys.name + " is stored in this file and stays viewable, exportable and printable. Adding or editing records for a second system needs Pro — the Free plan includes 1 water system in full." })
    ]);
  }

  function systemFactsItems(sys) {
    return [
      ["PWS ID", sys.pwsId || "—"],
      ["State", (STATE_CODES[sys.state] || sys.state) + " (" + sys.state + ")"],
      ["System type", SYSTEM_TYPES[sys.type]],
      ["Population served", String(sys.population)],
      ["Primary source", SOURCES[sys.source]],
      ["Disinfection", sys.disinfected === false ? "No disinfection (chlorine readings optional)" : "Disinfected (chlorine readings expected)"],
      ["Primary contact / operator", sys.contact || "—"],
      ["Phone", sys.phone || "—"]
    ];
  }

  function surfaceWaterWarning(sys, id) {
    if (!sys || sys.source !== "SW") return null;
    return alertBox("warn", "Surface water system — outside this worksheet's defaults", [
      "Filtration-related turbidity limits (for example 0.3 NTU 95th percentile for conventional filtration) and multiple readings per day are not modelled by TapProof. The 1.0 NTU default turbidity warning is a groundwater-style starting point, not a surface water limit.",
      "Groundwater under the influence of surface water (GWUDI) and purchased water are not modelled either. Verify limits, treatment requirements and reporting with your state drinking water agency."
    ], id || "sw-warning");
  }

  /* ------------------------------------------------------------------ */
  /* 17. Dashboard                                                       */
  /* ------------------------------------------------------------------ */

  function ccrYearsForSystem(sys) {
    var cy = Number(todayISO().slice(0, 4));
    var years = {};
    years[cy - 1] = true;
    state.ccrRows.forEach(function (r) { if (r.systemId === sys.id) years[r.year] = true; });
    state.ccrStatus.forEach(function (r) { if (r.systemId === sys.id) years[r.year] = true; });
    state.results.forEach(function (r) { if (r.systemId === sys.id && r.collectedDate) years[Number(r.collectedDate.slice(0, 4))] = true; });
    return Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
  }

  function ccrAlertItems(sys, today) {
    var out = { action: [], info: [] };
    if (sys.type !== "CWS") return out;
    ccrYearsForSystem(sys).forEach(function (year) {
      var rec = findCcrStatus(state, sys.id, year);
      var dts = ccrDates(sys, year);
      var dlv = ccrDeadlineInfo(today, dts.delivery, rec ? rec.deliveredOn : "");
      var cert = ccrDeadlineInfo(today, dts.cert, rec ? rec.certifiedOn : "");
      if (dlv.state === "passed") out.action.push("CCR draft (" + year + " report): delivery date " + fmtDate(dts.delivery) + " passed " + (-dlv.days) + " day(s) ago and no delivery date is recorded. Verify the deadline and requirements with your state.");
      else if (dlv.state === "upcoming" && dlv.days <= 90) out.info.push("CCR draft (" + year + " report): delivery date " + fmtDate(dts.delivery) + " is " + dlv.days + " day(s) away.");
      if (cert.state === "passed") out.action.push("CCR draft (" + year + " report): certification date " + fmtDate(dts.cert) + " passed " + (-cert.days) + " day(s) ago and no certification date is recorded. Verify the deadline and requirements with your state.");
      else if (cert.state === "upcoming" && cert.days <= 90) out.info.push("CCR draft (" + year + " report): certification date " + fmtDate(dts.cert) + " is " + cert.days + " day(s) away.");
    });
    return out;
  }

  function renderDashboard() {
    var root = $("#dash-body");
    if (!root) return;
    clearNode(root);
    var sys = activeSystem(state);
    if (!sys) {
      root.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "Start with your water system" }),
        h("p", { text: "TapProof keeps one water system's sampling schedule, daily chlorine and pH log, monthly operating report worksheet and a draft Consumer Confidence Report worksheet — all in this browser, with no account." }),
        h("div", { class: "steps" }, [
          h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 1" }), h("h3", { text: "Water system" }), h("p", { text: "Name, PWS ID, state, type, population, source and your alert thresholds." })]),
          h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 2" }), h("h3", { text: "Sampling schedule" }), h("p", { text: "Recurring samples with last collected and next due dates, results and .ics reminders." })]),
          h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 3" }), h("h3", { text: "Daily log & MOR" }), h("p", { text: "Chlorine and pH readings, threshold flags, and a month summary for your state MOR form." })]),
          h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 4" }), h("h3", { text: "CCR draft" }), h("p", { text: "Contaminant rows and delivery / certification dates, printed as a stamped DRAFT worksheet." })])
        ]),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-primary", type: "button", id: "btn-onboard-add", on: { click: function () { addSystemOrGate(); } } }, "Add your water system"),
          h("button", { class: "btn", type: "button", id: "btn-onboard-demo", on: { click: function () { enterDemo(); } } }, "View sample data first")
        ]),
        h("p", { class: "hint", id: "onboard-notice", text: "TapProof is a worksheet and reminder aid only. It is not a certified water operator, accredited lab, or legal/compliance advisor, and it does not decide whether your system is in compliance. State primacy agency rules override federal defaults — verify all limits, deadlines and submissions with your state drinking water agency and certified lab reports." })
      ]));
      return;
    }

    var today = todayISO();
    var samples = samplesOf(state, sys.id);
    var counts = sampleCounts(samples, today);
    var month = today.slice(0, 7);
    var mor = computeMor(sys, state.logs, month, today);

    root.appendChild(h("p", { class: "hint", id: "dash-asof", text: "Status calculated as of " + fmtDateLong(today) + " — based only on the dates and values entered." }));

    /* Stat strip */
    root.appendChild(h("div", { class: "stat-strip", id: "dash-stats" }, [
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "On schedule" }), h("span", { class: "stat-value", text: String(counts["on-schedule"]) }), h("span", { class: "stat-sub", text: "next due > 14 days" })]),
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "Due soon" }), h("span", { class: "stat-value" + (counts["due-soon"] ? " warn" : ""), text: String(counts["due-soon"]) }), h("span", { class: "stat-sub", text: "next due within 14 days" })]),
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "Overdue" }), h("span", { class: "stat-value" + (counts.overdue ? " danger" : ""), text: String(counts.overdue) }), h("span", { class: "stat-sub", text: "date passed or no date" })]),
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "Action needed" }), h("span", { class: "stat-value" + (counts.action ? " danger" : ""), text: String(counts.action) }), h("span", { class: "stat-sub", text: "fail result or preset MCL reminder" })]),
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "Result outstanding" }), h("span", { class: "stat-value" + (counts.outstanding ? " warn" : ""), text: String(counts.outstanding) }), h("span", { class: "stat-sub", text: "pending > 30 days" })]),
      h("div", { class: "stat" }, [h("span", { class: "stat-label", text: "Daily log · " + monthShort(month) }), h("span", { class: "stat-value" + (mor.missingDays ? " warn" : ""), text: mor.recorded + " / " + mor.elapsed + " days" }), h("span", { class: "stat-sub", text: mor.missingDays ? mor.missingDays + " day(s) with no entry" : "no missing days recorded" })])
    ]));

    /* Alerts */
    var actionItems = [], overdueItems = [], soonItems = [], outstandingItems = [], infoItems = [];
    samples.forEach(function (s) {
      var st = sampleStatus(s, today);
      if (st === "action") actionItems.push(sampleAlertText(s, today));
      else if (st === "overdue") overdueItems.push(sampleAlertText(s, today));
      else if (st === "due-soon") soonItems.push(sampleAlertText(s, today));
      else if (st === "outstanding") outstandingItems.push(sampleAlertText(s, today));
      var late = lateDays(s);
      if (late > 0) infoItems.push(s.name + ": last collected date is " + late + " day(s) after the prior due date (" + fmtDate(priorDueDate(s)) + ") — a period may have been missed; confirm the missed period with your state.");
    });
    if (actionItems.length) root.appendChild(alertBox("danger", "Action needed — recorded result or preset MCL reminder", actionItems, "dash-action-alert"));
    if (outstandingItems.length) root.appendChild(alertBox("warn", "Result outstanding — pending more than 30 days", outstandingItems, "dash-outstanding-alert"));
    if (overdueItems.length) root.appendChild(alertBox("warn", "Overdue sample dates", overdueItems, "dash-overdue-alert"));
    if (soonItems.length) root.appendChild(alertBox("info", "Due within 14 days", soonItems, "dash-soon-alert"));

    if (!samples.length) infoItems.push("No sampling schedule has been entered yet. Add your recurring samples to see due dates here.");
    if (mor.elapsed > 0 && mor.recorded === 0) infoItems.push("No daily log entries recorded for " + monthLabel(month) + " yet (" + mor.elapsed + " elapsed day(s)).");
    else if (mor.missingDays > 0) infoItems.push("Daily log incomplete for " + monthLabel(month) + ": " + mor.missingDays + " of " + mor.elapsed + " elapsed day(s) have no entry (" + missingDatesShort(mor) + "). Missing days are never averaged as zero.");
    if (mor.flaggedDays.length) infoItems.push(mor.flaggedDays.length + " daily log entr" + (mor.flaggedDays.length === 1 ? "y is" : "ies are") + " outside your alert thresholds for " + monthLabel(month) + ". A flag is a prompt to check, not a violation finding.");

    var cc = ccrAlertItems(sys, today);
    var ccrActionItems = cc.action;
    cc.info.forEach(function (t) { infoItems.push(t); });

    if (ccrActionItems.length) root.appendChild(alertBox("danger", "CCR dates to check", ccrActionItems, "dash-ccr-alert"));
    if (infoItems.length) root.appendChild(alertBox("warn", "Check these items", infoItems, "dash-info-alert"));
    if (!actionItems.length && !ccrActionItems.length && !outstandingItems.length && !overdueItems.length && !soonItems.length && !infoItems.length) {
      root.appendChild(h("div", { class: "notice", id: "dash-nothing-flagged", text: "Nothing flagged from the dates and results you entered. This is not a compliance determination — verify deadlines with your state." }));
    }

    var sw = surfaceWaterWarning(sys, "sw-warning-dash");
    if (sw) root.appendChild(sw);

    /* Backup reminder */
    var lastB = state.lastBackupAt ? state.lastBackupAt.slice(0, 10) : "";
    if (!lastB || !isISODate(lastB)) {
      root.appendChild(h("div", { class: "alert alert-warn", id: "dash-backup-alert" }, [
        h("strong", { text: "No JSON backup downloaded yet" }),
        h("p", { text: "Your records live only in this browser and can be cleared without warning (for example by clearing browsing data). Download a JSON backup from the Backup tab." })
      ]));
    } else {
      var age = daysBetween(lastB, today);
      if (age > 30) {
        root.appendChild(h("div", { class: "alert alert-warn", id: "dash-backup-alert" }, [
          h("strong", { text: "Last JSON backup: " + fmtDate(lastB) + " (" + age + " days ago)" }),
          h("p", { text: "Download a fresh JSON backup from the Backup tab." })
        ]));
      }
    }

    /* Upcoming dates */
    var evs = collectIcsEvents(state, sys, today);
    var upCard = h("div", { class: "card" }, [
      h("h2", { text: "Upcoming dates" }),
      h("p", { class: "hint", text: "From your sample entries (every due date in the next 12 months), the editable MOR due day and (for community water systems) the editable CCR dates. Overdue samples stay at the top as OVERDUE. These are worksheet reminders, not an official deadline list — verify with your state." })
    ]);
    if (!evs.length) {
      upCard.appendChild(h("p", { text: "No upcoming dates yet. Add a sample with a collection date (or a next due date) to see reminders." }));
    } else {
      var tb = h("tbody", {}, evs.slice(0, 14).map(function (ev) {
        var diff = daysBetween(today, ev.date);
        var overdue = ev.kind === "sample-overdue";
        return h("tr", { class: overdue ? "row-danger" : "" }, [
          h("td", { class: "nowrap", text: overdue ? "OVERDUE" : fmtDate(ev.date) }),
          h("td", { class: "nowrap", text: overdue ? "since " + fmtDate(ev.overdueSince) : (diff === 0 ? "today" : "in " + diff + " day(s)") }),
          h("td", { text: ev.summary })
        ]);
      }));
      upCard.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "data-table", id: "dash-upcoming" }, [
        h("thead", {}, h("tr", {}, [h("th", { scope: "col", text: "Date" }), h("th", { scope: "col", text: "When" }), h("th", { scope: "col", text: "What" })])),
        tb
      ])));
    }
    root.appendChild(upCard);

    /* System summary */
    var dl = sys.deadlines;
    var tg = sys.targets;
    var factDl = h("dl", { class: "sys-facts" }, []);
    systemFactsItems(sys).forEach(function (pair) {
      factDl.appendChild(h("div", {}, [h("dt", { text: pair[0] }), h("dd", { text: pair[1] })]));
    });
    root.appendChild(h("div", { class: "card sys-card" }, [
      h("div", { class: "sys-head" }, [
        h("div", {}, [
          h("h2", { class: "sys-title" }, [sys.name, h("span", { class: "badge badge-neutral", text: SYSTEM_TYPE_SHORT[sys.type] })]),
          h("p", { class: "sys-meta", text: "Active water system · " + (STATE_CODES[sys.state] || sys.state) + " · " + SOURCES[sys.source] })
        ]),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-sm", type: "button", id: "btn-dash-edit-system", on: { click: function () { openSystemModal(sys.id); } } }, "Edit system details")
        ])
      ]),
      factDl,
      h("p", { class: "sys-targets", text: "Editable alert thresholds: Free Cl " + fmtNum(tg.freeClMin) + "–" + fmtNum(tg.freeClMax) + " mg/L · Total Cl " + fmtNum(tg.totalClMin) + "–" + fmtNum(tg.totalClMax) + " mg/L · pH " + fmtNum(tg.phMin) + "–" + fmtNum(tg.phMax) + " · Turbidity " + (tg.turbidityMax === "" ? "flag off" : "warn above " + fmtNum(tg.turbidityMax) + " NTU") + "." }),
      h("p", { class: "sys-targets", text: "Editable deadline defaults: CCR delivery " + dl.ccrDelivery + " · CCR certification " + dl.ccrCert + " (of the year after the reporting year) · MOR due day " + dl.morDueDay + " of the following month. Starting points only — verify with your state." }),
      sys.notes ? h("p", { class: "sys-targets", text: "Notes: " + sys.notes }) : null
    ]));
  }

  function missingDatesShort(mor) {
    var parts = mor.missingDates.slice(0, 8).map(function (iso) { return String(Number(iso.slice(8, 10))); });
    var more = mor.missingDates.length > 8 ? " +" + (mor.missingDates.length - 8) + " more" : "";
    return parts.join(", ") + more;
  }

  /* ------------------------------------------------------------------ */
  /* 18. Sampling schedule                                               */
  /* ------------------------------------------------------------------ */

  function renderSamples() {
    var root = $("#samples-body");
    if (!root) return;
    clearNode(root);
    var sys = activeSystem(state);
    if (!sys) { root.appendChild(noSystemCard("Add your water system first, then add the samples you need to track.")); return; }
    var locked = systemLocked(state, sys);
    var today = todayISO();
    var list = samplesOf(state, sys.id).slice();
    list.sort(function (a, b) {
      var da = nextDueDate(a), db = nextDueDate(b);
      if (!da && !db) return a.name < b.name ? -1 : 1;
      if (!da) return 1;
      if (!db) return -1;
      if (da !== db) return da < db ? -1 : 1;
      return a.name < b.name ? -1 : 1;
    });

    root.appendChild(h("div", { class: "notice", id: "samples-legend", text: "Status labels describe only the dates and values you entered — they are not a compliance determination. Next due = last collected + the frequency you chose (or a manual override). Frequencies are not pre-filled: use the interval on your state monitoring schedule. “Due soon” is a fixed 14-day reminder window in this app, not a regulatory deadline." }));
    if (locked) root.appendChild(readOnlyNotice(sys));

    if (!list.length) {
      root.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No sample requirements yet" }),
        h("p", { text: "Add each recurring sample you track (for example total coliform, nitrate, lead & copper, disinfectant residual). Choose the frequency from your state monitoring schedule — TapProof does not pre-select one. A 3-year (reduced) interval needs your state's written approval." }),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-primary", type: "button", id: "btn-samples-empty-add", on: { click: function () { openSampleModal(null); } } }, locked ? "Adding records needs Pro" : "Add sample requirement")
        ])
      ]));
      return;
    }

    var tbody = h("tbody", {}, list.map(function (s) {
      var st = sampleStatus(s, today);
      var due = nextDueDate(s);
      var dueSub = s.nextDueOverride ? "manual override" : (s.lastCollected ? "last + " + freqText(s).toLowerCase().replace(" (every 3 months)", "").replace(" (every 6 months)", "").replace(" (every 12 months)", "").replace(" (reduced)", "") : "no date");
      if (s.nextDueOverride && s.lastCollected && freqMonths(s) > 0) {
        var calc = addMonthsISO(s.lastCollected, freqMonths(s));
        if (s.nextDueOverride > calc) dueSub = "manual override later than calculated (" + fmtDate(calc) + ")";
      }
      var nHist = resultsForSample(state, s.id).length;
      var exceed = presetExceedance(s);
      var late = lateDays(s);
      return h("tr", { "data-sample-id": s.id }, [
        h("td", {}, [
          h("strong", { text: s.name }),
          h("span", { class: "cell-sub", text: (ANALYTE_MAP[s.analyte] ? ANALYTE_MAP[s.analyte].label : s.analyte) + (s.scheduleRef ? " · state ref: " + s.scheduleRef : "") + (s.notes ? " · " + s.notes : "") })
        ]),
        h("td", { class: "nowrap", text: freqText(s) }),
        h("td", { class: "nowrap" }, [
          s.lastCollected ? fmtDate(s.lastCollected) : "—",
          late > 0 ? h("span", { class: "cell-sub sub-warn", text: late + " day(s) after prior due date" }) : null
        ]),
        h("td", { class: "nowrap" }, [due ? fmtDate(due) : "—", due ? h("span", { class: "cell-sub", text: dueSub }) : null]),
        h("td", { "data-status": st }, statusBadge(st)),
        h("td", {}, [
          sampleResultText(s),
          exceed ? h("span", { class: "cell-sub sub-warn", text: "At or above preset federal level — verify with your lab and state" }) : null,
          s.result !== "pending" && s.lastCollected ? h("span", { class: "cell-sub", text: "collected " + fmtDate(s.lastCollected) }) : null,
          nHist > 1 ? h("span", { class: "cell-sub", text: "Result history: " + nHist + " records kept" }) : null
        ]),
        h("td", {}, [s.labName || "—", s.sampleId ? h("span", { class: "cell-sub", text: "ID: " + s.sampleId }) : null]),
        h("td", { class: "actions-cell" }, [
          locked
            ? h("span", { class: "cell-sub", text: "Read-only" })
            : [h("button", { class: "row-btn", type: "button", "data-action": "edit-sample", "data-id": s.id, on: { click: function () { openSampleModal(s.id); } } }, "Edit"),
               " ",
               h("button", { class: "row-btn remove", type: "button", "data-action": "delete-sample", "data-id": s.id, on: { click: function () { confirmDeleteSample(s.id); } } }, "Delete")]
        ])
      ]);
    }));

    root.appendChild(h("div", { class: "card table-card" }, [
      h("div", { class: "table-scroll" }, h("table", { class: "data-table", id: "samples-table" }, [
        h("thead", {}, h("tr", {}, [
          h("th", { scope: "col", text: "Sample / analyte" }),
          h("th", { scope: "col", text: "Frequency" }),
          h("th", { scope: "col", text: "Last collected" }),
          h("th", { scope: "col", text: "Next due" }),
          h("th", { scope: "col", text: "Status" }),
          h("th", { scope: "col", text: "Result" }),
          h("th", { scope: "col", text: "Lab / sample ID" }),
          h("th", { scope: "col", class: "actions-cell", text: "Actions" })
        ])),
        tbody
      ]))
    ]));
    root.appendChild(h("p", { class: "hint", text: "Rows: " + list.length + ". Times are date-only (no clock time). TapProof does not compare values with MCLs for compliance — the only value reminders are presets for plain numeric nitrate, TTHM and lead entries. Enter results exactly as the certified lab report shows them (for example 1.20, <0.5, n.d.)." }));
    root.appendChild(h("p", { class: "hint", text: "Reminders: the .ics download lists every due date in the next 12 months, plus one OVERDUE reminder dated today for anything already past due. Some calendar apps (Google Calendar among them) ignore .ics alarms — after importing, open one event to check the alarm is there." }));
  }

  /* ------------------------------------------------------------------ */
  /* 19. Daily log                                                       */
  /* ------------------------------------------------------------------ */

  function renderLog() {
    var root = $("#log-body");
    if (!root) return;
    clearNode(root);
    var sys = activeSystem(state);
    if (!sys) { root.appendChild(noSystemCard("Add your water system first, then record daily readings.")); return; }
    var locked = systemLocked(state, sys);
    var today = todayISO();
    var month = ui.logMonth;
    var mor = computeMor(sys, state.logs, month, today);
    var tg = sys.targets;

    root.appendChild(h("div", { class: "notice", id: "log-targets", text: "Alert thresholds for " + sys.name + ": Free Cl " + fmtNum(tg.freeClMin) + "–" + fmtNum(tg.freeClMax) + " mg/L · Total Cl " + fmtNum(tg.totalClMin) + "–" + fmtNum(tg.totalClMax) + " mg/L · pH " + fmtNum(tg.phMin) + "–" + fmtNum(tg.phMax) + " · Turbidity " + (tg.turbidityMax === "" ? "flag off" : "warn above " + fmtNum(tg.turbidityMax) + " NTU") + ". Editable in the water system settings — starting points only, not regulatory limits. A flag is a prompt to check, not a violation finding." + (sys.disinfected === false ? " This system is marked as no disinfection: chlorine readings are optional." : "") }));
    if (locked) root.appendChild(readOnlyNotice(sys));

    root.appendChild(h("div", { class: "kv-grid", id: "log-stats" }, [
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days elapsed" }), h("span", { class: "kv-value", text: String(mor.elapsed) }), h("span", { class: "kv-sub", text: monthLabel(month) + " · " + mor.daysInMonth + " days in month" })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days with an entry" }), h("span", { class: "kv-value", text: String(mor.recorded) })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days with no entry" }), h("span", { class: "kv-value" + (mor.missingDays ? " danger" : ""), text: String(mor.missingDays) })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Entries outside thresholds" }), h("span", { class: "kv-value" + (mor.flaggedDays.length ? " warn" : ""), text: String(mor.flaggedDays.length) })])
    ]));

    if (mor.isFuture) root.appendChild(alertBox("info", "This month has not started yet.", []));
    if (mor.elapsed > 0 && mor.missingDays > 0) {
      root.appendChild(alertBox("warn", "Incomplete data — " + mor.missingDays + " of " + mor.elapsed + " elapsed day(s) have no entry", ["Missing dates: " + mor.missingDates.map(function (iso) { return fmtDate(iso); }).join(", ") + ".", "Missing days are never averaged as zero and never shown as all clear."]));
    }

    if (!mor.presentDates.length) {
      root.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No entries for " + monthLabel(month) }),
        h("p", { text: mor.isFuture ? "This month has not started yet." : "Record each day's readings. Enter only what was measured — blank fields (not measured) are never treated as zero." }),
        h("div", { class: "btn-row" }, [h("button", { class: "btn btn-primary", type: "button", id: "btn-log-empty-add", on: { click: function () { openLogModal(null); } } }, locked ? "Adding records needs Pro" : "Log a day")])
      ]));
      return;
    }

    var rows = mor.presentDates.map(function (iso) {
      var l = mor.byDate[iso];
      var flags = rangeFlags(sys, l);
      var flagCell = flags.length
        ? flags.map(function (f) { return h("span", { class: "flag" + (f.indexOf("Free chlorine above total") === 0 ? " flag-danger" : "") }, f); })
        : h("span", { class: "badge badge-neutral" }, "No flag from your settings");
      var edits = l.edits ? l.edits.length : 0;
      return h("tr", { "data-log-id": l.id, "data-date": iso }, [
        h("td", { class: "nowrap" }, [fmtDate(iso) + " (" + dayName(iso) + ")", edits ? h("span", { class: "cell-sub", text: "edited ×" + edits }) : null]),
        h("td", { class: "num", text: l.freeCl === "" ? "—" : l.freeCl }),
        h("td", { class: "num", text: l.totalCl === "" ? "—" : l.totalCl }),
        h("td", { class: "num", text: l.ph === "" ? "—" : l.ph }),
        h("td", { class: "num", text: l.turbidity === "" ? "—" : l.turbidity }),
        h("td", { class: "num", text: l.gallons === "" ? "—" : l.gallons }),
        h("td", { class: "nowrap", text: l.collector }),
        h("td", {}, flagCell),
        h("td", { text: l.notes || "—" }),
        h("td", { class: "actions-cell" }, locked
          ? h("span", { class: "cell-sub", text: "Read-only" })
          : [h("button", { class: "row-btn", type: "button", "data-action": "edit-log", "data-id": l.id, on: { click: function () { openLogModal(l.id); } } }, "Edit"),
             " ",
             h("button", { class: "row-btn remove", type: "button", "data-action": "delete-log", "data-id": l.id, on: { click: function () { confirmDeleteLog(l.id); } } }, "Delete")])
      ]);
    });

    root.appendChild(h("div", { class: "card table-card" }, [
      h("div", { class: "table-scroll" }, h("table", { class: "data-table", id: "log-table" }, [
        h("thead", {}, h("tr", {}, [
          h("th", { scope: "col", text: "Date" }),
          h("th", { scope: "col", class: "num", text: "Free Cl (mg/L)" }),
          h("th", { scope: "col", class: "num", text: "Total Cl (mg/L)" }),
          h("th", { scope: "col", class: "num", text: "pH" }),
          h("th", { scope: "col", class: "num", text: "Turbidity (NTU)" }),
          h("th", { scope: "col", class: "num", text: "Gallons" }),
          h("th", { scope: "col", text: "Collector" }),
          h("th", { scope: "col", text: "Threshold flag" }),
          h("th", { scope: "col", text: "Notes" }),
          h("th", { scope: "col", class: "actions-cell", text: "Actions" })
        ])),
        h("tbody", {}, rows)
      ]))
    ]));
    root.appendChild(h("p", { class: "hint", text: "Showing " + mor.recorded + " recorded day(s) for " + monthLabel(month) + ". Blank fields (not measured) are shown as — and excluded from averages. “No flag from your settings” only means the values are inside your editable thresholds — it is not a compliance statement. Edited entries keep the earlier values in their edit history." }));
  }

  /* ------------------------------------------------------------------ */
  /* 20. MOR worksheet                                                   */
  /* ------------------------------------------------------------------ */

  function statValueText(stat, kind) {
    if (!stat.n) return "—";
    if (kind === "min") return fmtNum(stat.min);
    if (kind === "max") return fmtNum(stat.max);
    return fmtAvg(stat.avg);
  }

  function renderMor() {
    var root = $("#mor-body");
    if (!root) return;
    clearNode(root);
    var sys = activeSystem(state);
    if (!sys) { root.appendChild(noSystemCard("Add your water system first, then build a month summary.")); return; }
    var today = todayISO();
    var month = ui.morMonth;
    var mor = computeMor(sys, state.logs, month, today);
    var due = morDueDate(sys, month);
    var dueDiff = daysBetween(today, due);

    root.appendChild(h("div", { class: "notice", id: "mor-due-note", text: "MOR worksheet for " + monthLabel(month) + " · " + sys.name + ". Worksheet due date shown: " + fmtDate(due) + " (editable default: day " + sys.deadlines.morDueDay + " of the following month; " + (dueDiff >= 0 ? "in " + dueDiff + " day(s)" : (-dueDiff) + " day(s) ago") + "). MOR is a state report — not every state requires the same form or date. Verify your state's form, due date and required fields. This is not an official form." }));

    if (mor.isFuture) root.appendChild(alertBox("info", "This month has not started yet.", ["Nothing can be summarized for a future month."]));

    if (mor.elapsed > 0 && mor.missingDays > 0) {
      root.appendChild(h("div", { class: "alert alert-warn", id: "mor-incomplete" }, [
        h("strong", { text: "Incomplete data — " + mor.missingDays + " of " + mor.elapsed + " elapsed day(s) have no entry" }),
        h("p", { text: "Missing dates: " + mor.missingDates.map(function (iso) { return fmtDate(iso); }).join(", ") + "." }),
        h("p", { text: "Missing days and blank fields are excluded from every min / max / average below — they are never counted as zero. Do not treat this summary as complete until each gap is filled or explained on your state form." })
      ]));
    }
    if (mor.elapsed > 0 && mor.recorded === 0) {
      root.appendChild(alertBox("warn", "No daily log entries recorded for " + monthLabel(month) + ".", ["There is no data to summarize. Nothing here means “all clear”."]));
    }

    root.appendChild(h("div", { class: "kv-grid", id: "mor-stats" }, [
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days in month" }), h("span", { class: "kv-value", text: String(mor.daysInMonth) })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days elapsed" }), h("span", { class: "kv-value", text: String(mor.elapsed) }), h("span", { class: "kv-sub", text: mor.isCurrent ? "through today" : (mor.isFuture ? "month not started" : "full month") })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days with an entry" }), h("span", { class: "kv-value", text: String(mor.recorded) })]),
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Days with no entry" }), h("span", { class: "kv-value" + (mor.missingDays ? " danger" : ""), text: String(mor.missingDays) }), h("span", { class: "kv-sub", text: mor.missingDays ? "missing, not zero" : "none recorded missing" })])
    ]));

    function metricRow(label, stat) {
      return h("tr", {}, [
        h("td", { text: label }),
        h("td", { class: "num", text: String(stat.n) }),
        h("td", { class: "num", text: String(mor.elapsed - stat.n) }),
        h("td", { class: "num", text: statValueText(stat, "min") }),
        h("td", { class: "num", text: statValueText(stat, "max") }),
        h("td", { class: "num", text: statValueText(stat, "avg") })
      ]);
    }

    root.appendChild(h("div", { class: "card table-card" }, [
      h("div", { class: "table-scroll" }, h("table", { class: "data-table", id: "mor-table" }, [
        h("thead", {}, h("tr", {}, [
          h("th", { scope: "col", text: "Metric (recorded readings only)" }),
          h("th", { scope: "col", class: "num", text: "Readings (n)" }),
          h("th", { scope: "col", class: "num", text: "Days blank/missing" }),
          h("th", { scope: "col", class: "num", text: "Min" }),
          h("th", { scope: "col", class: "num", text: "Max" }),
          h("th", { scope: "col", class: "num", text: "Average (3 dp)" })
        ])),
        h("tbody", {}, [
          metricRow("Free chlorine (mg/L)", mor.freeCl),
          metricRow("Total chlorine (mg/L)", mor.totalCl),
          metricRow("pH", mor.ph),
          metricRow("Turbidity (NTU, optional)", mor.turbidity)
        ])
      ]))
    ]));

    root.appendChild(h("div", { class: "card", id: "mor-gallons-card" }, [
      h("h2", { text: "Gallons pumped" }),
      h("p", { id: "mor-gallons-text", text: mor.gallons.n ? ("Total recorded: " + fmtNum(mor.gallons.total) + " gallons over " + mor.gallons.n + " day(s). Days without a gallons entry are not counted — " + (mor.recorded - mor.gallons.n) + " recorded day(s) left this field blank.") : "No gallons entries recorded for " + monthLabel(month) + ". Enter gallons pumped per day in the daily log if your state form asks for a monthly total." })
    ]));

    if (mor.flaggedDays.length) {
      var items = mor.flaggedDays.map(function (fd) {
        return fmtDate(fd.date) + " — " + fd.flags.join("; ");
      });
      root.appendChild(alertBox("warn", mor.flaggedDays.length + " recorded day(s) outside your alert thresholds", items));
      root.appendChild(h("p", { class: "hint", text: "Threshold flags compare recorded values with the editable alert thresholds in your system settings. They are not regulatory limits or violation findings." }));
    }

    root.appendChild(h("p", { class: "hint", text: "Averages are plain arithmetic means of the readings recorded for the days shown, rounded to three decimals for display. A value such as 0.195 shows as 0.195 (not 0.20) so a rounding step cannot hide a below-threshold average. The CSV export also includes the unrounded average. Round or format values as your state form requires. TapProof is a worksheet aid and does not compute or judge compliance." }));
  }

  /* ------------------------------------------------------------------ */
  /* 21. CCR draft                                                       */
  /* ------------------------------------------------------------------ */

  function ccrYearChoices(sys) {
    var cy = Number(todayISO().slice(0, 4));
    var years = {};
    [cy, cy - 1, cy - 2].forEach(function (y) { years[y] = true; });
    if (sys) {
      state.ccrRows.forEach(function (r) { if (r.systemId === sys.id) years[r.year] = true; });
      state.ccrStatus.forEach(function (r) { if (r.systemId === sys.id) years[r.year] = true; });
      state.results.forEach(function (r) { if (r.systemId === sys.id && r.collectedDate) years[Number(r.collectedDate.slice(0, 4))] = true; });
    }
    return Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
  }

  function renderCcr() {
    var root = $("#ccr-body");
    if (!root) return;
    clearNode(root);
    var today = todayISO();
    var cy = Number(today.slice(0, 4));
    var sys = activeSystem(state);
    var choices = ccrYearChoices(sys);
    if (choices.indexOf(ui.ccrYear) < 0) ui.ccrYear = cy - 1;
    var sel = $("#ccr-year");
    if (sel) {
      clearNode(sel);
      choices.forEach(function (y) {
        var suffix = y === cy - 1 ? " — most recent complete year" : (y === cy ? " — current year (not complete)" : (y > cy - 2 ? "" : " — earlier report"));
        sel.appendChild(h("option", { value: String(y), selected: y === ui.ccrYear }, String(y) + suffix));
      });
      sel.value = String(ui.ccrYear);
    }

    var delEl = $("#ccr-delivered"), certEl = $("#ccr-certified");
    if (!sys) {
      if (delEl) { delEl.value = ""; delEl.disabled = true; }
      if (certEl) { certEl.value = ""; certEl.disabled = true; }
      root.appendChild(noSystemCard("Add your water system first, then prepare a draft CCR worksheet."));
      return;
    }
    var rec = findCcrStatus(state, sys.id, ui.ccrYear);
    if (delEl) { delEl.disabled = false; delEl.value = rec ? rec.deliveredOn : ""; delEl.max = today; }
    if (certEl) { certEl.disabled = false; certEl.value = rec ? rec.certifiedOn : ""; certEl.max = today; }

    var dts = ccrDates(sys, ui.ccrYear);
    var dlv = ccrDeadlineInfo(today, dts.delivery, rec ? rec.deliveredOn : "");
    var cert = ccrDeadlineInfo(today, dts.cert, rec ? rec.certifiedOn : "");

    if (sys.type !== "CWS") {
      root.appendChild(alertBox("warn", "CCR applies to community water systems", [
        "The federal Consumer Confidence Report requirement applies to community water systems (CWS). " + sys.name + " is recorded as " + SYSTEM_TYPES[sys.type] + ".",
        "Your state may still require an annual report or similar notice — verify with your state drinking water agency before relying on this worksheet."
      ]));
    }
    if (sys.population >= 10000 && sys.type === "CWS") {
      root.appendChild(alertBox("warn", "Population 10,000 or more — second delivery may apply", [
        "Under the federal CCR rule as revised (compliance from January 1, 2027), community water systems serving 10,000 or more people must deliver the report twice a year (by July 1 and December 31). TapProof only tracks the July 1 delivery and certification — verify the second delivery requirement and date with your state drinking water agency."
      ], "ccr-biannual-warning"));
    }
    if (sys.source === "SW") root.appendChild(surfaceWaterWarning(sys, "sw-warning-ccr"));

    function dlvSub(info, dateISO, doneISO, doneLabel) {
      if (info.state === "done") {
        var late = doneISO > dateISO;
        return "Recorded: " + doneLabel + " " + fmtDate(doneISO) + (late ? " — " + daysBetween(dateISO, doneISO) + " day(s) after the editable date" : "");
      }
      if (info.state === "passed") return (-info.days) + " day(s) past the editable date — nothing recorded";
      return "in " + info.days + " day(s) — nothing recorded yet";
    }

    root.appendChild(h("div", { class: "kv-grid three", id: "ccr-dates" }, [
      h("div", { class: "kv" }, [h("span", { class: "kv-label", text: "Reporting year" }), h("span", { class: "kv-value", text: String(ui.ccrYear) }), h("span", { class: "kv-sub", text: "covers calendar year " + ui.ccrYear })]),
      h("div", { class: "kv", id: "ccr-delivery-card" }, [h("span", { class: "kv-label", text: "Delivery date (editable default)" }), h("span", { class: "kv-value" + (dlv.state === "passed" ? " danger" : ""), text: fmtDate(dts.delivery) }), h("span", { class: "kv-sub", text: dlvSub(dlv, dts.delivery, rec && rec.deliveredOn, "delivered") })]),
      h("div", { class: "kv", id: "ccr-cert-card" }, [h("span", { class: "kv-label", text: "Certification date (editable default)" }), h("span", { class: "kv-value" + (cert.state === "passed" ? " danger" : ""), text: fmtDate(dts.cert) }), h("span", { class: "kv-sub", text: dlvSub(cert, dts.cert, rec && rec.certifiedOn, "submitted") })])
    ]));

    root.appendChild(h("p", { class: "hint", id: "ccr-date-note", text: "Federal CCR rule for community water systems (40 CFR 141.155, as revised; compliance from January 1, 2027): deliver the previous year's report by July 1 and certify delivery to your state primacy agency no later than 10 days after that date — July 11 for the default date. Earlier federal rules allowed three months; that is no longer the federal default. Your state may set earlier or different dates — these are editable defaults in the water system settings. Rules last checked: " + RULES_CHECKED + "." }));

    var rows = ccrRowsOf(state, sys.id, ui.ccrYear);
    if (!rows.length) {
      root.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No contaminant rows for " + ui.ccrYear + " yet" }),
        h("p", { text: "Add rows from certified lab reports, or use “Pull from sampling records” to create starter rows from recorded results. Review every value before printing. An empty table does not mean no contaminants were detected." }),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-primary", type: "button", id: "btn-ccr-empty-add", on: { click: function () { openCcrRowModal(null); } } }, "Add contaminant row"),
          h("button", { class: "btn", type: "button", on: { click: function () { pullCcrFromSamples(); } } }, "Pull from sampling records")
        ])
      ]));
      return;
    }

    var tbody = h("tbody", {}, rows.map(function (r) {
      return h("tr", { "data-ccr-row-id": r.id }, [
        h("td", { text: r.contaminant }),
        h("td", { text: r.mcl || "—" }),
        h("td", { text: r.mclg || "—" }),
        h("td", { text: r.level || "—" }),
        h("td", { text: r.range || "—" }),
        h("td", {}, r.violation === "Y" ? h("span", { class: "badge badge-danger", text: "Y" }) : (r.violation === "N" ? h("span", { class: "badge badge-neutral", text: "N" }) : h("span", { class: "badge badge-warn", text: "not verified" }))),
        h("td", { text: r.source || "—" }),
        h("td", { class: "actions-cell" }, [
          h("button", { class: "row-btn", type: "button", "data-action": "edit-ccr", "data-id": r.id, on: { click: function () { openCcrRowModal(r.id); } } }, "Edit"),
          " ",
          h("button", { class: "row-btn remove", type: "button", "data-action": "delete-ccr", "data-id": r.id, on: { click: function () { confirmDeleteCcrRow(r.id); } } }, "Delete")
        ])
      ]);
    }));

    root.appendChild(h("div", { class: "card table-card" }, [
      h("div", { class: "table-scroll" }, h("table", { class: "data-table", id: "ccr-table" }, [
        h("thead", {}, h("tr", {}, [
          h("th", { scope: "col", text: "Contaminant" }),
          h("th", { scope: "col", text: "MCL / MRDL" }),
          h("th", { scope: "col", text: "MCLG / MRDLG" }),
          h("th", { scope: "col", text: "Level detected" }),
          h("th", { scope: "col", text: "Range" }),
          h("th", { scope: "col", text: "Violation" }),
          h("th", { scope: "col", text: "Likely source" }),
          h("th", { scope: "col", class: "actions-cell", text: "Actions" })
        ])),
        tbody
      ]))
    ]));
    root.appendChild(h("p", { class: "hint", text: "Rows: " + rows.length + ". Copy MCL, MCLG, levels, ranges and violation flags from certified lab reports and your state's CCR template. Lead & Copper: the regulatory value is the 90th percentile level with the number of sites above the Action Level and the range. TTHM/HAA5: the regulatory value is the locational running annual average (LRAA). TapProof does not verify these numbers. The printed sheet is a DRAFT worksheet — not an official CCR." }));
  }

  /* ------------------------------------------------------------------ */
  /* 22. Water system list                                               */
  /* ------------------------------------------------------------------ */

  function renderSystems() {
    var root = $("#systems-body");
    if (!root) return;
    clearNode(root);
    var data = state;
    if (!data.systems.length) {
      root.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No water system yet" }),
        h("p", { text: "Add the public water system you look after: a manufactured home park, RV park, campground, small HOA or other small system. You can change every field later." }),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-primary", type: "button", id: "btn-systems-empty-add", on: { click: function () { addSystemOrGate(); } } }, "Add water system"),
          h("button", { class: "btn", type: "button", on: { click: function () { enterDemo(); } } }, "View sample data")
        ])
      ]));
      return;
    }

    var act = activeSystem(data);
    data.systems.forEach(function (sys) {
      var locked = systemLocked(data, sys);
      var isActive = act && act.id === sys.id;
      var nSamples = samplesOf(data, sys.id).length;
      var nLogs = logsOf(data, sys.id).length;
      var nCcr = data.ccrRows.filter(function (r) { return r.systemId === sys.id; }).length;
      var tg = sys.targets, dl = sys.deadlines;

      var card = h("div", { class: "card sys-card" + (isActive ? " active" : "") + (locked ? " locked" : ""), "data-system-id": sys.id }, [
        h("div", { class: "sys-head" }, [
          h("div", {}, [
            h("h2", { class: "sys-title" }, [
              sys.name,
              h("span", { class: "badge badge-neutral", text: SYSTEM_TYPE_SHORT[sys.type] }),
              isActive ? h("span", { class: "badge badge-ok", text: "Active" }) : null,
              locked ? h("span", { class: "badge badge-warn", text: "Read-only — Pro to edit" }) : null
            ]),
            h("p", { class: "sys-meta", text: (sys.pwsId || "No PWS ID") + " · " + (STATE_CODES[sys.state] || sys.state) + " · " + SOURCES[sys.source] + " · population " + sys.population })
          ]),
          h("div", { class: "btn-row" }, locked
            ? [
              isActive ? null : h("button", { class: "btn btn-sm", type: "button", "data-action": "set-active", on: { click: function () { setActiveSystem(sys.id); } } }, "View this system"),
              h("button", { class: "btn btn-sm btn-primary", type: "button", "data-action": "unlock-pro", on: { click: function () { openPro("locked"); } } }, "Unlock editing with Pro")
            ]
            : [
              isActive ? null : h("button", { class: "btn btn-sm", type: "button", "data-action": "set-active", on: { click: function () { setActiveSystem(sys.id); } } }, "Use this system"),
              h("button", { class: "btn btn-sm", type: "button", "data-action": "edit-system", on: { click: function () { openSystemModal(sys.id); } } }, "Edit"),
              h("button", { class: "btn btn-sm btn-danger-ghost", type: "button", "data-action": "delete-system", on: { click: function () { confirmDeleteSystem(sys.id); } } }, "Delete")
            ])
        ])
      ]);

      var facts = h("dl", { class: "sys-facts" }, []);
      systemFactsItems(sys).forEach(function (pair) {
        facts.appendChild(h("div", {}, [h("dt", { text: pair[0] }), h("dd", { text: pair[1] })]));
      });
      card.appendChild(facts);
      if (locked) {
        card.appendChild(h("p", { class: "sys-targets", text: "Read-only on the Free plan: view, export (CSV / .ics) and print still work for this system. Adding or editing its " + nSamples + " sample row(s), " + nLogs + " daily log entr" + (nLogs === 1 ? "y" : "ies") + " and " + nCcr + " CCR row(s) needs Pro. Nothing is locked away." }));
      } else {
        card.appendChild(h("p", { class: "sys-targets", text: "Alert thresholds: Free Cl " + fmtNum(tg.freeClMin) + "–" + fmtNum(tg.freeClMax) + " mg/L · Total Cl " + fmtNum(tg.totalClMin) + "–" + fmtNum(tg.totalClMax) + " mg/L · pH " + fmtNum(tg.phMin) + "–" + fmtNum(tg.phMax) + " · Turbidity " + (tg.turbidityMax === "" ? "flag off" : "warn above " + fmtNum(tg.turbidityMax) + " NTU") + "." }));
        card.appendChild(h("p", { class: "sys-targets", text: "Deadline defaults: CCR delivery " + dl.ccrDelivery + " · CCR certification " + dl.ccrCert + " · MOR due day " + dl.morDueDay + ". Records: " + nSamples + " sample row(s), " + nLogs + " daily log entr" + (nLogs === 1 ? "y" : "ies") + ", " + nCcr + " CCR row(s)." }));
        if (sys.notes) card.appendChild(h("p", { class: "sys-targets", text: "Notes: " + sys.notes }));
      }
      root.appendChild(card);
    });

    if (!isPro(data)) {
      root.appendChild(h("div", { class: "notice", id: "systems-free-note", text: "Free plan: 1 water system in full (add and edit records). Further systems stay readable and exportable but read-only. Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) removes the 1-system limit. One browser file can hold up to " + LIMITS.systems + " water systems; browser storage limits apply." }));
    } else {
      root.appendChild(h("p", { class: "hint", text: "Pro is active on this browser: the 1-system limit is removed (one browser file can hold up to " + LIMITS.systems + " water systems)." }));
    }
  }

  /* ------------------------------------------------------------------ */
  /* 23. Backup & Help                                                   */
  /* ------------------------------------------------------------------ */

  function storageUsageText() {
    if (ui.isDemo) return "Sample data is held in memory only — nothing is written to this browser.";
    if (persist.blocked) return "Local storage is blocked by this browser, so nothing is being saved.";
    if (persist.corrupt) return "Saved data could not be read. See the notice at the top of the page.";
    var raw = null;
    try { raw = window.localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    if (raw === null) return "Nothing saved in this browser yet.";
    var kb = Math.round((raw.length * 2) / 1024 * 10) / 10; // UTF-16 code units ≈ 2 bytes each
    var extra = state.savedAt ? " Last saved " + state.savedAt.replace("T", " ") + "." : "";
    var lastB = state.lastBackupAt ? " Last JSON backup: " + state.lastBackupAt.replace("T", " ") + "." : " No JSON backup downloaded yet.";
    return "Saved in this browser: about " + kb + " KB · " + state.systems.length + " system(s), " + state.samples.length + " sample row(s), " + state.results.length + " result record(s), " + state.logs.length + " daily log entr" + (state.logs.length === 1 ? "y" : "ies") + ", " + state.ccrRows.length + " CCR row(s)." + extra + lastB;
  }

  function renderBackup() {
    var note = $("#backup-demo-note");
    if (note) {
      clearNode(note);
      if (ui.isDemo) note.appendChild(h("div", { class: "alert alert-info", id: "backup-sample-note" }, [h("strong", { text: "You are viewing sample data." }), h("p", { text: "Backups, CSV files, .ics calendars and printouts are stamped SAMPLE DATA, and a SAMPLE backup cannot be restored as your real records. Exit sample data to manage your saved records." })]));
    }
    var restore = $("#restore-file");
    if (restore) restore.disabled = ui.isDemo || persist.corrupt;
    var restoreLabel = $("#restore-label");
    if (restoreLabel) restoreLabel.className = "btn file-btn" + (ui.isDemo ? " disabled-look" : "");
    var clearBtn = $("#btn-clear-all");
    if (clearBtn) clearBtn.disabled = ui.isDemo;
    var usage = $("#storage-usage");
    if (usage) usage.textContent = storageUsageText();
    var st = $("#backup-status");
    if (st && ui.isDemo) { st.hidden = true; st.textContent = ""; }
  }

  function renderHelp() {
    var b = $("#btn-view-demo");
    if (b) b.textContent = ui.isDemo ? "Exit sample data" : "View sample data";
  }

  /* ------------------------------------------------------------------ */
  /* 24. CCR draft print sheet (shared screen preview + print)           */
  /* ------------------------------------------------------------------ */

  var CCR_ROWS_PER_PAGE = 14;

  function sheetFoot(pageNo, total, sample) {
    return h("div", { class: "ccr-foot" }, [
      h("div", { class: "ccr-foot-note", text: (sample ? SAMPLE_STAMP + " · " : "") + "TapProof — " + DRAFT_STAMP + ". " + DISCLAIMER }),
      h("div", { class: "ccr-page", text: "Page " + pageNo + " of " + total })
    ]);
  }

  function kvTable(rows) {
    var tbody = h("tbody", {});
    rows.forEach(function (r) {
      tbody.appendChild(h("tr", {}, [
        h("td", {}, [h("span", { class: "lbl", text: r[0] }), h("span", { class: "val", text: r[1] })]),
        h("td", {}, [h("span", { class: "lbl", text: r[2] }), h("span", { class: "val", text: r[3] })])
      ]));
    });
    return h("table", { class: "kv-tbl" }, [h("colgroup", {}, [h("col", { class: "k1" }), h("col", { class: "k2" })]), tbody]);
  }

  function ccrTable(rows) {
    var ctBody = h("tbody", {});
    if (!rows.length) {
      ctBody.appendChild(h("tr", { class: "ccr-empty-row" }, h("td", { colspan: "7", text: "No contaminant rows entered in this worksheet. An empty table does not mean no contaminants were detected — complete it from certified lab reports and your state's CCR template." })));
    } else {
      rows.forEach(function (r) {
        ctBody.appendChild(h("tr", {}, [
          h("td", { text: r.contaminant }),
          h("td", { text: r.mcl || "—" }),
          h("td", { text: r.mclg || "—" }),
          h("td", { text: r.level || "—" }),
          h("td", { text: r.range || "—" }),
          h("td", { class: "c", text: r.violation === "" ? "NOT VERIFIED" : r.violation }),
          h("td", { text: r.source || "—" })
        ]));
      });
    }
    return h("table", { class: "ccr-tbl", "data-table": "ccr-print-table" }, [
      h("colgroup", {}, [h("col", { class: "c1" }), h("col", { class: "c2" }), h("col", { class: "c3" }), h("col", { class: "c4" }), h("col", { class: "c5" }), h("col", { class: "c6" }), h("col", { class: "c7" })]),
      h("thead", {}, h("tr", {}, [
        h("th", { text: "Contaminant" }),
        h("th", { text: "MCL / MRDL" }),
        h("th", { text: "MCLG / MRDLG" }),
        h("th", { text: "Level detected" }),
        h("th", { text: "Range" }),
        h("th", { class: "c", text: "Violation (Y/N)" }),
        h("th", { text: "Likely source of contamination" })
      ])),
      ctBody
    ]);
  }

  function buildCcrSheets(data, system, year, today, sample) {
    today = today || todayISO();
    year = Number(year);
    var rows = ccrRowsOf(data, system.id, year);
    var rec = findCcrStatus(data, system.id, year);
    var dts = ccrDates(system, year);
    var dlv = ccrDeadlineInfo(today, dts.delivery, rec ? rec.deliveredOn : "");
    var cert = ccrDeadlineInfo(today, dts.cert, rec ? rec.certifiedOn : "");

    var logsYear = data.logs.filter(function (l) { return l.systemId === system.id && l.date.slice(0, 4) === String(year); });
    var daysInYear = daysBetween(year + "-01-01", (year + 1) + "-01-01");
    var resultsYear = data.results.filter(function (r) { return r.systemId === system.id && r.collectedDate && Number(r.collectedDate.slice(0, 4)) === year; });
    var nPass = 0, nFail = 0, nPending = 0;
    resultsYear.forEach(function (r) { if (r.result === "pass") nPass += 1; else if (r.result === "fail") nFail += 1; else nPending += 1; });
    var samples = samplesOf(data, system.id);
    var noDateCount = samples.filter(function (s) { return !s.lastCollected; }).length;
    var unverified = rows.filter(function (r) { return r.violation === ""; }).length;

    function stampRow() {
      return [
        sample ? h("div", { class: "ccr-sample-stamp", text: SAMPLE_STAMP + " — NOT FOR DISTRIBUTION" }) : null,
        h("div", { class: "ccr-stamp", text: DRAFT_STAMP })
      ];
    }

    var chunks = [];
    for (var i = 0; i < rows.length; i += CCR_ROWS_PER_PAGE) chunks.push(rows.slice(i, i + CCR_ROWS_PER_PAGE));
    if (!chunks.length) chunks.push([]);
    var totalPages = chunks.length + 1;
    var pages = [];

    chunks.forEach(function (chunk, idx) {
      var pg = h("div", { class: "sheet sheet-ccr", "data-sheet": "ccr-" + (idx + 1) }, stampRow());
      if (idx === 0) {
        pg.appendChild(h("div", { class: "ccr-title", text: "DRAFT CCR WORKSHEET — " + system.name + " — data year " + year }));
        pg.appendChild(h("div", { class: "ccr-subtitle", text: "Draft worksheet prepared " + fmtDateLong(today) + " with TapProof. NOT an official Consumer Confidence Report. Not for direct submission without state and lab verification." }));
        pg.appendChild(h("div", { class: "ccr-notice", text: DISCLAIMER }));

        pg.appendChild(h("h2", { class: "ccr-h2", text: "Water system" }));
        pg.appendChild(kvTable([
          ["Water system name", system.name, "PWS ID", system.pwsId || "— (not entered)"],
          ["State", (STATE_CODES[system.state] || system.state) + " (" + system.state + ")", "System type", SYSTEM_TYPES[system.type]],
          ["Population served", String(system.population), "Primary source", SOURCES[system.source]],
          ["Primary contact / operator", system.contact || "—", "Reporting year", String(year)]
        ]));

        pg.appendChild(h("h2", { class: "ccr-h2", text: "About this worksheet" }));
        var about = h("ul", {}, [
          h("li", { text: "This is a DRAFT preparation worksheet, not an official Consumer Confidence Report. It is not for direct submission without verification against certified lab reports and your state's requirements." }),
          h("li", { text: "The final CCR must follow your state's CCR template and EPA-required language — including health-effects statements, definitions, educational statements and delivery methods. This worksheet does not reproduce the mandatory CCR language." }),
          h("li", { text: "Every value below was typed by the system's user and has not been verified by a laboratory, operator or agency." }),
          h("li", { text: "The federal CCR requirement applies to community water systems (CWS). State primacy agency rules override federal defaults." })
        ]);
        if (system.type !== "CWS") {
          about.appendChild(h("li", { text: "Note: this system is recorded as " + SYSTEM_TYPES[system.type] + ", not a CWS. Check with your state whether an annual report is expected for this system type." }));
        }
        pg.appendChild(about);
      } else {
        pg.appendChild(h("div", { class: "ccr-title", text: "DRAFT CCR WORKSHEET — " + system.name + " — data year " + year + " (continued)" }));
      }

      pg.appendChild(h("h2", { class: "ccr-h2", text: "Detected contaminants — " + year + (idx > 0 ? " (continued)" : "") }));
      if (unverified > 0 && (idx === 0)) {
        pg.appendChild(h("div", { class: "ccr-box", text: "Violation flag not verified for " + unverified + " row(s) — printed as NOT VERIFIED. Confirm each flag against your state's records before using this worksheet." }));
      }
      pg.appendChild(ccrTable(chunk));
      if (idx === chunks.length - 1) {
        pg.appendChild(h("div", { class: "ccr-note", text: "Values are exactly as entered in TapProof and have not been verified by a lab or agency. MCL = Maximum Contaminant Level; MCLG = Maximum Contaminant Level Goal; MRDL / MRDLG = Maximum Residual Disinfectant Level (Goal); AL = Action Level; n.d. = not detected. Lead & Copper: 90th percentile level, number of sites above the AL and range. TTHM / HAA5: locational running annual average (LRAA). Confirm the column headings and definitions against your state's CCR template." }));
      }
      pg.appendChild(sheetFoot(idx + 1, totalPages, sample));
      pages.push(pg);
    });

    /* ---------------- Final page: deadlines, on-file, checklists ---------------- */
    var p2 = h("div", { class: "sheet sheet-ccr", "data-sheet": "ccr-finals" }, stampRow());
    p2.appendChild(h("div", { class: "ccr-title", text: "DRAFT CCR WORKSHEET — " + system.name + " — data year " + year + " (deadlines & checklist)" }));

    p2.appendChild(h("h2", { class: "ccr-h2", text: "Deadlines & delivery record" }));
    function statusText(info, doneISO, deadlineISO) {
      if (info.state === "done") return fmtDateLong(doneISO) + " (recorded" + (doneISO > deadlineISO ? " — " + daysBetween(deadlineISO, doneISO) + " day(s) after the editable date" : "") + ")";
      if (info.state === "passed") return "Not recorded — editable date passed " + (-info.days) + " day(s) ago";
      return "Not recorded — " + info.days + " day(s) to the editable date";
    }
    p2.appendChild(kvTable([
      ["Delivery date (editable default)", fmtDateLong(dts.delivery) + " — " + statusText(dlv, rec ? rec.deliveredOn : "", dts.delivery), "Certification date (editable default)", fmtDateLong(dts.cert) + " — " + statusText(cert, rec ? rec.certifiedOn : "", dts.cert)],
      ["Report delivered on (as recorded)", rec && rec.deliveredOn ? fmtDateLong(rec.deliveredOn) : "Not recorded", "Certification submitted on (as recorded)", rec && rec.certifiedOn ? fmtDateLong(rec.certifiedOn) : "Not recorded"]
    ]));
    p2.appendChild(h("div", { class: "ccr-note", text: "Federal CCR rule for community water systems (40 CFR 141.155, as revised; compliance from January 1, 2027): deliver the previous year's report by July 1 and certify delivery to the primacy agency no later than 10 days after that date — July 11 for the default July 1 delivery date. Earlier rules allowed three months. States may set earlier or different dates; the dates in your system settings override these defaults. Verify with your state drinking water agency. Rules last checked " + RULES_CHECKED + "." }));
    if (system.population >= 10000 && system.type === "CWS") {
      p2.appendChild(h("div", { class: "ccr-box", text: "Population served is " + system.population + ". Under the revised federal CCR rule, systems serving 10,000 or more people deliver the report twice a year (July 1 and December 31). This worksheet only tracks the July 1 delivery — verify the second delivery requirement with your state." }));
    }

    p2.appendChild(h("h2", { class: "ccr-h2", text: "What is on file in TapProof for " + year }));
    var onfile = [
      h("li", { text: "Daily log entries on file for " + year + ": " + logsYear.length + " of " + daysInYear + " calendar days. Days with no entry are not shown as zero and are not treated as measured." }),
      h("li", { text: "Recorded sampling results on file for " + year + ": " + resultsYear.length + " (pass/absent: " + nPass + " · fail/present: " + nFail + " · pending: " + nPending + ")." })
    ];
    if (noDateCount > 0) onfile.push(h("li", { text: "Sampling requirements with no collection date recorded: " + noDateCount + " (not counted above)." }));
    onfile.push(h("li", { text: "Contaminant rows in this worksheet: " + rows.length + "." }));
    p2.appendChild(h("ul", { class: "ccr-checklist" }, onfile));
    if (nFail > 0) {
      p2.appendChild(h("div", { class: "ccr-box", text: "Action: " + nFail + " recorded result(s) for " + year + " are Present/Fail. Confirm repeat-sampling, public-notice and reporting requirements with your state drinking water agency and your operator before finalizing this report." }));
    }
    if (nPending > 0) {
      p2.appendChild(h("div", { class: "ccr-box", text: "Pending: " + nPending + " recorded result(s) for " + year + " have no result yet. Confirm those results before finalizing this report." }));
    }

    p2.appendChild(h("h2", { class: "ccr-h2", text: "Before you deliver — verify with your state" }));
    p2.appendChild(h("ul", { class: "ccr-checklist" }, [
      h("li", { text: "Confirm the current CCR rule, required language and template with your state primacy agency (federal and state requirements can change)." }),
      h("li", { text: "Match every value to certified lab reports and keep those reports for your records." }),
      h("li", { text: "Add the required health-effects statements, definitions and educational statements from the official template — this worksheet does not include them." }),
      h("li", { text: "Confirm how the report must be delivered and how certification is submitted in your state." }),
      h("li", { text: "Have your certified operator or your state contact review the report before release." })
    ]));

    p2.appendChild(h("h2", { class: "ccr-h2", text: "Not included in this worksheet — get from your state's CCR template and lab reports" }));
    p2.appendChild(h("ul", { class: "ccr-checklist" }, [
      h("li", { text: "A summary section near the top of the report (required by the revised federal CCR rule)." }),
      h("li", { text: "Lead and copper: 90th percentile level, the number of sites above the Action Level, and the range of results." }),
      h("li", { text: "TTHM and HAA5: the locational running annual average (LRAA) for each monitoring location, not a single sample value." }),
      h("li", { text: "Lead service line inventory information / notice and the corrosion control statement." }),
      h("li", { text: "Any PFAS or other contaminant results and the state-specific language your primacy agency requires." }),
      h("li", { text: "The mandatory health-effects language, definitions and educational statements." })
    ]));

    p2.appendChild(h("div", { class: "ccr-notice", text: DISCLAIMER }));
    p2.appendChild(sheetFoot(totalPages, totalPages, sample));
    pages.push(p2);

    return { sheets: pages, sample: !!sample, year: year, system: system, pageCount: totalPages };
  }

  /* ------------------------------------------------------------------ */
  /* 25. Print overlay                                                   */
  /* ------------------------------------------------------------------ */

  function buildPrintData() {
    var sys = activeSystem(state);
    if (!sys) return null;
    var cy = Number(todayISO().slice(0, 4));
    var year = ui.ccrYear || cy - 1;
    return buildCcrSheets(state, sys, year, todayISO(), ui.isDemo);
  }

  function fillPrintRegion(sheets) {
    var region = $("#print-region");
    if (!region) return;
    clearNode(region);
    sheets.forEach(function (s) { region.appendChild(s); });
  }

  function openCcrPreview() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    var built = buildPrintData();
    if (!built) return false;
    var pages = $("#print-overlay-pages");
    clearNode(pages);
    built.sheets.forEach(function (s) { pages.appendChild(s.cloneNode(true)); });
    fillPrintRegion(built.sheets);
    $("#print-overlay-title").textContent = "CCR draft worksheet — " + sys.name + " — " + built.year + (built.pageCount > 2 ? " · " + built.pageCount + " pages" : "");
    $("#print-overlay-note").textContent = (built.sample ? "SAMPLE DATA · " : "") + "Stamped DRAFT WORKSHEET — not an official CCR and not for direct submission without state and lab verification.";
    $("#print-overlay").hidden = false;
    document.body.classList.add("printing");
    ui.printReady = true;
    return true;
  }

  function closeCcrPreview() {
    $("#print-overlay").hidden = true;
    document.body.classList.remove("printing");
    var region = $("#print-region");
    if (region) clearNode(region);
    ui.printReady = false;
  }

  function doPrint() {
    var built = buildPrintData();
    if (!built) { toast("Add a water system first.", "error"); return false; }
    fillPrintRegion(built.sheets);
    document.body.classList.add("printing");
    window.print();
    return true;
  }

  /** Ctrl+P / browser Print on the CCR tab (or with the preview open) prints the CCR draft worksheet. */
  function ensurePrintForCtrlP() {
    if (!$("#print-overlay").hidden) { document.body.classList.add("printing"); return; }
    var region = $("#print-region");
    if (ui.tab !== "ccr") {
      // Printing another tab must never silently print the CCR draft.
      if (region) clearNode(region);
      document.body.classList.remove("printing");
      return;
    }
    var built = buildPrintData();
    if (built) { fillPrintRegion(built.sheets); document.body.classList.add("printing"); }
  }
  function afterPrintCleanup() {
    if ($("#print-overlay").hidden) document.body.classList.remove("printing");
  }

  /* ------------------------------------------------------------------ */
  /* 26. Modal dirty-state helpers                                       */
  /* ------------------------------------------------------------------ */

  var FORM_MODALS = ["#modal-system", "#modal-sample", "#modal-log", "#modal-ccr-row"];

  function formSnapshot(modalEl) {
    var parts = [];
    $$("input, select, textarea", modalEl).forEach(function (el) {
      if (el.id === "sys-terms-accept") return;
      if (el.type === "checkbox") parts.push(el.id + "=" + (el.checked ? "1" : "0"));
      else parts.push(el.id + "=" + el.value);
    });
    return parts.join("|");
  }
  function stampModalSnapshot(selector) {
    var m = $(selector);
    if (m) m.dataset.snapshot = formSnapshot(m);
  }
  function modalDirty(selector) {
    var m = $(selector);
    if (!m) return false;
    return m.dataset.snapshot !== formSnapshot(m);
  }
  function requestEscapeClose() {
    var top = topOpenModal();
    if (!top) return;
    if (FORM_MODALS.indexOf("#" + top.id) >= 0 && modalDirty("#" + top.id)) {
      askConfirm("Discard changes?", "You have unsaved changes in this form. Discard them and close?", "Discard changes", true, function () {
        top.hidden = true;
        restoreFocusAfterModal();
      });
      return;
    }
    closeTopModal();
  }

  /* ------------------------------------------------------------------ */
  /* 27. Water system modal                                              */
  /* ------------------------------------------------------------------ */

  function populateStateSelect() {
    var sel = $("#sys-state");
    if (!sel || sel.options.length) return;
    sel.appendChild(h("option", { value: "" }, "Select state…"));
    US_STATES.forEach(function (p) { sel.appendChild(h("option", { value: p[0] }, p[1] + " (" + p[0] + ")")); });
  }

  function openSystemModal(id) {
    ui.editingSystemId = id || null;
    hideFormError("#system-form-error");
    var sys = id ? findSystem(state, id) : null;
    if (id && !sys) { toast("Water system not found.", "error"); return false; }
    if (sys && systemLocked(state, sys)) { openPro("locked"); return false; }
    populateStateSelect();

    $("#system-modal-title").textContent = sys ? "Edit water system" : "Add water system";
    $("#system-modal-context").textContent = sys
      ? "Changes apply to this system only. Thresholds and deadline dates are editable defaults — verify them with your state."
      : "Start with the basics. Every field, threshold and deadline can be changed later. Surface water systems are outside this worksheet's default thresholds — verify limits with your state.";
    $("#sys-name").value = sys ? sys.name : "";
    $("#sys-pwsid").value = sys ? sys.pwsId : "";
    $("#sys-state").value = sys ? sys.state : "";
    $("#sys-type").value = sys ? sys.type : "CWS";
    $("#sys-source").value = sys ? sys.source : "GW";
    $("#sys-pop").value = sys ? String(sys.population) : "";
    $("#sys-disinfected").checked = sys ? sys.disinfected !== false : true;
    $("#sys-contact").value = sys ? sys.contact : "";
    $("#sys-phone").value = sys ? sys.phone : "";
    $("#sys-notes").value = sys ? sys.notes : "";
    var t = sys ? sys.targets : DEFAULT_TARGETS;
    $("#sys-fcl-min").value = String(t.freeClMin);
    $("#sys-fcl-max").value = String(t.freeClMax);
    $("#sys-tcl-min").value = String(t.totalClMin);
    $("#sys-tcl-max").value = String(t.totalClMax);
    $("#sys-ph-min").value = String(t.phMin);
    $("#sys-ph-max").value = String(t.phMax);
    $("#sys-turb-max").value = (t.turbidityMax === "" || t.turbidityMax === null || t.turbidityMax === undefined) ? "" : String(t.turbidityMax);
    var d = sys ? sys.deadlines : DEFAULT_DEADLINES;
    $("#sys-ccr-delivery").value = d.ccrDelivery;
    $("#sys-ccr-cert").value = d.ccrCert;
    $("#sys-mor-day").value = String(d.morDueDay);
    $("#system-delete").hidden = !sys;
    var termsWrap = $("#sys-terms-wrap");
    if (termsWrap) termsWrap.hidden = !!state.acceptedTermsAt;
    var termsCb = $("#sys-terms-accept");
    if (termsCb) termsCb.checked = false;
    openModal("#modal-system");
    stampModalSnapshot("#modal-system");
    return true;
  }

  function saveSystemForm() {
    hideFormError("#system-form-error");
    var name = $("#sys-name").value.trim();
    var pwsId = $("#sys-pwsid").value.trim();
    var st = $("#sys-state").value;
    var type = $("#sys-type").value;
    var source = $("#sys-source").value;
    var popRaw = $("#sys-pop").value.trim();
    if (!name) return showFormError("#system-form-error", "Enter the water system name.");
    if (!st || !hasOwn(STATE_CODES, st)) return showFormError("#system-form-error", "Choose the state the system is in.");
    if (!hasOwn(SYSTEM_TYPES, type)) return showFormError("#system-form-error", "Choose a system type.");
    if (!hasOwn(SOURCES, source)) return showFormError("#system-form-error", "Choose a primary source.");
    var pop = parseStrictInt(popRaw);
    if (isNaN(pop)) return showFormError("#system-form-error", "Population served must be a whole number (for example 64).");
    if (pop < 1 || pop > 10000000) return showFormError("#system-form-error", "Population served must be between 1 and 10,000,000.");

    function readTarget(id, label, min, max) {
      var raw = $(id).value.trim();
      var n = parseNum(raw);
      if (n === null) throw new ValidationError("Enter a number for " + label + " (or leave turbidity blank to switch its flag off).");
      if (isNaN(n)) throw new ValidationError(label + " must be a number.");
      if (n < min || n > max) throw new ValidationError(label + " is out of range.");
      return n;
    }
    var targets;
    try {
      targets = {
        freeClMin: readTarget("#sys-fcl-min", "free chlorine minimum", 0, 100),
        freeClMax: readTarget("#sys-fcl-max", "free chlorine maximum", 0, 100),
        totalClMin: readTarget("#sys-tcl-min", "total chlorine minimum", 0, 100),
        totalClMax: readTarget("#sys-tcl-max", "total chlorine maximum", 0, 100),
        phMin: readTarget("#sys-ph-min", "pH minimum", 0, 14),
        phMax: readTarget("#sys-ph-max", "pH maximum", 0, 14)
      };
      if (!(targets.freeClMin < targets.freeClMax)) throw new ValidationError("Free chlorine minimum must be less than its maximum.");
      if (!(targets.totalClMin < targets.totalClMax)) throw new ValidationError("Total chlorine minimum must be less than its maximum.");
      if (!(targets.phMin < targets.phMax)) throw new ValidationError("pH minimum must be less than its maximum.");
      var turbRaw = $("#sys-turb-max").value.trim();
      if (turbRaw === "") targets.turbidityMax = "";
      else {
        var tn = parseNum(turbRaw);
        if (tn === null || isNaN(tn)) throw new ValidationError("Turbidity warning level must be a number, or blank to switch the flag off.");
        if (tn < 0 || tn > 1000) throw new ValidationError("Turbidity warning level is out of range (0–1000 NTU).");
        targets.turbidityMax = tn;
      }
    } catch (e) {
      if (e instanceof ValidationError) return showFormError("#system-form-error", e.message);
      throw e;
    }

    var ccrDelivery = $("#sys-ccr-delivery").value.trim();
    var ccrCert = $("#sys-ccr-cert").value.trim();
    var morDayRaw = $("#sys-mor-day").value.trim();
    if (!isValidMonthDay(ccrDelivery)) return showFormError("#system-form-error", "CCR delivery date must be a valid MM-DD (for example 07-01; February 29 is not accepted).");
    if (!isValidMonthDay(ccrCert)) return showFormError("#system-form-error", "CCR certification date must be a valid MM-DD (for example 07-11; February 29 is not accepted).");
    var morDay = parseStrictInt(morDayRaw);
    if (isNaN(morDay) || morDay < 1 || morDay > 28) return showFormError("#system-form-error", "MOR due day must be a whole number from 1 to 28 (day of the following month).");

    var acceptingTerms = !state.acceptedTermsAt;
    if (acceptingTerms) {
      var cb = $("#sys-terms-accept");
      if (!cb || !cb.checked) return showFormError("#system-form-error", "Read and accept the Terms & limitation of liability to continue.");
    }

    var fields = {
      name: name, pwsId: pwsId, state: st, type: type, source: source, population: pop,
      disinfected: !!$("#sys-disinfected").checked,
      contact: $("#sys-contact").value.trim(), phone: $("#sys-phone").value.trim(), notes: $("#sys-notes").value.trim(),
      targets: targets,
      deadlines: { ccrDelivery: ccrDelivery, ccrCert: ccrCert, morDueDay: morDay }
    };

    if (ui.editingSystemId) {
      var sys = findSystem(state, ui.editingSystemId);
      if (!sys) return showFormError("#system-form-error", "That water system no longer exists.");
      Object.assign(sys, fields, { updatedAt: nowIso() });
      var ok = commit();
      closeModal("#modal-system");
      renderAll();
      notifySaved(ok, "Water system updated.");
    } else {
      if (state.systems.length >= LIMITS.systems) return showFormError("#system-form-error", "This browser file already holds the maximum of " + LIMITS.systems + " water systems.");
      var created = Object.assign({ id: newId("sys"), createdAt: nowIso(), updatedAt: nowIso() }, fields);
      state.systems.push(created);
      if (acceptingTerms) { state.acceptedTermsAt = nowIso(); state.termsVersion = TERMS_VERSION; }
      if (!state.activeSystemId || !findSystem(state, state.activeSystemId)) state.activeSystemId = created.id;
      var ok2 = commit();
      closeModal("#modal-system");
      renderAll();
      notifySaved(ok2, "Water system added.");
    }
    return true;
  }

  function confirmDeleteSystem(id) {
    var sys = findSystem(state, id);
    if (!sys) return;
    if (systemLocked(state, sys)) { openPro("locked"); return; }
    var nS = samplesOf(state, sys.id).length;
    var nL = logsOf(state, sys.id).length;
    var nC = state.ccrRows.filter(function (r) { return r.systemId === sys.id; }).length;
    askConfirm(
      "Delete “" + sys.name + "”?",
      "This permanently removes the water system and its " + nS + " sample row(s), " + nL + " daily log entr" + (nL === 1 ? "y" : "ies") + ", result history and " + nC + " CCR row(s) from this browser. This cannot be undone. Download a backup first if you might need it.",
      "Delete system", true, function () {
        var sampleIds = {};
        state.samples.forEach(function (s) { if (s.systemId === id) sampleIds[s.id] = true; });
        state.systems = state.systems.filter(function (s) { return s.id !== id; });
        state.samples = state.samples.filter(function (s) { return s.systemId !== id; });
        state.results = state.results.filter(function (r) { return r.systemId !== id && !sampleIds[r.sampleId]; });
        state.logs = state.logs.filter(function (l) { return l.systemId !== id; });
        state.ccrRows = state.ccrRows.filter(function (r) { return r.systemId !== id; });
        state.ccrStatus = state.ccrStatus.filter(function (r) { return r.systemId !== id; });
        if (state.activeSystemId === id) state.activeSystemId = state.systems.length ? state.systems[0].id : "";
        var ok = commit();
        renderAll();
        notifySaved(ok, "Water system deleted.");
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* 28. Sample modal                                                    */
  /* ------------------------------------------------------------------ */

  function populateAnalyteSelect() {
    var sel = $("#sample-analyte");
    if (!sel || sel.options.length) return;
    ANALYTES.forEach(function (a) { sel.appendChild(h("option", { value: a.key }, a.label)); });
  }

  function buildSampleHistory(sample) {
    var box = $("#sample-history");
    if (!box) return;
    clearNode(box);
    if (!sample) { box.hidden = true; return; }
    var recs = resultsForSample(state, sample.id).slice().sort(function (a, b) {
      if (a.collectedDate !== b.collectedDate) return a.collectedDate < b.collectedDate ? -1 : 1;
      return a.recordedAt < b.recordedAt ? -1 : 1;
    });
    box.hidden = false;
    box.appendChild(h("strong", { text: "Recorded result history (" + recs.length + ")" }));
    box.appendChild(h("p", { class: "hint", text: "Every result you record or change is appended here, so an earlier result (including a Present/Fail) is never overwritten." }));
    if (!recs.length) { box.appendChild(h("p", { text: "No recorded results yet." })); return; }
    var tbody = h("tbody", {}, recs.map(function (r) {
      return h("tr", {}, [
        h("td", { text: r.collectedDate ? fmtDate(r.collectedDate) : "—" }),
        h("td", { text: resultLabel(r) }),
        h("td", { text: (r.value || "—") + (r.unit ? " " + r.unit : "") }),
        h("td", { text: r.labSampleId || "—" }),
        h("td", { text: r.recordedAt ? r.recordedAt.replace("T", " ") : "—" })
      ]);
    }));
    box.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "plain-table", id: "sample-history-table" }, [
      h("thead", {}, h("tr", {}, [h("th", { text: "Collected" }), h("th", { text: "Result" }), h("th", { text: "Value" }), h("th", { text: "Lab ID" }), h("th", { text: "Recorded" })])),
      tbody
    ])));
  }

  function openSampleModal(id) {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    if (systemLocked(state, sys)) { openPro("locked"); return false; }
    ui.editingSampleId = id || null;
    hideFormError("#sample-form-error");
    populateAnalyteSelect();
    var s = id ? findSample(state, id) : null;
    if (id && !s) { toast("Sample row not found.", "error"); return false; }
    if (s && s.systemId !== sys.id) { toast("That sample row belongs to another water system.", "error"); return false; }

    $("#sample-modal-title").textContent = s ? "Edit sample requirement" : "Add sample requirement";
    $("#sample-modal-context").textContent = "Water system: " + sys.name + ". Choose the frequency from your state monitoring schedule — TapProof does not pre-select one. A 3-year interval is reduced monitoring and needs your state's written approval.";
    $("#sample-analyte").value = s ? s.analyte : "total_coliform";
    $("#sample-name").value = s ? s.name : ANALYTE_MAP.total_coliform.defaultName;
    $("#sample-frequency").value = s ? s.frequency : "";
    $("#sample-custom-months").value = s && s.frequency === "custom" ? String(s.customMonths) : "";
    $("#sample-reduced-approved").checked = s ? s.reducedApproved === true : false;
    $("#sample-schedule-ref").value = s ? s.scheduleRef : "";
    $("#sample-unit").value = s ? s.unit : "";
    $("#sample-last").value = s ? s.lastCollected : "";
    $("#sample-next-override").value = s ? s.nextDueOverride : "";
    $("#sample-lab").value = s ? s.labName : "";
    $("#sample-id").value = s ? s.sampleId : "";
    $("#sample-result").value = s ? s.result : "pending";
    $("#sample-value").value = s ? s.value : "";
    $("#sample-notes").value = s ? s.notes : "";
    $("#sample-delete").hidden = !s;
    updateSampleFormForAnalyte();
    buildSampleHistory(s);
    openModal("#modal-sample");
    stampModalSnapshot("#modal-sample");
    return true;
  }

  function syncAnalyteFields() {
    var key = $("#sample-analyte").value;
    var meta = ANALYTE_MAP[key];
    if (!meta) return;
    var nameEl = $("#sample-name");
    var curName = nameEl.value.trim();
    var isDefaultName = curName === "" || ANALYTES.some(function (a) { return a.defaultName === curName; });
    if (isDefaultName) nameEl.value = meta.defaultName;
    var unitEl = $("#sample-unit");
    var curUnit = unitEl.value.trim();
    var isDefaultUnit = curUnit === "" || ANALYTES.some(function (a) { return a.unit === curUnit; });
    if (isDefaultUnit) unitEl.value = meta.unit;
    // No frequency is pre-selected: the user picks the interval from their state schedule.
    updateSampleFormForAnalyte();
  }

  function updateSampleFormForAnalyte() {
    var key = $("#sample-analyte").value;
    var freq = $("#sample-frequency").value;
    var resSel = $("#sample-result");
    if (resSel && resSel.options.length >= 3) {
      if (key === "total_coliform") {
        resSel.options[1].textContent = "Absent — pass";
        resSel.options[2].textContent = "Present — fail";
      } else {
        resSel.options[1].textContent = "Pass";
        resSel.options[2].textContent = "Fail";
      }
    }
    var wrap = $("#sample-custom-wrap");
    if (wrap) wrap.hidden = freq !== "custom";
    var red = $("#sample-reduced-wrap");
    if (red) red.hidden = freq !== "triennial";
    updateSampleNextHint();
  }

  function updateSampleNextHint() {
    var el = $("#sample-next-hint");
    if (!el) return;
    var freq = $("#sample-frequency").value;
    var months = 0;
    if (freq === "custom") {
      var m = parseStrictInt($("#sample-custom-months").value.trim());
      months = isNaN(m) ? 0 : m;
    } else months = FREQUENCIES[freq] ? FREQUENCIES[freq].months : 0;
    var last = $("#sample-last").value;
    var override = $("#sample-next-override").value;
    var parts = [];
    if (!freq) parts.push("Choose the frequency from your state monitoring schedule.");
    var calc = "";
    if (last && isISODate(last) && months > 0) calc = addMonthsISO(last, months);
    if (override && isISODate(override)) parts.push("Next due will be the manual override date: " + fmtDate(override) + ".");
    if (calc) parts.push("Calculated next due date: " + fmtDate(calc) + " (last collected + " + months + " month" + (months === 1 ? "" : "s") + ").");
    if (override && isISODate(override) && calc && override > calc) parts.push("The manual override is LATER than the calculated date (" + fmtDate(calc) + ") — it may hide a due sample. Verify with your state and consider clearing it.");
    if (override && isISODate(override) && calc && override < calc) parts.push("The manual override is earlier than the calculated date (" + fmtDate(calc) + ").");
    if (!last && !override) parts.push("Enter the last collected date to calculate a next due date, or set a manual override. With neither, the row shows as Overdue (“no date on record”).");
    if (freq === "custom" && months <= 0) parts.push("Enter the custom interval in whole months (1–120).");
    parts.push("Your state primacy agency sets your actual schedule.");
    el.textContent = parts.join(" ");
  }

  function recordResultIfChanged(sys, sample, old) {
    var hasAny = sample.result !== "pending" || sample.lastCollected !== "" || sample.value !== "" || sample.labName !== "" || sample.sampleId !== "";
    if (!hasAny) return true;
    if (old && old.lastCollected === sample.lastCollected && old.result === sample.result && old.value === sample.value &&
        old.unit === sample.unit && old.labName === sample.labName && old.sampleId === sample.sampleId &&
        old.notes === sample.notes && old.name === sample.name && old.analyte === sample.analyte) return true;
    if (state.results.length >= LIMITS.results) return false;
    state.results.push({
      id: newId("res"), systemId: sample.systemId, sampleId: sample.id, analyte: sample.analyte, name: sample.name,
      collectedDate: sample.lastCollected, result: sample.result, value: sample.value, unit: sample.unit,
      labName: sample.labName, labSampleId: sample.sampleId, notes: sample.notes, recordedAt: nowIso()
    });
    return true;
  }

  function saveSampleForm() {
    hideFormError("#sample-form-error");
    var sys = activeSystem(state);
    if (!sys) return showFormError("#sample-form-error", "Add a water system first.");
    if (systemLocked(state, sys)) return showFormError("#sample-form-error", "This water system is read-only on the Free plan. Pro is needed to add or edit its records.");
    var analyte = $("#sample-analyte").value;
    if (!hasOwn(ANALYTE_MAP, analyte)) return showFormError("#sample-form-error", "Choose a sample / analyte type.");
    var name = $("#sample-name").value.trim();
    if (!name) return showFormError("#sample-form-error", analyte === "custom" ? "Enter a display name for this custom sample." : "Enter a display name for this sample.");
    var frequency = $("#sample-frequency").value;
    if (!frequency) return showFormError("#sample-form-error", "Choose the frequency from your state monitoring schedule. TapProof does not pre-select one.");
    if (!hasOwn(FREQUENCIES, frequency)) return showFormError("#sample-form-error", "Choose a frequency.");
    var customMonths = 0;
    if (frequency === "custom") {
      customMonths = parseStrictInt($("#sample-custom-months").value.trim());
      if (isNaN(customMonths) || customMonths < 1 || customMonths > 120) return showFormError("#sample-form-error", "Custom interval must be a whole number of months from 1 to 120.");
    }
    var reducedApproved = !!$("#sample-reduced-approved").checked;
    if (frequency === "triennial" && !reducedApproved) return showFormError("#sample-form-error", "3-year (reduced) monitoring needs your state's written approval. Tick the confirmation box with your approval reference, or choose your regular frequency (for lead & copper the standard is every 6 months).");
    var scheduleRef = $("#sample-schedule-ref").value.trim();
    var last = $("#sample-last").value;
    var overrideVal = $("#sample-next-override").value;
    if (last && !isISODate(last)) return showFormError("#sample-form-error", "Last collected date is not a valid date.");
    if (last && last > todayISO()) return showFormError("#sample-form-error", "Last collected date cannot be in the future.");
    if (overrideVal && !isISODate(overrideVal)) return showFormError("#sample-form-error", "Next due override is not a valid date.");
    var value = $("#sample-value").value.trim();
    if (value.length > LIMITS.sampleValue) return showFormError("#sample-form-error", "Result value is too long (maximum " + LIMITS.sampleValue + " characters). Enter it as the lab reports it, for example 1.20 or <0.5.");
    if (hasControlChars(value)) return showFormError("#sample-form-error", "Result value contains characters that are not allowed.");
    var result = $("#sample-result").value;
    if (result !== "pending" && result !== "pass" && result !== "fail") return showFormError("#sample-form-error", "Choose a result.");

    var existing = ui.editingSampleId ? findSample(state, ui.editingSampleId) : null;
    if (ui.editingSampleId && !existing) return showFormError("#sample-form-error", "That sample row no longer exists.");
    var oldSnap = existing ? {
      lastCollected: existing.lastCollected, result: existing.result, value: existing.value, unit: existing.unit,
      labName: existing.labName, sampleId: existing.sampleId, notes: existing.notes, name: existing.name, analyte: existing.analyte
    } : null;

    // A new collection date makes an older manual override stale: clear it unless the user
    // just edited the override field in this same save.
    var override = overrideVal;
    if (existing && last !== existing.lastCollected && overrideVal === existing.nextDueOverride) override = "";

    var fields = {
      analyte: analyte, name: name, frequency: frequency, customMonths: customMonths,
      reducedApproved: reducedApproved, scheduleRef: scheduleRef,
      lastCollected: last, nextDueOverride: override,
      labName: $("#sample-lab").value.trim(), sampleId: $("#sample-id").value.trim(),
      result: result, value: value, unit: $("#sample-unit").value.trim(), notes: $("#sample-notes").value.trim()
    };

    if (existing) {
      Object.assign(existing, fields, { updatedAt: nowIso() });
      if (!recordResultIfChanged(sys, existing, oldSnap)) return showFormError("#sample-form-error", "The result history is full (" + LIMITS.results + " records). Export CSV and remove old records before adding more.");
      var ok = commit();
      closeModal("#modal-sample");
      renderAll();
      notifySaved(ok, "Sample row updated.");
    } else {
      if (state.samples.length >= LIMITS.samples) return showFormError("#sample-form-error", "This browser file already holds the maximum of " + LIMITS.samples + " sample rows.");
      var created = Object.assign({ id: newId("smp"), systemId: sys.id, createdAt: nowIso(), updatedAt: nowIso() }, fields);
      state.samples.push(created);
      if (!recordResultIfChanged(sys, created, null)) return showFormError("#sample-form-error", "The result history is full (" + LIMITS.results + " records). Export CSV and remove old records before adding more.");
      var ok2 = commit();
      closeModal("#modal-sample");
      renderAll();
      notifySaved(ok2, "Sample row added.");
    }
    return true;
  }

  function confirmDeleteSample(id) {
    var s = findSample(state, id);
    if (!s) return;
    var sys = findSystem(state, s.systemId);
    if (sys && systemLocked(state, sys)) { openPro("locked"); return; }
    askConfirm("Delete “" + s.name + "”?", "This removes the sample requirement and its result history from this browser. This cannot be undone. Export a CSV or backup first if you need the record.", "Delete sample", true, function () {
      state.results = state.results.filter(function (r) { return r.sampleId !== id; });
      state.samples = state.samples.filter(function (x) { return x.id !== id; });
      var ok = commit();
      renderAll();
      notifySaved(ok, "Sample row deleted.");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 29. Daily log modal                                                 */
  /* ------------------------------------------------------------------ */

  function defaultLogDateForMonth(month) {
    var today = todayISO();
    var cur = today.slice(0, 7);
    if (month === cur) return today;
    if (month < cur) {
      var y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
      return month + "-" + pad2(daysInMonth(y, m));
    }
    return today;
  }

  function buildLogHistory(log) {
    var box = $("#log-history");
    if (!box) return;
    clearNode(box);
    if (!log || !log.edits || !log.edits.length) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(h("strong", { text: "Earlier values kept for this day (" + log.edits.length + ")" }));
    box.appendChild(h("p", { class: "hint", text: "Each edit keeps the values that were there before it, with the time of the change." }));
    var tbody = h("tbody", {}, log.edits.slice().reverse().map(function (e) {
      return h("tr", {}, [
        h("td", { text: e.at ? e.at.replace("T", " ") : "—" }),
        h("td", { text: (e.freeCl || "—") + " / " + (e.totalCl || "—") + " / " + (e.ph || "—") }),
        h("td", { text: (e.turbidity || "—") + " / " + (e.gallons || "—") }),
        h("td", { text: e.collector || "—" }),
        h("td", { text: e.notes || "—" })
      ]);
    }));
    box.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "plain-table", id: "log-history-table" }, [
      h("thead", {}, h("tr", {}, [h("th", { text: "Changed at" }), h("th", { text: "Free / Total / pH" }), h("th", { text: "Turbidity / Gallons" }), h("th", { text: "Collector" }), h("th", { text: "Notes" })])),
      tbody
    ])));
  }

  function openLogModal(id) {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    if (systemLocked(state, sys)) { openPro("locked"); return false; }
    ui.editingLogId = id || null;
    hideFormError("#log-form-error");
    var l = id ? findLog(state, id) : null;
    if (id && !l) { toast("Daily log entry not found.", "error"); return false; }
    if (l && l.systemId !== sys.id) { toast("That log entry belongs to another water system.", "error"); return false; }
    $("#log-modal-title").textContent = l ? "Edit daily log" : "Log a day";
    $("#log-modal-context").textContent = "Water system: " + sys.name + ". Enter only what was measured — blank fields stay blank and are never treated as zero.";
    $("#log-date").value = l ? l.date : defaultLogDateForMonth(ui.logMonth);
    $("#log-collector").value = l ? l.collector : "";
    $("#log-fcl").value = l ? l.freeCl : "";
    $("#log-tcl").value = l ? l.totalCl : "";
    $("#log-ph").value = l ? l.ph : "";
    $("#log-turb").value = l ? l.turbidity : "";
    $("#log-gallons").value = l ? l.gallons : "";
    $("#log-notes").value = l ? l.notes : "";
    $("#log-delete").hidden = !l;
    buildLogHistory(l);
    openModal("#modal-log");
    stampModalSnapshot("#modal-log");
    return true;
  }

  /** Reads a numeric reading field. Blank stays "" (not measured); otherwise the exact text typed is kept. */
  function readLogReading(sel, label, min, max) {
    var raw = $(sel).value.trim();
    if (raw === "") return "";
    var n = parseNum(raw);
    if (n === null || isNaN(n)) throw new ValidationError(capitalize(label) + " must be a number (or leave it blank if it was not measured).");
    if (n < min || n > max) throw new ValidationError(capitalize(label) + " looks out of range (" + min + "–" + max + ").");
    return raw;
  }
  function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function saveLogForm() {
    hideFormError("#log-form-error");
    var sys = activeSystem(state);
    if (!sys) return showFormError("#log-form-error", "Add a water system first.");
    if (systemLocked(state, sys)) return showFormError("#log-form-error", "This water system is read-only on the Free plan. Pro is needed to add or edit its records.");
    var date = $("#log-date").value;
    if (!isISODate(date)) return showFormError("#log-form-error", "Enter a valid date (YYYY-MM-DD).");
    if (date > todayISO()) return showFormError("#log-form-error", "Date cannot be in the future.");
    var collector = $("#log-collector").value.trim();
    if (!collector) return showFormError("#log-form-error", "Enter the collector's initials.");
    var fields;
    try {
      fields = {
        date: date,
        collector: collector,
        freeCl: readLogReading("#log-fcl", "free chlorine (mg/L)", 0, 100),
        totalCl: readLogReading("#log-tcl", "total chlorine (mg/L)", 0, 100),
        ph: readLogReading("#log-ph", "pH", 0, 14),
        turbidity: readLogReading("#log-turb", "turbidity (NTU)", 0, 1000),
        gallons: readLogReading("#log-gallons", "gallons pumped", 0, 10000000),
        notes: $("#log-notes").value.trim()
      };
    } catch (e) {
      if (e instanceof ValidationError) return showFormError("#log-form-error", e.message);
      throw e;
    }
    if (fields.freeCl === "" && fields.totalCl === "" && fields.ph === "" && fields.turbidity === "" && fields.gallons === "") {
      return showFormError("#log-form-error", "Enter at least one measured value: free chlorine, total chlorine, pH, turbidity or gallons. Leave a field blank only if it was not measured.");
    }
    var dup = findLogByDate(state, sys.id, date);
    if (dup && dup.id !== ui.editingLogId) return showFormError("#log-form-error", "A daily log entry for " + fmtDate(date) + " already exists. Edit that entry instead of adding a second one.");
    if (ui.editingLogId) {
      var l = findLog(state, ui.editingLogId);
      if (!l) return showFormError("#log-form-error", "That log entry no longer exists.");
      var changed = ["freeCl", "totalCl", "ph", "turbidity", "gallons", "collector", "notes", "date"].some(function (k) { return (l[k] || "") !== (fields[k] || ""); });
      if (changed) {
        if (!Array.isArray(l.edits)) l.edits = [];
        if (l.edits.length >= LIMITS.logEdits) l.edits.shift();
        l.edits.push({ at: nowIso(), freeCl: l.freeCl, totalCl: l.totalCl, ph: l.ph, turbidity: l.turbidity, gallons: l.gallons, collector: l.collector, notes: l.notes });
      }
      Object.assign(l, fields);
      ui.logMonth = date.slice(0, 7);
      var ok = commit();
      closeModal("#modal-log");
      renderAll();
      notifySaved(ok, "Daily log updated.");
    } else {
      if (state.logs.length >= LIMITS.logs) return showFormError("#log-form-error", "This browser file already holds the maximum of " + LIMITS.logs + " daily log entries.");
      state.logs.push(Object.assign({ id: newId("log"), systemId: sys.id, enteredAt: nowIso(), edits: [] }, fields));
      ui.logMonth = date.slice(0, 7);
      var ok2 = commit();
      closeModal("#modal-log");
      renderAll();
      notifySaved(ok2, "Daily log entry saved.");
    }
    return true;
  }

  function confirmDeleteLog(id) {
    var l = findLog(state, id);
    if (!l) return;
    var sys = findSystem(state, l.systemId);
    if (sys && systemLocked(state, sys)) { openPro("locked"); return; }
    askConfirm("Delete the daily log entry for " + fmtDate(l.date) + "?", "This removes that day's readings and their edit history from this browser. The day will then show as a missing day. This cannot be undone.", "Delete entry", true, function () {
      state.logs = state.logs.filter(function (x) { return x.id !== id; });
      var ok = commit();
      renderAll();
      notifySaved(ok, "Daily log entry deleted.");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 30. CCR row modal                                                   */
  /* ------------------------------------------------------------------ */

  function openCcrRowModal(id) {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    if (systemLocked(state, sys)) { openPro("locked"); return false; }
    ui.editingCcrRowId = id || null;
    hideFormError("#ccrrow-form-error");
    var r = id ? findCcrRow(state, id) : null;
    if (id && !r) { toast("Contaminant row not found.", "error"); return false; }
    if (r && (r.systemId !== sys.id || r.year !== ui.ccrYear)) { toast("That row belongs to another year or water system.", "error"); return false; }
    $("#ccrrow-modal-title").textContent = r ? "Edit contaminant row" : "Add contaminant row";
    $("#ccrrow-modal-context").textContent = "Water system: " + sys.name + " · reporting year " + ui.ccrYear + ". Copy values from certified lab reports and your state's CCR template.";
    $("#ccr-contaminant").value = r ? r.contaminant : "";
    $("#ccr-mcl").value = r ? r.mcl : "";
    $("#ccr-mclg").value = r ? r.mclg : "";
    $("#ccr-level").value = r ? r.level : "";
    $("#ccr-range").value = r ? r.range : "";
    $("#ccr-violation").value = r ? r.violation : "";
    $("#ccr-source").value = r ? r.source : "";
    $("#ccrrow-delete").hidden = !r;
    openModal("#modal-ccr-row");
    stampModalSnapshot("#modal-ccr-row");
    return true;
  }

  function saveCcrRowForm() {
    hideFormError("#ccrrow-form-error");
    var sys = activeSystem(state);
    if (!sys) return showFormError("#ccrrow-form-error", "Add a water system first.");
    if (systemLocked(state, sys)) return showFormError("#ccrrow-form-error", "This water system is read-only on the Free plan. Pro is needed to add or edit its records.");
    var contaminant = $("#ccr-contaminant").value.trim();
    if (!contaminant) return showFormError("#ccrrow-form-error", "Enter the contaminant name.");
    var violation = $("#ccr-violation").value;
    if (violation !== "Y" && violation !== "N" && violation !== "") return showFormError("#ccrrow-form-error", "Choose Y, N, or “not verified yet” for the violation flag.");
    var fields = {
      contaminant: contaminant,
      mcl: $("#ccr-mcl").value.trim(),
      mclg: $("#ccr-mclg").value.trim(),
      level: $("#ccr-level").value.trim(),
      range: $("#ccr-range").value.trim(),
      violation: violation,
      source: $("#ccr-source").value.trim()
    };
    if (ui.editingCcrRowId) {
      var r = findCcrRow(state, ui.editingCcrRowId);
      if (!r) return showFormError("#ccrrow-form-error", "That row no longer exists.");
      Object.assign(r, fields);
      var ok = commit();
      closeModal("#modal-ccr-row");
      renderAll();
      notifySaved(ok, "Contaminant row updated.");
    } else {
      if (state.ccrRows.length >= LIMITS.ccrRows) return showFormError("#ccrrow-form-error", "This browser file already holds the maximum of " + LIMITS.ccrRows + " CCR rows.");
      state.ccrRows.push(Object.assign({ id: newId("ccr"), systemId: sys.id, year: ui.ccrYear }, fields));
      var ok2 = commit();
      closeModal("#modal-ccr-row");
      renderAll();
      notifySaved(ok2, "Contaminant row added.");
    }
    return true;
  }

  function confirmDeleteCcrRow(id) {
    var r = findCcrRow(state, id);
    if (!r) return;
    var sys = findSystem(state, r.systemId);
    if (sys && systemLocked(state, sys)) { openPro("locked"); return; }
    askConfirm("Delete the “" + r.contaminant + "” row?", "This removes the contaminant row from the " + r.year + " CCR draft worksheet in this browser. This cannot be undone.", "Delete row", true, function () {
      state.ccrRows = state.ccrRows.filter(function (x) { return x.id !== id; });
      var ok = commit();
      renderAll();
      notifySaved(ok, "Contaminant row deleted.");
    });
  }

  function pullCcrFromSamples() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return; }
    if (systemLocked(state, sys)) { openPro("locked"); return; }
    var year = ui.ccrYear;
    var existing = ccrRowsOf(state, sys.id, year);
    var have = {};
    existing.forEach(function (r) { have[(r.contaminant + "|" + r.level).toLowerCase()] = true; });
    var candidates = resultsOf(state, sys.id).filter(function (r) {
      return r.result !== "pending" && r.value !== "" && r.collectedDate && Number(r.collectedDate.slice(0, 4)) === year;
    });
    // Only the latest recorded result of each sample row is offered for the year
    // (an older superseded result kept in the history is not pulled again).
    var latestBySample = {};
    candidates.forEach(function (r) {
      var cur = latestBySample[r.sampleId];
      if (!cur || (r.collectedDate + "|" + r.recordedAt) >= (cur.collectedDate + "|" + cur.recordedAt)) latestBySample[r.sampleId] = r;
    });
    candidates = Object.keys(latestBySample).map(function (k) { return latestBySample[k]; });
    if (!candidates.length) {
      toast("No recorded results with a value and a " + year + " collection date are on file. Record a result on a sample row first.", "error");
      return;
    }
    var toAdd = candidates.filter(function (r) {
      var level = r.value + (r.unit ? " " + r.unit : "");
      return !have[(r.name + "|" + level).toLowerCase()];
    });
    if (!toAdd.length) {
      toast("The " + year + " recorded results with values are already listed as CCR rows.");
      return;
    }
    askConfirm(
      "Add " + toAdd.length + " starter row(s) from recorded results?",
      "Creates rows from recorded results dated in " + year + ": contaminant name and value only. MCL, MCLG, range, violation flag and likely source stay for you to fill from the certified lab report and your state's CCR template. The violation flag starts as “not verified”. For Lead & Copper enter the 90th percentile and site count; for TTHM/HAA5 enter the LRAA — not a single sample value. Verify every value.",
      "Add " + toAdd.length + " row(s)", false, function () {
        toAdd.forEach(function (r) {
          state.ccrRows.push({
            id: newId("ccr"), systemId: sys.id, year: year,
            contaminant: r.name,
            mcl: "", mclg: "",
            level: r.value + (r.unit ? " " + r.unit : ""),
            range: "", violation: "", source: ""
          });
        });
        var ok = commit();
        renderAll();
        notifySaved(ok, toAdd.length + " starter row(s) added. Fill in MCL, MCLG, range, violation flag and source from the certified lab report.");
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* 31. Pro modal, checkout, license verification                       */
  /* ------------------------------------------------------------------ */

  function checkoutConfigured() {
    return !!(CFG.productId && CFG.checkoutUrlMonthly && CFG.checkoutUrlAnnual);
  }

  function showProMessage(text, kind) {
    var el = $("#pro-message");
    if (!el) return;
    el.hidden = false;
    el.textContent = text;
    el.className = "notice" + (kind ? " " + kind : "");
  }

  function updateProStatusUI() {
    var pro = isPro(state);
    var status = $("#pro-status");
    if (status) {
      if (pro) status.textContent = "Pro is active on this browser" + (state.pro.lastCheckedAt ? " — last confirmed " + state.pro.lastCheckedAt.replace("T", " ") : "") + ". TapProof rechecks the license with Gumroad about once a week.";
      else status.textContent = "This browser is on the Free plan: 1 water system in full; further systems stay readable and exportable but read-only.";
    }
    var rc = $("#btn-recheck-license"); if (rc) rc.hidden = !pro;
    var da = $("#btn-deactivate"); if (da) da.hidden = !pro;
  }

  function openPro(reason) {
    var configured = checkoutConfigured();
    var unconf = $("#pro-unconfigured");
    if (unconf) unconf.hidden = configured;
    var bm = $("#btn-checkout-monthly"), ba = $("#btn-checkout-annual");
    if (bm) bm.disabled = !configured;
    if (ba) ba.disabled = !configured;
    var ctx = $("#pro-context");
    if (ctx) {
      if (ui.isDemo) ctx.textContent = "You are viewing sample data. Exit sample data before verifying a license key — sample data is never saved.";
      else if (reason === "locked") ctx.textContent = "This water system is read-only on the Free plan. Pro removes the 1-system limit so every system can be edited — every feature is included for each system.";
      else if (reason === "limit") ctx.textContent = "The Free plan covers 1 water system in full. Pro removes the 1-system limit — parks, wells or HOAs. One browser file holds up to " + LIMITS.systems + " water systems.";
      else ctx.textContent = "Free covers 1 water system in full. Pro removes the 1-system limit — parks, wells or HOAs — with every feature included for each system. One browser file holds up to " + LIMITS.systems + " water systems.";
    }
    var msg = $("#pro-message"); if (msg) { msg.hidden = true; msg.textContent = ""; msg.className = "notice"; }
    var keyEl = $("#pro-key");
    if (keyEl) keyEl.value = state.pro.unlocked ? state.pro.key : "";
    updateProStatusUI();
    openModal("#modal-pro");
  }

  function startCheckout(which) {
    if (ui.isDemo) { showProMessage("Exit sample data before starting checkout.", "error"); return false; }
    if (!checkoutConfigured()) { showProMessage("Payment setup pending — checkout is not open yet. No payment was started.", "error"); return false; }
    var url = which === "monthly" ? CFG.checkoutUrlMonthly : CFG.checkoutUrlAnnual;
    if (!/^https:\/\/[^\s]+$/.test(url)) { showProMessage("The checkout link in config.js is not a valid https address.", "error"); return false; }
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  }

  function setLicenseButtonsDisabled(disabled) {
    ["#btn-verify-license", "#btn-recheck-license", "#btn-deactivate", "#btn-checkout-monthly", "#btn-checkout-annual"].forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      if (sel === "#btn-checkout-monthly" || sel === "#btn-checkout-annual") el.disabled = disabled || !checkoutConfigured() || ui.isDemo;
      else el.disabled = disabled;
    });
  }

  function isPastTimestamp(v) {
    if (!v) return false;
    var t = Date.parse(v);
    return !isNaN(t) && t <= Date.now();
  }

  function verifyLicense(opts) {
    opts = opts || {};
    var recheck = !!opts.recheck;
    var silent = !!opts.silent;
    if (ui.licenseBusy) return false;
    if (ui.isDemo) {
      if (!silent) showProMessage("Exit sample data before verifying a license key — sample data is never saved.", "error");
      return false;
    }
    var key = recheck ? (state.pro.key || $("#pro-key").value.trim()) : $("#pro-key").value.trim();
    if (!key) { if (!silent) showProMessage("Paste your Gumroad license key first.", "error"); return false; }
    if (key.length > 120) { if (!silent) showProMessage("That license key is too long to be a Gumroad key.", "error"); return false; }
    if (!CFG.productId) {
      if (!silent) showProMessage("Payment setup pending — license verification is not available until the product is published. No license was checked and nothing was unlocked.", "error");
      return false;
    }
    if (!/^https:\/\//.test(CFG.gumroadVerifyUrl || "")) { if (!silent) showProMessage("The verification address in config.js is not a valid https address.", "error"); return false; }
    ui.licenseBusy = true;
    if (!silent) showProMessage(recheck ? "Rechecking your license with Gumroad…" : "Verifying your license with Gumroad…", "");
    setLicenseButtonsDisabled(true);
    var body = new URLSearchParams();
    body.set("product_id", CFG.productId);
    body.set("license_key", key);
    body.set("increment_uses_count", "false");
    function done() { ui.licenseBusy = false; setLicenseButtonsDisabled(false); }
    fetch(CFG.gumroadVerifyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
      body: body.toString()
    }).then(function (res) {
      return res.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) { j = null; }
        return { ok: res.ok, status: res.status, json: j };
      });
    }).then(function (r) {
      done();
      if (!r.json || typeof r.json !== "object") {
        // HTTP 4xx is an explicit rejection: on a recheck it turns Pro off immediately.
        if (r.status >= 400 && r.status < 500) {
          if (recheck && isPro(state)) { revokePro("Gumroad rejected the license check (HTTP " + r.status + "). Pro was turned off on this browser. Verify your key again or contact support."); return; }
          if (!silent) showProMessage("Gumroad rejected the license check (HTTP " + r.status + "). Check your license key or contact support.", "error");
          return;
        }
        if (recheck && recheckGrace("Gumroad could not be read cleanly (HTTP " + r.status + ").")) return;
        if (!silent) showProMessage("Gumroad could not be reached cleanly (HTTP " + r.status + "). Try again in a moment." + (recheck ? " Your Pro status on this browser is unchanged." : ""), "error");
        return;
      }
      handleLicenseResponse(r.json, key, recheck, silent);
    }).catch(function () {
      done();
      if (recheck && recheckGrace("Could not reach Gumroad (network error).")) return;
      if (!silent) showProMessage("Could not reach Gumroad (network error). Check your connection and try again." + (recheck ? " Your Pro status on this browser is unchanged." : ""), "error");
    });
    return true;
  }

  /**
   * Offline grace for a weekly recheck: a network failure keeps Pro only while the
   * last successful verification is no more than 14 days old. After that Pro is turned off.
   */
  function recheckGrace(networkMessage) {
    if (!isPro(state)) return false;
    var lastVerified = state.pro.verifiedAt ? state.pro.verifiedAt.slice(0, 10) : "";
    var days = lastVerified && isISODate(lastVerified) ? daysBetween(lastVerified, todayISO()) : 9999;
    if (days <= OFFLINE_GRACE_DAYS) {
      showProMessage(networkMessage + " Pro stays active on this browser for now (last confirmed " + (lastVerified || "unknown") + "). TapProof will try again later.", "");
      return true;
    }
    revokePro("Could not confirm your license with Gumroad for more than " + OFFLINE_GRACE_DAYS + " days (" + networkMessage + "). Pro was turned off on this browser — reconnect and verify your key again.");
    return true;
  }

  function revokePro(message) {
    if (isPro(state)) {
      state.pro.unlocked = false;
      state.pro.lastCheckedAt = nowIso();
      commit();
      renderAll();
      updateProStatusUI();
    }
    showProMessage(message, "error");
  }

  function handleLicenseResponse(json, key, recheck, silent) {
    if (!json || json.success !== true) {
      var m = (json && typeof json.message === "string" && json.message) ? json.message : "the license key was not accepted.";
      if (recheck && isPro(state)) {
        // An explicit rejection (success:false) ends Pro on this browser immediately.
        revokePro("Gumroad did not confirm this license: " + m + " Pro was turned off on this browser. Verify your key again or contact support.");
      } else if (!silent) {
        showProMessage("License not accepted: " + m, "error");
      }
      return;
    }
    var p = isPlainObject(json.purchase) ? json.purchase : null;
    if (!p) {
      if (recheck && isPro(state)) { revokePro("Gumroad did not return purchase details for this license key, so Pro was turned off on this browser."); return; }
      if (!silent) showProMessage("Gumroad did not return purchase details for this key, so Pro was not unlocked.", "error");
      return;
    }
    if (p.product_id !== CFG.productId) {
      if (recheck && isPro(state)) { revokePro("Gumroad reported that this license key belongs to a different product. Pro was turned off on this browser."); return; }
      if (!silent) showProMessage("That license key belongs to a different product, so Pro was not unlocked.", "error");
      return;
    }
    if (p.refunded === true) { revokePro("This purchase has been refunded, so Pro is not active."); return; }
    var disputed = p.chargebacked === true || (p.disputed === true && p.dispute_won !== true);
    if (disputed) { revokePro("This purchase is marked as charged back or disputed, so Pro is not active."); return; }
    var ended = isPastTimestamp(p.subscription_ended_at) || isPastTimestamp(p.subscription_cancelled_at) || isPastTimestamp(p.subscription_failed_at);
    if (ended) { revokePro("This subscription has ended, failed or been cancelled, so Pro is not active. Resubscribe or contact support if this looks wrong."); return; }
    // Purchase email from Gumroad is deliberately not stored (privacy).
    state.pro = { unlocked: true, key: key, email: "", verifiedAt: nowIso(), lastCheckedAt: nowIso() };
    commit();
    renderAll();
    updateProStatusUI();
    if (!silent) showProMessage("Pro is now active on this browser. The 1-system limit is removed.", "ok");
  }

  /** Weekly background recheck: called at startup. Silent; failures follow the rules in verifyLicense(). */
  function maybeAutoRecheck() {
    if (ui.isDemo || persist.corrupt) return;
    if (!isPro(state)) return;
    if (!CFG.productId || !state.pro.key) return;
    var last = state.pro.lastCheckedAt ? state.pro.lastCheckedAt.slice(0, 10) : "";
    if (last && isISODate(last) && daysBetween(last, todayISO()) < BACKGROUND_CHECK_DAYS) return;
    verifyLicense({ recheck: true, silent: true });
  }

  function confirmDeactivatePro() {
    askConfirm(
      "Deactivate Pro on this browser?",
      "Pro stays locked on this browser until you verify your license key again. All your data is kept — but if the file has more than one water system, only the first stays editable on the Free plan; the others stay readable, exportable and printable but read-only.",
      "Deactivate Pro", true, function () {
        state.pro.unlocked = false;
        state.pro.lastCheckedAt = nowIso();
        var ok = commit();
        renderAll();
        updateProStatusUI();
        notifySaved(ok, "Pro was deactivated on this browser. Your data is kept; verify your license key again to unlock Pro.");
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* 32. System actions, demo mode, exports                              */
  /* ------------------------------------------------------------------ */

  function addSystemOrGate() {
    if (!isPro(state) && state.systems.length >= CFG.freeSystemLimit) { openPro("limit"); return; }
    openSystemModal(null);
  }

  function setActiveSystem(id) {
    var sys = findSystem(state, id);
    if (!sys) return;
    state.activeSystemId = id;
    var ok = commit();
    renderAll();
    notifySaved(ok, "Now using " + sys.name + ".");
  }

  function hasUnsavedChanges() {
    return !ui.isDemo && (persist.failed || persist.conflict || persist.blocked);
  }

  function enterDemo() {
    if (ui.isDemo || persist.corrupt) return;
    if (hasUnsavedChanges()) {
      toast("Your latest changes are NOT saved in this browser. Download a backup before opening sample data.", "error");
      return;
    }
    ui.realState = state;
    ui.isDemo = true;
    state = buildDemoData(todayISO());
    ui.tab = "dashboard";
    ui.logMonth = "";
    ui.morMonth = "";
    ui.ccrYear = 0;
    renderAll();
    toast("Sample data loaded in memory only — nothing is saved to your browser.", "ok");
  }

  function exitDemo() {
    if (!ui.isDemo) return;
    ui.isDemo = false;
    state = ui.realState || freshState();
    ui.realState = null;
    ui.tab = "dashboard";
    ui.logMonth = "";
    ui.morMonth = "";
    ui.ccrYear = 0;
    renderAll();
    toast("Back to your own records.");
  }

  function exportFileBase() { return "tapproof-" + (ui.isDemo ? "SAMPLE-" : ""); }

  function exportSamplesCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "samples-" + todayISO() + ".csv", buildSamplesCSV(state, sys, ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample sampling schedule downloaded (stamped SAMPLE DATA)." : "Sampling schedule CSV downloaded. Import as text if your spreadsheet must keep leading zeros in IDs.", "ok");
    return true;
  }

  function exportResultsCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "results-history-" + todayISO() + ".csv", buildResultsCSV(state, sys, ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample result history downloaded (stamped SAMPLE DATA)." : "Result history CSV downloaded.", "ok");
    return true;
  }

  function exportCcrCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "ccr-rows-" + todayISO() + ".csv", buildCcrCSV(state, sys, ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample CCR rows downloaded (stamped SAMPLE DATA)." : "CCR worksheet rows CSV downloaded.", "ok");
    return true;
  }

  function exportAllLogsCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "daily-logs-all-" + todayISO() + ".csv", buildLogsCSV(state, sys, logsOf(state, sys.id), ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample daily logs downloaded (stamped SAMPLE DATA)." : "Daily logs CSV downloaded.", "ok");
    return true;
  }

  function exportLogMonthCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    var logs = logsOf(state, sys.id).filter(function (l) { return l.date.slice(0, 7) === ui.logMonth; });
    downloadFile(exportFileBase() + "daily-logs-" + ui.logMonth + ".csv", buildLogsCSV(state, sys, logs, ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample daily log downloaded (stamped SAMPLE DATA)." : "Daily log CSV for " + monthLabel(ui.logMonth) + " downloaded.", "ok");
    return true;
  }

  function exportMorCSV() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "mor-" + ui.morMonth + ".csv", buildMorCSV(state, sys, ui.morMonth, todayISO(), ui.isDemo), "text/csv;charset=utf-8");
    toast(ui.isDemo ? "Sample MOR worksheet downloaded (stamped SAMPLE DATA)." : "MOR worksheet CSV for " + monthLabel(ui.morMonth) + " downloaded.", "ok");
    return true;
  }

  function exportICS() {
    var sys = activeSystem(state);
    if (!sys) { toast("Add a water system first.", "error"); return false; }
    downloadFile(exportFileBase() + "reminders-" + todayISO() + ".ics", buildICS(state, sys, todayISO(), ui.isDemo), "text/calendar;charset=utf-8");
    toast(ui.isDemo ? "Sample .ics downloaded (marked [SAMPLE])." : ".ics reminder file downloaded (next 12 months + overdue reminders).", "ok");
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* 33. Backup, restore, corrupt-storage handling                       */
  /* ------------------------------------------------------------------ */

  function downloadBackup() {
    var json = buildBackupJSON(state, ui.isDemo);
    // A backup must always pass the same validation that restore uses (a SAMPLE export is
    // stamped sample:true by design and is checked with the data validator instead).
    var parsed = null;
    try { parsed = JSON.parse(json); } catch (e) { parsed = null; }
    var selfCheck;
    if (!parsed) selfCheck = { ok: false, error: "the backup could not be read back." };
    else if (ui.isDemo) {
      var dv = validateData(parsed.data);
      selfCheck = { ok: parsed.sample === true && dv.ok, error: dv.error };
    } else selfCheck = validateBackup(parsed);
    if (!selfCheck.ok) {
      toast("This backup could not be validated and was not downloaded: " + selfCheck.error, "error");
      return false;
    }
    var name = (ui.isDemo ? "tapproof-SAMPLE-backup-" : "tapproof-backup-") + todayISO() + ".json";
    downloadFile(name, json, "application/json");
    if (!ui.isDemo) {
      state.lastBackupAt = nowIso();
      commit();
      updateChrome();
      if (ui.tab === "backup" || ui.tab === "dashboard") renderAll();
    }
    toast(ui.isDemo ? "Sample backup downloaded (stamped SAMPLE — cannot be restored as real records)." : "Backup downloaded. Keep it somewhere safe.", "ok");
    return true;
  }

  function showBackupStatus(kind, text) {
    var el = $("#backup-status");
    if (!el) return;
    el.hidden = false;
    el.className = "backup-status backup-status-" + (kind === "error" ? "error" : "done");
    el.textContent = text;
  }

  function resetFileInput(input) {
    try { if (input) input.value = ""; } catch (e) { /* ignore */ }
  }

  function handleRestoreFile(file, input, fromCorrupt) {
    function err(msg) {
      if (fromCorrupt) showFormError("#corrupt-error", msg);
      else showBackupStatus("error", msg);
    }
    if (!file) return;
    if (file.size > LIMITS.backupChars) {
      err("That file is larger than " + Math.round(LIMITS.backupChars / (1024 * 1024)) + " MB and was not opened. Nothing was changed.");
      resetFileInput(input);
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var text = String(reader.result || "");
      resetFileInput(input);
      if (text.length > LIMITS.backupChars) { err("That file is larger than " + Math.round(LIMITS.backupChars / (1024 * 1024)) + " MB and was not opened. Nothing was changed."); return; }
      var obj;
      try { obj = JSON.parse(text); } catch (e) { err("That file is not valid JSON. Nothing was changed."); return; }
      var res = validateBackup(obj);
      if (!res.ok) { err(res.error + " Nothing was changed."); return; }
      var data = res.data;
      var nS = data.systems.length, nSm = data.samples.length, nL = data.logs.length, nC = data.ccrRows.length;
      var msg = "Backup contains " + nS + " water system(s), " + nSm + " sample row(s), " + nL + " daily log entr" + (nL === 1 ? "y" : "ies") + " and " + nC + " CCR row(s). Restoring replaces everything currently in this browser.";
      if (!isPro(state) && nS > 1) msg += " On the Free plan only the first system stays editable; the others are kept, readable and exportable but read-only until Pro is active.";
      msg += " Pro status is not taken from the backup — it stays as it is on this browser.";
      if (fromCorrupt) hideFormError("#corrupt-error");
      askConfirm("Restore this backup?", msg, "Restore backup", true, function () { applyRestore(data, fromCorrupt); });
    };
    reader.onerror = function () { err("The file could not be read. Nothing was changed."); resetFileInput(input); };
    reader.readAsText(file);
  }

  function applyRestore(data, fromCorrupt) {
    var keepPro = fromCorrupt ? emptyPro() : deepClone(state.pro || emptyPro());
    var clean = data;
    clean.pro = keepPro;
    if (!clean.systems.length) clean.activeSystemId = "";
    else if (!clean.activeSystemId || !findSystem(clean, clean.activeSystemId)) clean.activeSystemId = clean.systems[0].id;
    ui.isDemo = false;
    ui.realState = null;
    state = clean;
    var curRaw = null;
    try { curRaw = window.localStorage.getItem(STORAGE_KEY); } catch (e) { persist.blocked = true; }
    persist.lastSavedRaw = curRaw;
    persist.conflict = false;
    persist.failed = false;
    persist.savedError = "";
    persist.corrupt = false;
    persist.corruptDetail = "";
    ui.tab = "dashboard";
    ui.logMonth = "";
    ui.morMonth = "";
    ui.ccrYear = 0;
    hideFormError("#corrupt-error");
    var okSaved = persistState();
    renderAll();
    if (okSaved) {
      showBackupStatus("done", "Backup restored: " + state.systems.length + " water system(s), " + state.samples.length + " sample row(s), " + state.logs.length + " daily log entr" + (state.logs.length === 1 ? "y" : "ies") + " saved in this browser.");
      toast("Backup restored.", "ok");
    } else {
      showBackupStatus("error", "The backup was loaded in memory, but it could not be saved to this browser yet. Download a backup before closing this tab.");
      toast("Restored in memory only — could not save to this browser.", "error");
    }
  }

  function corruptDownloadRaw() {
    var raw = null;
    try { raw = window.localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    if (raw === null) { toast("There is no unreadable data in this browser's storage to download.", "error"); return; }
    downloadFile("tapproof-unreadable-data-" + todayISO() + ".txt", raw, "text/plain;charset=utf-8");
    toast("Unreadable data downloaded.", "ok");
  }

  function corruptStartFresh() {
    askConfirm(
      "Start fresh?",
      "This replaces the unreadable saved data in this browser with an empty workspace and deletes the unreadable data. Download it first if you may want to recover it. This cannot be undone.",
      "Start fresh", true, function () {
        try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
        var still = "unreadable";
        try { still = window.localStorage.getItem(STORAGE_KEY); } catch (e2) { still = "error"; }
        if (still !== null) {
          showFormError("#corrupt-error", "The unreadable data could not be deleted from this browser's storage. Nothing was cleared.");
          return;
        }
        persist.corrupt = false;
        persist.corruptDetail = "";
        persist.lastSavedRaw = null;
        persist.conflict = false;
        persist.failed = false;
        state = freshState();
        ui.tab = "dashboard";
        ui.logMonth = "";
        ui.morMonth = "";
        ui.ccrYear = 0;
        hideFormError("#corrupt-error");
        renderAll();
        toast("Started fresh. Nothing has been saved yet.");
      }
    );
  }

  function confirmClearAll() {
    if (ui.isDemo) return;
    askConfirm(
      "Delete all data in this browser?",
      "This removes every water system, sample row, result history, daily log, CCR row, deadline record and your Pro status from this browser. This cannot be undone. Download a backup first if you might need it.",
      "Delete all data", true, function () {
        try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
        var still = "unreadable";
        try { still = window.localStorage.getItem(STORAGE_KEY); } catch (e2) { still = "error"; }
        if (still !== null) {
          showBackupStatus("error", "The data could not be deleted from this browser's storage. Nothing was cleared.");
          toast("Nothing was deleted — browser storage refused the change.", "error");
          return;
        }
        persist.lastSavedRaw = null;
        persist.conflict = false;
        persist.failed = false;
        persist.savedError = "";
        state = freshState();
        ui.tab = "dashboard";
        ui.logMonth = "";
        ui.morMonth = "";
        ui.ccrYear = 0;
        renderAll();
        showBackupStatus("done", "All data in this browser was deleted.");
        toast("All data deleted from this browser.");
      }
    );
  }

  function retrySave() {
    if (ui.isDemo) return;
    var ok = persistState();
    updateChrome();
    if (ok) toast("Changes saved to this browser.", "ok");
    else if (persist.conflict) toast("Another tab or window changed the file. Reload this tab to continue safely.", "error");
    else toast("Still could not save to this browser. Free some space or download a backup.", "error");
  }

  function setCcrTracker(field, value) {
    var sys = activeSystem(state);
    if (!sys) return;
    if (systemLocked(state, sys)) { openPro("locked"); renderAll(); return; }
    var v = value || "";
    if (v !== "" && !isISODate(v)) { toast("Enter a valid date or leave the field blank.", "error"); renderAll(); return; }
    if (v !== "" && v > todayISO()) { toast("Date cannot be in the future — record a delivery or certification date only after it happened.", "error"); renderAll(); return; }
    var rec = findCcrStatus(state, sys.id, ui.ccrYear);
    if (!rec) {
      if (v === "") return;
      rec = { id: newId("ccrs"), systemId: sys.id, year: ui.ccrYear, deliveredOn: "", certifiedOn: "" };
      state.ccrStatus.push(rec);
    }
    rec[field] = v;
    if (!rec.deliveredOn && !rec.certifiedOn) {
      state.ccrStatus = state.ccrStatus.filter(function (r) { return r.id !== rec.id; });
    }
    var ok = commit();
    renderAll();
    notifySaved(ok, "CCR deadline record saved.");
  }

  /* ------------------------------------------------------------------ */
  /* 34. Event binding and boot                                          */
  /* ------------------------------------------------------------------ */

  function on(sel, ev, fn) {
    var el = $(sel);
    if (el) el.addEventListener(ev, fn);
  }

  function checkDayRollover() {
    if (persist.corrupt) return;
    var t = todayISO();
    if (t !== ui.lastDay) renderAll();
  }

  function bindEvents() {
    $$(".tab").forEach(function (btn) {
      btn.addEventListener("click", function () { showTab(btn.getAttribute("data-tab")); });
    });
    var tabbar = $(".tabs");
    if (tabbar) {
      tabbar.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
        var tabs = $$(".tab", tabbar);
        var idx = tabs.indexOf(document.activeElement);
        if (idx < 0) return;
        e.preventDefault();
        var next = idx;
        if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
        else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = tabs.length - 1;
        tabs[next].focus();
        showTab(tabs[next].getAttribute("data-tab"));
      });
    }

    on("#plan-pill", "click", function () { openPro("plan"); });
    on("#btn-exit-demo", "click", exitDemo);
    on("#btn-view-demo", "click", function () { if (ui.isDemo) exitDemo(); else enterDemo(); });
    on("#btn-open-pro-help", "click", function () { openPro("plan"); });
    on("#btn-open-terms", "click", function () { openModal("#modal-terms"); });
    on("#btn-open-terms-help", "click", function () { openModal("#modal-terms"); });
    on("#btn-sys-terms-link", "click", function () { openModal("#modal-terms"); });
    on("#btn-pro-terms-link", "click", function () { openModal("#modal-terms"); });

    // Modal close buttons
    $$("[data-close-modal]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var overlay = btn.closest(".modal-overlay");
        if (!overlay) return;
        if (overlay.id === "modal-confirm") ui.confirmCb = null;
        overlay.hidden = true;
        restoreFocusAfterModal();
      });
    });
    on("#confirm-cancel", "click", function () { ui.confirmCb = null; closeModal("#modal-confirm"); });
    on("#confirm-ok", "click", function () {
      var cb = ui.confirmCb;
      ui.confirmCb = null;
      closeModal("#modal-confirm");
      if (cb) {
        try { cb(); } catch (e) { toast("Something went wrong while applying that action.", "error"); }
      }
    });

    // Banner buttons
    on("#btn-conflict-backup", "click", function () { downloadBackup(); });
    on("#btn-reload-conflict", "click", function () {
      askConfirm("Reload this tab?", "Any changes made in this tab since the other tab or window changed the file will be lost. Download this tab's backup first if you want to keep them.", "Reload this tab", true, function () { window.location.reload(); });
    });
    on("#btn-save-banner-backup", "click", function () { downloadBackup(); });
    on("#btn-save-banner-retry", "click", retrySave);

    // Corrupt panel
    on("#btn-corrupt-download", "click", corruptDownloadRaw);
    on("#btn-corrupt-reset", "click", corruptStartFresh);
    on("#corrupt-restore-file", "change", function (e) { handleRestoreFile(e.target.files && e.target.files[0], e.target, true); });

    // Forms
    on("#system-form", "submit", function (e) { e.preventDefault(); saveSystemForm(); });
    on("#sample-form", "submit", function (e) { e.preventDefault(); saveSampleForm(); });
    on("#log-form", "submit", function (e) { e.preventDefault(); saveLogForm(); });
    on("#ccrrow-form", "submit", function (e) { e.preventDefault(); saveCcrRowForm(); });

    on("#system-delete", "click", function () { if (ui.editingSystemId) { closeModal("#modal-system"); confirmDeleteSystem(ui.editingSystemId); } });
    on("#sample-delete", "click", function () { if (ui.editingSampleId) { closeModal("#modal-sample"); confirmDeleteSample(ui.editingSampleId); } });
    on("#log-delete", "click", function () { if (ui.editingLogId) { closeModal("#modal-log"); confirmDeleteLog(ui.editingLogId); } });
    on("#ccrrow-delete", "click", function () { if (ui.editingCcrRowId) { closeModal("#modal-ccr-row"); confirmDeleteCcrRow(ui.editingCcrRowId); } });

    on("#sample-analyte", "change", syncAnalyteFields);
    on("#sample-frequency", "change", updateSampleFormForAnalyte);
    on("#sample-custom-months", "input", updateSampleNextHint);
    on("#sample-last", "change", updateSampleNextHint);
    on("#sample-last", "input", updateSampleNextHint);
    on("#sample-next-override", "change", updateSampleNextHint);
    on("#sample-next-override", "input", updateSampleNextHint);

    // Panel actions
    on("#btn-add-system", "click", addSystemOrGate);
    on("#btn-add-sample", "click", function () { openSampleModal(null); });
    on("#btn-add-log", "click", function () { openLogModal(null); });
    on("#btn-ccr-add", "click", function () { openCcrRowModal(null); });
    on("#btn-ccr-pull", "click", pullCcrFromSamples);
    on("#btn-ccr-preview", "click", openCcrPreview);

    // Exports
    on("#btn-samples-csv", "click", exportSamplesCSV);
    on("#btn-backup-samples-csv", "click", exportSamplesCSV);
    on("#btn-backup-results-csv", "click", exportResultsCSV);
    on("#btn-backup-ccr-csv", "click", exportCcrCSV);
    on("#btn-export-ics", "click", exportICS);
    on("#btn-log-csv", "click", exportLogMonthCSV);
    on("#btn-mor-csv", "click", exportMorCSV);
    on("#btn-backup-logs-csv", "click", exportAllLogsCSV);
    on("#btn-backup-download", "click", downloadBackup);
    on("#restore-file", "change", function (e) { handleRestoreFile(e.target.files && e.target.files[0], e.target, false); });
    on("#btn-clear-all", "click", confirmClearAll);

    // Month / year controls
    on("#log-month", "change", function () {
      var v = $("#log-month").value;
      if (isMonthString(v)) ui.logMonth = v;
      renderAll();
    });
    on("#mor-month", "change", function () {
      var v = $("#mor-month").value;
      if (isMonthString(v)) ui.morMonth = v;
      renderAll();
    });
    on("#ccr-year", "change", function () {
      var n = Number($("#ccr-year").value);
      if (isFinite(n) && n >= 2000 && n <= 2100) ui.ccrYear = n;
      renderAll();
    });
    on("#ccr-delivered", "change", function () { setCcrTracker("deliveredOn", $("#ccr-delivered").value); });
    on("#ccr-certified", "change", function () { setCcrTracker("certifiedOn", $("#ccr-certified").value); });

    // Pro modal
    on("#btn-checkout-monthly", "click", function () { startCheckout("monthly"); });
    on("#btn-checkout-annual", "click", function () { startCheckout("annual"); });
    on("#btn-verify-license", "click", function () { verifyLicense({ recheck: false }); });
    on("#btn-recheck-license", "click", function () { verifyLicense({ recheck: true }); });
    on("#btn-deactivate", "click", confirmDeactivatePro);

    // Print overlay
    on("#btn-close-preview", "click", closeCcrPreview);
    on("#btn-do-print", "click", doPrint);

    // Keyboard
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (!$("#print-overlay").hidden) { closeCcrPreview(); return; }
        if (anyModalOpen()) requestEscapeClose();
        return;
      }
      if (e.key === "Tab" && anyModalOpen()) trapTabKey(e);
    });

    // Cross-tab change detection
    window.addEventListener("storage", function (e) {
      if (e.key !== STORAGE_KEY && e.key !== null) return;
      if (ui.isDemo || persist.corrupt) return;
      if (e.newValue !== persist.lastSavedRaw) {
        persist.conflict = true;
        updateChrome();
      }
    });

    // Warn before leaving with unsaved changes (write failed, blocked, or paused for conflict)
    window.addEventListener("beforeunload", function (e) {
      if (ui.isDemo || persist.corrupt) return;
      if (persist.failed || persist.conflict || persist.blocked) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    // Date rollover: a tab left open over midnight re-renders its dates on focus / visibility / each minute
    window.addEventListener("focus", checkDayRollover);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) checkDayRollover(); });
    setInterval(checkDayRollover, 60000);

    window.addEventListener("beforeprint", ensurePrintForCtrlP);
    window.addEventListener("afterprint", afterPrintCleanup);
  }

  function init() {
    populateStateSelect();
    populateAnalyteSelect();
    updateCfgText();
    updateSupportLinks();
    var loaded = loadInitialState();
    state = loaded || freshState();
    bindEvents();
    renderAll();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) { /* ignore */ }
    setTimeout(maybeAutoRecheck, 80);
  }

  /* ------------------------------------------------------------------ */
  /* 35. Test hook — only when config.js sets enableTestHook: true (QA builds) */
  /* ------------------------------------------------------------------ */

  if (CFG.enableTestHook === true) {
    window.__tapproof = {
      CFG: CFG,
      DISCLAIMER: DISCLAIMER,
      DRAFT_STAMP: DRAFT_STAMP,
      SAMPLE_STAMP: SAMPLE_STAMP,
      STORAGE_KEY: STORAGE_KEY,
      SCHEMA_VERSION: SCHEMA_VERSION,
      RULES_CHECKED: RULES_CHECKED,
      getState: function () { return state; },
      getUi: function () { return ui; },
      getPersist: function () { return persist; },
      isPro: function () { return isPro(state); },
      activeSystem: function () { return activeSystem(state); },
      systemLocked: function (sys) { return systemLocked(state, sys); },
      freshState: freshState,
      buildDemoData: buildDemoData,
      validateData: validateData,
      validateBackup: validateBackup,
      buildBackupJSON: buildBackupJSON,
      addMonthsISO: addMonthsISO,
      addDaysISO: addDaysISO,
      daysBetween: daysBetween,
      daysInMonth: daysInMonth,
      isISODate: isISODate,
      isMonthString: isMonthString,
      isValidMonthDay: isValidMonthDay,
      todayISO: todayISO,
      fmtDate: fmtDate,
      fmtNum: fmtNum,
      fmtAvg: fmtAvg,
      fmtUnrounded: fmtUnrounded,
      monthLabel: monthLabel,
      dayName: dayName,
      parseNum: parseNum,
      nextDueDate: nextDueDate,
      priorDueDate: priorDueDate,
      lateDays: lateDays,
      presetExceedance: presetExceedance,
      sampleStatus: sampleStatus,
      sampleAlertText: sampleAlertText,
      sampleCounts: sampleCounts,
      resultLabel: resultLabel,
      sampleResultText: sampleResultText,
      freqMonths: freqMonths,
      freqText: freqText,
      rangeFlags: rangeFlags,
      computeMor: computeMor,
      morDueDate: morDueDate,
      ccrDates: ccrDates,
      ccrDeadlineInfo: ccrDeadlineInfo,
      icsEsc: icsEsc,
      icsFold: icsFold,
      buildICS: buildICS,
      collectIcsEvents: collectIcsEvents,
      csvCell: csvCell,
      csvDocument: csvDocument,
      buildSamplesCSV: buildSamplesCSV,
      buildResultsCSV: buildResultsCSV,
      buildLogsCSV: buildLogsCSV,
      buildMorCSV: buildMorCSV,
      buildCcrCSV: buildCcrCSV,
      buildCcrSheets: buildCcrSheets,
      openCcrPreview: openCcrPreview,
      closeCcrPreview: closeCcrPreview,
      doPrint: doPrint,
      persistState: persistState,
      showTab: showTab,
      renderAll: renderAll,
      enterDemo: enterDemo,
      exitDemo: exitDemo,
      addSystemOrGate: addSystemOrGate,
      setActiveSystem: setActiveSystem,
      openSystemModal: openSystemModal,
      openSampleModal: openSampleModal,
      openLogModal: openLogModal,
      openCcrRowModal: openCcrRowModal,
      openPro: openPro,
      verifyLicense: verifyLicense,
      handleLicenseResponse: handleLicenseResponse,
      maybeAutoRecheck: maybeAutoRecheck,
      downloadBackup: downloadBackup,
      exportSamplesCSV: exportSamplesCSV,
      exportResultsCSV: exportResultsCSV,
      exportCcrCSV: exportCcrCSV,
      exportICS: exportICS,
      exportMorCSV: exportMorCSV,
      exportLogMonthCSV: exportLogMonthCSV,
      exportAllLogsCSV: exportAllLogsCSV,
      applyRestore: applyRestore
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
