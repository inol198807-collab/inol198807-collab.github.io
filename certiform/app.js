/*
 * CertiForm — Davis-Bacon Form WH-347 certified payroll generator.
 * Static, serverless web app. All data stays in this browser (localStorage).
 *
 * - No HTML string injection: every value is rendered with text nodes (h()).
 * - All money is integer cents (100 = $1.00); hours are integer hundredths
 *   (750 = 7.50 hours). No floating-point arithmetic is used for money or hours.
 * - Form layout follows DOL Form WH-347, Rev. January 2025
 *   (OMB No. 1235-0008, expires 01/31/2028).
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* 1. Configuration and constants                                      */
  /* ------------------------------------------------------------------ */

  var CFG = Object.assign({
    productName: "CertiForm",
    productId: "",
    checkoutUrlMonthly: "",
    checkoutUrlAnnual: "",
    supportEmail: "",
    gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",
    priceMonthlyUsd: 9,
    priceAnnualUsd: 69,
    freeProjectLimit: 1,
    freeWorkerLimit: 5,
    freeWeekLimit: 4,
    refundDays: 14
  }, window.CERTIFORM_CONFIG || {});

  var STORAGE_KEY = "certiform.v1";
  var APP_TAG = "CertiForm";
  var SCHEMA_VERSION = 1;

  var MAX_PROJECTS = 200;
  var MAX_CLASSES_PER_PROJECT = 100;
  var MAX_WORKERS = 2000;
  var MAX_WEEKS = 2000;
  var MAX_ROWS_PER_WEEK = 400;
  var MAX_OTHER_DEDUCTIONS = 12;
  var MAX_MONEY_CENTS = 99999999999;        // $999,999,999.99
  var MAX_HOURLY_CENTS = 10000000;          // $100,000.00 per hour
  var MAX_HOURS_HUNDREDTHS = 2400;          // 24.00 hours in one day
  var DAY_MS = 86400000;

  // Version of the Terms & Limitation of Liability text shown in index.html (#modal-terms).
  // Recorded with the acceptance time when a user ticks the box on their first project.
  var TERMS_VERSION = "2027-01-02";

  var DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]; // default labels for a Mon-Sun workweek
  var WEEKDAY_LETTERS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var PLAN_TYPES = ["funded", "unfunded", "cash"];
  var PLAN_TYPE_LABEL = { funded: "Funded", unfunded: "Unfunded", cash: "No plan (cash in lieu)" };

  var DISCLAIMER_SHORT = "CertiForm is a form-preparation utility only — not legal, tax, payroll, or DOL compliance advice. Verify against the current DOL Form WH-347, the contract's wage determination and your payroll records before submitting.";
  var FORM_REVISION_NOTE = "Form layout follows DOL Form WH-347, Rev. January 2025 · OMB No. 1235-0008 · Expires 01/31/2028.";

  // Statement of Compliance certification wording, DOL Form WH-347 (Rev. January 2025) page 2.
  var COMPLIANCE_STATEMENTS = [
    "The payroll information submitted with this statement is correct and complete for the above project during the above period, and the wage and fringe benefit rates paid to the workers, including credit taken for the reasonably anticipated costs of a bona fide fringe benefit plan, fund or program, are not less than the applicable wage and fringe benefits rates for the classification(s) of work actually performed, as specified in the wage determination(s) incorporated into the contract.",
    "All regular payrolls and all other basic records that the contractor is required to maintain for this payroll period are complete and accurate and will be made available upon request from the agency or the Department of Labor.",
    "The classifications reported for each laborer or mechanic are the classification(s) of work that each worker actually performed.",
    "Any workers paid as apprentices during the above period are duly registered in a bona fide apprenticeship program registered with the Office of Apprenticeship, Employment and Training Administration, United States Department of Labor (“OA”), or a State Apprenticeship Agency (“SAA”) recognized by Department of Labor. I have verified the registered apprenticeship program information provided below as accurate and applicable to any apprentices identified on page 1 of this form.",
    "Fringe benefits have been paid in cash and/or to bona fide fringe benefit plans, funds, or programs. Where the contractor is claiming an hourly credit for their contributions to or reasonably anticipated costs of a bona fide fringe benefit plan, fund, or program, provide plan information and the hourly credit claimed for each worker listed on the previous page of this form.",
    "All workers on the project have been paid the full weekly wages earned, and no rebates or deductions have been or will be made either directly or indirectly, other than permissible deductions as defined in 29 CFR part 3."
  ];

  var ACTION_LABEL = {
    "project.create": "Project created",
    "project.update": "Project updated",
    "project.delete": "Project deleted",
    "classification.create": "Classification created",
    "classification.update": "Classification updated",
    "classification.delete": "Classification deleted",
    "worker.create": "Worker created",
    "worker.update": "Worker updated",
    "worker.delete": "Worker deleted",
    "week.create": "Payroll week created",
    "week.update": "Payroll week updated",
    "week.copy": "Payroll week copied",
    "week.delete": "Payroll week deleted",
    "week.import": "Payroll week imported from CSV",
    "backup.export": "Backup exported",
    "backup.restore": "Backup restored",
    "backup.download_csv": "Week CSV exported",
    "business.update": "Business details updated",
    "pro.activate": "Pro activated",
    "pro.deactivate": "Pro deactivated",
    "data.reset": "All data deleted"
  };

  /* ------------------------------------------------------------------ */
  /* 2. Small utilities                                                  */
  /* ------------------------------------------------------------------ */

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function isSafeInt(v) { return typeof v === "number" && isFinite(v) && Math.floor(v) === v && Math.abs(v) <= 9007199254740991; }

  function parseISODate(value) {
    if (typeof value !== "string") return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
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

  function todayISO(now) {
    var d = now || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function addDaysISO(dateStr, n) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "";
    return isoFromUTC(ms + n * DAY_MS);
  }

  /** Sunday on or before the given ISO date (week ending dates are Sundays by default). */
  function sundayOnOrBefore(dateStr) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "";
    var dow = new Date(ms).getUTCDay(); // 0 = Sunday
    return isoFromUTC(ms - dow * DAY_MS);
  }

  /** Weekday name (e.g. "Sat") of day index i (0..6) in the 7-day workweek ending on weekEnding. */
  function dayNameFor(weekEnding, i) {
    var ms = parseISODate(weekEnding);
    if (ms === null) return ["Day 1", "Day 2", "Day 3", "Day 4", "Day 5", "Day 6", "Day 7"][i] || "";
    return WEEKDAY_LETTERS[new Date(ms + (i - 6) * DAY_MS).getUTCDay()];
  }

  /** True when the value looks like a full 9-digit SSN, with or without separators. */
  function looksLikeFullSSN(v) {
    var digits = String(v === null || v === undefined ? "" : v).replace(/[^0-9]/g, "");
    var alnum = String(v === null || v === undefined ? "" : v).replace(/[^A-Za-z0-9]/g, "");
    return digits.length === 9 && /^\d{9}$/.test(alnum);
  }

  /** Accepts YYYY-MM-DD or M/D/YYYY and returns an ISO date string ("" when invalid). */
  function parseDateLoose(value) {
    var s = String(value === null || value === undefined ? "" : value).trim();
    if (isISODateString(s)) return s;
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (!m) return "";
    var iso = m[3] + "-" + pad2(Number(m[1])) + "-" + pad2(Number(m[2]));
    return isISODateString(iso) ? iso : "";
  }

  function nextSunday(dateStr) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "";
    var dow = new Date(ms).getUTCDay();
    var add = (7 - dow) % 7;
    if (add === 0) add = 7; // next Sunday after today
    return isoFromUTC(ms + add * DAY_MS);
  }

  var MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function formatDate(dateStr) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "—";
    var d = new Date(ms);
    return MONTH_SHORT[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
  }

  function formatDateSlash(dateStr) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "";
    var d = new Date(ms);
    return pad2(d.getUTCMonth() + 1) + "/" + pad2(d.getUTCDate()) + "/" + d.getUTCFullYear();
  }

  function formatDateShort(dateStr) {
    var ms = parseISODate(dateStr);
    if (ms === null) return "";
    var d = new Date(ms);
    return pad2(d.getUTCMonth() + 1) + "/" + pad2(d.getUTCDate());
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function newId(prefix) {
    var rand = "";
    if (window.crypto && window.crypto.getRandomValues) {
      var arr = new Uint32Array(2);
      window.crypto.getRandomValues(arr);
      rand = arr[0].toString(36) + arr[1].toString(36);
    } else {
      rand = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return prefix + "_" + Date.now().toString(36) + rand.slice(0, 8);
  }

  function cleanText(value, maxLength) {
    if (typeof value !== "string") return "";
    var s = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (typeof maxLength === "number" && s.length > maxLength) s = s.slice(0, maxLength);
    return s;
  }

  function cleanMultiline(value, maxLength) {
    if (typeof value !== "string") return "";
    var s = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
    if (typeof maxLength === "number" && s.length > maxLength) s = s.slice(0, maxLength);
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* 3. Exact integer money / hours helpers                              */
  /* ------------------------------------------------------------------ */

  /** floor((value * mul + div/2) / div) for non-negative integers. */
  function mulDivRoundHalfUp(value, mul, div) {
    var num = value * mul;
    var q = Math.floor(num / div);
    var r = num - q * div;
    if (r * 2 >= div) q += 1;
    return q;
  }

  /**
   * Parse a dollar input into integer cents.
   * Accepts "1234.56", "$1,234.56", ".50", "12". Empty returns {ok:true, cents:null}
   * unless options.required is true. Rejects more than 2 decimals or negatives
   * unless options.allowNegative.
   */
  function parseMoneyToCents(raw, options) {
    options = options || {};
    if (typeof raw === "number") {
      if (!isFinite(raw)) return { ok: false, error: "Enter an amount like 32.50." };
      raw = String(raw);
    }
    if (raw === null || raw === undefined) raw = "";
    var s = String(raw).trim();
    if (s === "") {
      if (options.required) return { ok: false, error: "This amount is required." };
      return { ok: true, cents: null };
    }
    s = s.replace(/[$,\s]/g, "");
    var neg = false;
    if (s.charAt(0) === "-") { neg = true; s = s.slice(1); }
    else if (s.charAt(0) === "+") { s = s.slice(1); }
    if (!/^(\d{1,12})(\.\d{1,2})?$/.test(s) && !/^\.\d{1,2}$/.test(s)) {
      return { ok: false, error: "Enter a dollar amount with at most 2 decimals (for example 32.50)." };
    }
    var parts = s.split(".");
    var whole = parts[0] === "" ? 0 : parseInt(parts[0], 10);
    var frac = parts.length > 1 ? parts[1] : "";
    if (frac.length === 1) frac += "0";
    var cents = whole * 100 + (frac ? parseInt(frac, 10) : 0);
    if (neg && cents !== 0) {
      if (!options.allowNegative) return { ok: false, error: "Negative amounts are not allowed here." };
      cents = -cents;
    }
    if (Math.abs(cents) > MAX_MONEY_CENTS) return { ok: false, error: "Amount is too large." };
    if (options.maxCents !== undefined && cents > options.maxCents) return { ok: false, error: "Amount is too large." };
    return { ok: true, cents: cents };
  }

  /**
   * Parse hours input into integer hundredths of an hour.
   * "7.5" -> 750, "8" -> 800, ".25" -> 25, "" -> 0.
   */
  function parseHoursToHundredths(raw) {
    if (typeof raw === "number") {
      if (!isFinite(raw)) return { ok: false, error: "Enter hours like 7.5." };
      raw = String(raw);
    }
    var s = raw === null || raw === undefined ? "" : String(raw).trim();
    if (s === "") return { ok: true, hund: 0 };
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(s) && !/^\.\d{1,2}$/.test(s)) {
      return { ok: false, error: "Enter hours with at most 2 decimals (for example 7.5)." };
    }
    var parts = s.split(".");
    var whole = parts[0] === "" ? 0 : parseInt(parts[0], 10);
    var frac = parts.length > 1 ? parts[1] : "";
    if (frac.length === 1) frac += "0";
    var hund = whole * 100 + (frac ? parseInt(frac, 10) : 0);
    if (hund > MAX_HOURS_HUNDREDTHS) return { ok: false, error: "A single day cannot exceed 24 hours." };
    return { ok: true, hund: hund };
  }

  /** Parse the OT multiplier (e.g. "1.5") into hundredths (150). Range 1.00–4.00. */
  function parseMultiplierToHundredths(raw) {
    if (typeof raw === "number") raw = String(raw);
    var s = raw === null || raw === undefined ? "" : String(raw).trim();
    if (s === "") return { ok: false, error: "Enter an overtime multiplier such as 1.5." };
    if (!/^\d(\.\d{1,2})?$/.test(s)) return { ok: false, error: "Enter a multiplier like 1.5 (max 2 decimals)." };
    var parts = s.split(".");
    var whole = parseInt(parts[0], 10);
    var frac = parts.length > 1 ? parts[1] : "";
    if (frac.length === 1) frac += "0";
    var hund = whole * 100 + (frac ? parseInt(frac, 10) : 0);
    if (hund < 100 || hund > 400) return { ok: false, error: "The overtime multiplier must be between 1.0 and 4.0." };
    return { ok: true, hund: hund };
  }

  function centsToInput(cents) {
    if (cents === null || cents === undefined) return "";
    return centsToDecimalString(cents);
  }

  function centsToDecimalString(cents) {
    var neg = cents < 0;
    var abs = Math.abs(cents);
    var whole = Math.floor(abs / 100);
    var frac = abs % 100;
    return (neg ? "-" : "") + String(whole) + "." + pad2(frac);
  }

  function formatCents(cents) {
    if (cents === null || cents === undefined || !isFinite(cents)) return "—";
    var neg = cents < 0;
    var abs = Math.abs(cents);
    var whole = Math.floor(abs / 100);
    var frac = abs % 100;
    var s = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-$" : "$") + s + "." + pad2(frac);
  }

  /** Money without the dollar sign, for the WH-347 table cells. */
  function moneyPlain(cents) {
    if (cents === null || cents === undefined || !isFinite(cents)) return "";
    var neg = cents < 0;
    var abs = Math.abs(cents);
    var whole = Math.floor(abs / 100);
    var frac = abs % 100;
    var s = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "(" : "") + s + "." + pad2(frac) + (neg ? ")" : "");
  }

  /** Trimmed decimal hours text ("8", "7.5", "7.25"); blank for zero when requested. */
  function hoursToText(hund, blankZero) {
    if (hund === 0 && blankZero) return "";
    var whole = Math.floor(hund / 100);
    var frac = hund % 100;
    if (frac === 0) return String(whole);
    var f = pad2(frac);
    if (f.charAt(1) === "0") f = f.charAt(0);
    return whole + "." + f;
  }

  function hoursDecimalDot(hund) {
    var whole = Math.floor(hund / 100);
    var frac = hund % 100;
    return whole + "." + pad2(frac);
  }

  function multiplierText(hund) {
    var whole = Math.floor(hund / 100);
    var frac = hund % 100;
    if (frac === 0) return String(whole);
    var f = pad2(frac);
    if (f.charAt(1) === "0") f = f.charAt(0);
    return whole + "." + f;
  }

  /* ------------------------------------------------------------------ */
  /* 4. CSV / download helpers                                           */
  /* ------------------------------------------------------------------ */

  /** Quote a CSV cell and neutralize spreadsheet formula injection. */
  function csvCell(value) {
    var s = value === null || value === undefined ? "" : String(value);
    // Neutralize spreadsheet formulas: a leading = + - @ TAB CR (after optional whitespace or
    // control characters), full-width forms, or a ';' fragment that starts with one of them.
    var bad = /^[\s\u0000-\u001f]*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(s);
    if (!bad && s.indexOf(";") >= 0) {
      s.split(";").forEach(function (part) { if (/^[\s\u0000-\u001f"']*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(part)) bad = true; });
    }
    if (bad) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function csvRow(cells) {
    return cells.map(csvCell).join(",");
  }

  /** Undo the formula-injection prefix added by csvCell when reading a CSV cell back. */
  function csvUnlabel(s) {
    var v = String(s === null || s === undefined ? "" : s).trim();
    if (v.length > 1 && v.charAt(0) === "'") {
      var rest = v.slice(1);
      // Remove the apostrophe only when csvCell() itself would have added it (a real leading apostrophe is kept).
      if (csvCell(rest) !== rest) v = rest;
    }
    return v.trim();
  }


  function parseCSV(text) {
    var rows = [];
    var row = [];
    var cell = "";
    var inQuotes = false;
    var i = 0;
    var s = String(text || "");
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    while (i < s.length) {
      var ch = s.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (s.charAt(i + 1) === '"') { cell += '"'; i += 2; continue; }
          inQuotes = false; i += 1; continue;
        }
        cell += ch; i += 1; continue;
      }
      if (ch === '"') { inQuotes = true; i += 1; continue; }
      if (ch === ",") { row.push(cell); cell = ""; i += 1; continue; }
      if (ch === "\r") {
        if (s.charAt(i + 1) === "\n") i += 1;
        row.push(cell); rows.push(row); row = []; cell = ""; i += 1; continue;
      }
      if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i += 1; continue; }
      cell += ch; i += 1;
    }
    if (inQuotes) return { ok: false, error: "The CSV has an unclosed quote." };
    if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
    return { ok: true, rows: rows };
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) { /* ignore */ }
      try { URL.revokeObjectURL(url); } catch (e2) { /* ignore */ }
    }, 1500);
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function safeStorageGet() {
    try { return window.localStorage.getItem(STORAGE_KEY); }
    catch (e) { return { __error: true }; }
  }
/*
 * 02-domain.js — data validation, payroll math (pure integer), CSV.
 */

  /* ------------------------------------------------------------------ */
  /* 5. Data shape and strict validation                                 */
  /* ------------------------------------------------------------------ */

  function emptyBusiness() {
    return { name: "", address: "", phone: "", email: "", officialName: "", officialTitle: "" };
  }
  function emptyPro() { return { unlocked: false, key: "", verifiedAt: "", lastCheckedAt: "" }; }
  function emptyState() {
    return {
      app: APP_TAG, schemaVersion: SCHEMA_VERSION, revision: 0, updatedAt: "",
      business: emptyBusiness(), projects: [], workers: [], weeks: [], pro: emptyPro(),
      terms: { acceptedAt: "", version: "" }
    };
  }

  function isIdString(v) { return typeof v === "string" && /^[A-Za-z0-9_\-]{1,80}$/.test(v); }
  function isIntIn(v, min, max) { return isSafeInt(v) && v >= min && v <= max; }

  /**
   * Validate and normalize the data portion { business, projects, workers, weeks, pro }.
   * Returns { ok:true, data } or { ok:false, error }. Never truncates or repairs:
   * anything invalid is rejected whole.
   */
  function validateData(raw) {
    try {
      return validateDataInner(raw);
    } catch (e) {
      return { ok: false, error: "Data could not be validated." };
    }
  }

  function validateDataInner(raw) {
    if (!isPlainObject(raw)) return { ok: false, error: "Data is not an object." };

    // ---- business ----
    var bRaw = raw.business;
    if (!isPlainObject(bRaw)) return { ok: false, error: "Business details are missing." };
    var bStrKeys = ["name", "address", "phone", "email", "officialName", "officialTitle"];
    for (var bi = 0; bi < bStrKeys.length; bi++) {
      if (bRaw[bStrKeys[bi]] !== undefined && typeof bRaw[bStrKeys[bi]] !== "string") return { ok: false, error: "Business details are malformed." };
    }
    var business = {
      name: cleanText(bRaw.name, undefined),
      address: cleanText(bRaw.address, undefined),
      phone: cleanText(bRaw.phone, undefined),
      email: cleanText(bRaw.email, undefined),
      officialName: cleanText(bRaw.officialName, undefined),
      officialTitle: cleanText(bRaw.officialTitle, undefined)
    };
    if (business.name.length > 100 || business.address.length > 140 || business.phone.length > 30 || business.email.length > 80 || business.officialName.length > 80 || business.officialTitle.length > 60) {
      return { ok: false, error: "Business details are too long." };
    }

    function strField(obj, key, max, required, label) {
      var v = obj[key];
      if (v === undefined || v === null) {
        if (required) return { err: label + " is missing." };
        return { val: "" };
      }
      if (typeof v !== "string") return { err: label + " must be text." };
      var c = cleanText(v, undefined);
      if (c.length > max) return { err: label + " is too long (max " + max + " characters)." };
      if (required && c.length === 0) return { err: label + " is required." };
      return { val: c };
    }
    function intField(obj, key, min, max, label, nullable) {
      var v = obj[key];
      if (v === null && nullable) return { val: null };
      if (!isIntIn(v, min, max)) return { err: label + " is invalid." };
      return { val: v };
    }

    // ---- projects ----
    if (!Array.isArray(raw.projects)) return { ok: false, error: "Projects list is missing." };
    if (raw.projects.length > MAX_PROJECTS) return { ok: false, error: "Too many projects." };
    var ids = Object.create(null);
    var classIds = Object.create(null);
    function uniqueId(id, label) {
      if (!isIdString(id)) return label + " has an invalid id.";
      if (ids[id]) return label + " has a duplicate id.";
      ids[id] = true;
      return null;
    }

    var projects = [];
    var i, j, r, f, e;
    for (i = 0; i < raw.projects.length; i++) {
      var p = raw.projects[i];
      if (!isPlainObject(p)) return { ok: false, error: "Project entry is malformed." };
      e = uniqueId(p.id, "Project"); if (e) return { ok: false, error: e };
      if (!Array.isArray(p.classifications)) return { ok: false, error: "Project classifications are missing." };
      if (p.classifications.length > MAX_CLASSES_PER_PROJECT) return { ok: false, error: "Too many classifications in a project." };
      var proj = { id: p.id, name: "", projectNo: "", location: "", wageDetermination: "", primeContractor: "", isPrime: p.isPrime === true, classifications: [] };
      var fields = [["name", 90, true, "Project name"], ["projectNo", 50, false, "Project number"], ["location", 140, false, "Project location"], ["wageDetermination", 80, false, "Wage determination number"], ["primeContractor", 100, false, "Prime contractor"]];
      for (j = 0; j < fields.length; j++) {
        r = strField(p, fields[j][0], fields[j][1], fields[j][2], fields[j][3]);
        if (r.err) return { ok: false, error: r.err };
        proj[fields[j][0]] = r.val;
      }
      for (j = 0; j < p.classifications.length; j++) {
        var c = p.classifications[j];
        if (!isPlainObject(c)) return { ok: false, error: "Classification entry is malformed." };
        if (!isIdString(c.id) || classIds[c.id]) return { ok: false, error: "Classification has an invalid or duplicate id." };
        classIds[c.id] = true;
        var cls = { id: c.id, name: "", baseRateCents: 0, otMultiplierHundredths: 150, fringeRateCents: 0, planType: "cash", planName: "", planNumber: "" };
        r = strField(c, "name", 60, true, "Classification name"); if (r.err) return { ok: false, error: r.err }; cls.name = r.val;
        r = intField(c, "baseRateCents", 0, MAX_HOURLY_CENTS, "Base rate"); if (r.err) return { ok: false, error: r.err }; cls.baseRateCents = r.val;
        r = intField(c, "otMultiplierHundredths", 100, 400, "Overtime multiplier"); if (r.err) return { ok: false, error: r.err }; cls.otMultiplierHundredths = r.val;
        r = intField(c, "fringeRateCents", 0, MAX_HOURLY_CENTS, "Required fringe rate"); if (r.err) return { ok: false, error: r.err }; cls.fringeRateCents = r.val;
        if (PLAN_TYPES.indexOf(c.planType) === -1) return { ok: false, error: "Fringe benefit method is invalid." };
        cls.planType = c.planType;
        r = strField(c, "planName", 60, false, "Plan name"); if (r.err) return { ok: false, error: r.err }; cls.planName = r.val;
        r = strField(c, "planNumber", 30, false, "Plan number"); if (r.err) return { ok: false, error: r.err }; cls.planNumber = r.val;
        proj.classifications.push(cls);
      }
      projects.push(proj);
    }
    var projectIds = Object.create(null);
    projects.forEach(function (pr) { projectIds[pr.id] = pr; });

    // ---- workers ----
    if (!Array.isArray(raw.workers)) return { ok: false, error: "Workers list is missing." };
    if (raw.workers.length > MAX_WORKERS) return { ok: false, error: "Too many workers." };
    var workers = [];
    var workerIds = Object.create(null);
    for (i = 0; i < raw.workers.length; i++) {
      var w = raw.workers[i];
      if (!isPlainObject(w)) return { ok: false, error: "Worker entry is malformed." };
      e = uniqueId(w.id, "Worker"); if (e) return { ok: false, error: e };
      var wk = { id: w.id, firstName: "", lastName: "", middleInitial: "", workerId: "", classificationId: "", defaultFringeCreditCents: 0, withholdingExemptions: "" };
      r = strField(w, "firstName", 40, true, "Worker first name"); if (r.err) return { ok: false, error: r.err }; wk.firstName = r.val;
      r = strField(w, "lastName", 40, true, "Worker last name"); if (r.err) return { ok: false, error: r.err }; wk.lastName = r.val;
      r = strField(w, "middleInitial", 1, false, "Worker middle initial"); if (r.err) return { ok: false, error: r.err }; wk.middleInitial = r.val.toUpperCase();
      r = strField(w, "workerId", 12, true, "Worker identifying number"); if (r.err) return { ok: false, error: r.err };
      if (!/^[A-Za-z0-9\-]{1,12}$/.test(r.val)) return { ok: false, error: "Worker identifying number must be 1–12 letters, digits or hyphens." };
      if (looksLikeFullSSN(r.val)) return { ok: false, error: "Worker identifying number looks like a full Social Security number; only the last four digits are allowed." };
      wk.workerId = r.val;
      if (w.classificationId === undefined || w.classificationId === null) w.classificationId = "";
      if (typeof w.classificationId !== "string") return { ok: false, error: "Worker classification id is invalid." };
      if (w.classificationId !== "" && !classIds[w.classificationId]) return { ok: false, error: "Worker refers to a classification that does not exist." };
      wk.classificationId = w.classificationId;
      r = intField(w, "defaultFringeCreditCents", 0, MAX_HOURLY_CENTS, "Default fringe credit"); if (r.err) return { ok: false, error: r.err }; wk.defaultFringeCreditCents = r.val;
      r = strField(w, "withholdingExemptions", 10, false, "Withholding exemptions"); if (r.err) return { ok: false, error: r.err };
      if (r.val !== "" && !/^\d{1,2}$/.test(r.val)) return { ok: false, error: "Withholding exemptions must be a number from 0 to 99." };
      wk.withholdingExemptions = r.val;
      workers.push(wk);
      workerIds[wk.id] = wk;
    }

    // ---- weeks ----
    if (!Array.isArray(raw.weeks)) return { ok: false, error: "Payroll weeks list is missing." };
    if (raw.weeks.length > MAX_WEEKS) return { ok: false, error: "Too many payroll weeks." };
    var weeks = [];
    var rowIds = Object.create(null);
    var seenPayroll = Object.create(null);
    for (i = 0; i < raw.weeks.length; i++) {
      var we = raw.weeks[i];
      if (!isPlainObject(we)) return { ok: false, error: "Payroll week entry is malformed." };
      e = uniqueId(we.id, "Payroll week"); if (e) return { ok: false, error: e };
      if (!projectIds[we.projectId]) return { ok: false, error: "A payroll week refers to a project that does not exist." };
      if (!isISODateString(we.weekEnding)) return { ok: false, error: "A payroll week has an invalid week ending date." };
      if (!isIntIn(we.payrollNo, 1, 999999)) return { ok: false, error: "A payroll week has an invalid payroll number." };
      var pnoKey = we.projectId + "|" + we.payrollNo;
      if (seenPayroll[pnoKey]) return { ok: false, error: "A project has two payroll weeks with the same payroll number." };
      seenPayroll[pnoKey] = true;
      if (!Array.isArray(we.rows)) return { ok: false, error: "Payroll week rows are missing." };
      if (we.rows.length > MAX_ROWS_PER_WEEK) return { ok: false, error: "Too many rows in a payroll week." };
      var proj = projectIds[we.projectId];
      var projClass = Object.create(null);
      proj.classifications.forEach(function (cl) { projClass[cl.id] = cl; });
      var week = {
        id: we.id, projectId: we.projectId, weekEnding: we.weekEnding, payrollNo: we.payrollNo,
        isFinal: we.isFinal === true, needsReview: we.needsReview === true, copiedFrom: isIntIn(we.copiedFrom, 0, 999999) ? we.copiedFrom : 0,
        remarks: "", rows: [],
        createdAt: typeof we.createdAt === "string" ? we.createdAt.slice(0, 40) : "",
        updatedAt: typeof we.updatedAt === "string" ? we.updatedAt.slice(0, 40) : ""
      };
      r = strField(we, "remarks", 300, false, "Week remarks"); if (r.err) return { ok: false, error: r.err }; week.remarks = r.val;
      for (j = 0; j < we.rows.length; j++) {
        var ro = we.rows[j];
        if (!isPlainObject(ro)) return { ok: false, error: "Payroll row is malformed." };
        if (!isIdString(ro.id) || rowIds[ro.id]) return { ok: false, error: "Payroll row has an invalid or duplicate id." };
        rowIds[ro.id] = true;
        if (!workerIds[ro.workerId]) return { ok: false, error: "A payroll row refers to a worker that does not exist." };
        if (!projClass[ro.classificationId]) return { ok: false, error: "A payroll row refers to a classification that is not in its project." };
        var row = { id: ro.id, workerId: ro.workerId, classificationId: ro.classificationId };
        r = intField(ro, "requiredBaseCents", 0, MAX_HOURLY_CENTS, "Row required base rate"); if (r.err) return { ok: false, error: r.err }; row.requiredBaseCents = r.val;
        r = intField(ro, "baseRateCents", 0, MAX_HOURLY_CENTS, "Row base rate"); if (r.err) return { ok: false, error: r.err }; row.baseRateCents = r.val;
        r = intField(ro, "otMultiplierHundredths", 100, 400, "Row overtime multiplier"); if (r.err) return { ok: false, error: r.err }; row.otMultiplierHundredths = r.val;
        r = intField(ro, "requiredFringeCents", 0, MAX_HOURLY_CENTS, "Row required fringe"); if (r.err) return { ok: false, error: r.err }; row.requiredFringeCents = r.val;
        r = intField(ro, "fringeCreditHourlyCents", 0, MAX_HOURLY_CENTS, "Row fringe credit"); if (r.err) return { ok: false, error: r.err }; row.fringeCreditHourlyCents = r.val;
        r = intField(ro, "cashFringeOverrideCents", 0, MAX_MONEY_CENTS, "Row cash fringe paid", true); if (r.err) return { ok: false, error: r.err }; row.cashFringeOverrideCents = r.val;
        row.isApprentice = ro.isApprentice === true;
        r = strField(ro, "apprenticeProgram", 80, false, "Apprenticeship program"); if (r.err) return { ok: false, error: r.err }; row.apprenticeProgram = r.val;
        r = strField(ro, "apprenticeLevel", 20, false, "Apprentice level"); if (r.err) return { ok: false, error: r.err }; row.apprenticeLevel = r.val;
        row.apprenticeAgency = ro.apprenticeAgency === "SAA" ? "SAA" : "OA";
        if (PLAN_TYPES.indexOf(ro.planType) === -1) return { ok: false, error: "Row fringe benefit method is invalid." };
        row.planType = ro.planType;
        if (row.planType === "cash" && row.fringeCreditHourlyCents > 0) return { ok: false, error: "A row cannot claim a fringe credit when its classification has no bona fide plan." };
        r = strField(ro, "planName", 60, false, "Row plan name"); if (r.err) return { ok: false, error: r.err }; row.planName = r.val;
        r = strField(ro, "planNumber", 30, false, "Row plan number"); if (r.err) return { ok: false, error: r.err }; row.planNumber = r.val;
        if (!Array.isArray(ro.days) || ro.days.length !== 7) return { ok: false, error: "A payroll row must have seven daily hour entries." };
        row.days = [];
        for (f = 0; f < 7; f++) {
          var d = ro.days[f];
          if (!isPlainObject(d)) return { ok: false, error: "Daily hours are malformed." };
          if (!isIntIn(d.st, 0, MAX_HOURS_HUNDREDTHS) || !isIntIn(d.ot, 0, MAX_HOURS_HUNDREDTHS)) return { ok: false, error: "Daily hours are out of range." };
          if (d.st + d.ot > MAX_HOURS_HUNDREDTHS) return { ok: false, error: "A day cannot exceed 24 hours." };
          row.days.push({ st: d.st, ot: d.ot });
        }
        r = intField(ro, "otherWorkGrossCents", 0, MAX_MONEY_CENTS, "Other work gross"); if (r.err) return { ok: false, error: r.err }; row.otherWorkGrossCents = r.val;
        r = intField(ro, "fedWithholdingCents", 0, MAX_MONEY_CENTS, "Tax withholdings"); if (r.err) return { ok: false, error: r.err }; row.fedWithholdingCents = r.val;
        r = intField(ro, "ficaCents", 0, MAX_MONEY_CENTS, "FICA"); if (r.err) return { ok: false, error: r.err }; row.ficaCents = r.val;
        if (!Array.isArray(ro.otherDeductions)) return { ok: false, error: "Other deductions are malformed." };
        if (ro.otherDeductions.length > MAX_OTHER_DEDUCTIONS) return { ok: false, error: "Too many other deductions on a row." };
        row.otherDeductions = [];
        for (f = 0; f < ro.otherDeductions.length; f++) {
          var od = ro.otherDeductions[f];
          if (!isPlainObject(od)) return { ok: false, error: "Other deduction is malformed." };
          if (!isIntIn(od.cents, 0, MAX_MONEY_CENTS)) return { ok: false, error: "Other deduction amount is invalid." };
          var olbl = cleanText(od.label, 40);
          if (od.cents > 0 && olbl === "") return { ok: false, error: "Each other deduction needs a description." };
          row.otherDeductions.push({ label: olbl, cents: od.cents });
        }
        r = strField(ro, "note", 120, false, "Row note"); if (r.err) return { ok: false, error: r.err }; row.note = r.val;
        week.rows.push(row);
      }
      weeks.push(week);
    }

    // ---- pro ----
    var pro = emptyPro();
    if (raw.pro !== undefined) {
      if (!isPlainObject(raw.pro)) return { ok: false, error: "Plan status is malformed." };
      pro.unlocked = raw.pro.unlocked === true;
      if (typeof raw.pro.key !== "string" || raw.pro.key.length > 200) return { ok: false, error: "License key is malformed." };
      if (typeof raw.pro.verifiedAt !== "string" || raw.pro.verifiedAt.length > 40) return { ok: false, error: "License date is malformed." };
      if (raw.pro.lastCheckedAt !== undefined && (typeof raw.pro.lastCheckedAt !== "string" || raw.pro.lastCheckedAt.length > 40)) return { ok: false, error: "License check date is malformed." };
      pro.key = raw.pro.key;
      pro.verifiedAt = raw.pro.verifiedAt;
      pro.lastCheckedAt = typeof raw.pro.lastCheckedAt === "string" ? raw.pro.lastCheckedAt : "";
      if (!pro.unlocked) { pro.key = ""; pro.verifiedAt = ""; pro.lastCheckedAt = ""; }
    }

    // ---- terms acceptance record (optional for older saved files / backups) ----
    // A damaged or unexpected terms value is never a reason to lock the user out of their payroll file:
    // it is normalized to an empty record (which simply means "not accepted") and the payroll data still opens.
    var terms = { acceptedAt: "", version: "" };
    if (isPlainObject(raw.terms)) {
      if (typeof raw.terms.acceptedAt === "string" && raw.terms.acceptedAt.length <= 40) terms.acceptedAt = raw.terms.acceptedAt;
      if (typeof raw.terms.version === "string" && raw.terms.version.length <= 20) terms.version = raw.terms.version;
    }

    return { ok: true, data: { business: business, projects: projects, workers: workers, weeks: weeks, pro: pro, terms: terms } };
  }

  /** Validate a stored wrapper (what localStorage holds). */
  function validateStored(rawText) {
    var obj;
    try { obj = JSON.parse(rawText); }
    catch (e) { return { ok: false, error: "Saved data is not valid JSON." }; }
    try {
      if (!isPlainObject(obj)) return { ok: false, error: "Saved data is not a JSON object." };
      if (obj.app !== APP_TAG) return { ok: false, error: "Saved data belongs to a different application." };
      if (obj.schemaVersion !== SCHEMA_VERSION) return { ok: false, error: "Saved data has an unsupported schema version." };
      if (!isIntIn(obj.revision, 1, 1e12)) return { ok: false, error: "Saved data has an invalid revision number." };
      var res = validateData(obj);
      if (!res.ok) return { ok: false, error: res.error };
      var state = res.data;
      state.app = APP_TAG;
      state.schemaVersion = SCHEMA_VERSION;
      state.revision = obj.revision;
      state.updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt.slice(0, 40) : "";
      return { ok: true, state: state };
    } catch (e2) {
      return { ok: false, error: "Saved data could not be read." };
    }
  }

  function validateBackup(rawText) {
    var obj;
    try { obj = JSON.parse(rawText); }
    catch (e) { return { ok: false, error: "The backup file is not valid JSON." }; }
    try {
      if (!isPlainObject(obj)) return { ok: false, error: "The backup file is not a JSON object." };
      if (obj.app !== APP_TAG || obj.kind !== "certiform-backup") return { ok: false, error: "This is not a CertiForm backup file." };
      if (obj.schemaVersion !== SCHEMA_VERSION) return { ok: false, error: "This backup was made by an unsupported version of CertiForm." };
      var res = validateData(obj.data);
      if (!res.ok) return { ok: false, error: res.error };
      // Backups never carry or restore plan status: Pro is tied to this browser's own activation.
      res.data.pro = emptyPro();
      return { ok: true, data: res.data };
    } catch (e2) {
      return { ok: false, error: "The backup file could not be read." };
    }
  }

  /* ------------------------------------------------------------------ */
  /* 6. Payroll computation (pure integer math)                          */
  /* ------------------------------------------------------------------ */

  function findProject(state, id) {
    for (var i = 0; i < state.projects.length; i++) if (state.projects[i].id === id) return state.projects[i];
    return null;
  }
  function findWorker(state, id) {
    for (var i = 0; i < state.workers.length; i++) if (state.workers[i].id === id) return state.workers[i];
    return null;
  }
  function findWeek(state, id) {
    for (var i = 0; i < state.weeks.length; i++) if (state.weeks[i].id === id) return state.weeks[i];
    return null;
  }
  function findClass(project, id) {
    if (!project) return null;
    for (var i = 0; i < project.classifications.length; i++) if (project.classifications[i].id === id) return project.classifications[i];
    return null;
  }
  function findClassificationAnywhere(state, id) {
    for (var i = 0; i < state.projects.length; i++) {
      var c = findClass(state.projects[i], id);
      if (c) return { project: state.projects[i], cls: c };
    }
    return null;
  }

  function workerFullName(w) {
    if (!w) return "(unknown worker)";
    return w.firstName + (w.middleInitial ? " " + w.middleInitial + "." : "") + " " + w.lastName;
  }

  function weeksForProject(state, projectId) {
    return state.weeks.filter(function (w) { return w.projectId === projectId; })
      .sort(function (a, b) { return a.payrollNo - b.payrollNo; });
  }

  function nextPayrollNo(state, projectId) {
    var max = 0;
    state.weeks.forEach(function (w) { if (w.projectId === projectId && w.payrollNo > max) max = w.payrollNo; });
    return max + 1;
  }

  function emptyRow(worker, cls, project) {
    return {
      id: newId("row"), workerId: worker.id, classificationId: cls.id,
      requiredBaseCents: cls.baseRateCents,
      baseRateCents: cls.baseRateCents, otMultiplierHundredths: cls.otMultiplierHundredths,
      requiredFringeCents: cls.fringeRateCents,
      fringeCreditHourlyCents: cls.planType === "cash" ? 0 : worker.defaultFringeCreditCents,
      cashFringeOverrideCents: null,
      isApprentice: false, apprenticeProgram: "", apprenticeLevel: "", apprenticeAgency: "OA",
      planType: cls.planType, planName: cls.planName, planNumber: cls.planNumber,
      days: [{ st: 0, ot: 0 }, { st: 0, ot: 0 }, { st: 0, ot: 0 }, { st: 0, ot: 0 }, { st: 0, ot: 0 }, { st: 0, ot: 0 }, { st: 0, ot: 0 }],
      otherWorkGrossCents: 0, fedWithholdingCents: 0, ficaCents: 0,
      otherDeductions: [], note: ""
    };
  }

  function roundUpHours(hoursHund) { return hoursHund; }

  /**
   * Compute one payroll row. All arithmetic is integer (cents / hundredths).
   *
   * Prevailing obligation per hour = requiredBase + requiredFringe.
   * Paid toward it = base rate paid (straight-time equivalent for all hours)
   *   + bona fide fringe credit (capped at required fringe)
   *   + cash paid in lieu of fringe benefits.
   * Any cash paid ABOVE the required base rate counts toward the fringe obligation
   * (29 CFR 5.31: cash wages and fringe benefits may be combined).
   * Registered apprentices: the row's own base rate is the approved program rate,
   * so it is also used as the required base (fringe is still checked in full).
   */
  function computeRow(row) {
    var i, stH = 0, otH = 0, dayIssues = [], days = [];
    for (i = 0; i < 7; i++) {
      var d = row.days && row.days[i] ? row.days[i] : { st: 0, ot: 0 };
      days.push({ st: d.st, ot: d.ot });
      stH += d.st; otH += d.ot;
      if (d.st + d.ot > MAX_HOURS_HUNDREDTHS) {
        dayIssues.push({ level: "blocking", code: "day_over_24", message: DAY_NAMES[i] + " has more than 24 hours." });
      }
    }
    var totalH = stH + otH;
    var otRateCents = mulDivRoundHalfUp(row.baseRateCents, row.otMultiplierHundredths, 100);
    var stPayCents = mulDivRoundHalfUp(row.baseRateCents, stH, 100);
    var otPayCents = mulDivRoundHalfUp(otRateCents, otH, 100);

    var creditAppliedHourly = Math.min(row.fringeCreditHourlyCents, row.requiredFringeCents);
    var excessCreditHourly = Math.max(0, row.fringeCreditHourlyCents - row.requiredFringeCents);

    var effReqBase = row.isApprentice ? Math.min(row.requiredBaseCents, row.baseRateCents) : row.requiredBaseCents;
    var requiredBaseTotalCents = mulDivRoundHalfUp(effReqBase, totalH, 100);
    var requiredFringeTotalCents = mulDivRoundHalfUp(row.requiredFringeCents, totalH, 100);
    var requiredTotalCents = requiredBaseTotalCents + requiredFringeTotalCents;
    var basePaidCents = mulDivRoundHalfUp(row.baseRateCents, totalH, 100);
    var baseExcessCents = Math.max(0, basePaidCents - requiredBaseTotalCents);
    var fringeCreditTotalCents = mulDivRoundHalfUp(creditAppliedHourly, totalH, 100);
    var cashFringeRequiredCents = Math.max(0, requiredFringeTotalCents - fringeCreditTotalCents - baseExcessCents);
    var cashFringePaidCents = row.cashFringeOverrideCents === null || row.cashFringeOverrideCents === undefined
      ? cashFringeRequiredCents : row.cashFringeOverrideCents;
    var fringeShortfallCents = Math.max(0, requiredTotalCents - basePaidCents - fringeCreditTotalCents - cashFringePaidCents);

    var grossThisCents = stPayCents + otPayCents + cashFringePaidCents;
    var grossAllCents = grossThisCents + row.otherWorkGrossCents;

    var otherDedCents = 0;
    (row.otherDeductions || []).forEach(function (od) { otherDedCents += od.cents; });
    var totalDedCents = row.fedWithholdingCents + row.ficaCents + otherDedCents;
    var netCents = grossAllCents - totalDedCents;

    var issues = dayIssues.slice();
    var warnings = [];
    var notes = [];
    if (totalH > 0) {
      if (row.planType === "cash" && row.fringeCreditHourlyCents > 0) {
        issues.push({ level: "blocking", code: "credit_without_plan", message: "A fringe benefit credit of " + formatCents(row.fringeCreditHourlyCents) + "/hr is entered, but this classification has no bona fide plan. A plan credit can only be claimed for a legitimate fringe benefit plan." });
      }
      if (fringeShortfallCents > 0) {
        issues.push({
          level: "blocking", code: "wage_shortfall",
          message: "Wages plus fringe benefits are " + formatCents(fringeShortfallCents) + " below the required prevailing total (" + formatCents(requiredTotalCents) + "): base paid " + formatCents(basePaidCents) + " + fringe credit " + formatCents(fringeCreditTotalCents) + " + cash in lieu paid " + formatCents(cashFringePaidCents) + "."
        });
      }
      if (otH > 0 && row.otMultiplierHundredths < 150) {
        issues.push({ level: "blocking", code: "ot_multiplier_low", message: "Overtime multiplier is below 1.5×. The CWHSSA overtime premium is one and one-half times the basic rate of pay." });
      }
      if (row.isApprentice && (row.apprenticeProgram.trim() === "" || row.apprenticeLevel.trim() === "")) {
        issues.push({ level: "blocking", code: "apprentice_info", message: "Registered apprentice needs the apprenticeship program name and level of progression (page 2, box 4)." });
      }
      if (row.baseRateCents === 0) {
        warnings.push({ level: "warning", code: "zero_rate", message: "Base hourly rate is $0.00." });
      }
      if (excessCreditHourly > 0) {
        notes.push("Plan credit is " + formatCents(row.fringeCreditHourlyCents) + "/hr; only " + formatCents(row.requiredFringeCents) + "/hr is counted toward the required fringe rate.");
      }
    }

    return {
      stH: stH, otH: otH, totalH: totalH, days: days,
      otRateCents: otRateCents, stPayCents: stPayCents, otPayCents: otPayCents,
      creditAppliedHourly: creditAppliedHourly, excessCreditHourly: excessCreditHourly,
      requiredBaseTotalCents: requiredBaseTotalCents, requiredFringeTotalCents: requiredFringeTotalCents, requiredTotalCents: requiredTotalCents,
      basePaidCents: basePaidCents, fringeCreditTotalCents: fringeCreditTotalCents,
      cashFringeRequiredCents: cashFringeRequiredCents, cashFringePaidCents: cashFringePaidCents,
      fringeShortfallCents: fringeShortfallCents,
      grossThisCents: grossThisCents, grossAllCents: grossAllCents,
      otherDedCents: otherDedCents, totalDedCents: totalDedCents, netCents: netCents,
      excluded: totalH === 0, issues: issues, warnings: warnings, notes: notes
    };
  }

  function emptyTotals() {
    return {
      stH: 0, otH: 0, totalH: 0, stPayCents: 0, otPayCents: 0,
      requiredTotalCents: 0, fringeRequiredTotalCents: 0, fringeCreditTotalCents: 0,
      cashFringeRequiredCents: 0, cashFringePaidCents: 0, fringeShortfallCents: 0,
      grossThisCents: 0, grossAllCents: 0,
      fedWithholdingCents: 0, ficaCents: 0, otherDedCents: 0, totalDedCents: 0, netCents: 0
    };
  }

  /**
   * Compute the whole week: per-row results, per-worker (entry) aggregates,
   * totals, entry numbers, cross-project consistency, issues.
   */
  function computeWeek(week, state) {
    var project = findProject(state, week.projectId);
    var business = state.business;
    var rows = [];
    var included = [];
    var issues = [];
    var warnings = [];
    var totals = emptyTotals();
    var dayTotals = [];
    var i;
    for (i = 0; i < 7; i++) dayTotals.push({ st: 0, ot: 0 });

    (week.rows || []).forEach(function (row) {
      var worker = findWorker(state, row.workerId);
      var cls = findClass(project, row.classificationId);
      var calc = computeRow(row);
      var name = workerFullName(worker);
      var item = { row: row, worker: worker, cls: cls, name: name, calc: calc };
      rows.push(item);
      calc.issues.forEach(function (is) { if (is.level === "blocking") issues.push({ level: "blocking", code: is.code, rowId: row.id, message: name + ": " + is.message }); });
      calc.warnings.forEach(function (wn) { warnings.push({ level: "warning", code: wn.code, rowId: row.id, message: name + ": " + wn.message }); });
      if (calc.excluded) return;
      included.push(item);
      totals.stH += calc.stH; totals.otH += calc.otH; totals.totalH += calc.totalH;
      totals.stPayCents += calc.stPayCents; totals.otPayCents += calc.otPayCents;
      totals.requiredTotalCents += calc.requiredTotalCents;
      totals.fringeRequiredTotalCents += calc.requiredFringeTotalCents;
      totals.fringeCreditTotalCents += calc.fringeCreditTotalCents;
      totals.cashFringeRequiredCents += calc.cashFringeRequiredCents;
      totals.cashFringePaidCents += calc.cashFringePaidCents;
      totals.fringeShortfallCents += calc.fringeShortfallCents;
      totals.grossThisCents += calc.grossThisCents;
      for (i = 0; i < 7; i++) { dayTotals[i].st += calc.days[i].st; dayTotals[i].ot += calc.days[i].ot; }
    });

    // Entry numbers (1A): one per worker in order of first appearance among reported rows.
    var entryMap = Object.create(null);
    var nextEntry = 1;
    included.forEach(function (item) {
      if (!(item.row.workerId in entryMap)) entryMap[item.row.workerId] = nextEntry++;
    });

    // Worker (entry) aggregates: one worker can have several classification rows.
    var workerGroups = [];
    var groupByWorker = Object.create(null);
    included.forEach(function (item) {
      var g = groupByWorker[item.row.workerId];
      if (!g) {
        g = groupByWorker[item.row.workerId] = {
          workerId: item.row.workerId, entry: entryMap[item.row.workerId], name: item.name, rows: [],
          stH: 0, otH: 0, totalH: 0, dayTotals: [0, 0, 0, 0, 0, 0, 0],
          grossThisCents: 0, otherGrossCents: 0, grossAllCents: 0,
          fedWithholdingCents: 0, ficaCents: 0, otherDedCents: 0, totalDedCents: 0, netCents: 0, fringeCreditTotalCents: 0, cashFringePaidCents: 0
        };
        workerGroups.push(g);
      }
      var c = item.calc;
      g.rows.push(item);
      g.stH += c.stH; g.otH += c.otH; g.totalH += c.totalH;
      for (var k = 0; k < 7; k++) g.dayTotals[k] += c.days[k].st + c.days[k].ot;
      g.grossThisCents += c.grossThisCents;
      g.otherGrossCents += item.row.otherWorkGrossCents;
      g.fedWithholdingCents += item.row.fedWithholdingCents;
      g.ficaCents += item.row.ficaCents;
      g.otherDedCents += c.otherDedCents;
      g.fringeCreditTotalCents += c.fringeCreditTotalCents;
      g.cashFringePaidCents += c.cashFringePaidCents;
    });

    // Cross-project index for the same week ending (other projects only).
    var otherIndex = Object.create(null);
    (state.weeks || []).forEach(function (w) {
      if (w.id === week.id) return;
      if (w.weekEnding !== week.weekEnding) return;
      var p = findProject(state, w.projectId);
      (w.rows || []).forEach(function (rw) {
        var c = computeRow(rw);
        if (c.totalH === 0) return;
        var mk = w.weekEnding + "|" + rw.workerId;
        var o = otherIndex[mk];
        if (!o) o = otherIndex[mk] = { grossThisCents: 0, stH: 0, totalH: 0, totalDedCents: 0, projects: [] };
        o.grossThisCents += c.grossThisCents;
        o.stH += c.stH; o.totalH += c.totalH;
        o.totalDedCents += c.totalDedCents;
        if (p && o.projects.indexOf(p.name) === -1) o.projects.push(p.name);
      });
    });

    workerGroups.forEach(function (g) {
      g.grossAllCents = g.grossThisCents + g.otherGrossCents;
      g.totalDedCents = g.fedWithholdingCents + g.ficaCents + g.otherDedCents;
      g.netCents = g.grossAllCents - g.totalDedCents;
      if (g.netCents < 0) {
        issues.push({ level: "blocking", code: "negative_net", message: g.name + ": net pay for the week is negative (" + formatCents(g.netCents) + "). Total deductions " + formatCents(g.totalDedCents) + " exceed gross wages for all work " + formatCents(g.grossAllCents) + "." });
      }
      if (g.stH > 4000) {
        issues.push({ level: "blocking", code: "st_over_40", message: g.name + ": " + hoursToText(g.stH) + " straight-time hours across all rows this week. Hours over 40 in the workweek must be recorded and paid as overtime (CWHSSA)." });
      }
      for (var k = 0; k < 7; k++) {
        if (g.dayTotals[k] > MAX_HOURS_HUNDREDTHS) {
          issues.push({ level: "blocking", code: "day_over_24", message: g.name + ": " + dayNameFor(week.weekEnding, k) + " totals " + hoursToText(g.dayTotals[k]) + " hours across rows — more than 24 hours in a day." });
        }
      }
      if (g.ficaCents === 0 && g.grossThisCents > 0) {
        warnings.push({ level: "warning", code: "fica_zero", message: g.name + ": FICA is $0.00. Confirm this is correct (for example, exempt or already withheld elsewhere)." });
      }
      var o = otherIndex[week.weekEnding + "|" + g.workerId];
      if (o) {
        var otherNames = o.projects.join(", ");
        if (g.otherGrossCents < o.grossThisCents) {
          warnings.push({ level: "warning", code: "other_gross_missing", message: g.name + ": column 7B shows other work gross " + formatCents(g.otherGrossCents) + ", but " + formatCents(o.grossThisCents) + " was earned on " + otherNames + " the same week. Non-DBRA/other-project gross must be included in 7B and deductions taken on the full 7B." });
        }
        if (g.totalDedCents !== o.totalDedCents) {
          warnings.push({ level: "warning", code: "deduction_mismatch", message: g.name + ": deductions for all work (" + formatCents(g.totalDedCents) + ") differ from the amount shown for " + otherNames + " (" + formatCents(o.totalDedCents) + ") for the same week. Do not pro-rate — show actual deductions on both." });
        }
        if (g.stH + o.stH > 4000) {
          warnings.push({ level: "warning", code: "cross_st_over_40", message: g.name + ": straight-time hours across " + otherNames + " and this project total " + hoursToText(g.stH + o.stH) + " this week (over 40)." });
        }
      }
      totals.grossAllCents += g.grossAllCents;
      totals.fedWithholdingCents += g.fedWithholdingCents;
      totals.ficaCents += g.ficaCents;
      totals.otherDedCents += g.otherDedCents;
      totals.totalDedCents += g.totalDedCents;
      totals.netCents += g.netCents;
    });

    // Header completeness (blocking: a certifying official cannot sign a blank form).
    function headerBlocking(cond, code, message) { if (cond) issues.push({ level: "blocking", code: code, message: message }); }
    headerBlocking(!isISODateString(week.weekEnding), "week_ending", "Week ending date is required.");
    if (project) {
      headerBlocking(project.name.trim() === "", "header_missing", "Project name is not set (Projects tab).");
      headerBlocking(project.location.trim() === "", "header_missing", "Project location is not set (Projects tab).");
      headerBlocking(project.wageDetermination.trim() === "", "header_missing", "Wage determination number is not set (Projects tab).");
      if (project.projectNo.trim() === "") warnings.push({ level: "warning", code: "project_no", message: "Project / contract number is not set (Projects tab)." });
    }
    headerBlocking(business.name.trim() === "", "header_missing", "Business legal name is not set (Business details).");
    headerBlocking(business.address.trim() === "", "header_missing", "Business address is not set (Business details).");
    headerBlocking(business.officialName.trim() === "", "header_missing", "Certifying official name is not set (Business details).");
    headerBlocking(business.officialTitle.trim() === "", "header_missing", "Certifying official title is not set (Business details).");
    if (included.length === 0) issues.push({ level: "blocking", code: "no_hours", message: "No hours have been entered for this week." });

    if (week.needsReview) {
      issues.push({ level: "blocking", code: "review_required", message: "This week was copied from a saved week" + (week.copiedFrom ? " (#" + week.copiedFrom + ")" : "") + ". Deductions, other-work totals and manual cash fringe were cleared — review the hours and rates, then click “Mark week reviewed”." });
    }
    if (isISODateString(week.weekEnding) && included.length > 0) {
      if (week.weekEnding > todayISO()) warnings.push({ level: "warning", code: "future_week", message: "Week ending date is in the future — this workweek may not be complete yet." });
      var sameEnding = (state.weeks || []).filter(function (w) { return w.id !== week.id && w.projectId === week.projectId && w.weekEnding === week.weekEnding; });
      if (sameEnding.length) warnings.push({ level: "warning", code: "duplicate_week_ending", message: "Another payroll week in this project has the same week ending date (#" + sameEnding[0].payrollNo + ")." });
    }

    // Duplicate worker + classification rows.
    var seenCombo = Object.create(null);
    included.forEach(function (item) {
      var key = item.row.workerId + "|" + item.row.classificationId;
      if (seenCombo[key]) warnings.push({ level: "warning", code: "duplicate_row", message: item.name + ": appears twice with the same classification — combine the hours into one row." });
      seenCombo[key] = true;
    });

    // More than six fringe plans cannot fit the box 5 table.
    var planKeys = Object.create(null);
    included.forEach(function (item) {
      if (item.calc.creditAppliedHourly <= 0 || item.row.planType === "cash") return;
      planKeys[item.row.planType + "|" + item.row.planName + "|" + item.row.planNumber] = true;
    });
    if (Object.keys(planKeys).length > 6) {
      issues.push({ level: "blocking", code: "too_many_plans", message: "This week uses " + Object.keys(planKeys).length + " different fringe benefit plans; the Statement of Compliance table holds six. Split the payroll or attach a plan addendum (not generated by CertiForm v1)." });
    }

    // Full SSN pattern anywhere in free text.
    var textScan = [week.remarks || ""];
    (week.rows || []).forEach(function (r) {
      textScan.push(r.note || "");
      (r.otherDeductions || []).forEach(function (od) { textScan.push(od.label || ""); });
    });
    if (/\b\d{3}[\- ]\d{2}[\- ]\d{4}\b/.test(textScan.join(" "))) {
      warnings.push({ level: "warning", code: "possible_ssn", message: "A text field looks like it contains a full Social Security number. Remove it — only the last four digits belong on the payroll." });
    }

    var excludedCount = rows.length - included.length;

    return {
      project: project, week: week, rows: rows, included: included, workers: workerGroups,
      totals: totals, dayTotals: dayTotals, entryMap: entryMap,
      issues: issues, warnings: warnings, excludedCount: excludedCount,
      ready: issues.length === 0
    };
  }

  /** Fringe plans and worker rows for the Statement of Compliance box 5 table. */
  function fringePlanTable(view) {
    var plans = [];
    var planIndex = Object.create(null);
    var byRowKey = Object.create(null);
    view.included.forEach(function (item) {
      var calc = item.calc;
      if (calc.creditAppliedHourly <= 0) return;
      if (item.row.planType === "cash") return;
      var key = item.row.planType + "|" + item.row.planName + "|" + item.row.planNumber;
      if (!(key in planIndex)) {
        planIndex[key] = plans.length;
        plans.push({ planType: item.row.planType, planName: item.row.planName || "Bona fide fringe benefit plan", planNumber: item.row.planNumber });
      }
      var rk = view.entryMap[item.row.workerId] + "|" + item.row.classificationId;
      if (!(rk in byRowKey)) {
        byRowKey[rk] = { entry: view.entryMap[item.row.workerId], name: item.name, classification: item.cls ? item.cls.name : "", credits: {}, totalHourly: 0 };
      }
      var rec = byRowKey[rk];
      var idx = planIndex[key];
      var prev = rec.credits[idx] || 0;
      if (calc.creditAppliedHourly > prev) {
        rec.totalHourly += calc.creditAppliedHourly - prev;
        rec.credits[idx] = calc.creditAppliedHourly;
      }
    });
    var entries = Object.keys(byRowKey).map(function (k) { return byRowKey[k]; }).sort(function (a, b) {
      return a.entry - b.entry;
    });
    return { plans: plans.slice(0, 6), entries: entries, morePlans: Math.max(0, plans.length - 6) };
  }

  function otherDeductionRemarks(view) {
    var lines = [];
    view.included.forEach(function (item) {
      (item.row.otherDeductions || []).forEach(function (od) {
        if (od.cents > 0) lines.push(item.name + " — " + (od.label || "Other deduction") + ": " + formatCents(od.cents));
      });
    });
    return lines;
  }

  /* ------------------------------------------------------------------ */
  /* 7. CSV export / import                                              */
  /* ------------------------------------------------------------------ */

  function csvDayColumns(weekEnding) {
    var cols = [];
    for (var d = 0; d < 7; d++) cols.push({ name: dayNameFor(weekEnding, d), index: d });
    return cols;
  }

  function buildWeekCSV(state, project, week) {
    var view = computeWeek(week, state);
    var header = ["Payroll No", "Week Ending", "Project", "Entry No", "Worker ID", "Last Name", "First Name", "Classification", "Type"];
    csvDayColumns(week.weekEnding).forEach(function (dc) { header.push(dc.name + " ST"); header.push(dc.name + " OT"); });
    header.push("Other Work Gross", "Federal Withholding", "FICA", "Other Deductions",
      "Base Rate", "OT Multiplier", "Required Base", "Required Fringe", "Fringe Credit", "Cash Fringe Paid",
      "Apprentice Program", "Apprentice Level", "Apprentice Agency");
    var lines = [csvRow(header)];
    view.included.forEach(function (item) {
      var row = item.row, calc = item.calc, worker = item.worker, cls = item.cls;
      var cells = [
        week.payrollNo, week.weekEnding, project.name, view.entryMap[row.workerId],
        worker ? worker.workerId : "", worker ? worker.lastName : "", worker ? worker.firstName : "",
        cls ? cls.name : "", row.isApprentice ? "RA" : "J"
      ];
      for (var d = 0; d < 7; d++) {
        cells.push(hoursDecimalDot(calc.days[d].st), hoursDecimalDot(calc.days[d].ot));
      }
      cells.push(centsToDecimalString(row.otherWorkGrossCents), centsToDecimalString(row.fedWithholdingCents), centsToDecimalString(row.ficaCents), centsToDecimalString(calc.otherDedCents),
        centsToDecimalString(row.baseRateCents), multiplierText(row.otMultiplierHundredths), centsToDecimalString(row.requiredBaseCents), centsToDecimalString(row.requiredFringeCents),
        centsToDecimalString(row.fringeCreditHourlyCents), row.cashFringeOverrideCents === null ? "" : centsToDecimalString(row.cashFringeOverrideCents),
        row.isApprentice ? row.apprenticeProgram : "", row.isApprentice ? row.apprenticeLevel : "", row.isApprentice ? row.apprenticeAgency : "");
      lines.push(csvRow(cells));
    });
    return lines.join("\r\n") + "\r\n";
  }

  /**
   * Parse a weekly-hours CSV and build a new payroll week object (not saved).
   * Returns { ok:true, week, skippedZero } or { ok:false, error }.
   */
  function importWeekFromCSV(csvText, projectId, state) {
    var project = findProject(state, projectId);
    if (!project) return { ok: false, error: "Choose a project before importing." };
    var parsed = parseCSV(csvText);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    var all = parsed.rows.filter(function (r) {
      return r.length > 1 || (r.length === 1 && String(r[0]).trim() !== "");
    });
    if (all.length < 2) return { ok: false, error: "The CSV needs a header row and at least one data row." };
    if (all.length - 1 > MAX_ROWS_PER_WEEK) return { ok: false, error: "The CSV has too many rows (limit " + MAX_ROWS_PER_WEEK + ")." };
    var header = all[0].map(function (h) { return String(h).trim().toLowerCase(); });
    function col(name) { return header.indexOf(String(name).toLowerCase()); }
    function cell(row, idx) { return idx >= 0 && idx < row.length ? String(row[idx]).trim() : ""; }

    var cWeekEnding = col("Week Ending");
    var weekEnding = "";
    if (cWeekEnding >= 0) {
      for (var k = 1; k < all.length; k++) {
        var we = cell(all[k], cWeekEnding);
        if (we !== "") { weekEnding = parseDateLoose(we); break; }
      }
    }
    if (!isISODateString(weekEnding)) {
      return { ok: false, error: "The CSV needs a Week Ending value (YYYY-MM-DD or M/D/YYYY) in the “Week Ending” column." };
    }

    var dayNames = [];
    for (var dn = 0; dn < 7; dn++) dayNames.push(dayNameFor(weekEnding, dn));
    var required = ["last name", "first name"];
    var dayIdx = [];
    for (var d = 0; d < 7; d++) {
      var stIdx = col(dayNames[d] + " ST");
      var otIdx = col(dayNames[d] + " OT");
      dayIdx.push({ st: stIdx, ot: otIdx });
      if (stIdx === -1) required.push(dayNames[d] + " ST");
      if (otIdx === -1) required.push(dayNames[d] + " OT");
    }
    var missing = required.filter(function (nm) { return col(nm) === -1; });
    if (missing.length) {
      return { ok: false, error: "The CSV is missing required columns for week ending " + formatDate(weekEnding) + " (days " + dayNames.join(", ") + "): " + missing.join(", ") + "." };
    }

    var cWorkerId = col("Worker ID");
    var cClass = col("Classification");
    var cType = col("Type");
    var cProject = col("Project");
    var cOtherGross = col("Other Work Gross");
    var cFed = col("Federal Withholding");
    var cFica = col("FICA");
    var cOtherDed = col("Other Deductions");
    var cBase = col("Base Rate");
    var cMult = col("OT Multiplier");
    var cReqBase = col("Required Base");
    var cReqFringe = col("Required Fringe");
    var cCredit = col("Fringe Credit");
    var cCash = col("Cash Fringe Paid");
    var cRaProgram = col("Apprentice Program");
    var cRaLevel = col("Apprentice Level");
    var cRaAgency = col("Apprentice Agency");

    var newRows = [];
    var skippedZero = 0;
    for (var i = 1; i < all.length; i++) {
      var r = all[i];
      var lineNo = i + 1;
      var rowWeekEnding = cWeekEnding >= 0 ? cell(r, cWeekEnding) : "";
      if (rowWeekEnding !== "") {
        var re = parseDateLoose(rowWeekEnding);
        if (re !== weekEnding) return { ok: false, error: "Row " + lineNo + ": Week Ending “" + rowWeekEnding + "” differs from the first row’s week (" + weekEnding + "). Import one week at a time." };
      }
      var projName = csvUnlabel(cell(r, cProject));
      if (projName !== "" && projName.toLowerCase() !== project.name.toLowerCase()) {
        return { ok: false, error: "Row " + lineNo + ": the CSV is for project “" + projName + "”, but “" + project.name + "” is selected." };
      }
      var last = csvUnlabel(cell(r, col("last name")));
      var first = csvUnlabel(cell(r, col("first name")));
      var wid = csvUnlabel(cell(r, cWorkerId));
      if (last === "" || first === "") return { ok: false, error: "Row " + lineNo + ": first and last name are required." };
      var nameMatches = state.workers.filter(function (w) { return w.lastName.toLowerCase() === last.toLowerCase() && w.firstName.toLowerCase() === first.toLowerCase(); });
      var worker = null;
      if (wid !== "") {
        worker = nameMatches.filter(function (w) { return w.workerId.toLowerCase() === wid.toLowerCase(); })[0] || null;
        if (!worker) {
          var idOnly = state.workers.filter(function (w) { return w.workerId.toLowerCase() === wid.toLowerCase(); })[0];
          if (idOnly) return { ok: false, error: "Row " + lineNo + ": Worker ID " + wid + " belongs to a different worker (" + workerFullName(idOnly) + "), not " + first + " " + last + ". Fix the name or the ID — last-four IDs can repeat." };
          return { ok: false, error: "Row " + lineNo + ": no worker in CertiForm matches " + first + " " + last + " (ID " + wid + "). Add the worker first." };
        }
      } else {
        if (nameMatches.length === 0) return { ok: false, error: "Row " + lineNo + ": no worker in CertiForm matches " + first + " " + last + ". Add the worker first." };
        if (nameMatches.length > 1) return { ok: false, error: "Row " + lineNo + ": more than one worker is named " + first + " " + last + ". Add the Worker ID column to disambiguate." };
        worker = nameMatches[0];
      }

      var clsName = csvUnlabel(cell(r, cClass));
      var cls = null;
      if (clsName !== "") {
        cls = project.classifications.filter(function (c) { return c.name.toLowerCase() === clsName.toLowerCase(); })[0] || null;
        if (!cls) return { ok: false, error: "Row " + lineNo + ": classification “" + clsName + "” is not in this project. Add it on the Projects tab first." };
      } else {
        cls = findClass(project, worker.classificationId) || (project.classifications.length === 1 ? project.classifications[0] : null);
        if (!cls) return { ok: false, error: "Row " + lineNo + ": no classification given and the worker has no default in this project." };
      }

      var type = csvUnlabel(cell(r, cType)).toUpperCase();
      if (type !== "" && type !== "J" && type !== "RA") return { ok: false, error: "Row " + lineNo + ": Type must be J or RA." };
      var isApprentice = type === "RA";

      var days = [];
      var totalH = 0;
      for (var dd = 0; dd < 7; dd++) {
        var stRes = parseHoursToHundredths(cell(r, dayIdx[dd].st));
        if (!stRes.ok) return { ok: false, error: "Row " + lineNo + ": " + dayNames[dd] + " ST — " + stRes.error };
        var otRes = parseHoursToHundredths(cell(r, dayIdx[dd].ot));
        if (!otRes.ok) return { ok: false, error: "Row " + lineNo + ": " + dayNames[dd] + " OT — " + otRes.error };
        if (stRes.hund + otRes.hund > MAX_HOURS_HUNDREDTHS) return { ok: false, error: "Row " + lineNo + ": " + dayNames[dd] + " exceeds 24 hours." };
        days.push({ st: stRes.hund, ot: otRes.hund });
        totalH += stRes.hund + otRes.hund;
      }
      if (totalH === 0) { skippedZero += 1; continue; }

      function moneyCell(idx, label, maxCents) {
        var raw = cell(r, idx);
        var res = parseMoneyToCents(raw, { maxCents: maxCents });
        if (!res.ok) return { err: "Row " + lineNo + ": " + label + " — " + res.error };
        return { cents: res.cents === null ? 0 : res.cents, empty: res.cents === null };
      }
      var og = moneyCell(cOtherGross, "Other Work Gross"); if (og.err) return { ok: false, error: og.err };
      var fw = moneyCell(cFed, "Federal Withholding"); if (fw.err) return { ok: false, error: fw.err };
      var fc = moneyCell(cFica, "FICA"); if (fc.err) return { ok: false, error: fc.err };
      var od = moneyCell(cOtherDed, "Other Deductions"); if (od.err) return { ok: false, error: od.err };

      var row = emptyRow(worker, cls, project);
      row.isApprentice = isApprentice;
      row.days = days;
      row.otherWorkGrossCents = og.cents;
      row.fedWithholdingCents = fw.cents;
      row.ficaCents = fc.cents;
      if (od.cents > 0) row.otherDeductions = [{ label: "Other deductions (CSV import)", cents: od.cents }];

      // Optional extended columns (present in CertiForm exports): rates, fringe credit, apprentice details.
      var baseCell = cBase >= 0 ? cell(r, cBase) : "";
      var reqBaseCell = cReqBase >= 0 ? cell(r, cReqBase) : "";
      var reqFringeCell = cReqFringe >= 0 ? cell(r, cReqFringe) : "";
      var creditCell = cCredit >= 0 ? cell(r, cCredit) : "";
      var cashCell = cCash >= 0 ? cell(r, cCash) : "";
      var multCell = cMult >= 0 ? cell(r, cMult) : "";
      if (baseCell !== "") {
        var br = parseMoneyToCents(baseCell, { maxCents: MAX_HOURLY_CENTS });
        if (!br.ok) return { ok: false, error: "Row " + lineNo + ": Base Rate — " + br.error };
        if (br.cents !== null) row.baseRateCents = br.cents;
      }
      if (multCell !== "") {
        var mr = parseMultiplierToHundredths(multCell);
        if (!mr.ok) return { ok: false, error: "Row " + lineNo + ": OT Multiplier — " + mr.error };
        row.otMultiplierHundredths = mr.hund;
      }
      if (reqBaseCell !== "") {
        var rb = parseMoneyToCents(reqBaseCell, { maxCents: MAX_HOURLY_CENTS });
        if (!rb.ok) return { ok: false, error: "Row " + lineNo + ": Required Base — " + rb.error };
        if (rb.cents !== null) row.requiredBaseCents = rb.cents;
      }
      if (reqFringeCell !== "") {
        var rf = parseMoneyToCents(reqFringeCell, { maxCents: MAX_HOURLY_CENTS });
        if (!rf.ok) return { ok: false, error: "Row " + lineNo + ": Required Fringe — " + rf.error };
        if (rf.cents !== null) row.requiredFringeCents = rf.cents;
      }
      if (creditCell !== "") {
        var cr = parseMoneyToCents(creditCell, { maxCents: MAX_HOURLY_CENTS });
        if (!cr.ok) return { ok: false, error: "Row " + lineNo + ": Fringe Credit — " + cr.error };
        if (cr.cents !== null) row.fringeCreditHourlyCents = cr.cents;
      }
      if (cls.planType === "cash") row.fringeCreditHourlyCents = 0;
      if (cashCell !== "") {
        var cc = parseMoneyToCents(cashCell);
        if (!cc.ok) return { ok: false, error: "Row " + lineNo + ": Cash Fringe Paid — " + cc.error };
        row.cashFringeOverrideCents = cc.cents === null ? null : cc.cents;
      }
      if (isApprentice) {
        var prog = csvUnlabel(cell(r, cRaProgram));
        var lvl = csvUnlabel(cell(r, cRaLevel));
        var ag = csvUnlabel(cell(r, cRaAgency)).toUpperCase();
        row.apprenticeProgram = cleanText(prog, 80);
        row.apprenticeLevel = cleanText(lvl, 20);
        row.apprenticeAgency = ag === "SAA" ? "SAA" : "OA";
      }
      newRows.push(row);
    }
    if (newRows.length === 0) return { ok: false, error: "No rows with hours were found in the CSV." };

    var nowISO = new Date().toISOString();
    var week = {
      id: newId("wk"), projectId: projectId, weekEnding: weekEnding,
      payrollNo: nextPayrollNo(state, projectId), isFinal: false, needsReview: false, copiedFrom: 0, remarks: "",
      rows: newRows, createdAt: nowISO, updatedAt: nowISO
    };
    return { ok: true, week: week, skippedZero: skippedZero };
  }

  /* ------------------------------------------------------------------ */
  /* 8. Sample (demo) data — memory only                                 */
  /* ------------------------------------------------------------------ */

  function demoDays(pairs) {
    // pairs: array of [stHours, otHours] numbers expressed in hundredths via *100
    var out = [];
    for (var i = 0; i < 7; i++) {
      var p = pairs[i] || [0, 0];
      out.push({ st: Math.round(p[0] * 100), ot: Math.round(p[1] * 100) });
    }
    return out;
  }

  function buildDemoData(now) {
    var today = todayISO(now);
    var sunday = sundayOnOrBefore(today);
    var prevSunday = addDaysISO(sunday, -7);

    var state = emptyState();
    state.business = {
      name: "Harborline Builders, LLC",
      address: "2210 Industrial Drive, Suite B, Springfield, IL 62704",
      phone: "(217) 555-0148",
      email: "payroll@harborlinebuilders.example",
      officialName: "Marcus T. Hale",
      officialTitle: "Payroll Manager"
    };

    var cls = {
      carp: { id: "cls_carpenter_a", name: "Carpenter", baseRateCents: 3250, otMultiplierHundredths: 150, fringeRateCents: 1420, planType: "funded", planName: "Midwest Carpenters Health & Welfare Fund", planNumber: "F-2041" },
      elec: { id: "cls_electrician_a", name: "Electrician", baseRateCents: 3875, otMultiplierHundredths: 150, fringeRateCents: 1685, planType: "funded", planName: "IBEW Local 51 Health & Welfare", planNumber: "E-1150" },
      labor: { id: "cls_laborer_a", name: "Laborer", baseRateCents: 2410, otMultiplierHundredths: 150, fringeRateCents: 1105, planType: "funded", planName: "Laborers Local 477 Benefit Fund", planNumber: "L-0412" },
      cement: { id: "cls_cement_b", name: "Cement Mason", baseRateCents: 3460, otMultiplierHundredths: 150, fringeRateCents: 1530, planType: "funded", planName: "Cement Masons Local 143 Benefit Fund", planNumber: "CM-143" },
      laborB: { id: "cls_laborer_b", name: "Laborer", baseRateCents: 2410, otMultiplierHundredths: 150, fringeRateCents: 1105, planType: "funded", planName: "Laborers Local 477 Benefit Fund", planNumber: "L-0412" },
      carpB: { id: "cls_carpenter_b", name: "Carpenter", baseRateCents: 3250, otMultiplierHundredths: 150, fringeRateCents: 1420, planType: "funded", planName: "Midwest Carpenters Health & Welfare Fund", planNumber: "F-2041" }
    };

    var projA = {
      id: "prj_maple_grove", name: "Maple Grove Water Treatment Plant — Building 3", projectNo: "PW-24-0187",
      location: "4800 Maple Grove Road, Springfield, IL 62711 (Sangamon County)", wageDetermination: "IL20240001 Mod 5",
      primeContractor: "Cedar Ridge General Contractors, Inc.", isPrime: false,
      classifications: [deepClone(cls.carp), deepClone(cls.elec), deepClone(cls.labor)]
    };
    var projB = {
      id: "prj_county_road_9", name: "County Road 9 Bridge Rehabilitation", projectNo: "BC-25-0033",
      location: "County Road 9 at Mill Creek, Sangamon County, IL", wageDetermination: "IL20240012 Mod 2",
      primeContractor: "Cedar Ridge General Contractors, Inc.", isPrime: false,
      classifications: [deepClone(cls.cement), deepClone(cls.laborB), deepClone(cls.carpB)]
    };
    state.projects = [projA, projB];

    var workers = [
      { id: "wrk_reyes", firstName: "Daniel", lastName: "Reyes", middleInitial: "A", workerId: "4821", classificationId: cls.carp.id, defaultFringeCreditCents: 1420, withholdingExemptions: "0" },
      { id: "wrk_gonzales", firstName: "Maria", lastName: "Gonzales", middleInitial: "L", workerId: "7390", classificationId: cls.elec.id, defaultFringeCreditCents: 1000, withholdingExemptions: "1" },
      { id: "wrk_whitfield", firstName: "Andre", lastName: "Whitfield", middleInitial: "", workerId: "5512", classificationId: cls.elec.id, defaultFringeCreditCents: 1685, withholdingExemptions: "0" },
      { id: "wrk_turner", firstName: "Keisha", lastName: "Turner", middleInitial: "M", workerId: "2044", classificationId: cls.elec.id, defaultFringeCreditCents: 1685, withholdingExemptions: "0" },
      { id: "wrk_ortega", firstName: "Luis", lastName: "Ortega", middleInitial: "", workerId: "8834", classificationId: cls.labor.id, defaultFringeCreditCents: 1105, withholdingExemptions: "2" },
      { id: "wrk_brooks", firstName: "Ethan", lastName: "Brooks", middleInitial: "J", workerId: "3167", classificationId: cls.labor.id, defaultFringeCreditCents: 800, withholdingExemptions: "0" },
      { id: "wrk_nguyen", firstName: "Tyler", lastName: "Nguyen", middleInitial: "", workerId: "6605", classificationId: cls.elec.id, defaultFringeCreditCents: 1685, withholdingExemptions: "0" }
    ];
    state.workers = workers;
    function worker(id) { return workers.filter(function (w) { return w.id === id; })[0]; }

    function rowFor(project, workerId, classId, daysPairs, extra) {
      var w = worker(workerId);
      var c = findClass(project, classId);
      var r = emptyRow(w, c, project);
      r.id = newId("row");
      r.days = demoDays(daysPairs);
      if (extra) Object.keys(extra).forEach(function (k) { r[k] = extra[k]; });
      return r;
    }
    function applyDeductions(row) {
      var calc = computeRow(row);
      row.ficaCents = mulDivRoundHalfUp(calc.grossAllCents, 765, 10000);
      row.fedWithholdingCents = mulDivRoundHalfUp(calc.grossAllCents, 1000, 10000);
    }

    var full = [[8, 0], [8, 0], [8, 0], [8, 0], [8, 0], [0, 0], [0, 0]];
    var fullOtThu = [[8, 0], [8, 0], [8, 0], [8, 2], [8, 0], [0, 0], [0, 0]];
    var fullOtFri = [[8, 0], [8, 0], [8, 0], [8, 0], [8, 2], [0, 0], [0, 0]];
    var light = [[8, 0], [8, 0], [8, 0], [8, 0], [4, 0], [0, 0], [0, 0]];
    var sat = [[8, 0], [8, 0], [8, 0], [8, 0], [0, 0], [4, 4], [0, 0]];

    // --- Project A, week 1 (previous week) ---
    var rowsA1 = [
      rowFor(projA, "wrk_reyes", cls.carp.id, full),
      rowFor(projA, "wrk_gonzales", cls.elec.id, full),
      rowFor(projA, "wrk_whitfield", cls.elec.id, fullOtThu),
      rowFor(projA, "wrk_turner", cls.elec.id, full),
      rowFor(projA, "wrk_ortega", cls.labor.id, full),
      rowFor(projA, "wrk_brooks", cls.labor.id, light)
    ];
    rowsA1.forEach(applyDeductions);

    // --- Project A, week 2 (current week, 7 workers incl. registered apprentice) ---
    var apprenticeRow = rowFor(projA, "wrk_nguyen", cls.elec.id, full, {
      isApprentice: true, apprenticeProgram: "Springfield Electrical JATC", apprenticeLevel: "2", apprenticeAgency: "OA",
      baseRateCents: 2713, requiredBaseCents: 2713, otMultiplierHundredths: 150, requiredFringeCents: 1685
    });
    var rowsA2 = [
      rowFor(projA, "wrk_reyes", cls.carp.id, full, { otherWorkGrossCents: 48000 }),
      rowFor(projA, "wrk_gonzales", cls.elec.id, full),
      rowFor(projA, "wrk_whitfield", cls.elec.id, fullOtThu),
      rowFor(projA, "wrk_turner", cls.elec.id, fullOtFri),
      rowFor(projA, "wrk_ortega", cls.labor.id, full),
      rowFor(projA, "wrk_brooks", cls.labor.id, full),
      apprenticeRow
    ];
    rowsA2.forEach(applyDeductions);

    // --- Project B, week 1 ---
    var rowsB1 = [
      rowFor(projB, "wrk_reyes", cls.cement.id, sat),
      rowFor(projB, "wrk_gonzales", cls.carpB.id, full),
      rowFor(projB, "wrk_brooks", cls.laborB.id, full),
      rowFor(projB, "wrk_ortega", cls.laborB.id, fullOtFri)
    ];
    rowsB1.forEach(applyDeductions);

    var stamp = new Date().toISOString();
    state.weeks = [
      { id: "wk_a_1", projectId: projA.id, weekEnding: prevSunday, payrollNo: 1, isFinal: false, needsReview: false, copiedFrom: 0, remarks: "", rows: rowsA1, createdAt: stamp, updatedAt: stamp },
      { id: "wk_a_2", projectId: projA.id, weekEnding: sunday, payrollNo: 2, isFinal: false, needsReview: false, copiedFrom: 0, remarks: "Apprentice Tyler Nguyen — 70% journeyworker rate per approved program.", rows: rowsA2, createdAt: stamp, updatedAt: stamp },
      { id: "wk_b_1", projectId: projB.id, weekEnding: addDaysISO(sunday, -14), payrollNo: 1, isFinal: true, needsReview: false, copiedFrom: 0, remarks: "Final payroll — bridge deck pour completed Saturday.", rows: rowsB1, createdAt: stamp, updatedAt: stamp }
    ];
    state.pro = emptyPro();
    return state;
  }

  /* ------------------------------------------------------------------ */
  /* 9. Application state, persistence, demo, corrupt recovery           */
  /* ------------------------------------------------------------------ */

  var state = null;                 // active working state (real or demo)
  var ui = {
    tab: "payroll",
    projectId: null,
    weekId: null,
    printProjectId: null,
    printWeekId: null,
    isDemo: false,
    corrupt: null,                  // { raw, error }
    conflict: false,
    saveFailed: false,
    saveBannerText: "",
    revision: 0,
    rowModal: null,                 // { rowId }
    classModal: null,               // { projectId, classId }
    editProjectId: null,
    editWorkerId: null,
    confirmCb: null,
    copySourceId: null,
    printReady: false,
    cachedRealState: null,
    cachedRealRev: 0,
    backupStatus: null
  };

  function isPro() { return !!(state && state.pro && state.pro.unlocked === true); }
  function proActive() { return isPro() || ui.isDemo; }

  function loadRealState() {
    var raw;
    try { raw = window.localStorage.getItem(STORAGE_KEY); }
    catch (e) {
      ui.saveFailed = true;
      ui.saveBannerText = "This browser blocked access to local storage. Changes in this tab cannot be saved.";
      return { ok: true, state: emptyState(), revision: 0 };
    }
    if (raw === null || raw === undefined) return { ok: true, state: emptyState(), revision: 0 };
    var res = validateStored(raw);
    if (!res.ok) return { ok: false, raw: raw, error: res.error };
    return { ok: true, state: res.state, revision: res.state.revision };
  }

  function initState() {
    ui.isDemo = false;
    var loaded = loadRealState();
    if (!loaded.ok) {
      ui.corrupt = { raw: loaded.raw, error: loaded.error };
      state = emptyState();
      ui.revision = 0;
      return;
    }
    state = loaded.state;
    ui.revision = loaded.revision;
  }

  function showConflictBanner(text) {
    var banner = $("#conflict-banner");
    if (!banner) return;
    if (text) $("#conflict-text").textContent = text;
    else $("#conflict-text").textContent = "This payroll file was changed in another tab or window. Saving is paused here so nothing is overwritten. Reload this tab to continue with the latest data.";
    banner.hidden = false;
  }

  function showSaveBanner() {
    var banner = $("#save-banner");
    if (!banner) return;
    $("#save-banner-text").textContent = (ui.saveBannerText || "Changes could not be saved to this browser's storage (it may be full or blocked).") + " Download a backup so your work is not lost.";
    banner.hidden = false;
  }

  /** Persist the real state. Returns true on success; never overwrites corrupt or newer data. */
  function persist() {
    if (ui.isDemo) return true; // memory only
    if (ui.corrupt) { toast("Saved data could not be read. Use the recovery panel above first.", "error"); return false; }
    if (ui.conflict) { showConflictBanner(); return false; }

    var rawNow;
    try { rawNow = window.localStorage.getItem(STORAGE_KEY); }
    catch (e) { ui.saveFailed = true; showSaveBanner(); return false; }

    var curRev = 0;
    if (rawNow !== null && rawNow !== undefined) {
      var parsed = validateStored(rawNow);
      if (!parsed.ok) {
        ui.conflict = true;
        ui.revision = -1;
        showConflictBanner("This browser's saved payroll file changed outside this tab and can no longer be read here. Reload to inspect it; nothing was overwritten.");
        return false;
      }
      curRev = parsed.state.revision;
    }
    if (curRev !== ui.revision) {
      ui.conflict = true;
      showConflictBanner();
      return false;
    }
    var nextRev = curRev + 1;
    state.app = APP_TAG;
    state.schemaVersion = SCHEMA_VERSION;
    state.revision = nextRev;
    state.updatedAt = new Date().toISOString();
    var json;
    try { json = JSON.stringify(state); } catch (e) { toast("Could not serialize data.", "error"); return false; }
    var check = validateStored(json);
    if (!check.ok) {
      state.revision = curRev;
      toast("Not saved: " + check.error, "error");
      return false;
    }
    try { window.localStorage.setItem(STORAGE_KEY, json); }
    catch (e) {
      state.revision = curRev;
      ui.saveFailed = true;
      ui.saveBannerText = "Changes could not be saved to this browser's storage (it may be full or blocked).";
      showSaveBanner();
      return false;
    }
    ui.revision = nextRev;
    if (ui.saveFailed) { ui.saveFailed = false; hideSaveBanner(); }
    return true;
  }

  function hideSaveBanner() {
    var banner = $("#save-banner");
    if (banner) banner.hidden = true;
  }

  function enterDemo() {
    if (ui.isDemo) return;
    if (ui.saveFailed || ui.conflict) {
      toast("Resolve the save warning or reload this tab before opening sample data — your unsaved changes would be lost.", "error");
      return;
    }
    ui.isDemo = true;
    ui.cachedRealState = state;
    ui.cachedRealRev = ui.revision;
    state = buildDemoData(new Date());
    ui.projectId = null; ui.weekId = null; ui.printProjectId = null; ui.printWeekId = null;
    render();
    toast("Sample data loaded in memory — your own payroll file was not changed.", "ok");
  }

  function exitDemo() {
    if (!ui.isDemo) return;
    ui.isDemo = false;
    if (ui.cachedRealState) {
      // Return the real file exactly as it was, including any change that could not be saved yet.
      state = ui.cachedRealState;
      ui.revision = ui.cachedRealRev;
      ui.cachedRealState = null;
      if (ui.conflict && !ui.corrupt) {
        var raw = safeStorageGet();
        if (typeof raw === "string") {
          var parsed = validateStored(raw);
          if (parsed.ok && parsed.state.revision === ui.revision) { ui.conflict = false; var cb = $("#conflict-banner"); if (cb) cb.hidden = true; }
        }
      }
    } else {
      var loaded = loadRealState();
      if (!loaded.ok) {
        ui.corrupt = { raw: loaded.raw, error: loaded.error };
        state = emptyState();
        ui.revision = 0;
      } else {
        state = loaded.state;
        ui.revision = loaded.revision;
      }
    }
    ui.projectId = null; ui.weekId = null; ui.printProjectId = null; ui.printWeekId = null;
    render();
  }

  function storageUsageBytes() {
    try { return JSON.stringify(state).length; } catch (e) { return 0; }
  }

  function hasRealData(s) {
    s = s || state;
    return s.projects.length > 0 || s.workers.length > 0 || s.weeks.length > 0 || s.business.name.trim() !== "";
  }

  /* ------------------------------------------------------------------ */
  /* 10. DOM helpers, toast, modals                                      */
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
        else if (k === "value") el.value = v;
        else if (v === true) el.setAttribute(k, "");
        else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, String(v));
      });
    }
    appendChildren(el, children);
    return el;
  }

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
    m.hidden = false;
  }
  function closeModal(selector) {
    var m = typeof selector === "string" ? $(selector) : selector;
    if (!m) return;
    m.hidden = true;
  }
  function anyModalOpen() {
    return $$(".modal-overlay").some(function (m) { return !m.hidden; });
  }
  function closeTopModal() {
    var open = $$(".modal-overlay").filter(function (m) { return !m.hidden; });
    if (open.length) {
      var top = open[open.length - 1];
      if (top.id === "modal-confirm") ui.confirmCb = null;
      top.hidden = true;
    }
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

  /* ------------------------------------------------------------------ */
  /* 11. Chrome: header, banners, tabs                                   */
  /* ------------------------------------------------------------------ */

  function updateSupportLinks() {
    var mail = CFG.supportEmail || "";
    ["#link-support-help", "#link-support-footer", "#link-support-terms"].forEach(function (sel) {
      var a = $(sel);
      if (!a) return;
      if (mail) { a.href = "mailto:" + mail; a.textContent = mail; }
      else { a.href = "#"; a.textContent = "support email not configured"; }
    });
    $$("[data-cfg='refund-days']").forEach(function (el) { el.textContent = String(CFG.refundDays); });
    $$("[data-cfg='price-monthly']").forEach(function (el) { el.textContent = String(Number(CFG.priceMonthlyUsd) || 0); });
    $$("[data-cfg='price-annual']").forEach(function (el) { el.textContent = String(Number(CFG.priceAnnualUsd) || 0); });
  }

  function updateChrome() {
    var pill = $("#plan-pill");
    if (ui.isDemo) { pill.textContent = "Sample data"; pill.classList.remove("pro"); }
    else if (isPro()) { pill.textContent = "Pro · active"; pill.classList.add("pro"); }
    else { pill.textContent = "Free plan"; pill.classList.remove("pro"); }
    $("#demo-banner").hidden = !ui.isDemo;
    $("#conflict-banner").hidden = !ui.conflict;
    if (ui.saveFailed) showSaveBanner(); else hideSaveBanner();
    var termsBanner = $("#terms-banner");
    if (termsBanner) termsBanner.hidden = !(!ui.isDemo && !ui.corrupt && !termsAccepted() && (state.projects.length > 0 || state.workers.length > 0 || state.weeks.length > 0 || (state.business && state.business.name)));
    var acceptBtn = $("#btn-terms-accept");
    if (acceptBtn) { acceptBtn.hidden = termsAccepted(); acceptBtn.style.display = termsAccepted() ? "none" : ""; }
    var cp = $("#corrupt-panel");
    if (ui.corrupt) {
      cp.hidden = false;
      $("#corrupt-detail").textContent = "Reason: " + ui.corrupt.error + " Your original data is still in this browser and has not been changed.";
    } else {
      cp.hidden = true;
    }
    $("#main").hidden = !!ui.corrupt;
    $("#print-overlay").hidden = true;
    document.body.classList.remove("printing");
    $$(".tab").forEach(function (t) {
      t.setAttribute("aria-selected", t.getAttribute("data-tab") === ui.tab ? "true" : "false");
    });
    $$(".tab-panel").forEach(function (p) {
      p.hidden = p.id !== "panel-" + ui.tab;
    });
  }

  function setTab(tab) {
    ui.tab = tab;
    render();
  }

  function render() {
    updateChrome();
    if (ui.corrupt) return;
    if (ui.tab === "payroll") renderPayroll();
    else if (ui.tab === "projects") renderProjects();
    else if (ui.tab === "workers") renderWorkers();
    else if (ui.tab === "print") renderPrintTab();
    else if (ui.tab === "backup") renderBackup();
    else if (ui.tab === "help") renderHelp();
  }

  /* ------------------------------------------------------------------ */
  /* 12. Selection helpers                                               */
  /* ------------------------------------------------------------------ */

  function ensureSelection() {
    if (!state.projects.length) { ui.projectId = null; ui.weekId = null; return; }
    if (!findProject(state, ui.projectId)) ui.projectId = state.projects[0].id;
    var weeks = weeksForProject(state, ui.projectId);
    if (ui.weekId && !weeks.some(function (w) { return w.id === ui.weekId; })) ui.weekId = null;
    if (!ui.weekId && weeks.length) ui.weekId = weeks[weeks.length - 1].id;
  }

  function ensurePrintSelection() {
    if (!state.projects.length) { ui.printProjectId = null; ui.printWeekId = null; return; }
    if (!findProject(state, ui.printProjectId)) ui.printProjectId = ui.projectId && findProject(state, ui.projectId) ? ui.projectId : state.projects[0].id;
    var weeks = weeksForProject(state, ui.printProjectId);
    if (ui.printWeekId && !weeks.some(function (w) { return w.id === ui.printWeekId; })) ui.printWeekId = null;
    if (!ui.printWeekId && weeks.length) ui.printWeekId = (ui.weekId && weeks.some(function (w) { return w.id === ui.weekId; })) ? ui.weekId : weeks[weeks.length - 1].id;
  }

  function fillProjectSelect(sel, selectedId) {
    sel.replaceChildren();
    state.projects.forEach(function (p) {
      var o = document.createElement("option");
      o.value = p.id; o.textContent = p.name;
      sel.appendChild(o);
    });
    if (selectedId) sel.value = selectedId;
  }

  function fillWeekSelect(sel, projectId, selectedId) {
    var weeks = weeksForProject(state, projectId);
    sel.replaceChildren();
    if (!weeks.length) {
      var o0 = document.createElement("option");
      o0.value = ""; o0.textContent = "No payroll weeks yet";
      sel.appendChild(o0); sel.disabled = true; return;
    }
    sel.disabled = false;
    weeks.forEach(function (w) {
      var o = document.createElement("option");
      o.value = w.id;
      o.textContent = "No. " + w.payrollNo + " · week ending " + formatDate(w.weekEnding) + (w.isFinal ? " · FINAL" : "");
      sel.appendChild(o);
    });
    if (selectedId) sel.value = selectedId;
  }

  function pickClassForWorker(project, worker) {
    if (worker.classificationId) {
      var c = findClass(project, worker.classificationId);
      if (c) return c;
      var found = findClassificationAnywhere(state, worker.classificationId);
      if (found) {
        var byName = project.classifications.filter(function (x) { return x.name.toLowerCase() === found.cls.name.toLowerCase(); })[0];
        if (byName) return byName;
      }
    }
    return project.classifications[0] || null;
  }

  /* ------------------------------------------------------------------ */
  /* 13. Payroll tab                                                     */
  /* ------------------------------------------------------------------ */

  function renderOnboarding() {
    return h("div", { class: "card empty-state" }, [
      h("h2", { text: "Start your certified payroll file" }),
      h("p", { text: "CertiForm prepares the weekly DOL Form WH-347 and Statement of Compliance for public-works subcontractors. Everything stays in this browser — no account, no server." }),
      h("div", { class: "steps" }, [
        h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 1" }), h("h3", { text: "Business details" }), h("p", { text: "Legal name, address and the certifying official." })]),
        h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 2" }), h("h3", { text: "Project & classifications" }), h("p", { text: "Contract number, wage determination and trade rates." })]),
        h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 3" }), h("h3", { text: "Workers" }), h("p", { text: "Name, last 4 of SSN or worker ID, default fringe credit." })]),
        h("div", { class: "step" }, [h("span", { class: "step-no", text: "Step 4" }), h("h3", { text: "Weekly payroll" }), h("p", { text: "Daily ST/OT hours → print WH-347 and Statement of Compliance." })])
      ]),
      h("div", { class: "btn-row" }, [
        h("button", { class: "btn btn-primary", type: "button", "data-action": "onboard-project", text: "Add your first project" }),
        h("button", { class: "btn", type: "button", "data-action": "onboard-business", text: "Business details" }),
        h("button", { class: "btn", type: "button", "data-action": "onboard-demo", text: "View sample data" })
      ]),
      h("p", { class: "hint", text: "Free plan: 1 project, 5 workers, 4 saved payroll weeks. No credit card needed to try it." })
    ]);
  }

  function renderPayroll() {
    ensureSelection();
    var emptyBox = $("#pay-empty");
    var ws = $("#pay-workspace");
    if (!state.projects.length) {
      ws.hidden = true;
      emptyBox.hidden = false;
      emptyBox.replaceChildren(renderOnboarding());
      return;
    }
    emptyBox.hidden = true;
    ws.hidden = false;

    fillProjectSelect($("#pay-project"), ui.projectId);
    fillWeekSelect($("#pay-week"), ui.projectId, ui.weekId);

    var meta = $("#pay-meta");
    var tcCard = $("#tc-card");
    var alerts = $("#pay-alerts");
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;

    if (!week) {
      meta.hidden = true;
      tcCard.hidden = true;
      alerts.replaceChildren(h("div", { class: "alert alert-info" }, [
        "This project has no payroll week yet. ",
        h("button", { class: "link-btn", type: "button", "data-action": "new-week", text: "Create the first payroll week" }),
        " or add workers from a previous week."
      ]));
      return;
    }
    meta.hidden = false;
    tcCard.hidden = false;

    var view = computeWeek(week, state);
    if (document.activeElement !== $("#week-ending")) $("#week-ending").value = week.weekEnding;
    if (document.activeElement !== $("#week-payroll-no")) $("#week-payroll-no").value = String(week.payrollNo);
    $("#week-final").checked = week.isFinal;
    if (document.activeElement !== $("#week-remarks")) $("#week-remarks").value = week.remarks;

    updateDayHeaders(week.weekEnding);
    renderDateRow(week.weekEnding);
    renderReviewBanner(view);
    renderTimecard(view);
    renderPayStats(view);
    renderPayAlerts(view);
    renderAddWorkerSelect(view);
  }

  function updateDayHeaders(weekEnding) {
    $$("#tc-table thead th.tc-day").forEach(function (th, i) {
      th.textContent = dayNameFor(weekEnding, i);
    });
  }

  function renderDateRow(weekEnding) {
    var row = $("#tc-date-row");
    row.replaceChildren();
    var start = isISODateString(weekEnding) ? addDaysISO(weekEnding, -6) : "";
    ["", "", ""].forEach(function () { row.appendChild(h("th", { class: "tc-dates-empty" })); });
    for (var i = 0; i < 7; i++) {
      row.appendChild(h("th", { text: start ? formatDateShort(addDaysISO(start, i)) : "" }));
    }
    ["", "", "", ""].forEach(function () { row.appendChild(h("th", { class: "tc-dates-empty" })); });
  }

  function renderReviewBanner(view) {
    var box = $("#review-banner");
    if (!box) {
      box = h("div", { id: "review-banner", class: "alert alert-warn review-banner", hidden: true });
      var alerts = $("#pay-alerts");
      if (alerts && alerts.parentNode) alerts.parentNode.insertBefore(box, alerts);
    }
    if (view.week.needsReview) {
      box.hidden = false;
      box.replaceChildren(
        h("span", { text: "This week was copied" + (view.week.copiedFrom ? " from payroll week #" + view.week.copiedFrom : "") + ". Hours were copied and deductions / other-work totals were cleared — check the hours and rates, then mark it reviewed to print." }),
        h("button", { class: "btn btn-sm btn-primary", type: "button", "data-action": "mark-reviewed", text: "Mark week reviewed" })
      );
    } else {
      box.hidden = true;
      box.replaceChildren();
    }
  }

  function rateSnapshotText(row) {
    var otRate = mulDivRoundHalfUp(row.baseRateCents, row.otMultiplierHundredths, 100);
    return formatCents(row.baseRateCents) + " · OT " + multiplierText(row.otMultiplierHundredths) + "× = " + formatCents(otRate) + " · fringe " + formatCents(row.requiredFringeCents) + "/hr";
  }

  function renderTimecard(view) {
    var body = $("#tc-body");
    body.replaceChildren();
    if (!view.rows.length) {
      body.appendChild(h("tr", {}, [
        h("td", { colspan: "14", class: "hint", text: "No worker rows yet. Choose a worker in “Add worker row” below and click Add to week." })
      ]));
      renderTfoot(view);
      return;
    }
    view.rows.forEach(function (item) {
      var row = item.row, calc = item.calc, worker = item.worker, cls = item.cls;
      var entry = view.entryMap[row.workerId];
      var tr = h("tr", { dataset: { rowId: row.id } });
      tr.appendChild(h("td", { class: "tc-worker" }, [
        h("div", { class: "worker-cell" }, [
          h("span", { class: "entry-badge js-entry", title: "Worker entry no. (column 1A)", text: entry ? String(entry) : "–" }),
          h("span", { class: "w-name", text: worker ? workerFullName(worker) : "(unknown)" }),
          h("span", { class: "w-sub", text: "ID " + (worker ? worker.workerId : "—") + " · " + (row.isApprentice ? "RA" + (row.apprenticeLevel ? " Lv " + row.apprenticeLevel : "") : "J") })
        ])
      ]));
      tr.appendChild(h("td", { class: "tc-class" }, [
        h("div", { class: "w-name", text: cls ? cls.name : "(missing classification)" }),
        h("span", { class: "w-sub", text: rateSnapshotText(row) })
      ]));
      tr.appendChild(h("td", { class: "tc-type", text: row.isApprentice ? "RA" : "J" }));
      for (var d = 0; d < 7; d++) {
        var cell = h("td", { class: "tc-day" });
        var wrap = h("div", { class: "day-cell" });
        ["st", "ot"].forEach(function (kind) {
          var input = h("input", {
            type: "text", inputmode: "decimal", autocomplete: "off",
            class: "hr-input" + (kind === "ot" ? " ot" : ""),
            dataset: { day: String(d), kind: kind },
            "aria-label": (worker ? workerFullName(worker) : "worker") + " " + dayNameFor(view.week.weekEnding, d) + " " + (kind === "st" ? "ST" : "OT") + " hours",
            value: hoursToText(calc.days[d][kind], true),
            maxlength: "5"
          });
          wrap.appendChild(h("div", { class: "hr-wrap" }, [
            h("label", { text: kind === "st" ? "ST" : "OT" }), input
          ]));
        });
        cell.appendChild(wrap);
        tr.appendChild(cell);
      }
      tr.appendChild(h("td", { class: "tc-num" }, [
        h("span", { class: "c-total", text: calc.totalH ? hoursToText(calc.totalH) : "—" }),
        h("span", { class: "zero-hours-note", hidden: !calc.excluded, text: "0 hrs — not printed" })
      ]));
      tr.appendChild(h("td", { class: "tc-num c-gross", text: formatCents(calc.grossThisCents) }));
      tr.appendChild(h("td", { class: "tc-num c-net" + (calc.netCents < 0 ? " neg" : ""), text: formatCents(calc.netCents) }));
      tr.appendChild(h("td", { class: "tc-act" }, [
        h("div", { class: "row-action-col" }, [
          h("button", { type: "button", class: "row-btn", "data-action": "row-details", "data-id": row.id, text: "Details" }),
          h("button", { type: "button", class: "row-btn remove", "data-action": "row-remove", "data-id": row.id, title: "Remove row", "aria-label": "Remove row", text: "×" })
        ])
      ]));
      body.appendChild(tr);
    });
    renderTfoot(view);
  }

  function renderTfoot(view) {
    var foot = $("#tc-foot");
    foot.replaceChildren();
    var t = view.totals;
    var cells = [];
    cells.push(h("td", { colspan: "3", class: "tc-total-label", text: "Week totals" }));
    for (var d = 0; d < 7; d++) {
      var tot = view.dayTotals[d].st + view.dayTotals[d].ot;
      cells.push(h("td", { class: "tc-num", text: tot ? hoursToText(tot) : "" }));
    }
    cells.push(h("td", { class: "tc-num", text: t.totalH ? hoursToText(t.totalH) : "0" }));
    cells.push(h("td", { class: "tc-num", text: formatCents(t.grossThisCents) }));
    cells.push(h("td", { class: "tc-num" + (t.netCents < 0 ? " neg" : ""), text: formatCents(t.netCents) }));
    cells.push(h("td"));
    foot.appendChild(h("tr", {}, cells));
  }

  function renderPayStats(view) {
    var t = view.totals;
    var box = $("#pay-stats");
    box.replaceChildren();
    function stat(label, value, sub, cls) {
      return h("div", { class: "stat" }, [
        h("span", { class: "stat-label", text: label }),
        h("span", { class: "stat-value" + (cls ? " " + cls : ""), text: value }),
        sub ? h("span", { class: "stat-sub", text: sub }) : null
      ]);
    }
    box.appendChild(stat("Hours (col 5)", t.totalH ? hoursToText(t.totalH) : "0", "ST " + hoursToText(t.stH) + " · OT " + hoursToText(t.otH)));
    box.appendChild(stat("Gross — this project (7A)", formatCents(t.grossThisCents), "ST " + formatCents(t.stPayCents) + " + OT " + formatCents(t.otPayCents)));
    box.appendChild(stat("Fringe credit (6B)", formatCents(t.fringeCreditTotalCents), "Required " + formatCents(t.fringeRequiredTotalCents)));
    box.appendChild(stat("Cash in lieu (6C)", formatCents(t.cashFringePaidCents), t.fringeShortfallCents > 0 ? "SHORTFALL " + formatCents(t.fringeShortfallCents) : "Required " + formatCents(t.cashFringeRequiredCents), t.fringeShortfallCents > 0 ? "danger" : ""));
    box.appendChild(stat("Deductions (8)", formatCents(t.totalDedCents), "Gross all work " + formatCents(t.grossAllCents)));
    box.appendChild(stat("Net pay (9)", formatCents(t.netCents), view.ready ? "No blocking issues found" : "Not ready — see below", t.netCents < 0 ? "danger" : (!view.ready ? "warn" : "")));
  }

  function renderPayAlerts(view) {
    var box = $("#pay-alerts");
    box.replaceChildren();
    if (view.issues.length) {
      box.appendChild(h("div", { class: "alert alert-danger" }, [
        h("strong", { text: "Not ready to certify — " + view.issues.length + " blocking issue" + (view.issues.length === 1 ? "" : "s") + ":" }),
        h("ul", {}, view.issues.map(function (is) { return h("li", { text: is.message }); })),
        h("p", { class: "hint", text: "Page 2 prints as a DRAFT with no certification boxes or signature line until these are fixed." })
      ]));
    }
    if (view.warnings.length) {
      box.appendChild(h("div", { class: "alert alert-warn" }, [
        h("strong", { text: "Review before submitting:" }),
        h("ul", {}, view.warnings.map(function (w) { return h("li", { text: w.message }); }))
      ]));
    }
    if (view.excludedCount > 0) {
      box.appendChild(h("div", { class: "alert alert-info", text: view.excludedCount + " row(s) have no hours and are kept in the editor but not printed on Form WH-347." }));
    }
    if (view.ready) {
      box.appendChild(h("div", { class: "alert alert-ok", text: "No blocking issues found by CertiForm — compare with your payroll records and the wage determination before signing. Review warnings, then print page 1 and page 2." }));
    }
  }

  function renderAddWorkerSelect(view) {
    var sel = $("#pay-add-worker");
    sel.replaceChildren();
    if (!state.workers.length) {
      var o = document.createElement("option");
      o.value = ""; o.textContent = "No workers yet — add one on the Workers tab";
      sel.appendChild(o); sel.disabled = true;
      $("#btn-add-row").disabled = true;
      return;
    }
    sel.disabled = false;
    $("#btn-add-row").disabled = false;
    var inWeek = {};
    view.rows.forEach(function (item) { inWeek[item.row.workerId] = true; });
    var firstUnused = "";
    state.workers.forEach(function (w) {
      var o = document.createElement("option");
      o.value = w.id;
      o.textContent = w.lastName + ", " + w.firstName + " — ID " + w.workerId + (inWeek[w.id] ? " (already in this week)" : "");
      sel.appendChild(o);
      if (!firstUnused && !inWeek[w.id]) firstUnused = w.id;
    });
    if (firstUnused) sel.value = firstUnused;
  }

  /** Recompute numbers after an in-place hours edit without rebuilding the inputs. */
  function updatePayrollDynamic() {
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;
    if (!week) return;
    var view = computeWeek(week, state);
    renderPayStats(view);
    renderPayAlerts(view);
    renderReviewBanner(view);
    renderTfoot(view);
    view.rows.forEach(function (item) {
      var tr = document.querySelector('#tc-body tr[data-row-id="' + item.row.id + '"]');
      if (!tr) return;
      var tot = tr.querySelector(".c-total");
      if (tot) tot.textContent = item.calc.totalH ? hoursToText(item.calc.totalH) : "—";
      var badge = tr.querySelector(".js-entry");
      if (badge) badge.textContent = view.entryMap[item.row.workerId] ? String(view.entryMap[item.row.workerId]) : "–";
      var zeroNote = tr.querySelector(".zero-hours-note");
      if (zeroNote) zeroNote.hidden = item.calc.totalH > 0;
      var gross = tr.querySelector(".c-gross");
      if (gross) gross.textContent = formatCents(item.calc.grossThisCents);
      var net = tr.querySelector(".c-net");
      if (net) {
        net.textContent = formatCents(item.calc.netCents);
        net.classList.toggle("neg", item.calc.netCents < 0);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 14. Projects tab                                                    */
  /* ------------------------------------------------------------------ */

  function renderProjects() {
    var body = $("#projects-body");
    body.replaceChildren();
    if (!state.projects.length) {
      body.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No projects yet" }),
        h("p", { text: "Add the public-works project you are working on, then add the wage classifications from the contract's wage determination." }),
        h("div", { class: "btn-row" }, [
          h("button", { class: "btn btn-primary", type: "button", "data-action": "onboard-project", text: "Add project" }),
          h("button", { class: "btn", type: "button", "data-action": "onboard-business", text: "Business details" })
        ])
      ]));
      return;
    }
    state.projects.forEach(function (p) {
      var weeks = weeksForProject(state, p.id);
      var card = h("div", { class: "card project-card", dataset: { projectId: p.id } }, [
        h("div", { class: "project-head" }, [
          h("div", {}, [
            h("h2", { class: "project-title", text: p.name }),
            h("p", { class: "project-meta", text: "Project no. " + (p.projectNo || "—") + " · " + (p.location || "No location set") + " · Wage determination " + (p.wageDetermination || "—") }),
            h("p", { class: "project-meta", text: "Prime contractor: " + (p.primeContractor || "—") + " · Submitted as " + (p.isPrime ? "prime contractor" : "subcontractor") + " · " + weeks.length + " saved payroll week" + (weeks.length === 1 ? "" : "s") })
          ]),
          h("div", { class: "btn-row" }, [
            h("button", { class: "btn btn-sm", type: "button", "data-action": "edit-project", "data-id": p.id, text: "Edit project" }),
            h("button", { class: "btn btn-sm btn-danger-ghost", type: "button", "data-action": "delete-project", "data-id": p.id, text: "Delete" })
          ])
        ]),
        h("div", { class: "section-subhead" }, [
          h("h3", { text: "Wage classifications (printed in column 3)" }),
          h("button", { class: "btn btn-sm", type: "button", "data-action": "add-class", "data-id": p.id, text: "Add classification" })
        ]),
        buildClassTable(p)
      ]);
      body.appendChild(card);
    });
  }

  function buildClassTable(p) {
    if (!p.classifications.length) {
      return h("p", { class: "hint", text: "No classifications yet. Add the classifications from the wage determination (e.g., Carpenter, Electrician, Laborer) with their base rate and required fringe rate." });
    }
    var tbl = h("table", { class: "class-table" }, [
      h("thead", {}, h("tr", {}, [
        h("th", { text: "Classification" }),
        h("th", { class: "num", text: "Base rate" }),
        h("th", { class: "num", text: "OT" }),
        h("th", { class: "num", text: "Required fringe" }),
        h("th", { class: "num", text: "OT rate" }),
        h("th", { text: "Fringe method / plan" }),
        h("th", { text: "" })
      ]))
    ]);
    var tb = h("tbody");
    p.classifications.forEach(function (c) {
      var otRate = mulDivRoundHalfUp(c.baseRateCents, c.otMultiplierHundredths, 100);
      tb.appendChild(h("tr", {}, [
        h("td", { text: c.name }),
        h("td", { class: "num", text: formatCents(c.baseRateCents) }),
        h("td", { class: "num", text: multiplierText(c.otMultiplierHundredths) + "×" }),
        h("td", { class: "num", text: formatCents(c.fringeRateCents) }),
        h("td", { class: "num", text: formatCents(otRate) }),
        h("td", { class: "plan-cell", text: c.planType === "cash" ? "Cash in lieu only (no plan)" : PLAN_TYPE_LABEL[c.planType] + (c.planName ? " — " + c.planName : "") + (c.planNumber ? " · No. " + c.planNumber : "") }),
        h("td", {}, h("div", { class: "btn-row" }, [
          h("button", { class: "row-btn", type: "button", "data-action": "edit-class", "data-project": p.id, "data-id": c.id, text: "Edit" }),
          h("button", { class: "row-btn remove", type: "button", "data-action": "delete-class", "data-project": p.id, "data-id": c.id, text: "Delete" })
        ]))
      ]));
    });
    tbl.appendChild(tb);
    return h("div", { class: "card-table-wrap" }, tbl);
  }

  /* ------------------------------------------------------------------ */
  /* 15. Workers tab                                                     */
  /* ------------------------------------------------------------------ */

  function renderWorkers() {
    var body = $("#workers-body");
    body.replaceChildren();
    var privacy = h("div", { class: "alert alert-info", text: "Privacy: enter only the last four digits of a Social Security number or another worker-specific ID (column 1E). Never enter a full SSN. Worker data stays in this browser." });
    body.appendChild(privacy);
    if (!state.workers.length) {
      body.appendChild(h("div", { class: "card empty-state" }, [
        h("h2", { text: "No workers yet" }),
        h("p", { text: "Add each laborer or mechanic who works on your covered projects: name, identifying number, default classification and the bona fide fringe credit per hour (what you contribute to a plan on their behalf)." }),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-worker", text: "Add worker" })
      ]));
      return;
    }
    var tbl = h("table", { class: "list-table" }, [
      h("thead", {}, h("tr", {}, [
        h("th", { text: "Worker" }),
        h("th", { text: "Identifying no. (1E)" }),
        h("th", { text: "Default classification" }),
        h("th", { class: "num", text: "Default fringe credit" }),
        h("th", { text: "" })
      ]))
    ]);
    var tb = h("tbody");
    state.workers.forEach(function (w) {
      var found = findClassificationAnywhere(state, w.classificationId);
      tb.appendChild(h("tr", {}, [
        h("td", { text: workerFullName(w) }),
        h("td", { text: w.workerId }),
        h("td", { text: found ? found.cls.name + " (" + found.project.name + ")" : "—" }),
        h("td", { class: "num", text: formatCents(w.defaultFringeCreditCents) + "/hr" }),
        h("td", {}, h("div", { class: "btn-row" }, [
          h("button", { class: "row-btn", type: "button", "data-action": "edit-worker", "data-id": w.id, text: "Edit" }),
          h("button", { class: "row-btn remove", type: "button", "data-action": "delete-worker", "data-id": w.id, text: "Delete" })
        ]))
      ]));
    });
    tbl.appendChild(tb);
    body.appendChild(h("div", { class: "card" }, [h("div", { class: "card-table-wrap" }, tbl)]));
  }

  /* ------------------------------------------------------------------ */
  /* 16. Print tab                                                       */
  /* ------------------------------------------------------------------ */

  function renderPrintTab() {
    ensurePrintSelection();
    var pSel = $("#print-project"), wSel = $("#print-week");
    if (!state.projects.length) {
      pSel.replaceChildren(); wSel.replaceChildren();
      $("#print-status").replaceChildren(h("div", { class: "alert alert-info", text: "Add a project and a payroll week first." }));
      return;
    }
    fillProjectSelect(pSel, ui.printProjectId);
    fillWeekSelect(wSel, ui.printProjectId, ui.printWeekId);
    var box = $("#print-status");
    box.replaceChildren();
    if (!ui.printWeekId) {
      box.appendChild(h("div", { class: "alert alert-info", text: "This project has no payroll week yet." }));
      return;
    }
    var week = findWeek(state, ui.printWeekId);
    var view = computeWeek(week, state);
    if (view.ready) {
      box.appendChild(h("div", { class: "alert alert-ok", text: "No blocking issues found for week #" + week.payrollNo + " (ending " + formatDate(week.weekEnding) + "): " + view.included.length + " reported row(s), " + hoursToText(view.totals.totalH) + " hours, net pay " + formatCents(view.totals.netCents) + ". Compare with your payroll records before signing." }));
    } else {
      box.appendChild(h("div", { class: "alert alert-danger" }, [
        h("strong", { text: "Not ready to certify:" }),
        h("ul", {}, view.issues.map(function (is) { return h("li", { text: is.message }); }))
      ]));
    }
    if (view.warnings.length) {
      box.appendChild(h("div", { class: "alert alert-warn" }, [
        h("strong", { text: "Warnings:" }),
        h("ul", {}, view.warnings.map(function (w) { return h("li", { text: w.message }); }))
      ]));
    }
  }

  /* ------------------------------------------------------------------ */
  /* 17. Backup tab                                                      */
  /* ------------------------------------------------------------------ */

  function renderBackup() {
    var usage = $("#storage-usage");
    if (ui.isDemo) {
      usage.textContent = "Sample data is held in memory only — nothing is stored for it.";
    } else {
      var bytes = storageUsageBytes();
      usage.textContent = "Stored in this browser: about " + (bytes < 1024 ? bytes + " bytes" : (bytes / 1024).toFixed(1) + " KB") + " (localStorage). " +
        state.projects.length + " project(s), " + state.workers.length + " worker(s), " + state.weeks.length + " payroll week(s).";
    }
    var st = $("#backup-status");
    if (ui.backupStatus) {
      st.hidden = false;
      st.className = "backup-status " + (ui.backupStatus.kind === "error" ? "backup-status-error" : "backup-status-done");
      st.textContent = ui.backupStatus.text;
    } else {
      st.hidden = true;
    }
  }

  function renderHelp() { updateSupportLinks(); }

  /* ------------------------------------------------------------------ */
  /* 18. Printable Form WH-347 (page 1+) and Statement of Compliance     */
  /* ------------------------------------------------------------------ */

  var ROWS_PER_WAGE_PAGE = 8; // matches the 8 worker lines printed on DOL Form WH-347 page 1

  function cbx(on) {
    return h("span", { class: "cbx" + (on ? " on" : ""), text: on ? "X" : "" });
  }

  function identCell(label, value) {
    return h("td", {}, [
      h("span", { class: "wh-lbl", text: label }),
      h("span", { class: "wh-val", text: value || "" })
    ]);
  }

  function sheetHeaderHead() {
    return h("div", { class: "wh-head" }, [
      h("div", { class: "wh-office", text: "U.S. DEPARTMENT OF LABOR · WAGE AND HOUR DIVISION" }),
      h("div", { class: "wh-title", text: "Davis-Bacon and Related Acts Weekly Certified Payroll Form" }),
      h("div", { class: "wh-sub", text: "(For Contractor’s Optional Use; See Instructions at www.dol.gov/whd/forms/wh347instr.htm)" }),
      h("div", { class: "wh-sub", text: "Unless otherwise noted, the information requested is specific to the named project below. Persons are not required to respond to the collection of information unless it displays a currently valid OMB control number." }),
      h("div", { class: "wh-rev" }, ["Rev. January 2025", h("br"), "OMB No.: 1235-0008", h("br"), "Expires: 01/31/2028"])
    ]);
  }

  function buildWageIdent(view, state) {
    var p = view.project, w = view.week, b = state.business;
    var table = h("table", { class: "wh-ident" }, [
      h("colgroup", {}, [h("col", { class: "i1" }), h("col", { class: "i2" }), h("col", { class: "i3" }), h("col", { class: "i4" })]),
      h("tbody", {}, [
        h("tr", {}, [
          identCell("PROJECT NAME", p.name),
          identCell("PROJECT NO. or CONTRACT NO.", p.projectNo),
          identCell("CERTIFIED PAYROLL NO.", String(w.payrollNo)),
          identCell("PRIME CONTRACTOR’S/SUBCONTRACTOR’S BUSINESS NAME", b.name)
        ]),
        h("tr", {}, [
          identCell("PROJECT LOCATION", p.location),
          identCell("WAGE DETERMINATION NO.", p.wageDetermination),
          identCell("WEEK ENDING DATE", formatDateSlash(w.weekEnding)),
          identCell("PRIME CONTRACTOR’S/SUBCONTRACTOR’S BUSINESS ADDRESS", b.address)
        ])
      ])
    ]);
    return table;
  }

  /** Page 2 identification block: 4 fields on row 1, 3 fields on row 2 (no duplicate location / date). */
  function buildComplianceIdent(view, state) {
    var p = view.project, w = view.week, b = state.business;
    var cg = h("colgroup");
    for (var i = 0; i < 12; i++) cg.appendChild(h("col", { class: "s12" }));
    return h("table", { class: "wh-ident ident-soc" }, [
      cg,
      h("tbody", {}, [
        h("tr", {}, [
          h("td", { colspan: "3" }, [h("span", { class: "wh-lbl", text: "PROJECT NAME" }), h("span", { class: "wh-val", text: p.name })]),
          h("td", { colspan: "3" }, [h("span", { class: "wh-lbl", text: "PROJECT NO. or CONTRACT NO." }), h("span", { class: "wh-val", text: p.projectNo })]),
          h("td", { colspan: "3" }, [h("span", { class: "wh-lbl", text: "PAYROLL NO." }), h("span", { class: "wh-val", text: String(w.payrollNo) })]),
          h("td", { colspan: "3" }, [h("span", { class: "wh-lbl", text: "PRIME CONTRACTOR’S/SUBCONTRACTOR’S BUSINESS NAME" }), h("span", { class: "wh-val", text: b.name })])
        ]),
        h("tr", {}, [
          h("td", { colspan: "5" }, [h("span", { class: "wh-lbl", text: "PROJECT LOCATION" }), h("span", { class: "wh-val", text: p.location })]),
          h("td", { colspan: "3" }, [h("span", { class: "wh-lbl", text: "WEEK ENDING DATE" }), h("span", { class: "wh-val", text: formatDateSlash(w.weekEnding) })]),
          h("td", { colspan: "4" }, [h("span", { class: "wh-lbl", text: "CERTIFYING OFFICIAL’S NAME AND TITLE" }), h("span", { class: "wh-val", text: (b.officialName + (b.officialTitle ? ", " + b.officialTitle : "")).trim() })])
        ])
      ])
    ]);
  }

  function dutyCell(st, ot) {
    return h("td", { class: "day" }, [
      h("span", { class: "dline d-st", text: hoursToText(st, true) }),
      h("span", { class: "dline d-ot", text: hoursToText(ot, true) })
    ]);
  }

  function buildWageSheetPage(view, state, pageRows, pageNo, totalPages, opts) {
    var p = view.project, w = view.week, t = view.totals;
    var sample = !!(opts && opts.sample);
    var sheet = h("div", { class: "sheet sheet-wage" });
    if (sample) sheet.appendChild(h("div", { class: "sample-stamp", text: "Sample data — not for submission" }));
    sheet.appendChild(sheetHeaderHead());
    if (totalPages > 1 && pageNo > 1) {
      sheet.appendChild(h("div", { class: "wh-cont", text: "CONTINUED — CERTIFIED PAYROLL NO. " + w.payrollNo + " · PAGE " + pageNo + " OF " + totalPages + " (entry numbers continue from the previous page)" }));
    }
    sheet.appendChild(h("div", { class: "wh-checks" }, [
      h("span", {}, [cbx(w.isFinal), "SUBMISSION OF FINAL DBRA CERTIFIED PAYROLL FORM"]),
      h("span", {}, [cbx(p.isPrime), "PRIME CONTRACTOR"]),
      h("span", {}, [cbx(!p.isPrime), "SUBCONTRACTOR"])
    ]));
    sheet.appendChild(buildWageIdent(view, state));

    // 25 columns: (1A-3) 7 · (4) 7 day cells (ST over OT) · (5,6A,6B,6C,7A) 5 · (7B,8×4,9) 6
    var colClasses = ["w-1a", "w-1b", "w-1c", "w-1d", "w-1e", "w-2", "w-3", "w-day", "w-day", "w-day", "w-day", "w-day", "w-day", "w-day",
      "w-5", "w-6a", "w-6b", "w-6c", "w-7a", "w-7b", "w-8a", "w-8b", "w-8c", "w-8d", "w-9"];
    var cg = h("colgroup");
    colClasses.forEach(function (c) { cg.appendChild(h("col", { class: c })); });

    var thead = h("thead");
    thead.appendChild(h("tr", {}, [
      h("th", { rowspan: "2", class: "hs", text: "(1A) WORKER ENTRY NO." }),
      h("th", { rowspan: "2", text: "(1B) LAST NAME" }),
      h("th", { rowspan: "2", text: "(1C) FIRST NAME" }),
      h("th", { rowspan: "2", class: "hs", text: "(1D) M.I." }),
      h("th", { rowspan: "2", class: "hs", text: "(1E) WORKER IDENTIFYING NO." }),
      h("th", { rowspan: "2", class: "hs", text: "(2) J / RA" }),
      h("th", { rowspan: "2", text: "(3) LABOR CLASSIFICATION" }),
      h("th", { colspan: "7", text: "(4) DAYS OF WORK WEEK (top) · DATES (bottom) — HOURS WORKED EACH DAY: ST = STRAIGHT TIME (top) · OT = OVERTIME (bottom)" }),
      h("th", { rowspan: "2", class: "hs", text: "(5) TOTAL HOURS WORKED" }),
      h("th", { rowspan: "2", class: "hs", text: "(6A) HOURLY RATE ST / OT" }),
      h("th", { rowspan: "2", text: "(6B) TOTAL FRINGE BENEFIT CREDIT" }),
      h("th", { rowspan: "2", text: "(6C) PAYMENT IN LIEU OF FRINGE BENEFITS" }),
      h("th", { rowspan: "2", text: "(7A) GROSS AMOUNT EARNED — THIS PROJECT" }),
      h("th", { rowspan: "2", text: "(7B) GROSS AMOUNT EARNED — ALL WORK" }),
      h("th", { colspan: "4", text: "(8) DEDUCTIONS FOR ALL WORK" }),
      h("th", { rowspan: "2", class: "hs", text: "(9) NET PAY TO WORKER — ALL WORK" })
    ]));
    var dayRow = h("tr", { class: "wh-days" });
    var start = isISODateString(w.weekEnding) ? addDaysISO(w.weekEnding, -6) : "";
    for (var i = 0; i < 7; i++) {
      dayRow.appendChild(h("th", { text: dayNameFor(w.weekEnding, i) + (start ? " " + formatDateShort(addDaysISO(start, i)) : "") }));
    }
    ["TAX WITHHOLDINGS", "FICA", "OTHER (SEE REMARKS)", "TOTAL DEDUCTIONS"].forEach(function (lbl) {
      dayRow.appendChild(h("th", { rowspan: "1", class: "hs", text: lbl }));
    });
    thead.appendChild(dayRow);

    var groupByWorker = Object.create(null);
    view.workers.forEach(function (g) { groupByWorker[g.workerId] = g; });

    var tbody = h("tbody");
    if (!pageRows.length) {
      tbody.appendChild(h("tr", {}, h("td", { colspan: "25", class: "blank", text: "No hours entered for this week." })));
    }
    pageRows.forEach(function (item) {
      var row = item.row, calc = item.calc, worker = item.worker, cls = item.cls;
      var g = groupByWorker[row.workerId];
      var isFirstOfWorker = g && g.rows[0] === item;
      var tr = h("tr");
      tr.appendChild(h("td", { text: String(view.entryMap[row.workerId]) }));
      tr.appendChild(h("td", { class: "name", text: worker ? worker.lastName : "" }));
      tr.appendChild(h("td", { class: "name", text: worker ? worker.firstName : "" }));
      tr.appendChild(h("td", { text: worker ? worker.middleInitial : "" }));
      tr.appendChild(h("td", { text: worker ? worker.workerId : "" }));
      tr.appendChild(h("td", { text: row.isApprentice ? "RA" : "J" }));
      tr.appendChild(h("td", { class: "cls", text: (cls ? cls.name : "") + (row.isApprentice && row.apprenticeLevel ? " (Level " + row.apprenticeLevel + ")" : "") }));
      for (var dd = 0; dd < 7; dd++) tr.appendChild(dutyCell(calc.days[dd].st, calc.days[dd].ot));
      tr.appendChild(h("td", { class: "num", text: hoursToText(calc.totalH) }));
      tr.appendChild(h("td", { class: "rate" }, [
        h("span", { text: "ST " + moneyPlain(row.baseRateCents) }), h("br"), h("span", { text: "OT " + moneyPlain(calc.otRateCents) })
      ]));
      tr.appendChild(h("td", { class: "num", text: moneyPlain(calc.fringeCreditTotalCents) }));
      tr.appendChild(h("td", { class: "num", text: moneyPlain(calc.cashFringePaidCents) }));
      tr.appendChild(h("td", { class: "num", text: moneyPlain(calc.grossThisCents) }));
      if (isFirstOfWorker) {
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.grossAllCents) }));
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.fedWithholdingCents) }));
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.ficaCents) }));
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.otherDedCents) }));
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.totalDedCents) }));
        tr.appendChild(h("td", { class: "num", text: moneyPlain(g.netCents) }));
      } else {
        for (var c6 = 0; c6 < 6; c6++) tr.appendChild(h("td", { class: "num cont", text: c6 === 0 ? "↳ entry " + view.entryMap[row.workerId] : "" }));
      }
      tbody.appendChild(tr);
    });

    var tfoot = h("tfoot");
    var trow = h("tr");
    trow.appendChild(h("td", { colspan: "7", class: "tot-label", text: "TOTALS — " + view.included.length + " reported row(s)" + (totalPages > 1 ? " · page " + pageNo + " of " + totalPages : "") }));
    for (var td = 0; td < 7; td++) {
      trow.appendChild(h("td", { class: "day-total" }, [
        h("span", { class: "dline", text: hoursToText(view.dayTotals[td].st, true) }),
        h("span", { class: "dline", text: hoursToText(view.dayTotals[td].ot, true) })
      ]));
    }
    trow.appendChild(h("td", { text: hoursToText(t.totalH) }));
    trow.appendChild(h("td", { text: "" }));
    trow.appendChild(h("td", { text: moneyPlain(t.fringeCreditTotalCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.cashFringePaidCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.grossThisCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.grossAllCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.fedWithholdingCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.ficaCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.otherDedCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.totalDedCents) }));
    trow.appendChild(h("td", { text: moneyPlain(t.netCents) }));
    tfoot.appendChild(trow);

    sheet.appendChild(h("table", { class: "wh-table" }, [cg, thead, tbody, tfoot]));

    sheet.appendChild(h("div", { class: "foot-note" }, [
      sample ? h("strong", { text: "SAMPLE DATA — NOT FOR SUBMISSION. " }) : null,
      (view.ready && !sample) ? null : h("strong", { text: "DRAFT — NOT READY TO CERTIFY. " }),
      "Copeland Act (40 U.S.C. § 3145) requires a weekly statement of wages paid; 29 CFR 5.5(a)(3)(ii) requires weekly certified payrolls accompanied by a signed Statement of Compliance (page " + (totalPages + 1) + "). Column 2: J = journeyworker, RA = registered apprentice. Prepared with CertiForm (client-side) — form-preparation utility only, not legal, tax, payroll, or DOL compliance advice. Verify against the current DOL Form WH-347 and the contract’s wage determination before submission. " + FORM_REVISION_NOTE + " This is not an official DOL publication."
    ]));
    sheet.appendChild(h("div", { class: "soc-burden foot-burden", text: "Public Burden Statement — We estimate that it will take an average of 55 minutes to complete this collection, including time for reviewing instructions, searching existing data sources, gathering and maintaining the data needed, and completing and reviewing the collection of information. If you have any comments regarding these estimates or any other aspect of this collection, including suggestions for reducing this burden, send them to the Administrator, Wage and Hour Division, U.S. Department of Labor, Room S3502, 200 Constitution Avenue, N.W., Washington, D.C. 20210." }));
    return sheet;
  }

  function socBox(on, lead, rest) {
    return h("div", { class: "soc-box" }, [
      cbx(on),
      h("div", { class: "soc-text" }, [lead ? h("span", { class: "lead", text: lead + " " }) : null, rest])
    ]);
  }

  function buildComplianceSheet(view, state, opts) {
    var p = view.project, w = view.week, b = state.business;
    var sample = !!(opts && opts.sample);
    var ok = view.ready && !sample;
    var sheet = h("div", { class: "sheet sheet-compliance" });

    sheet.appendChild(h("div", { class: "wh-head" }, [
      h("div", { class: "wh-office", text: "U.S. DEPARTMENT OF LABOR · WAGE AND HOUR DIVISION" }),
      h("div", { class: "wh-title", text: "Davis-Bacon and Related Acts Weekly Certified Payroll Form — Statement of Compliance" }),
      h("div", { class: "wh-sub", text: "(For Contractor’s Optional Use; See Instructions at www.dol.gov/whd/forms/wh347instr.htm)" }),
      h("div", { class: "wh-rev" }, ["Rev. January 2025", h("br"), "OMB No.: 1235-0008", h("br"), "Expires: 01/31/2028"])
    ]));

    if (sample) {
      sheet.appendChild(h("div", { class: "sample-stamp", text: "Sample data — not for submission" }));
    }
    if (!view.ready || sample) {
      sheet.appendChild(h("div", { class: "draft-stamp", text: sample ? "Sample — not for submission" : "Draft — not ready for certification" }));
      var noteBox = h("div", { class: "soc-draft-note" });
      noteBox.appendChild(h("span", { text: sample
        ? "Sample data only — this page is not a certificate. Enter your own business and payroll (or leave sample data) to produce a certifiable Statement of Compliance."
        : "This page is not a certification. Resolve every blocking issue below and reprint before signing:" }));
      if (view.issues.length) noteBox.appendChild(h("ul", {}, view.issues.map(function (is) { return h("li", { text: is.message }); })));
      sheet.appendChild(noteBox);
    }

    sheet.appendChild(h("div", { class: "soc-title", text: "STATEMENT OF COMPLIANCE" }));
    sheet.appendChild(buildComplianceIdent(view, state));
    sheet.appendChild(h("p", { class: "soc-intro", text: "I paid or supervised the payment of the laborers or mechanics working on the above project during the stated time period. I certify the following:" }));

    var statements = COMPLIANCE_STATEMENTS;
    sheet.appendChild(socBox(ok, "", statements[0]));
    sheet.appendChild(socBox(ok, "", statements[1]));
    sheet.appendChild(socBox(ok, "", statements[2]));

    // Box 4 — apprentices
    var apprenticeRows = view.included.filter(function (item) { return item.row.isApprentice; });
    var apTable = h("table", { class: "soc-sub" }, [
      h("thead", {}, h("tr", {}, [
        h("th", { class: "c1", text: "APPRENTICESHIP PROGRAM NAME" }),
        h("th", { class: "c2", text: "REGISTERED (OA / SAA)" }),
        h("th", { class: "c3", text: "NAME OF LABOR CLASSIFICATION" }),
        h("th", { class: "c4", text: "LEVEL OF PROGRESSION" })
      ])),
      h("tbody", {}, apprenticeRows.length
        ? apprenticeRows.map(function (item) {
            return h("tr", {}, [
              h("td", { text: item.row.apprenticeProgram || "—" }),
              h("td", { class: "c", text: item.row.apprenticeAgency === "SAA" ? "SAA" : "OA" }),
              h("td", { text: item.cls ? item.cls.name : "" }),
              h("td", { class: "c", text: item.row.apprenticeLevel || "" })
            ]);
          })
        : h("tr", {}, h("td", { colspan: "4", class: "c", text: "N/A — no workers were paid as registered apprentices during this period." })))
    ]);
    var apNote = apprenticeRows.length > 3 ? h("p", { class: "soc-small-note", text: "More than three apprentices are listed — attach an addendum with the same program information if your contracting agency requires it." }) : null;
    sheet.appendChild(socBox(ok && apprenticeRows.length > 0, "", [statements[3], apTable, apNote]));

    // Box 5 — fringe benefits
    var ft = fringePlanTable(view);
    var fbCols = [h("th", { text: "NAME OF WORKER (ENTRY NO.) — CLASSIFICATION" })];
    ft.plans.forEach(function (pl) {
      fbCols.push(h("th", {}, [
        h("strong", { text: pl.planName }),
        h("br"), h("span", { text: "FB TYPE: " + (pl.planType === "funded" ? "Funded" : "Unfunded") }),
        h("br"), h("span", { text: "PLAN NO.: " + (pl.planNumber || "—") }),
        h("br"), h("span", { text: (pl.planType === "funded" ? "☒ Funded  ☐ Unfunded" : "☐ Funded  ☒ Unfunded") })
      ]));
    });
    fbCols.push(h("th", { text: "TOTAL HOURLY CREDIT" }));
    var fbBody;
    if (!ft.entries.length || !ft.plans.length) {
      fbBody = h("tbody", {}, h("tr", {}, h("td", { colspan: String(fbCols.length), class: "c", text: "No bona fide fringe benefit plan credit is claimed on this payroll — fringe benefits are paid in cash in lieu of fringe benefits (column 6C)." })));
    } else {
      fbBody = h("tbody", {}, ft.entries.map(function (en) {
        var cells = [h("td", { text: "(" + en.entry + ") " + en.name + (en.classification ? " — " + en.classification : "") })];
        ft.plans.forEach(function (pl, idx) {
          cells.push(h("td", { class: "num", text: en.credits[idx] ? "$" + moneyPlain(en.credits[idx]) : "—" }));
        });
        cells.push(h("td", { class: "num", text: "$" + moneyPlain(en.totalHourly) }));
        return h("tr", {}, cells);
      }));
    }
    var fbNote = ft.morePlans > 0 ? h("p", { class: "soc-small-note", text: "+ " + ft.morePlans + " more plan(s) — submit an addendum listing each plan." }) : null;
    var fbTable = h("div", {}, [
      h("div", { class: "soc-remarks-lbl", text: "HOURLY CREDIT FOR FRINGE BENEFITS — list each worker entry number and name, plan name, type, plan number, funded/unfunded and hourly credit claimed" }),
      h("table", { class: "soc-sub" }, [h("thead", {}, h("tr", {}, fbCols)), fbBody]),
      fbNote
    ]);
    sheet.appendChild(socBox(ok, "", [statements[4], fbTable]));
    sheet.appendChild(socBox(ok, "", statements[5]));

    // Additional remarks
    var remarkLines = [];
    if (w.remarks.trim() !== "") remarkLines.push(w.remarks.trim());
    var dedLines = otherDeductionRemarks(view);
    if (dedLines.length) remarkLines.push("Other deductions (column 8): " + dedLines.join("; ") + ".");
    sheet.appendChild(h("div", { class: "soc-remarks-lbl", text: "ADDITIONAL REMARKS" }));
    sheet.appendChild(h("div", { class: "soc-remarks", text: remarkLines.join("\n") }));

    // Signature
    var signTable = h("table", { class: "soc-sign" });
    if (ok) {
      signTable.appendChild(h("colgroup", {}, [h("col", { class: "s1" }), h("col", { class: "s2" }), h("col", { class: "s3" }), h("col", { class: "s4" })]));
      signTable.appendChild(h("tbody", {}, h("tr", {}, [
        h("td", { class: "sig-cell" }, [h("span", { class: "lbl", text: "SIGNATURE OF CERTIFYING OFFICIAL (sign after printing or apply a legally valid electronic signature)" }), h("span", { class: "val", text: "" })]),
        h("td", {}, [h("span", { class: "lbl", text: "DATE" }), h("span", { class: "val", text: "" })]),
        h("td", {}, [h("span", { class: "lbl", text: "TELEPHONE NUMBER" }), h("span", { class: "val", text: b.phone })]),
        h("td", {}, [h("span", { class: "lbl", text: "EMAIL ADDRESS" }), h("span", { class: "val", text: b.email })])
      ])));
    } else {
      signTable.appendChild(h("colgroup", {}, [h("col", { class: "s1" })]));
      signTable.appendChild(h("tbody", {}, h("tr", {}, h("td", { class: "sig-cell" }, [
        h("span", { class: "lbl", text: "SIGNATURE OF CERTIFYING OFFICIAL" }),
        h("span", { class: "val", text: sample ? "Not available on sample data — not a certificate." : "Not available on a draft — resolve the issues above and reprint." })
      ]))));
    }
    sheet.appendChild(signTable);

    sheet.appendChild(h("div", { class: "soc-penalty", text: "THE WILLFUL FALSIFICATION OF ANY OF THE ABOVE STATEMENTS MAY SUBJECT THE CONTRACTOR OR SUBCONTRACTOR TO CIVIL OR CRIMINAL PROSECUTION (SEE SECTION 1001 OF TITLE 18 AND SECTION 3729 OF TITLE 31 OF THE UNITED STATES CODE), AS WELL AS DEBARMENT FROM FUTURE FEDERAL AND FEDERALLY-ASSISTED CONSTRUCTION CONTRACTS. INFORMATION REPORTED IN CERTIFIED PAYROLLS MAY BE SUBJECT TO DISCLOSURE IN RESPONSE TO A FREEDOM OF INFORMATION ACT REQUEST." }));
    sheet.appendChild(h("div", { class: "foot-note", text: (sample ? "SAMPLE DATA — NOT FOR SUBMISSION. " : "") + "Prepared with CertiForm (client-side) — form-preparation utility only, not legal, tax, payroll, or DOL compliance advice; not an official DOL form. " + FORM_REVISION_NOTE }));
    return sheet;
  }

  function buildPrintSheets(projectId, weekId, opts) {
    var project = findProject(state, projectId);
    var week = findWeek(state, weekId);
    if (!project || !week || week.projectId !== projectId) return null;
    var sample = !!(opts && opts.sample);
    var view = computeWeek(week, state);
    var rows = view.included;
    var pageChunks = [];
    for (var i = 0; i < rows.length; i += ROWS_PER_WAGE_PAGE) pageChunks.push(rows.slice(i, i + ROWS_PER_WAGE_PAGE));
    if (!pageChunks.length) pageChunks.push([]);
    var sheets = [];
    pageChunks.forEach(function (chunk, idx) {
      sheets.push(buildWageSheetPage(view, state, chunk, idx + 1, pageChunks.length, { sample: sample }));
    });
    sheets.push(buildComplianceSheet(view, state, { sample: sample }));
    return { view: view, sheets: sheets, wagePages: pageChunks.length, pageCount: pageChunks.length + 1, sample: sample };
  }

  function fillPrintRegion(built) {
    var region = $("#print-region");
    region.replaceChildren();
    built.sheets.forEach(function (s) { region.appendChild(s); });
  }

  function openPrintPreview(projectId, weekId) {
    var built = buildPrintSheets(projectId, weekId, { sample: ui.isDemo });
    if (!built) { toast("Choose a project and a payroll week first.", "error"); return false; }
    var pages = $("#print-overlay-pages");
    pages.replaceChildren();
    built.sheets.forEach(function (s) { pages.appendChild(s.cloneNode(true)); });
    fillPrintRegion(built);
    $("#print-overlay-title").textContent = "Form WH-347 — Payroll No. " + built.view.week.payrollNo + " · " + built.view.project.name + (built.wagePages > 1 ? " · " + built.wagePages + " wage pages + Statement" : "");
    var note;
    if (built.sample) note = "Sample data — every page is stamped SAMPLE and cannot be certified. Your own payroll prints without the stamp.";
    else if (built.view.ready) note = "Page 1 (landscape)" + (built.wagePages > 1 ? " ×" + built.wagePages : "") + " + Statement of Compliance (portrait). No blocking issues found — compare with your payroll records before signing.";
    else note = "DRAFT — blocking issues listed on the Statement page. Do not sign or submit until fixed.";
    $("#print-overlay-note").textContent = note;
    $("#print-overlay").hidden = false;
    document.body.classList.add("printing");
    ui.printReady = true;
    return true;
  }

  function closePrintPreview() {
    $("#print-overlay").hidden = true;
    document.body.classList.remove("printing");
  }

  function doPrint() {
    if (!ui.printReady || !$("#print-region").childNodes.length) {
      toast("Open a print preview first.", "error");
      return false;
    }
    document.body.classList.add("printing");
    window.print();
    return true;
  }

  /** Ctrl+P / browser Print: print the current (or last previewed) week instead of the app screen. */
  function ensurePrintForCtrlP() {
    var region = $("#print-region");
    if (!$("#print-overlay").hidden) { document.body.classList.add("printing"); return; }
    if (!region.childNodes.length && state && ui.projectId && ui.weekId) {
      var built = buildPrintSheets(ui.projectId, ui.weekId, { sample: ui.isDemo });
      if (built) fillPrintRegion(built);
    }
    if (region.childNodes.length) document.body.classList.add("printing");
  }
  function afterPrintCleanup() {
    if ($("#print-overlay").hidden) document.body.classList.remove("printing");
  }

  /* ------------------------------------------------------------------ */
  /* 19. Business details, projects, classifications, workers            */
  /* ------------------------------------------------------------------ */

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function openBusinessModal() {
    var b = state.business;
    hideFormError("#business-form-error");
    $("#biz-name").value = b.name;
    $("#biz-address").value = b.address;
    $("#biz-phone").value = b.phone;
    $("#biz-email").value = b.email;
    $("#biz-official").value = b.officialName;
    $("#biz-official-title").value = b.officialTitle;
    openModal("#modal-business");
    $("#biz-name").focus();
  }

  function onBusinessSubmit(ev) {
    ev.preventDefault();
    var name = cleanText($("#biz-name").value, 100);
    var email = cleanText($("#biz-email").value, 80);
    if (email !== "" && !EMAIL_RE.test(email)) { showFormError("#business-form-error", "Enter a valid email address or leave it blank."); return; }
    state.business = {
      name: name,
      address: cleanText($("#biz-address").value, 140),
      phone: cleanText($("#biz-phone").value, 30),
      email: email,
      officialName: cleanText($("#biz-official").value, 80),
      officialTitle: cleanText($("#biz-official-title").value, 60)
    };
    if (!persist()) { showFormError("#business-form-error", "Not saved — see the message at the top of the page."); return; }
    closeModal("#modal-business");
    render();
    toast("Business details saved.", "ok");
  }

  /* ---- Terms acceptance ---- */

  function termsAccepted() {
    return !!(state && state.terms && state.terms.acceptedAt);
  }

  function acceptTerms() {
    if (!termsAccepted()) {
      state.terms = { acceptedAt: new Date().toISOString(), version: TERMS_VERSION };
    }
  }

  function syncTermsCheckbox(editingOrDemo) {
    var wrap = $("#project-terms-wrap");
    if (wrap) wrap.hidden = termsAccepted() || !!editingOrDemo;
    var box = $("#project-terms");
    if (box) box.checked = false;
  }

  function openProjectModal(projectId) {
    var editing = projectId ? findProject(state, projectId) : null;
    if (!editing && !proActive() && state.projects.length >= CFG.freeProjectLimit) {
      openProModal("Free plan includes " + CFG.freeProjectLimit + " project. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) raises the limits to up to " + MAX_PROJECTS + " projects, " + MAX_WORKERS + " workers and " + MAX_WEEKS + " saved payroll weeks, plus CSV import and bulk copy.");
      return;
    }
    if (!editing && state.projects.length >= MAX_PROJECTS) { toast("Technical limit reached: " + MAX_PROJECTS + " projects.", "error"); return; }
    ui.editProjectId = editing ? editing.id : null;
    hideFormError("#project-form-error");
    $("#project-modal-title").textContent = editing ? "Edit project" : "Add project";
    $("#project-name").value = editing ? editing.name : "";
    $("#project-no").value = editing ? editing.projectNo : "";
    $("#project-wd").value = editing ? editing.wageDetermination : "";
    $("#project-location").value = editing ? editing.location : "";
    $("#project-prime").value = editing ? editing.primeContractor : "";
    $("#project-is-prime").checked = editing ? editing.isPrime : false;
    $("#project-save").textContent = editing ? "Save project" : "Save project";
    syncTermsCheckbox(!!editing || ui.isDemo);
    openModal("#modal-project");
    $("#project-name").focus();
  }

  function onProjectSubmit(ev) {
    ev.preventDefault();
    var name = cleanText($("#project-name").value, 90);
    if (name === "") { showFormError("#project-form-error", "Enter the project name."); return; }
    var editing = ui.editProjectId ? findProject(state, ui.editProjectId) : null;
    var dup = state.projects.some(function (p) { return p.id !== (editing ? editing.id : "") && p.name.toLowerCase() === name.toLowerCase(); });
    if (dup) { showFormError("#project-form-error", "A project with that name already exists."); return; }
    if (!editing && !ui.isDemo && !termsAccepted()) {
      var termsBox = $("#project-terms");
      if (!termsBox || !termsBox.checked) {
        showFormError("#project-form-error", "Read and accept the Terms & Limitation of Liability to add your first project.");
        if (termsBox) termsBox.focus();
        return;
      }
      acceptTerms();
    }
    var vals = {
      name: name,
      projectNo: cleanText($("#project-no").value, 50),
      wageDetermination: cleanText($("#project-wd").value, 80),
      location: cleanText($("#project-location").value, 140),
      primeContractor: cleanText($("#project-prime").value, 100),
      isPrime: $("#project-is-prime").checked === true
    };
    var isNew = !editing;
    if (editing) {
      Object.keys(vals).forEach(function (k) { editing[k] = vals[k]; });
    } else {
      var np = { id: newId("prj"), name: vals.name, projectNo: vals.projectNo, location: vals.location, wageDetermination: vals.wageDetermination, primeContractor: vals.primeContractor, isPrime: vals.isPrime, classifications: [] };
      state.projects.push(np);
      ui.projectId = np.id;
      ui.weekId = null;
      ui.editProjectId = np.id;
    }
    if (!persist()) { showFormError("#project-form-error", "Not saved — see the message at the top of the page."); return; }
    closeModal("#modal-project");
    render();
    toast(isNew ? "Project added. Now add its wage classifications." : "Project saved.", "ok");
    if (isNew) openClassModal(ui.editProjectId, null);
  }

  function confirmDeleteProject(projectId) {
    var p = findProject(state, projectId);
    if (!p) return;
    var weeks = weeksForProject(state, projectId);
    if (weeks.length > 0) {
      toast("Delete this project's " + weeks.length + " saved payroll week(s) first.", "error");
      return;
    }
    askConfirm("Delete project", "Delete “" + p.name + "” and its " + p.classifications.length + " classification(s)? This cannot be undone.", "Delete project", true, function () {
      state.projects = state.projects.filter(function (x) { return x.id !== projectId; });
      var classIds = {};
      p.classifications.forEach(function (c) { classIds[c.id] = true; });
      state.workers.forEach(function (w) { if (classIds[w.classificationId]) w.classificationId = ""; });
      if (ui.projectId === projectId) { ui.projectId = null; ui.weekId = null; ui.printProjectId = null; ui.printWeekId = null; }
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); return; }
      render();
      toast("Project deleted.", "ok");
    });
  }

  function openClassModal(projectId, classId) {
    var p = findProject(state, projectId);
    if (!p) return;
    var editing = classId ? findClass(p, classId) : null;
    if (!editing && !ui.isDemo && !isPro() && p.classifications.length >= MAX_CLASSES_PER_PROJECT) { toast("Too many classifications.", "error"); return; }
    ui.classModal = { projectId: projectId, classId: editing ? editing.id : null };
    hideFormError("#class-form-error");
    $("#class-modal-title").textContent = editing ? "Edit classification" : "Add classification";
    $("#class-modal-context").textContent = p.name;
    $("#class-name").value = editing ? editing.name : "";
    $("#class-base").value = editing ? centsToInput(editing.baseRateCents) : "";
    $("#class-ot-mult").value = editing ? multiplierText(editing.otMultiplierHundredths) : "1.5";
    $("#class-fringe").value = editing ? centsToInput(editing.fringeRateCents) : "";
    $("#class-plan-type").value = editing ? editing.planType : "funded";
    $("#class-plan-name").value = editing ? editing.planName : "";
    $("#class-plan-no").value = editing ? editing.planNumber : "";
    $("#class-delete").hidden = !editing;
    updateClassPlanFields();
    openModal("#modal-class");
    $("#class-name").focus();
  }

  function updateClassPlanFields() {
    var type = $("#class-plan-type").value;
    var isCash = type === "cash";
    $("#class-plan-fields").hidden = isCash;
    $("#class-plan-hint").textContent = isCash
      ? "No bona fide plan: the full required fringe rate is paid as cash in lieu of fringe benefits (column 6C)."
      : (type === "unfunded"
        ? "Unfunded plans (employer pays benefits directly) require prior DOL approval under 29 CFR 5.28."
        : "Contributions to a funded bona fide plan count as the fringe credit (column 6B) up to the required rate.");
  }

  function onClassSubmit(ev) {
    ev.preventDefault();
    if (!ui.classModal) return;
    var p = findProject(state, ui.classModal.projectId);
    if (!p) return;
    var name = cleanText($("#class-name").value, 60);
    if (name === "") { showFormError("#class-form-error", "Enter the labor classification name."); return; }
    var dup = p.classifications.some(function (c) { return c.id !== (ui.classModal.classId || "") && c.name.toLowerCase() === name.toLowerCase(); });
    if (dup) { showFormError("#class-form-error", "This project already has a classification with that name."); return; }
    var base = parseMoneyToCents($("#class-base").value, { required: true });
    if (!base.ok) { showFormError("#class-form-error", "Base hourly rate: " + base.error); return; }
    if (base.cents <= 0) { showFormError("#class-form-error", "Base hourly rate must be greater than $0.00."); return; }
    if (base.cents > MAX_HOURLY_CENTS) { showFormError("#class-form-error", "Base hourly rate is too large."); return; }
    var mult = parseMultiplierToHundredths($("#class-ot-mult").value);
    if (!mult.ok) { showFormError("#class-form-error", mult.error); return; }
    var fr = parseMoneyToCents($("#class-fringe").value);
    if (!fr.ok) { showFormError("#class-form-error", "Required fringe rate: " + fr.error); return; }
    var fringe = fr.cents === null ? 0 : fr.cents;
    if (fringe > MAX_HOURLY_CENTS) { showFormError("#class-form-error", "Required fringe rate cannot exceed $100,000.00 per hour. Check the amount."); return; }
    var planType = $("#class-plan-type").value;
    if (PLAN_TYPES.indexOf(planType) === -1) planType = "funded";
    var planName = planType === "cash" ? "" : cleanText($("#class-plan-name").value, 60);
    var planNumber = planType === "cash" ? "" : cleanText($("#class-plan-no").value, 30);
    if (planType !== "cash" && planName === "") { showFormError("#class-form-error", "Enter the plan name for the bona fide fringe benefit plan (or choose “No plan”)."); return; }

    var vals = { name: name, baseRateCents: base.cents, otMultiplierHundredths: mult.hund, fringeRateCents: fringe, planType: planType, planName: planName, planNumber: planNumber };
    if (ui.classModal.classId) {
      var c = findClass(p, ui.classModal.classId);
      if (c) Object.keys(vals).forEach(function (k) { c[k] = vals[k]; });
      toast("Classification saved. Existing payroll weeks keep their snapshotted rates.", "ok");
    } else {
      vals.id = newId("cls");
      p.classifications.push(vals);
      toast("Classification added.", "ok");
    }
    if (!persist()) { showFormError("#class-form-error", "Not saved — see the message at the top of the page."); return; }
    closeModal("#modal-class");
    render();
  }

  function deleteClass(projectId, classId) {
    var p = findProject(state, projectId);
    if (!p) return;
    var used = state.weeks.some(function (w) {
      return w.projectId === projectId && w.rows.some(function (r) { return r.classificationId === classId; });
    });
    if (used) { toast("This classification is used by a saved payroll week. Delete those weeks first.", "error"); return; }
    var c = findClass(p, classId);
    if (!c) return;
    askConfirm("Delete classification", "Delete “" + c.name + "” from this project?", "Delete", true, function () {
      p.classifications = p.classifications.filter(function (x) { return x.id !== classId; });
      state.workers.forEach(function (w) { if (w.classificationId === classId) w.classificationId = ""; });
      persist();
      closeModal("#modal-class");
      render();
      toast("Classification deleted.", "ok");
    });
  }

  function openWorkerModal(workerId) {
    var editing = workerId ? findWorker(state, workerId) : null;
    if (!editing && !proActive() && state.workers.length >= CFG.freeWorkerLimit) {
      openProModal("Free plan includes up to " + CFG.freeWorkerLimit + " workers. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) raises the limits to up to " + MAX_WORKERS + " workers, " + MAX_PROJECTS + " projects and " + MAX_WEEKS + " saved payroll weeks, plus CSV import and bulk copy.");
      return;
    }
    if (!editing && state.workers.length >= MAX_WORKERS) { toast("Technical limit reached: " + MAX_WORKERS + " workers.", "error"); return; }
    ui.editWorkerId = editing ? editing.id : null;
    hideFormError("#worker-form-error");
    $("#worker-modal-title").textContent = editing ? "Edit worker" : "Add worker";
    $("#worker-first").value = editing ? editing.firstName : "";
    $("#worker-last").value = editing ? editing.lastName : "";
    $("#worker-mi").value = editing ? editing.middleInitial : "";
    $("#worker-id").value = editing ? editing.workerId : "";
    $("#worker-fringe").value = editing ? centsToInput(editing.defaultFringeCreditCents) : "";
    var sel = $("#worker-class");
    sel.replaceChildren();
    var opt0 = document.createElement("option");
    opt0.value = ""; opt0.textContent = state.projects.some(function (p) { return p.classifications.length; }) ? "— Choose a classification —" : "No classifications yet";
    sel.appendChild(opt0);
    state.projects.forEach(function (p) {
      p.classifications.forEach(function (c) {
        var o = document.createElement("option");
        o.value = c.id; o.textContent = c.name + " — " + p.name;
        sel.appendChild(o);
      });
    });
    sel.value = editing ? editing.classificationId : "";
    $("#worker-delete").hidden = !editing;
    openModal("#modal-worker");
    $("#worker-first").focus();
  }

  function onWorkerSubmit(ev) {
    ev.preventDefault();
    var first = cleanText($("#worker-first").value, 40);
    var last = cleanText($("#worker-last").value, 40);
    var mi = cleanText($("#worker-mi").value, 1).toUpperCase();
    var wid = cleanText($("#worker-id").value, 12);
    if (first === "") { showFormError("#worker-form-error", "Enter the worker's first name."); return; }
    if (last === "") { showFormError("#worker-form-error", "Enter the worker's last name."); return; }
    if (wid === "") { showFormError("#worker-form-error", "Enter the worker identifying number (last 4 of SSN or a worker-specific ID)."); return; }
    if (looksLikeFullSSN(wid)) { showFormError("#worker-form-error", "Enter only the last four digits of the SSN or a worker-specific ID — never a full Social Security number."); return; }
    if (!/^[A-Za-z0-9\-]{1,12}$/.test(wid)) { showFormError("#worker-form-error", "Worker identifying number: 1–12 letters, digits or hyphens."); return; }
    var fr = parseMoneyToCents($("#worker-fringe").value);
    if (!fr.ok) { showFormError("#worker-form-error", "Default fringe credit: " + fr.error); return; }
    var fringe = fr.cents === null ? 0 : fr.cents;
    if (fringe > MAX_HOURLY_CENTS) { showFormError("#worker-form-error", "Default fringe credit cannot exceed $100,000.00 per hour. Check the amount."); return; }
    var ex = "";
    var classId = $("#worker-class").value || "";
    if (classId !== "" && !findClassificationAnywhere(state, classId)) classId = "";

    var editing = ui.editWorkerId ? findWorker(state, ui.editWorkerId) : null;
    var dup = state.workers.some(function (w) {
      return w.id !== (editing ? editing.id : "") && w.workerId.toLowerCase() === wid.toLowerCase() && w.lastName.toLowerCase() === last.toLowerCase() && w.firstName.toLowerCase() === first.toLowerCase();
    });
    if (dup) { showFormError("#worker-form-error", "A worker with that name and identifying number already exists."); return; }

    if (editing) {
      editing.firstName = first; editing.lastName = last; editing.middleInitial = mi; editing.workerId = wid;
      editing.defaultFringeCreditCents = fringe; editing.withholdingExemptions = ex; editing.classificationId = classId;
      toast("Worker saved.", "ok");
    } else {
      state.workers.push({ id: newId("wrk"), firstName: first, lastName: last, middleInitial: mi, workerId: wid, classificationId: classId, defaultFringeCreditCents: fringe, withholdingExemptions: ex });
      toast("Worker added.", "ok");
    }
    if (!persist()) { showFormError("#worker-form-error", "Not saved — see the message at the top of the page."); return; }
    closeModal("#modal-worker");
    render();
  }

  function confirmDeleteWorker(workerId) {
    var w = findWorker(state, workerId);
    if (!w) return;
    var used = state.weeks.some(function (wk) { return wk.rows.some(function (r) { return r.workerId === workerId; }); });
    if (used) { toast("This worker is on a saved payroll week. Delete those weeks first.", "error"); return; }
    askConfirm("Delete worker", "Delete " + workerFullName(w) + " (ID " + w.workerId + ")? This cannot be undone.", "Delete", true, function () {
      state.workers = state.workers.filter(function (x) { return x.id !== workerId; });
      ui.editWorkerId = null;
      closeModal("#modal-worker");
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); return; }
      render();
      toast("Worker deleted.", "ok");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 20. Payroll row details modal                                       */
  /* ------------------------------------------------------------------ */

  function currentRowForModal() {
    if (!ui.rowModal) return null;
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;
    if (!week) return null;
    var row = week.rows.filter(function (r) { return r.id === ui.rowModal.rowId; })[0];
    return row ? { week: week, row: row, project: findProject(state, week.projectId) } : null;
  }

  function addOtherDeductionRow(label, cents) {
    var list = $("#row-other-list");
    var rowEl = h("div", { class: "other-row" }, [
      h("input", { type: "text", class: "other-label", maxlength: "40", placeholder: "Description (e.g., Union dues)", value: label || "" }),
      h("input", { type: "text", class: "other-amount", inputmode: "decimal", placeholder: "0.00", value: cents ? centsToInput(cents) : "" }),
      h("button", { type: "button", class: "other-remove", "aria-label": "Remove deduction", text: "×" })
    ]);
    list.appendChild(rowEl);
    return rowEl;
  }

  function openRowModal(rowId) {
    var ctx = currentRowForModal();
    if (!ctx || ctx.row.id !== rowId) {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      var rowX = week.rows.filter(function (r) { return r.id === rowId; })[0];
      if (!rowX) return;
      ctx = { week: week, row: rowX, project: findProject(state, week.projectId) };
    }
    var row = ctx.row, project = ctx.project, worker = findWorker(state, row.workerId);
    ui.rowModal = { rowId: row.id, planType: row.planType, planName: row.planName, planNumber: row.planNumber, requiredBaseCents: row.requiredBaseCents, requiredFringeCents: row.requiredFringeCents };
    hideFormError("#row-form-error");
    $("#row-modal-title").textContent = (worker ? workerFullName(worker) : "Worker") + " — payroll week #" + ctx.week.payrollNo;

    var sel = $("#row-class");
    sel.replaceChildren();
    project.classifications.forEach(function (c) {
      var o = document.createElement("option");
      o.value = c.id; o.textContent = c.name;
      sel.appendChild(o);
    });
    sel.value = row.classificationId;
    $("#row-type").value = row.isApprentice ? "RA" : "J";
    $("#row-base").value = centsToInput(row.baseRateCents);
    $("#row-mult").value = multiplierText(row.otMultiplierHundredths);
    $("#row-fringe").value = centsToInput(row.requiredFringeCents);
    $("#row-fringe-credit").value = row.planType === "cash" ? "0" : centsToInput(row.fringeCreditHourlyCents);
    $("#row-cash-auto").checked = row.cashFringeOverrideCents === null || row.cashFringeOverrideCents === undefined;
    $("#row-cash-amount").value = row.cashFringeOverrideCents === null || row.cashFringeOverrideCents === undefined ? "" : centsToInput(row.cashFringeOverrideCents);
    $("#row-cash-amount").disabled = $("#row-cash-auto").checked;
    $("#row-ra-fields").hidden = !row.isApprentice;
    $("#row-ra-program").value = row.apprenticeProgram;
    $("#row-ra-level").value = row.apprenticeLevel;
    $("#row-ra-agency").value = row.apprenticeAgency === "SAA" ? "SAA" : "OA";
    $("#row-other-gross").value = row.otherWorkGrossCents ? centsToInput(row.otherWorkGrossCents) : "";
    $("#row-fed").value = row.fedWithholdingCents ? centsToInput(row.fedWithholdingCents) : "";
    $("#row-fica").value = row.ficaCents ? centsToInput(row.ficaCents) : "";
    $("#row-note").value = row.note;
    var list = $("#row-other-list");
    list.replaceChildren();
    (row.otherDeductions || []).forEach(function (od) { addOtherDeductionRow(od.label, od.cents); });

    updateRowModalCalc();
    openModal("#modal-row");
    $("#row-base").focus();
  }

  function rowModalClass() {
    var ctx = currentRowForModal();
    if (!ctx) return null;
    return findClass(ctx.project, $("#row-class").value);
  }

  /**
   * Copy the classification's snapshot rates and plan into the row modal.
   * keepBase = true keeps a custom base rate (used for registered apprentices when
   * the classification select changes; the explicit Sync button always replaces it).
   */
  function syncRowRatesFromClass(opts) {
    var keepBase = !!(opts && opts.keepBase);
    var cls = rowModalClass();
    if (!cls) return;
    if (!keepBase) $("#row-base").value = centsToInput(cls.baseRateCents);
    $("#row-mult").value = multiplierText(cls.otMultiplierHundredths);
    $("#row-fringe").value = centsToInput(cls.fringeRateCents);
    if (cls.planType === "cash") $("#row-fringe-credit").value = "0";
    if (ui.rowModal) {
      ui.rowModal.planType = cls.planType; ui.rowModal.planName = cls.planName; ui.rowModal.planNumber = cls.planNumber;
      ui.rowModal.requiredBaseCents = cls.baseRateCents;
      ui.rowModal.requiredFringeCents = cls.fringeRateCents;
    }
    updateRowModalCalc();
  }

  function onRowClassChange() {
    var isRa = $("#row-type").value === "RA";
    syncRowRatesFromClass({ keepBase: isRa });
  }

  /** Read all row-modal inputs. Returns {error} or {values}. */
  function collectRowModal() {
    var ctx = currentRowForModal();
    if (!ctx) return { error: "This payroll week is no longer selected." };
    var row = ctx.row;
    var base = parseMoneyToCents($("#row-base").value);
    if (!base.ok) return { error: "Base hourly rate: " + base.error };
    if (base.cents === null) return { error: "Base hourly rate is required." };
    if (base.cents <= 0) return { error: "Base hourly rate must be greater than $0.00." };
    if (base.cents > MAX_HOURLY_CENTS) return { error: "Base hourly rate cannot exceed $100,000.00 per hour. Check the amount." };
    var mult = parseMultiplierToHundredths($("#row-mult").value);
    if (!mult.ok) return { error: mult.error };
    var plan = ui.rowModal || { planType: row.planType, planName: row.planName, planNumber: row.planNumber, requiredBaseCents: row.requiredBaseCents, requiredFringeCents: row.requiredFringeCents };
    // Required fringe is a read-only snapshot of the classification; it changes only via Sync (or a classification edit + Sync).
    var frC = typeof plan.requiredFringeCents === "number" ? plan.requiredFringeCents : row.requiredFringeCents;
    var cr = parseMoneyToCents($("#row-fringe-credit").value);
    if (!cr.ok) return { error: "Bona fide fringe credit: " + cr.error };
    var crC = cr.cents === null ? 0 : cr.cents;
    if (crC > MAX_HOURLY_CENTS) return { error: "Bona fide fringe credit cannot exceed $100,000.00 per hour. Check the amount." };
    if (plan.planType === "cash" && crC > 0) {
      return { error: "This classification has no bona fide fringe benefit plan, so no fringe credit can be claimed. Enter $0.00 — the required fringe is paid as cash in lieu (column 6C)." };
    }
    var auto = $("#row-cash-auto").checked;
    var cash = null;
    if (!auto) {
      var ca = parseMoneyToCents($("#row-cash-amount").value);
      if (!ca.ok) return { error: "Cash in lieu of fringe paid: " + ca.error };
      cash = ca.cents === null ? 0 : ca.cents;
    }
    var og = parseMoneyToCents($("#row-other-gross").value);
    if (!og.ok) return { error: "Other work gross: " + og.error };
    var fw = parseMoneyToCents($("#row-fed").value);
    if (!fw.ok) return { error: "Tax withholdings: " + fw.error };
    var fc = parseMoneyToCents($("#row-fica").value);
    if (!fc.ok) return { error: "FICA: " + fc.error };

    var otherDeductions = [];
    var rows = $$("#row-other-list .other-row");
    for (var i = 0; i < rows.length; i++) {
      var lbl = cleanText(rows[i].querySelector(".other-label").value, 40);
      var amt = parseMoneyToCents(rows[i].querySelector(".other-amount").value);
      if (!amt.ok) return { error: "Other deduction " + (i + 1) + ": " + amt.error };
      if (amt.cents === null || amt.cents === 0) {
        if (lbl === "") continue;
        if (amt.cents === null) return { error: "Other deduction “" + lbl + "” needs an amount." };
        continue;
      }
      if (lbl === "") return { error: "Describe each other deduction (deduction " + (i + 1) + ")." };
      otherDeductions.push({ label: lbl, cents: amt.cents });
    }
    if (otherDeductions.length > MAX_OTHER_DEDUCTIONS) return { error: "Too many other deductions." };

    var isApprentice = $("#row-type").value === "RA";
    return {
      values: {
        classificationId: $("#row-class").value,
        requiredBaseCents: typeof plan.requiredBaseCents === "number" ? plan.requiredBaseCents : row.requiredBaseCents,
        baseRateCents: base.cents,
        otMultiplierHundredths: mult.hund,
        requiredFringeCents: frC,
        fringeCreditHourlyCents: crC,
        cashFringeOverrideCents: auto ? null : cash,
        isApprentice: isApprentice,
        apprenticeProgram: isApprentice ? cleanText($("#row-ra-program").value, 80) : "",
        apprenticeLevel: isApprentice ? cleanText($("#row-ra-level").value, 20) : "",
        apprenticeAgency: $("#row-ra-agency").value === "SAA" ? "SAA" : "OA",
        planType: plan.planType, planName: plan.planName, planNumber: plan.planNumber,
        otherWorkGrossCents: og.cents === null ? 0 : og.cents,
        fedWithholdingCents: fw.cents === null ? 0 : fw.cents,
        ficaCents: fc.cents === null ? 0 : fc.cents,
        otherDeductions: otherDeductions,
        note: cleanText($("#row-note").value, 120)
      }
    };
  }

  function updateRowModalCalc() {
    var ctx = currentRowForModal();
    if (!ctx) return;
    var row = ctx.row;
    var required = parseMoneyToCents($("#row-fringe").value);
    var credit = parseMoneyToCents($("#row-fringe-credit").value);
    var base = parseMoneyToCents($("#row-base").value);
    var mult = parseMultiplierToHundredths($("#row-mult").value);
    var auto = $("#row-cash-auto").checked;
    var cash = parseMoneyToCents($("#row-cash-amount").value);
    $("#row-cash-amount").disabled = auto;
    var reqBase = ui.rowModal && typeof ui.rowModal.requiredBaseCents === "number" ? ui.rowModal.requiredBaseCents : row.requiredBaseCents;
    var reqC = ui.rowModal && typeof ui.rowModal.requiredFringeCents === "number" ? ui.rowModal.requiredFringeCents : row.requiredFringeCents;
    var crC = credit.ok && credit.cents !== null ? credit.cents : 0;
    var baseC = base.ok && base.cents !== null ? base.cents : 0;
    var multH = mult.ok ? mult.hund : 150;
    var otRate = mulDivRoundHalfUp(baseC, multH, 100);
    var temp = deepClone(row);
    temp.baseRateCents = baseC; temp.otMultiplierHundredths = multH; temp.requiredFringeCents = reqC;
    temp.requiredBaseCents = reqBase;
    temp.fringeCreditHourlyCents = crC;
    temp.cashFringeOverrideCents = auto ? null : (cash.ok && cash.cents !== null ? cash.cents : 0);
    var calc = computeRow(temp);

    var line = "Required prevailing " + formatCents(calc.requiredTotalCents) + " (base " + formatCents(reqBase) + " + fringe " + formatCents(reqC) + ") · Paid base " + formatCents(baseC) + " (" + multiplierText(multH) + "× OT " + formatCents(otRate) + ") · Fringe credit " + formatCents(calc.fringeCreditTotalCents) + " (" + formatCents(calc.creditAppliedHourly) + "/hr) · Cash in lieu required " + formatCents(calc.cashFringeRequiredCents) + " → recorded " + formatCents(calc.cashFringePaidCents);
    if (calc.fringeShortfallCents > 0) line += " · SHORTFALL " + formatCents(calc.fringeShortfallCents);
    if (!auto) $("#row-cash-amount").placeholder = centsToInput(calc.cashFringeRequiredCents);
    $("#row-rate-line").textContent = line;
    $("#row-rate-line").classList.toggle("neg", calc.fringeShortfallCents > 0);
  }

  function onRowSubmit(ev) {
    ev.preventDefault();
    var ctx = currentRowForModal();
    if (!ctx) { closeModal("#modal-row"); return; }
    var res = collectRowModal();
    if (res.error) { showFormError("#row-form-error", res.error); return; }
    var v = res.values;
    var cls = findClass(ctx.project, v.classificationId);
    if (!cls) { showFormError("#row-form-error", "Choose a classification."); return; }
    Object.keys(v).forEach(function (k) { ctx.row[k] = v[k]; });
    ctx.week.updatedAt = new Date().toISOString();
    if (!persist()) { showFormError("#row-form-error", "Not saved — see the message at the top of the page."); return; }
    closeModal("#modal-row");
    ui.rowModal = null;
    renderPayroll();
  }

  function confirmRemoveRow(rowId) {
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;
    if (!week) return;
    var row = week.rows.filter(function (r) { return r.id === rowId; })[0];
    if (!row) return;
    var w = findWorker(state, row.workerId);
    var cls = findClass(findProject(state, week.projectId), row.classificationId);
    askConfirm("Remove row", "Remove " + (w ? workerFullName(w) : "this worker") + (cls ? " — " + cls.name : "") + " from payroll week #" + week.payrollNo + "? The hours on this row are deleted.", "Remove row", true, function () {
      week.rows = week.rows.filter(function (r) { return r.id !== rowId; });
      week.updatedAt = new Date().toISOString();
      if (ui.rowModal && ui.rowModal.rowId === rowId) { ui.rowModal = null; closeModal("#modal-row"); }
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); return; }
      renderPayroll();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 21. Pro modal & license verification                                */
  /* ------------------------------------------------------------------ */

  function showProMessage(text, kind) {
    var el = $("#pro-message");
    el.hidden = false;
    el.className = "notice" + (kind ? " " + kind : "");
    el.textContent = text;
  }

  function updateProUi() {
    var monthly = $("#btn-checkout-monthly"), annual = $("#btn-checkout-annual");
    monthly.disabled = !CFG.checkoutUrlMonthly;
    annual.disabled = !CFG.checkoutUrlAnnual;
    monthly.textContent = "Subscribe monthly — $" + CFG.priceMonthlyUsd + "/month";
    annual.textContent = "Subscribe yearly — $" + CFG.priceAnnualUsd + "/year";
    var configured = !!(CFG.productId && CFG.checkoutUrlMonthly && CFG.checkoutUrlAnnual);
    $("#pro-unconfigured").hidden = configured;
    var unlocked = isPro();
    $("#btn-deactivate").hidden = !unlocked;
    $("#pro-message").hidden = true;
    $("#pro-key").value = unlocked ? state.pro.key : "";
    var status = $("#pro-status");
    if (ui.isDemo) status.textContent = "You are viewing sample data. Exit sample data to verify a license for your own file.";
    else if (unlocked) status.textContent = "Pro is active on this browser (verified " + formatDateTime(state.pro.verifiedAt) + ").";
    else status.textContent = "Free plan: " + CFG.freeProjectLimit + " project, " + CFG.freeWorkerLimit + " workers, " + CFG.freeWeekLimit + " saved payroll weeks.";
  }

  function openProModal(contextMsg) {
    var def = "Free includes " + CFG.freeProjectLimit + " project, " + CFG.freeWorkerLimit + " workers and " + CFG.freeWeekLimit + " saved payroll weeks. Pro raises the limits to up to " + MAX_PROJECTS + " projects, " + MAX_WORKERS + " workers and " + MAX_WEEKS + " saved payroll weeks, and adds CSV import and bulk copy from any saved week.";
    $("#pro-context").textContent = contextMsg || def;
    updateProUi();
    openModal("#modal-pro");
  }

  function refreshAfterProChange() {
    updateChrome();
    render();
  }

  /** True when a Gumroad timestamp is in the past (an ended / cancelled / failed membership that has taken effect). */
  function isPastTimestamp(value) {
    if (typeof value !== "string" || value === "") return false;
    var t = Date.parse(value);
    return isFinite(t) && t <= Date.now();
  }

  /** True when Gumroad reports the purchase as inactive: refund, chargeback, lost dispute, or an ended/cancelled/failed membership. */
  function licenseIsInactive(p) {
    if (!p) return false;
    if (p.refunded === true || p.chargebacked === true) return true;
    if (p.disputed === true && p.dispute_won !== true) return true;
    if (p.subscription_ended === true) return true;
    return isPastTimestamp(p.subscription_ended_at) || isPastTimestamp(p.subscription_cancelled_at) || isPastTimestamp(p.subscription_failed_at);
  }

  var RECHECK_DAYS = 7;
  var OFFLINE_GRACE_DAYS = 14;

  function daysSinceDate(iso, nowMs) {
    var t = Date.parse(iso || "");
    if (!isFinite(t)) return Infinity;
    return (nowMs - t) / DAY_MS;
  }

  /**
   * POST to Gumroad's license verify API and classify the answer:
   *   { ok:true }                                              valid for this product
   *   { ok:false, kind:"transient", message }                  network error, 429 or 5xx
   *   { ok:false, kind:"inactive", message }                   refunded, disputed, ended, wrong product, no purchase
   *   { ok:false, kind:"rejected", message }                   Gumroad explicitly refused the key
   */
  function gumroadVerify(key) {
    var body = "product_id=" + encodeURIComponent(CFG.productId) + "&license_key=" + encodeURIComponent(key) + "&increment_uses_count=false";
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 15000) : null;
    var opts = { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body };
    if (ctrl) opts.signal = ctrl.signal;
    function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
    return fetch(CFG.gumroadVerifyUrl, opts)
      .then(function (res) {
        return res.json().then(function (json) { return { status: res.status, json: json }; }, function () { return { status: res.status, json: null }; });
      })
      .then(function (r) {
        clearTimer();
        var j = r.json || null;
        if (j && j.success === true) {
          var p = j.purchase;
          if (!p || typeof p !== "object") return { ok: false, kind: "inactive", message: "Gumroad did not return purchase details for this license key, so Pro was not unlocked." };
          if (p.product_id !== CFG.productId) return { ok: false, kind: "inactive", message: "This license key belongs to a different product, so it cannot unlock CertiForm." };
          if (licenseIsInactive(p)) return { ok: false, kind: "inactive", message: "This license is no longer active (refunded, charged back, disputed, or the subscription has ended or failed)." };
          return { ok: true, message: "License verified." };
        }
        // Only an explicit Gumroad answer counts as a rejection: HTTP 200 or 404 with a JSON body saying success:false.
        // Anything else (429, 5xx, 403, 408, 400, an HTML page, a proxy error) is treated as a temporary failure
        // so a paying customer's Pro and key are never wiped by a bad response.
        if ((r.status === 200 || r.status === 404) && j && j.success === false) {
          return { ok: false, kind: "rejected", message: j.message ? String(j.message).slice(0, 220) : "That license key is not valid for this product." };
        }
        return { ok: false, kind: "transient", message: "Gumroad returned an unexpected response. Your key may be fine. Try again in a few minutes." };
      })
      .catch(function () {
        clearTimer();
        return { ok: false, kind: "transient", message: "Could not reach Gumroad to verify the license. Check your connection and try again." };
      });
  }

  function verifyLicense() {
    if (ui.isDemo) { showProMessage("You are viewing sample data. Exit sample data to verify a license for your own file.", "error"); return; }
    var key = $("#pro-key").value.trim();
    if (key === "") { showProMessage("Enter your license key.", "error"); return; }
    if (key.length > 200) { showProMessage("That license key is too long.", "error"); return; }
    if (!CFG.productId) {
      showProMessage("License activation opens at launch. A license key cannot be verified until the product is published, so Pro stays locked for now.", "error");
      return;
    }
    var btn = $("#btn-verify-license");
    btn.disabled = true;
    showProMessage("Verifying license with Gumroad…", "");
    gumroadVerify(key).then(function (r) {
      btn.disabled = false;
      if (r.ok) {
        state.pro = { unlocked: true, key: key, verifiedAt: new Date().toISOString(), lastCheckedAt: new Date().toISOString() };
        persist();
        refreshAfterProChange();
        updateProUi();
        showProMessage("Pro is active on this browser. Thank you!", "ok");
      } else {
        showProMessage(r.message, "error");
      }
    });
  }

  function turnOffPro(message) {
    state.pro = emptyPro();
    persist();
    updateChrome(); render();
    if (ui.tab === "help") updateProUi();
    toast(message, "error");
  }

  /**
   * Background re-check of a previously verified license (at most every 7 days, when productId is configured).
   * Explicit rejections (refund, dispute, ended membership, wrong product, unknown key) turn Pro off immediately.
   * Network errors / Gumroad outages keep Pro for up to OFFLINE_GRACE_DAYS after the last successful check.
   */
  function recheckLicenseIfDue() {
    if (ui.isDemo || !isPro() || !CFG.productId || !state.pro.key) return;
    var nowMs = Date.now();
    var last = state.pro.lastCheckedAt || state.pro.verifiedAt || "";
    if (daysSinceDate(last, nowMs) < RECHECK_DAYS) return;
    if (window.__certiformRecheckInFlight) return;
    window.__certiformRecheckInFlight = true;
    var key = state.pro.key;
    gumroadVerify(key).then(function (r) {
      window.__certiformRecheckInFlight = false;
      if (!state.pro.unlocked || state.pro.key !== key) return;
      if (r.ok) {
        state.pro.lastCheckedAt = new Date().toISOString();
        persist();
        return;
      }
      if (r.kind === "transient") {
        var lastGood = state.pro.lastCheckedAt || state.pro.verifiedAt || "";
        if (daysSinceDate(lastGood, Date.now()) > OFFLINE_GRACE_DAYS) {
          turnOffPro("Could not confirm your license with Gumroad for more than " + OFFLINE_GRACE_DAYS + " days. Pro was turned off on this browser — reconnect and verify your key again.");
        }
        return;
      }
      turnOffPro("Pro on this browser was turned off: " + r.message + " Your payroll data is kept.");
    });
  }

  function deactivatePro() {
    if (!isPro()) return;
    askConfirm("Deactivate Pro", "Turn off Pro on this browser? Your payroll data is not changed. You can verify the same license key again later.", "Deactivate Pro", true, function () {
      state.pro = emptyPro();
      persist();
      refreshAfterProChange();
      updateProUi();
      showProMessage("Pro deactivated on this browser. Your payroll data is unchanged.", "ok");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 22. Payroll-week operations                                         */
  /* ------------------------------------------------------------------ */

  function weekLimitMessage() {
    return "Free plan includes " + CFG.freeWeekLimit + " saved payroll weeks. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) raises the limits to up to " + MAX_WEEKS + " saved payroll weeks, " + MAX_PROJECTS + " projects and " + MAX_WORKERS + " workers, plus CSV import and bulk copy.";
  }

  function createNewWeek() {
    if (!state.projects.length) { toast("Add a project first.", "error"); return null; }
    if (!proActive() && state.weeks.length >= CFG.freeWeekLimit) { openProModal(weekLimitMessage()); return null; }
    if (state.weeks.length >= MAX_WEEKS) { toast("Technical limit reached: " + MAX_WEEKS + " payroll weeks.", "error"); return null; }
    var project = findProject(state, ui.projectId);
    if (!project) project = state.projects[0];
    ui.projectId = project.id;
    var weeks = weeksForProject(state, project.id);
    var last = weeks.length ? weeks[weeks.length - 1] : null;
    var weekEnding = last ? addDaysISO(last.weekEnding, 7) : sundayOnOrBefore(todayISO());
    var nowISO = new Date().toISOString();
    var week = {
      id: newId("wk"), projectId: project.id, weekEnding: weekEnding, payrollNo: nextPayrollNo(state, project.id),
      isFinal: false, needsReview: false, copiedFrom: 0, remarks: "", rows: [], createdAt: nowISO, updatedAt: nowISO
    };
    state.weeks.push(week);
    ui.weekId = week.id;
    ui.printProjectId = project.id; ui.printWeekId = week.id;
    if (!persist()) { toast("Added in memory but not saved — see the message at the top of the page.", "error"); renderPayroll(); return week; }
    renderPayroll();
    toast("Payroll week #" + week.payrollNo + " created (week ending " + formatDate(weekEnding) + ").", "ok");
    return week;
  }

  /**
   * Build a new payroll week from a saved week. Hours, classification, J/RA and
   * apprentice details are copied. Deductions, other-work gross, manual cash fringe
   * and notes are cleared, and the new week is flagged needsReview until checked.
   */
  function buildCopyWeek(sourceWeek, destProject) {
    var srcProject = findProject(state, sourceWeek.projectId);
    var rows = [];
    var skipped = 0;
    var rateChanged = [];
    sourceWeek.rows.forEach(function (src) {
      var worker = findWorker(state, src.workerId);
      if (!worker) { skipped += 1; return; }
      var cls = findClass(destProject, src.classificationId);
      if (!cls && srcProject) {
        var srcCls = findClass(srcProject, src.classificationId);
        if (srcCls) cls = destProject.classifications.filter(function (c) { return c.name.toLowerCase() === srcCls.name.toLowerCase(); })[0];
      }
      if (!cls) { skipped += 1; return; }
      var nr = deepClone(src);
      nr.id = newId("row");
      nr.workerId = worker.id;
      nr.classificationId = cls.id;
      if (!nr.isApprentice) {
        if (nr.baseRateCents !== cls.baseRateCents) rateChanged.push(workerFullName(worker) + " (" + formatCents(nr.baseRateCents) + " → " + formatCents(cls.baseRateCents) + ")");
        nr.baseRateCents = cls.baseRateCents;
        nr.requiredBaseCents = cls.baseRateCents;
        nr.otMultiplierHundredths = cls.otMultiplierHundredths;
        nr.requiredFringeCents = cls.fringeRateCents;
        if (cls.planType === "cash") nr.fringeCreditHourlyCents = 0;
      } else {
        // Registered apprentice: keep the approved-program base rate; fringe follows the classification.
        nr.requiredBaseCents = nr.baseRateCents;
        nr.otMultiplierHundredths = cls.otMultiplierHundredths;
        nr.requiredFringeCents = cls.fringeRateCents;
        if (cls.planType === "cash") nr.fringeCreditHourlyCents = 0;
      }
      nr.planType = cls.planType; nr.planName = cls.planName; nr.planNumber = cls.planNumber;
      nr.otherWorkGrossCents = 0;
      nr.fedWithholdingCents = 0;
      nr.ficaCents = 0;
      nr.otherDeductions = [];
      nr.cashFringeOverrideCents = null;
      nr.note = "";
      rows.push(nr);
    });
    var destWeeks = weeksForProject(state, destProject.id);
    var destLatest = destWeeks.length ? destWeeks[destWeeks.length - 1] : null;
    var weekEnding;
    if (!destLatest) weekEnding = sourceWeek.weekEnding;
    else if (sourceWeek.weekEnding > destLatest.weekEnding) weekEnding = sourceWeek.weekEnding;
    else weekEnding = addDaysISO(destLatest.weekEnding, 7);
    var nowISO = new Date().toISOString();
    var week = {
      id: newId("wk"), projectId: destProject.id, weekEnding: weekEnding,
      payrollNo: nextPayrollNo(state, destProject.id), isFinal: false, needsReview: true, copiedFrom: sourceWeek.payrollNo,
      remarks: "", rows: rows, createdAt: nowISO, updatedAt: nowISO
    };
    return { week: week, skipped: skipped, rateChanged: rateChanged };
  }

  function copyWeekIntoProject(sourceWeekId, destProjectId) {
    if (!proActive() && state.weeks.length >= CFG.freeWeekLimit) { openProModal(weekLimitMessage()); return null; }
    if (state.weeks.length >= MAX_WEEKS) return { error: "Technical limit reached: " + MAX_WEEKS + " payroll weeks." };
    var source = findWeek(state, sourceWeekId);
    var dest = findProject(state, destProjectId);
    if (!source || !dest) return null;
    var built = buildCopyWeek(source, dest);
    if (!built.week.rows.length) {
      return { error: "No rows could be copied: none of the classifications in that week exist in the destination project, or the workers were removed." };
    }
    state.weeks.push(built.week);
    ui.projectId = dest.id;
    ui.weekId = built.week.id;
    ui.printProjectId = dest.id; ui.printWeekId = built.week.id;
    var saved = persist();
    return { week: built.week, skipped: built.skipped, rateChanged: built.rateChanged, saved: saved };
  }

  function copyToast(built, extra) {
    var msg = "Copied " + built.week.rows.length + " row(s) into new payroll week #" + built.week.payrollNo + " (week ending " + formatDate(built.week.weekEnding) + "). Deductions and other-work totals were cleared — review the hours, then click “Mark week reviewed”.";
    if (built.rateChanged && built.rateChanged.length) msg += " Rate updated from the classification: " + built.rateChanged.join(", ") + ".";
    if (built.skipped) msg += " " + built.skipped + " row(s) skipped.";
    if (extra) msg += " " + extra;
    return msg;
  }

  function copyPreviousWeek() {
    if (!state.projects.length) { toast("Add a project first.", "error"); return; }
    if (!proActive() && state.weeks.length >= CFG.freeWeekLimit) { openProModal(weekLimitMessage()); return; }
    if (state.weeks.length >= MAX_WEEKS) { toast("Technical limit reached: " + MAX_WEEKS + " payroll weeks.", "error"); return; }
    var project = findProject(state, ui.projectId);
    if (!project) { toast("Choose a project first.", "error"); return; }
    var weeks = weeksForProject(state, project.id);
    if (!weeks.length) { toast("No saved payroll week to copy from yet. Create a week first.", "error"); return; }
    var source = weeks[weeks.length - 1];
    var built = buildCopyWeek(source, project);
    if (!built.week.rows.length) { toast("The previous week has no worker rows to copy.", "error"); return; }
    state.weeks.push(built.week);
    ui.weekId = built.week.id;
    ui.printProjectId = project.id; ui.printWeekId = built.week.id;
    var saved = persist();
    renderPayroll();
    if (!saved) { toast("Copied in memory but not saved — see the message at the top of the page.", "error"); return; }
    toast(copyToast(built, "Source: payroll week #" + source.payrollNo + "."), "ok");
  }

  function markWeekReviewed() {
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;
    var project = week ? findProject(state, week.projectId) : null;
    if (!week) return;
    week.needsReview = false;
    week.updatedAt = new Date().toISOString();
    if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); return; }
    renderPayroll();
    toast("Week #" + week.payrollNo + " marked reviewed. " + (project ? project.name : ""), "ok");
  }

  function openCopyModal() {
    if (!requireProFor("Copying from any saved week (bulk copy) is a Pro feature. Free plan includes Copy previous week.")) return;
    if (!state.projects.length) { toast("Add a project first.", "error"); return; }
    var list = $("#copy-list");
    list.replaceChildren();
    hideFormError("#copy-error");
    var all = state.weeks.slice().sort(function (a, b) {
      if (a.weekEnding !== b.weekEnding) return a.weekEnding < b.weekEnding ? 1 : -1;
      return a.payrollNo - b.payrollNo;
    });
    if (!all.length) { showFormError("#copy-error", "There are no saved payroll weeks to copy from yet."); openModal("#modal-copy"); return; }
    all.forEach(function (w, idx) {
      var p = findProject(state, w.projectId);
      var label = h("label", { class: "copy-opt" }, [
        h("input", { type: "radio", name: "copy-src", value: w.id, checked: idx === 0 }),
        h("span", { text: (p ? p.name : "?") + " — payroll week #" + w.payrollNo + " · week ending " + formatDate(w.weekEnding) + " (" + w.rows.length + " rows)" })
      ]);
      list.appendChild(label);
    });
    openModal("#modal-copy");
  }

  function confirmCopyModal() {
    var sel = $('#copy-list input[name="copy-src"]:checked');
    if (!sel) { showFormError("#copy-error", "Choose a week to copy."); return; }
    var destProjectId = ui.projectId;
    if (!destProjectId) { showFormError("#copy-error", "Choose a destination project on the Payroll tab first."); return; }
    var res = copyWeekIntoProject(sel.value, destProjectId);
    if (!res) { showFormError("#copy-error", "Could not copy that week."); return; }
    if (res.error) { showFormError("#copy-error", res.error); return; }
    closeModal("#modal-copy");
    renderPayroll();
    if (!res.saved) { toast("Copied in memory but not saved — see the message at the top of the page.", "error"); return; }
    toast(copyToast(res, ""), "ok");
  }

  function addWorkerRow() {
    if (!ui.weekId) return;
    var week = findWeek(state, ui.weekId);
    var project = week ? findProject(state, week.projectId) : null;
    if (!week || !project) return;
    if (!project.classifications.length) { toast("Add a wage classification to this project first (Projects tab).", "error"); return; }
    var workerId = $("#pay-add-worker").value;
    var worker = findWorker(state, workerId);
    if (!worker) { toast("Add a worker on the Workers tab first.", "error"); return; }
    var cls = pickClassForWorker(project, worker);
    if (!cls) { toast("Add a wage classification to this project first (Projects tab).", "error"); return; }
    if (week.rows.length >= MAX_ROWS_PER_WEEK) { toast("This payroll week has reached the maximum number of rows.", "error"); return; }
    week.rows.push(emptyRow(worker, cls, project));
    week.updatedAt = new Date().toISOString();
    if (!persist()) { toast("Added in memory but not saved — see the message at the top of the page.", "error"); }
    renderPayroll();
  }

  function confirmDeleteWeek() {
    if (!ui.weekId) return;
    var week = findWeek(state, ui.weekId);
    if (!week) return;
    askConfirm("Delete payroll week", "Delete payroll week #" + week.payrollNo + " (week ending " + formatDate(week.weekEnding) + ") with " + week.rows.length + " row(s)? This cannot be undone.", "Delete week", true, function () {
      state.weeks = state.weeks.filter(function (w) { return w.id !== week.id; });
      ui.weekId = null;
      ui.printWeekId = null;
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); renderPayroll(); return; }
      renderPayroll();
      toast("Payroll week deleted.", "ok");
    });
  }

  function exportSelectedWeekCSV() {
    if (!ui.weekId) { toast("Create a payroll week first.", "error"); return; }
    var week = findWeek(state, ui.weekId);
    var project = week ? findProject(state, week.projectId) : null;
    if (!week || !project) return;
    var csv = buildWeekCSV(state, project, week);
    var view = computeWeek(week, state);
    var safeProject = project.projectNo ? project.projectNo.replace(/[^A-Za-z0-9\-_]/g, "_") : "payroll";
    var filename = "certiform-payroll-" + safeProject + "-no" + week.payrollNo + "-" + week.weekEnding + ".csv";
    downloadFile(filename, csv, "text/csv;charset=utf-8");
    toast("CSV exported: " + filename + " (" + view.included.length + " rows).", "ok");
  }

  function readFileText(file, cb) {
    var reader = new FileReader();
    reader.onload = function () { cb(String(reader.result || "")); };
    reader.onerror = function () { cb(null); };
    reader.readAsText(file);
  }

  function handleCsvFile(ev) {
    var input = ev.target;
    var file = input.files && input.files[0] ? input.files[0] : null;
    if (!file) return;
    readFileText(file, function (text) {
      try { input.value = ""; } catch (e) { /* ignore */ }
      if (text === null) { toast("Could not read that CSV file.", "error"); return; }
      if (!ui.isDemo && !isPro()) { openProModal("CSV import is a Pro feature. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) includes CSV import, bulk copy and higher limits (up to " + MAX_PROJECTS + " projects, " + MAX_WORKERS + " workers and " + MAX_WEEKS + " saved weeks)."); return; }
      if (!ui.projectId) { toast("Choose a project before importing.", "error"); return; }
      if (!proActive() && state.weeks.length >= CFG.freeWeekLimit) { openProModal(weekLimitMessage()); return; }
      if (state.weeks.length >= MAX_WEEKS) { toast("Technical limit reached: " + MAX_WEEKS + " payroll weeks.", "error"); return; }
      var res = importWeekFromCSV(text, ui.projectId, state);
      if (!res.ok) {
        ui.backupStatus = { kind: "error", text: "CSV import failed: " + res.error };
        toast("CSV import failed: " + res.error, "error");
        if (ui.tab === "backup") renderBackup();
        return;
      }
      state.weeks.push(res.week);
      ui.weekId = res.week.id;
      ui.printProjectId = ui.projectId; ui.printWeekId = res.week.id;
      var saved = persist();
      ui.backupStatus = { kind: saved ? "done" : "error", text: (saved ? "Imported " : "Imported in memory but NOT saved: ") + res.week.rows.length + " row(s) into new payroll week #" + res.week.payrollNo + " (week ending " + formatDate(res.week.weekEnding) + ")." };
      render();
      if (!saved) { toast("Imported in memory but not saved — see the message at the top of the page.", "error"); return; }
      toast("Imported " + res.week.rows.length + " row(s) into new payroll week #" + res.week.payrollNo + " (week ending " + formatDate(res.week.weekEnding) + ")." + (res.skippedZero ? " Skipped " + res.skippedZero + " row(s) with no hours." : ""), "ok");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 23. Backup, restore, delete-all, corrupt recovery                   */
  /* ------------------------------------------------------------------ */

  function buildBackupJSON() {
    return JSON.stringify({
      app: APP_TAG, kind: "certiform-backup", schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      data: { business: state.business, projects: state.projects, workers: state.workers, weeks: state.weeks }
    }, null, 2);
  }

  function downloadBackup() {
    if (ui.isDemo) { toast("Sample data is in memory only. Exit sample data to download a backup of your own file.", "ok"); return; }
    var filename = "certiform-backup-" + todayISO() + ".json";
    downloadFile(filename, buildBackupJSON(), "application/json");
    ui.backupStatus = { kind: "done", text: "Backup downloaded: " + filename };
    if (ui.tab === "backup") renderBackup();
    toast("Backup downloaded: " + filename, "ok");
  }

  function handleRestoreFile(ev) {
    var input = ev.target;
    var file = input.files && input.files[0] ? input.files[0] : null;
    if (!file) return;
    readFileText(file, function (text) {
      try { input.value = ""; } catch (e) { /* ignore */ }
      function fail(msg) {
        ui.backupStatus = { kind: "error", text: msg };
        if (ui.tab !== "backup") setTab("backup"); else renderBackup();
        toast(msg, "error");
      }
      if (text === null) { fail("Could not read that backup file."); return; }
      if (ui.isDemo) { fail("Sample data is in memory. Exit sample data before restoring a backup."); return; }
      if (ui.conflict) { fail("Saving is paused because this file changed in another tab. Reload this tab before restoring."); return; }
      var res = validateBackup(text);
      if (!res.ok) { fail("Backup not restored: " + res.error); return; }
      var d = res.data;
      var pCount = d.projects.length, wCount = d.workers.length, wkCount = d.weeks.length;
      askConfirm("Restore backup",
        "Replace all data in this browser with this backup (" + pCount + " project(s), " + wCount + " worker(s), " + wkCount + " payroll week(s))? Your current data is replaced and cannot be brought back unless you downloaded it.",
        "Restore backup", true, function () {
          var ns = emptyState();
          ns.business = d.business; ns.projects = d.projects; ns.workers = d.workers; ns.weeks = d.weeks;
          ns.pro = state.pro; // plan status stays tied to this browser; backups never unlock Pro
          ns.terms = state.terms; // terms acceptance is tied to this browser, not to the backup file
          ns.revision = ui.revision;
          state = ns;
          ui.projectId = null; ui.weekId = null; ui.printProjectId = null; ui.printWeekId = null;
          var ok = persist();
          if (ok) {
            ui.backupStatus = { kind: "done", text: "Backup restored: " + pCount + " project(s), " + wCount + " worker(s), " + wkCount + " payroll week(s)." };
            toast("Backup restored.", "ok");
          } else {
            ui.backupStatus = { kind: "error", text: "The backup is valid but could not be saved to this browser's storage (full or blocked)." };
          }
          render();
        });
    });
  }

  function clearAllData() {
    if (ui.isDemo) { toast("Sample data is in memory only. Nothing is stored for it.", "ok"); return; }
    if (ui.conflict) { showConflictBanner(); return; }
    askConfirm("Delete all data",
      "Delete all business details, " + state.projects.length + " project(s), " + state.workers.length + " worker(s), " + state.weeks.length + " payroll week(s) and the Pro status from this browser? This cannot be undone.",
      "Delete everything", true, function () {
        try { window.localStorage.removeItem(STORAGE_KEY); }
        catch (e) { toast("Could not delete data from storage.", "error"); return; }
        state = emptyState();
        ui.revision = 0;
        ui.projectId = null; ui.weekId = null; ui.printProjectId = null; ui.printWeekId = null;
        ui.backupStatus = { kind: "done", text: "All data deleted from this browser." };
        render();
        toast("All data deleted.", "ok");
      });
  }

  function downloadCorruptRaw() {
    if (!ui.corrupt) return;
    downloadFile("certiform-unreadable-data-" + todayISO() + ".txt", ui.corrupt.raw, "text/plain;charset=utf-8");
  }

  function resetCorruptData() {
    if (!ui.corrupt) return;
    askConfirm("Start fresh",
      "Replace the unreadable saved data with an empty payroll file? Download the unreadable data first if you may want to recover it. This cannot be undone.",
      "Replace and start fresh", true, function () {
        var ns = emptyState();
        ns.revision = 1;
        ns.updatedAt = new Date().toISOString();
        try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ns)); }
        catch (e) { toast("Could not write to storage.", "error"); return; }
        ui.corrupt = null;
        state = ns;
        ui.revision = 1;
        render();
        toast("Started a fresh payroll file.", "ok");
      });
  }

  function handleCorruptRestoreFile(ev) {
    var input = ev.target;
    var file = input.files && input.files[0] ? input.files[0] : null;
    if (!file || !ui.corrupt) return;
    readFileText(file, function (text) {
      try { input.value = ""; } catch (e) { /* ignore */ }
      var errEl = $("#corrupt-error");
      if (errEl) errEl.hidden = true;
      if (text === null) { if (errEl) { errEl.textContent = "Could not read that backup file."; errEl.hidden = false; } return; }
      var res = validateBackup(text);
      if (!res.ok) { if (errEl) { errEl.textContent = "Backup not restored: " + res.error; errEl.hidden = false; } return; }
      var d = res.data;
      askConfirm("Restore from backup",
        "Replace the unreadable saved data with this backup (" + d.projects.length + " project(s), " + d.workers.length + " worker(s), " + d.weeks.length + " payroll week(s))? The unreadable data is replaced.",
        "Restore backup", true, function () {
          var ns = emptyState();
          ns.business = d.business; ns.projects = d.projects; ns.workers = d.workers; ns.weeks = d.weeks;
          ns.revision = 1; ns.updatedAt = new Date().toISOString();
          try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ns)); }
          catch (e) { if (errEl) { errEl.textContent = "Could not write the restored backup to storage."; errEl.hidden = false; } return; }
          ui.corrupt = null;
          state = ns;
          ui.revision = 1;
          render();
          toast("Backup restored — started from the backup file.", "ok");
        });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 24. Event wiring                                                    */
  /* ------------------------------------------------------------------ */

  function requireProFor(reason) {
    if (proActive()) return true;
    openProModal(reason || undefined);
    return false;
  }

  function onHoursChange(ev) {
    var inp = ev.target;
    if (!inp || !inp.classList || !inp.classList.contains("hr-input")) return;
    var tr = inp.closest("tr");
    if (!tr) return;
    var rowId = tr.getAttribute("data-row-id");
    var day = Number(inp.getAttribute("data-day"));
    var kind = inp.getAttribute("data-kind");
    var week = ui.weekId ? findWeek(state, ui.weekId) : null;
    if (!week) return;
    var row = week.rows.filter(function (r) { return r.id === rowId; })[0];
    if (!row || !row.days[day]) return;
    var res = parseHoursToHundredths(inp.value);
    if (!res.ok) {
      inp.value = hoursToText(row.days[day][kind], true);
      toast(res.error, "error");
      return;
    }
    var other = row.days[day][kind === "st" ? "ot" : "st"];
    if (res.hund + other > MAX_HOURS_HUNDREDTHS) {
      inp.value = hoursToText(row.days[day][kind], true);
      toast(dayNameFor(week.weekEnding, day) + " cannot exceed 24 hours in total (ST + OT).", "error");
      return;
    }
    if (row.days[day][kind] === res.hund) return;
    row.days[day][kind] = res.hund;
    week.updatedAt = new Date().toISOString();
    persist();
    updatePayrollDynamic();
  }

  function bindEvents() {
    // Terms & Limitation of Liability modal (footer, Help, project form, Pro modal)
    ["btn-open-terms", "btn-help-terms-link", "btn-project-terms-link", "btn-pro-terms-link", "btn-terms-banner-open"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener("click", function () { openModal("#modal-terms"); });
    });
    var acceptTermsBtn = document.getElementById("btn-terms-accept");
    if (acceptTermsBtn) acceptTermsBtn.addEventListener("click", function () {
      acceptTerms();
      var saved = persist();
      closeTopModal();
      updateChrome();
      render();
      if (saved) toast("Terms accepted.");
    });

    // Tabs
    $$(".tab").forEach(function (t) {
      t.addEventListener("click", function () { setTab(t.getAttribute("data-tab")); });
    });
    $("#plan-pill").addEventListener("click", function () { openProModal(); });

    // Banners
    $("#btn-exit-demo").addEventListener("click", exitDemo);
    $("#btn-reload-conflict").addEventListener("click", function () { window.location.reload(); });
    $("#btn-save-banner-backup").addEventListener("click", downloadBackup);
    $("#btn-corrupt-download").addEventListener("click", downloadCorruptRaw);
    $("#btn-corrupt-reset").addEventListener("click", resetCorruptData);
    $("#corrupt-restore-file").addEventListener("change", handleCorruptRestoreFile);
    $("#btn-conflict-backup").addEventListener("click", downloadBackup);

    // Payroll toolbar
    $("#pay-project").addEventListener("change", function () {
      ui.projectId = this.value; ui.weekId = null;
      ui.printProjectId = ui.projectId; ui.printWeekId = null;
      renderPayroll();
    });
    $("#pay-week").addEventListener("change", function () {
      ui.weekId = this.value || null;
      ui.printProjectId = ui.projectId; ui.printWeekId = ui.weekId;
      renderPayroll();
    });
    $("#btn-new-week").addEventListener("click", createNewWeek);
    $("#btn-copy-prev").addEventListener("click", copyPreviousWeek);
    $("#btn-copy-any").addEventListener("click", openCopyModal);
    $("#btn-print-week").addEventListener("click", function () {
      if (!ui.weekId) { toast("Create a payroll week first.", "error"); return; }
      openPrintPreview(ui.projectId, ui.weekId);
    });
    $("#btn-export-csv").addEventListener("click", exportSelectedWeekCSV);
    $("#btn-import-csv").addEventListener("click", function () {
      if (!requireProFor("CSV import is a Pro feature. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) includes CSV import, bulk copy and higher limits (up to " + MAX_PROJECTS + " projects, " + MAX_WORKERS + " workers and " + MAX_WEEKS + " saved weeks).")) return;
      if (!ui.projectId) { toast("Choose a project before importing.", "error"); return; }
      $("#csv-file").click();
    });
    $("#csv-file").addEventListener("change", handleCsvFile);
    $("#btn-delete-week").addEventListener("click", confirmDeleteWeek);
    $("#btn-add-row").addEventListener("click", addWorkerRow);

    // Week meta
    // The date input fires change with partial values while typing — only save a complete,
    // valid date, and restore the stored value on blur so half-typed dates are never saved.
    $("#week-ending").addEventListener("change", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      var val = this.value;
      if (!isISODateString(val)) return;
      if (week.weekEnding === val) return;
      week.weekEnding = val;
      week.updatedAt = new Date().toISOString();
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); return; }
      renderPayroll();
    });
    $("#week-ending").addEventListener("blur", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      if (this.value !== week.weekEnding) this.value = week.weekEnding;
    });
    $("#week-payroll-no").addEventListener("change", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      var val = String(this.value).trim();
      if (!/^\d{1,6}$/.test(val) || Number(val) < 1) { this.value = String(week.payrollNo); toast("Certified payroll number must be a whole number from 1 to 999999.", "error"); return; }
      var num = Number(val);
      if (num === week.payrollNo) return;
      var dup = state.weeks.some(function (w) { return w.id !== week.id && w.projectId === week.projectId && w.payrollNo === num; });
      if (dup) { this.value = String(week.payrollNo); toast("This project already has a payroll week numbered #" + num + ".", "error"); return; }
      week.payrollNo = num;
      week.updatedAt = new Date().toISOString();
      if (!persist()) { toast("Not saved — see the message at the top of the page.", "error"); this.value = String(week.payrollNo); return; }
      renderPayroll();
    });
    $("#week-payroll-no").addEventListener("blur", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (week && String(week.payrollNo) !== String(this.value)) this.value = String(week.payrollNo);
    });
    $("#week-final").addEventListener("change", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      week.isFinal = this.checked === true;
      week.updatedAt = new Date().toISOString();
      persist();
    });
    $("#week-remarks").addEventListener("change", function () {
      var week = ui.weekId ? findWeek(state, ui.weekId) : null;
      if (!week) return;
      week.remarks = cleanText(this.value, 300);
      this.value = week.remarks;
      week.updatedAt = new Date().toISOString();
      persist();
    });

    // Timecard
    $("#tc-body").addEventListener("change", onHoursChange);

    // Projects
    $("#btn-business").addEventListener("click", openBusinessModal);
    $("#btn-add-project").addEventListener("click", function () { openProjectModal(null); });
    $("#business-form").addEventListener("submit", onBusinessSubmit);
    $("#project-form").addEventListener("submit", onProjectSubmit);
    $("#class-form").addEventListener("submit", onClassSubmit);
    $("#class-plan-type").addEventListener("change", updateClassPlanFields);
    $("#class-delete").addEventListener("click", function () {
      if (ui.classModal && ui.classModal.classId) deleteClass(ui.classModal.projectId, ui.classModal.classId);
    });

    // Workers
    $("#btn-add-worker").addEventListener("click", function () { openWorkerModal(null); });
    $("#worker-form").addEventListener("submit", onWorkerSubmit);
    $("#worker-delete").addEventListener("click", function () {
      if (ui.editWorkerId) confirmDeleteWorker(ui.editWorkerId);
    });

    // Row modal
    $("#row-form").addEventListener("submit", onRowSubmit);
    $("#row-class").addEventListener("change", onRowClassChange);
    $("#btn-row-sync").addEventListener("click", function () { syncRowRatesFromClass(); });
    $("#row-type").addEventListener("change", function () {
      $("#row-ra-fields").hidden = this.value !== "RA";
    });
    $("#row-cash-auto").addEventListener("change", function () {
      $("#row-cash-amount").disabled = this.checked;
      updateRowModalCalc();
    });
    $("#btn-calc-fica").addEventListener("click", function () {
      var res = collectRowModal();
      if (res.error) { showFormError("#row-form-error", res.error); return; }
      var v = res.values;
      var ctx = currentRowForModal();
      var temp = deepClone(ctx.row);
      Object.keys(v).forEach(function (k) { temp[k] = v[k]; });
      var calc = computeRow(temp);
      var fica = mulDivRoundHalfUp(calc.grossAllCents, 765, 10000);
      $("#row-fica").value = centsToInput(fica);
      hideFormError("#row-form-error");
      updateRowModalCalc();
    });
    $("#btn-add-deduction").addEventListener("click", function () {
      if ($$("#row-other-list .other-row").length >= MAX_OTHER_DEDUCTIONS) { toast("Too many other deductions.", "error"); return; }
      addOtherDeductionRow("", 0);
    });
    $("#row-other-list").addEventListener("click", function (ev) {
      var btn = ev.target.closest ? ev.target.closest(".other-remove") : null;
      if (!btn) return;
      var rowEl = btn.closest(".other-row");
      if (rowEl) rowEl.remove();
      updateRowModalCalc();
    });
    $("#row-other-list").addEventListener("input", updateRowModalCalc);
    ["#row-base", "#row-mult", "#row-fringe", "#row-fringe-credit", "#row-cash-amount", "#row-other-gross", "#row-fed", "#row-fica"].forEach(function (sel) {
      $(sel).addEventListener("input", updateRowModalCalc);
    });
    $("#row-delete").addEventListener("click", function () {
      if (ui.rowModal) confirmRemoveRow(ui.rowModal.rowId);
    });

    // Copy modal
    $("#copy-confirm").addEventListener("click", confirmCopyModal);

    // Pro modal
    $("#btn-checkout-monthly").addEventListener("click", function () {
      if (CFG.checkoutUrlMonthly) window.open(CFG.checkoutUrlMonthly, "_blank", "noopener");
    });
    $("#btn-checkout-annual").addEventListener("click", function () {
      if (CFG.checkoutUrlAnnual) window.open(CFG.checkoutUrlAnnual, "_blank", "noopener");
    });
    $("#btn-verify-license").addEventListener("click", verifyLicense);
    $("#btn-deactivate").addEventListener("click", deactivatePro);

    // Confirm modal
    $("#confirm-ok").addEventListener("click", function () {
      var cb = ui.confirmCb;
      ui.confirmCb = null;
      closeModal("#modal-confirm");
      if (typeof cb === "function") cb();
    });
    $("#confirm-cancel").addEventListener("click", function () {
      ui.confirmCb = null;
      closeModal("#modal-confirm");
    });

    // Print tab
    $("#print-project").addEventListener("change", function () {
      ui.printProjectId = this.value; ui.printWeekId = null; ensurePrintSelection(); renderPrintTab();
    });
    $("#print-week").addEventListener("change", function () {
      ui.printWeekId = this.value || null; renderPrintTab();
    });
    $("#btn-open-preview").addEventListener("click", function () {
      if (!ui.printProjectId || !ui.printWeekId) { toast("Choose a project and payroll week first.", "error"); return; }
      openPrintPreview(ui.printProjectId, ui.printWeekId);
    });
    $("#btn-close-preview").addEventListener("click", closePrintPreview);
    $("#btn-do-print").addEventListener("click", doPrint);

    // Backup tab
    $("#btn-backup-download").addEventListener("click", downloadBackup);
    $("#restore-file").addEventListener("change", handleRestoreFile);
    $("#btn-backup-export-csv").addEventListener("click", function () {
      ensureSelection();
      exportSelectedWeekCSV();
    });
    $("#btn-backup-import-csv").addEventListener("click", function () {
      if (!requireProFor("CSV import is a Pro feature. CertiForm Pro ($" + CFG.priceMonthlyUsd + "/month or $" + CFG.priceAnnualUsd + "/year) includes CSV import, bulk copy and higher limits (up to " + MAX_PROJECTS + " projects, " + MAX_WORKERS + " workers and " + MAX_WEEKS + " saved weeks).")) return;
      ensureSelection();
      if (!ui.projectId) { toast("Add a project first.", "error"); return; }
      $("#csv-file").click();
    });
    $("#btn-clear-all").addEventListener("click", clearAllData);

    // Help tab
    $("#btn-load-demo").addEventListener("click", function () { enterDemo(); setTab("payroll"); });
    $("#btn-open-pro").addEventListener("click", function () { openProModal(); });

    // Delegated actions
    document.addEventListener("click", function (ev) {
      var closer = ev.target.closest ? ev.target.closest("[data-close-modal]") : null;
      if (closer) {
        var ov = closer.closest(".modal-overlay");
        if (ov) {
          if (ov.id === "modal-confirm") ui.confirmCb = null;
          ov.hidden = true;
        }
        return;
      }
      var btn = ev.target.closest ? ev.target.closest("[data-action]") : null;
      if (!btn || btn.disabled) return;
      var action = btn.getAttribute("data-action");
      var id = btn.getAttribute("data-id");
      var pid = btn.getAttribute("data-project");
      if (action === "onboard-project") openProjectModal(null);
      else if (action === "onboard-business") openBusinessModal();
      else if (action === "onboard-demo") enterDemo();
      else if (action === "new-week") createNewWeek();
      else if (action === "row-details") openRowModal(id);
      else if (action === "row-remove") confirmRemoveRow(id);
      else if (action === "mark-reviewed") markWeekReviewed();
      else if (action === "edit-project") openProjectModal(id);
      else if (action === "delete-project") confirmDeleteProject(id);
      else if (action === "add-class") openClassModal(id, null);
      else if (action === "edit-class") openClassModal(pid, id);
      else if (action === "delete-class") deleteClass(pid, id);
      else if (action === "add-worker") openWorkerModal(null);
      else if (action === "edit-worker") openWorkerModal(id);
      else if (action === "delete-worker") confirmDeleteWorker(id);
    });

    // Backdrop click closes a modal
    $$(".modal-overlay").forEach(function (ov) {
      ov.addEventListener("mousedown", function (ev) {
        if (ev.target !== ov) return;
        if (ov.id === "modal-confirm") ui.confirmCb = null;
        ov.hidden = true;
      });
    });

    // Escape
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      if (anyModalOpen()) { closeTopModal(); return; }
      if (!$("#print-overlay").hidden) closePrintPreview();
    });

    // Multi-tab conflict
    window.addEventListener("storage", function (ev) {
      if (ev.key === STORAGE_KEY && !ui.isDemo) {
        ui.conflict = true;
        showConflictBanner();
      }
    });
    window.addEventListener("beforeprint", ensurePrintForCtrlP);
    window.addEventListener("afterprint", afterPrintCleanup);
    window.addEventListener("beforeunload", function (ev) {
      if (ui.saveFailed && !ui.isDemo) { ev.preventDefault(); ev.returnValue = ""; return ""; }
      return undefined;
    });
  }

  /* ------------------------------------------------------------------ */
  /* 25. Test hook & boot                                                */
  /* ------------------------------------------------------------------ */

  window.__certiform = {
    getState: function () { return state; },
    getUi: function () { return ui; },
    isDemo: function () { return ui.isDemo; },
    isPro: isPro,
    parseMoneyToCents: parseMoneyToCents,
    parseHoursToHundredths: parseHoursToHundredths,
    parseMultiplierToHundredths: parseMultiplierToHundredths,
    mulDivRoundHalfUp: mulDivRoundHalfUp,
    formatCents: formatCents,
    hoursToText: hoursToText,
    computeRow: computeRow,
    computeWeek: computeWeek,
    fringePlanTable: fringePlanTable,
    buildWeekCSV: buildWeekCSV,
    importWeekFromCSV: importWeekFromCSV,
    parseCSV: parseCSV,
    csvCell: csvCell,
    csvUnlabel: csvUnlabel,
    validateStored: validateStored,
    validateBackup: validateBackup,
    validateData: validateData,
    buildDemoData: buildDemoData,
    buildBackupJSON: buildBackupJSON,
    buildPrintSheets: buildPrintSheets,
    buildPrintSheetsOpts: function (projectId, weekId, sample) { return buildPrintSheets(projectId, weekId, { sample: !!sample }); },
    dayNameFor: dayNameFor,
    parseDateLoose: parseDateLoose,
    looksLikeFullSSN: looksLikeFullSSN,
    COMPLIANCE_STATEMENTS: COMPLIANCE_STATEMENTS,
    termsVersion: TERMS_VERSION,
    termsAccepted: termsAccepted,
    licenseIsInactive: licenseIsInactive,
    markWeekReviewed: markWeekReviewed,
    buildCopyWeek: buildCopyWeek,
    findProject: findProject,
    findWorker: findWorker,
    findWeek: findWeek,
    findClass: findClass,
    weeksForProject: weeksForProject,
    nextPayrollNo: nextPayrollNo,
    emptyRow: emptyRow,
    addDaysISO: addDaysISO,
    todayISO: todayISO,
    isISODateString: isISODateString
  };
  function boot() {
    initState();
    updateSupportLinks();
    bindEvents();
    render();
    recheckLicenseIfDue();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

})();
