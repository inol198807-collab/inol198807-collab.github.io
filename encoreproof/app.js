/*
 * EncoreProof — PRO music license tracker for multi-venue operators.
 * Static, serverless web app. All data stays in this browser (localStorage).
 * No HTML string injection is used anywhere: every value is rendered with text nodes.
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* 1. Configuration and constants                                      */
  /* ------------------------------------------------------------------ */

  var CFG = Object.assign({
    productName: "EncoreProof",
    productId: "",
    checkoutUrlMonthly: "",
    checkoutUrlAnnual: "",
    supportEmail: "",
    gumroadVerifyUrl: "https://api.gumroad.com/v2/licenses/verify",
    priceMonthlyUsd: 9,
    priceAnnualUsd: 59,
    freeVenueLimit: 1,
    expiringWindowDays: 60,
    sharpIncreasePct: 10,
    refundDays: 14
  }, window.ENCOREPROOF_CONFIG || {});

  var STORAGE_KEY = "encoreproof.v1";
  var SCHEMA_VERSION = 1;
  var MAX_VENUES = 200;
  var MAX_LICENSES_PER_VENUE = 50;
  var MAX_HISTORY_PER_LICENSE = 200;

  var VENUE_TYPES = ["Bar", "Restaurant", "Gym", "Lounge", "Cafe", "Retail"];
  var MUSIC_TYPES = ["Background", "TV", "Live", "DJ", "Karaoke"];
  var PROS = ["ASCAP", "BMI", "SESAC", "GMR", "Custom"];

  var DAY_MS = 86400000;
  var RECHECK_DAYS = 7;
  var OFFLINE_GRACE_DAYS = 14;

  // Version of the Terms & Limitation of Liability text shown in index.html (#modal-terms).
  // Recorded with the acceptance time when a user ticks the box on their first venue.
  var TERMS_VERSION = "2027-01-02";

  /* ------------------------------------------------------------------ */
  /* 2. Small utilities                                                  */
  /* ------------------------------------------------------------------ */

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  function pad2(n) { return String(n).padStart(2, "0"); }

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

  function todayUTC(now) {
    var d = now || new Date();
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function isoFromUTC(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function todayISO(now) { return isoFromUTC(todayUTC(now)); }

  function daysUntil(dateStr, now) {
    var t = parseISODate(dateStr);
    if (t === null) return null;
    return Math.round((t - todayUTC(now)) / DAY_MS);
  }

  function addDaysISO(dateStr, n) {
    var t = parseISODate(dateStr);
    if (t === null) return null;
    return isoFromUTC(t + n * DAY_MS);
  }

  function formatDate(dateStr) {
    var t = parseISODate(dateStr);
    if (t === null) return "—";
    return new Date(t).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
  }

  function formatDateTime(isoString) {
    var d = new Date(isoString);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function formatMoney(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 0;
    var whole = Math.abs(n - Math.round(n)) < 0.005;
    return "$" + n.toLocaleString("en-US", {
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2
    });
  }

  function formatSignedMoney(delta) {
    var n = Number(delta) || 0;
    if (Math.abs(n) < 0.005) return "$0";
    return (n > 0 ? "+" : "-") + formatMoney(Math.abs(n));
  }

  function formatPct(pct) {
    if (pct === null || pct === undefined || !isFinite(pct)) return "n/a";
    var sign = pct > 0 ? "+" : "";
    var abs = Math.abs(pct);
    var threshold = Number(CFG.sharpIncreasePct);
    var digits = abs >= threshold - 0.1 && abs <= threshold + 0.1 ? 2 : 1;
    return sign + pct.toFixed(digits) + "%";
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

  function toFiniteNumber(value) {
    if (typeof value === "number") return isFinite(value) ? value : null;
    if (typeof value === "string" && value.trim() !== "") {
      var n = Number(value.replace(/[$,\s]/g, ""));
      return isFinite(n) ? n : null;
    }
    return null;
  }

  function cleanText(value, maxLength) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .trim()
      .slice(0, maxLength);
  }

  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }

  /* ------------------------------------------------------------------ */
  /* 3. Domain logic                                                     */
  /* ------------------------------------------------------------------ */

  function proLabel(license) {
    if (!license) return "PRO";
    if (license.pro === "Custom") return license.customPro || "Custom PRO";
    return license.pro || "PRO";
  }

  /** Status: Active (>N days), Expiring Soon (0..N days), Expired (<0), Not Started (start date in future),
   *  Renewal to confirm (past date on an auto-renewing license), Pending (no date / pending flag). */
  function getLicenseStatus(license, now) {
    if (!license || license.pending) return { code: "pending", label: "Pending", days: null };
    var days = daysUntil(license.renewalDate, now);
    if (days === null) return { code: "pending", label: "Pending", days: null };
    var startsIn = license.startDate ? daysUntil(license.startDate, now) : null;
    if (startsIn !== null && startsIn > 0) return { code: "upcoming", label: "Not Started", days: days, startsIn: startsIn };
    if (days < 0) {
      if (license.autoRenew === true) return { code: "confirm", label: "Renewal to confirm", days: days };
      return { code: "expired", label: "Expired", days: days };
    }
    if (days <= Number(CFG.expiringWindowDays)) return { code: "expiring", label: "Expiring Soon", days: days };
    return { code: "active", label: "Active", days: days };
  }

  function countdownText(status) {
    if (!status || status.days === null) return "No date";
    var n = Math.abs(status.days);
    if (status.days < 0) return n + (n === 1 ? " day overdue" : " days overdue");
    if (status.days === 0) return "Due today";
    return n + (n === 1 ? " day left" : " days left");
  }

  function sortFeeHistory(entries) {
    return (Array.isArray(entries) ? entries.slice() : []).sort(function (a, b) {
      var ya = Number(a.year) || 0, yb = Number(b.year) || 0;
      if (ya !== yb) return ya - yb;
      var ta = Number(a.recordedAt) || 0, tb = Number(b.recordedAt) || 0;
      if (ta !== tb) return ta - tb;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function changeBetween(prev, cur) {
    var prevAmount = Number(prev && prev.amount) || 0;
    var curAmount = Number(cur && cur.amount) || 0;
    var delta = round2(curAmount - prevAmount);
    var pct = prevAmount > 0 ? (delta / prevAmount) * 100 : null;
    var sharp = pct !== null && delta > 0 && pct >= Number(CFG.sharpIncreasePct) - 1e-9;
    return { delta: delta, pct: pct, sharp: sharp, prevAmount: prevAmount, curAmount: curAmount };
  }

  /** One representative amount per year: the amount actually paid if recorded, otherwise the latest quote. */
  function feeYearSummaries(entries) {
    var sorted = sortFeeHistory(entries);
    var buckets = {};
    var order = [];
    sorted.forEach(function (entry) {
      var y = Number(entry.year) || 0;
      if (!buckets[y]) { buckets[y] = { year: y, paid: [], quote: [] }; order.push(y); }
      if (entry.kind === "quote") buckets[y].quote.push(entry);
      else buckets[y].paid.push(entry);
    });
    order.sort(function (a, b) { return a - b; });
    return order.map(function (y) {
      var b = buckets[y];
      var paid = b.paid.length ? b.paid[b.paid.length - 1] : null;
      var quote = b.quote.length ? b.quote[b.quote.length - 1] : null;
      var rep = paid || quote;
      return {
        year: y,
        rep: rep,
        paid: paid,
        quote: quote,
        negotiatedFromQuote: paid && quote ? round2(paid.amount - quote.amount) : null
      };
    });
  }

  function computeFeeChange(entries) {
    var summaries = feeYearSummaries(entries);
    if (summaries.length < 2) return null;
    var prev = summaries[summaries.length - 2];
    var cur = summaries[summaries.length - 1];
    var change = changeBetween(prev.rep, cur.rep);
    change.prev = prev.rep;
    change.cur = cur.rep;
    change.prevYear = prev.year;
    change.curYear = cur.year;
    change.yearGap = cur.year - prev.year;
    change.sharp = change.sharp && change.yearGap === 1;
    change.negotiated = cur.negotiatedFromQuote;
    return change;
  }

  /** Change for one entry against the previous calendar year's representative amount. */
  function changeAgainstPriorYear(entry, summaries) {
    var year = Number(entry.year) || 0;
    var idx = -1;
    for (var i = 0; i < summaries.length; i++) { if (summaries[i].year === year) { idx = i; break; } }
    if (idx <= 0) return null;
    var prev = summaries[idx - 1];
    var change = changeBetween(prev.rep, entry);
    change.prevYear = prev.year;
    change.yearGap = year - prev.year;
    change.sharp = change.sharp && change.yearGap === 1;
    return change;
  }

  function collectItems(venues) {
    var items = [];
    (venues || []).forEach(function (venue) {
      (venue.licenses || []).forEach(function (license) {
        items.push({ venue: venue, license: license });
      });
    });
    return items;
  }

  function summarizeGroup(venues, now) {
    var summary = {
      venueCount: 0, licenseCount: 0, active: 0, expiring: 0, expired: 0, confirm: 0, upcoming: 0, pending: 0,
      inForce: 0, dueSoonFees: 0, inForceFees: 0, notInForceFees: 0, annualTotal: 0, sharpCount: 0, quoteCount: 0
    };
    (venues || []).forEach(function (venue) {
      summary.venueCount += 1;
      (venue.licenses || []).forEach(function (license) {
        summary.licenseCount += 1;
        var fee = Number(license.annualFee);
        if (!isFinite(fee)) fee = 0;
        summary.annualTotal += fee;
        var status = getLicenseStatus(license, now);
        if (status.code === "active") {
          summary.active += 1; summary.inForce += 1; summary.inForceFees += fee;
        } else if (status.code === "expiring") {
          summary.expiring += 1; summary.inForce += 1; summary.inForceFees += fee; summary.dueSoonFees += fee;
        } else if (status.code === "expired") {
          summary.expired += 1; summary.notInForceFees += fee;
        } else if (status.code === "confirm") {
          summary.confirm += 1; summary.notInForceFees += fee;
        } else if (status.code === "upcoming") {
          summary.upcoming += 1; summary.notInForceFees += fee;
        } else {
          summary.pending += 1; summary.notInForceFees += fee;
        }
        var change = computeFeeChange(license.feeHistory);
        if (change && change.sharp) summary.sharpCount += 1;
        (license.feeHistory || []).forEach(function (entry) { if (entry.kind === "quote") summary.quoteCount += 1; });
      });
    });
    summary.annualTotal = round2(summary.annualTotal);
    summary.dueSoonFees = round2(summary.dueSoonFees);
    summary.inForceFees = round2(summary.inForceFees);
    summary.notInForceFees = round2(summary.notInForceFees);
    return summary;
  }

  /* ------------------------------------------------------------------ */
  /* 4. ICS (RFC 5545)                                                   */
  /* ------------------------------------------------------------------ */

  function escapeICSText(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r\n|\r|\n/g, "\\n");
  }

  function icsDate(ms) {
    var d = new Date(ms);
    return String(d.getUTCFullYear()) + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate());
  }

  function icsDateTimeUTC(date) {
    var d = date || new Date();
    return String(d.getUTCFullYear()) + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) +
      "T" + pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds()) + "Z";
  }

  /** Fold a content line to max 75 octets per RFC 5545, never splitting a UTF-8 character. */
  function foldICSLine(line) {
    var encoder = new TextEncoder();
    if (encoder.encode(line).length <= 75) return line;
    var out = [];
    var cur = "";
    var curBytes = 0;
    for (var i = 0; i < line.length; i++) {
      // iterate by code point to keep surrogate pairs together
      var code = line.codePointAt(i);
      var ch = String.fromCodePoint(code);
      if (ch.length === 2) i += 1;
      var size = encoder.encode(ch).length;
      if (cur !== "" && curBytes + size > 75) {
        out.push(cur);
        cur = " " + ch;
        curBytes = 1 + size;
      } else {
        cur += ch;
        curBytes += size;
      }
    }
    if (cur !== "") out.push(cur);
    return out.join("\r\n");
  }

  var ALARM_DAYS = [60, 30, 7];

  function buildICS(items, now, options) {
    var opts = options || {};
    var sample = opts.sample === true;
    var includeDetails = opts.includeDetails === true;
    var lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//EncoreProof//PRO License Renewal Tracker//EN",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:" + escapeICSText(sample ? "EncoreProof SAMPLE PRO Renewals" : "EncoreProof PRO Renewals")
    ];
    var stamp = icsDateTimeUTC(now || new Date());

    (items || []).forEach(function (item) {
      var venue = item.venue || {};
      var license = item.license || {};
      var start = parseISODate(license.renewalDate);
      if (!license.id || license.pending === true || start === null) return;

      var pro = proLabel(license);
      var venueName = venue.name || "Venue";

      var descriptionParts = [];
      descriptionParts.push("Venue: " + venueName);
      if (venue.address) descriptionParts.push("Address: " + venue.address);
      descriptionParts.push("PRO: " + pro);
      if (includeDetails && license.accountNumber) descriptionParts.push("Account number: " + license.accountNumber);
      if (license.licenseNumber) descriptionParts.push("License number: " + license.licenseNumber);
      if (license.startDate) descriptionParts.push("Coverage starts: " + license.startDate);
      descriptionParts.push("Renewal date: " + license.renewalDate);
      descriptionParts.push("Annual fee: " + formatMoney(license.annualFee));
      descriptionParts.push("Auto-renew: " + (license.autoRenew ? "Yes" : "No"));
      if (includeDetails) {
        if (license.contactName || license.contactEmail || license.contactPhone) {
          var contact = license.contactName || "";
          if (license.contactEmail) contact += (contact ? " " : "") + "<" + license.contactEmail + ">";
          if (license.contactPhone) contact += (contact ? " " : "") + license.contactPhone;
          descriptionParts.push("Contact: " + contact);
        }
        if (license.notes) descriptionParts.push("Notes: " + license.notes);
      }

      lines.push("BEGIN:VEVENT");
      lines.push("UID:" + escapeICSText("encoreproof-" + license.id + "@encoreproof.local"));
      lines.push("DTSTAMP:" + stamp);
      lines.push("LAST-MODIFIED:" + stamp);
      lines.push("SEQUENCE:0");
      lines.push("TRANSP:TRANSPARENT");
      lines.push("DTSTART;VALUE=DATE:" + icsDate(start));
      lines.push("DTEND;VALUE=DATE:" + icsDate(start + DAY_MS));
      lines.push("SUMMARY:" + escapeICSText((sample ? "[SAMPLE] " : "") + "PRO license renewal: " + pro + " at " + venueName));
      if (venue.address) lines.push("LOCATION:" + escapeICSText(venue.address));
      lines.push("DESCRIPTION:" + escapeICSText(descriptionParts.join("\n")));
      ALARM_DAYS.forEach(function (days) {
        lines.push("BEGIN:VALARM");
        lines.push("ACTION:DISPLAY");
        lines.push("DESCRIPTION:" + escapeICSText("EncoreProof reminder: " + pro + " license at " + venueName + " renews in " + days + " days"));
        lines.push("TRIGGER:-P" + days + "D");
        lines.push("END:VALARM");
      });
      lines.push("END:VEVENT");
    });

    lines.push("END:VCALENDAR");
    return lines.map(foldICSLine).join("\r\n") + "\r\n";
  }

  /* ------------------------------------------------------------------ */
  /* 5. CSV (RFC 4180)                                                   */
  /* ------------------------------------------------------------------ */

  var CSV_HEADERS = [
    "Venue", "Address", "Venue Type", "Music Type", "Capacity",
    "PRO", "Account Number", "License Number", "Start Date", "Renewal Date",
    "Status", "Days Until Renewal", "Annual Fee (USD)", "Auto Renew",
    "Contact Name", "Contact Email", "Contact Phone", "Notes"
  ];

  function csvCell(value, formulaGuard) {
    var s = value === null || value === undefined ? "" : String(value);
    if (formulaGuard && typeof value === "string") {
      // Leading = + - @ TAB CR, full-width forms, or a ';' fragment that begins with one:
      // prefix with an apostrophe so spreadsheet apps never evaluate the cell as a formula.
      var startsFormula = /^[\s\u0000-\u001f]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(s);
      if (!startsFormula && s.indexOf(";") >= 0) {
        s.split(";").forEach(function (part) {
          if (/^[\s\u0000-\u001f"']*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(part)) startsFormula = true;
        });
      }
      if (startsFormula) s = "'" + s;
    }
    if (/[",\r\n]/.test(s)) s = "\"" + s.replace(/"/g, "\"\"") + "\"";
    return s;
  }

  function buildCSV(venues, options) {
    var opts = options || {};
    var guard = !!opts.formulaGuard;
    var bom = opts.bom !== false;
    var rows = [CSV_HEADERS.slice()];
    var now = opts.now || new Date();

    (venues || []).forEach(function (venue) {
      var licenses = venue.licenses || [];
      if (!licenses.length) {
        rows.push([venue.name, venue.address, venue.type, venue.musicType, venue.capacity, "", "", "", "", "", "", "", "", "", "", "", "", ""]);
        return;
      }
      licenses.forEach(function (license) {
        var status = getLicenseStatus(license, now);
        rows.push([
          venue.name, venue.address, venue.type, venue.musicType, venue.capacity,
          proLabel(license), license.accountNumber, license.licenseNumber,
          license.startDate, license.renewalDate, status.label,
          status.days === null ? "" : status.days,
          round2(license.annualFee).toFixed(2), license.autoRenew ? "Yes" : "No",
          license.contactName, license.contactEmail, license.contactPhone, license.notes
        ]);
      });
    });

    var body = rows.map(function (row) {
      return row.map(function (cell) { return csvCell(cell, guard); }).join(",");
    }).join("\r\n");
    return (bom ? "\uFEFF" : "") + body + "\r\n";
  }

  /* ------------------------------------------------------------------ */
  /* 6. Backup validation                                                */
  /* ------------------------------------------------------------------ */

  function validateBackup(raw) {
    var errors = [];
    if (!isPlainObject(raw)) return { ok: false, errors: ["The file does not contain a JSON object."] };

    if (raw.app !== "EncoreProof") {
      errors.push("This file was not exported by EncoreProof (app: \"" + cleanText(raw.app, 40) + "\").");
    }
    if (raw.schemaVersion === undefined || raw.schemaVersion === null) {
      errors.push("schemaVersion is missing.");
    } else if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) {
      errors.push("schemaVersion must be a positive whole number.");
    } else if (raw.schemaVersion > SCHEMA_VERSION) {
      errors.push("Unsupported backup version " + raw.schemaVersion + ". This copy of EncoreProof supports version " + SCHEMA_VERSION + ".");
    }
    if (!Array.isArray(raw.venues)) {
      errors.push("venues must be an array.");
      return { ok: false, errors: errors };
    }
    if (raw.venues.length > MAX_VENUES) {
      errors.push("Backup contains " + raw.venues.length + " venues; the limit is " + MAX_VENUES + ".");
    }

    var venues = [];
    var seenVenueIds = new Set();
    var seenLicenseIds = new Set();

    raw.venues.slice(0, MAX_VENUES).forEach(function (rv, vi) {
      var label = "Venue " + (vi + 1);
      if (!isPlainObject(rv)) { errors.push(label + " is not an object."); return; }

      var name = cleanText(rv.name, 120);
      if (!name) errors.push(label + ": name is required.");
      var displayName = name || "unnamed";

      var type = typeof rv.type === "string" && VENUE_TYPES.indexOf(rv.type) !== -1 ? rv.type : null;
      if (!type) errors.push(label + " (" + displayName + "): venue type must be one of " + VENUE_TYPES.join(", ") + ".");
      var musicType = typeof rv.musicType === "string" && MUSIC_TYPES.indexOf(rv.musicType) !== -1 ? rv.musicType : null;
      if (!musicType) errors.push(label + " (" + displayName + "): music type must be one of " + MUSIC_TYPES.join(", ") + ".");

      var capacity = 0;
      if (rv.capacity !== undefined && rv.capacity !== null && rv.capacity !== "") {
        var cap = toFiniteNumber(rv.capacity);
        if (cap === null || cap < 0 || cap > 1000000) errors.push(label + " (" + displayName + "): capacity must be a number between 0 and 1,000,000.");
        else capacity = Math.round(cap);
      }

      var venueId = cleanText(rv.id, 64);
      if (!venueId || seenVenueIds.has(venueId)) venueId = newId("v");
      seenVenueIds.add(venueId);

      if (rv.licenses !== undefined && rv.licenses !== null && !Array.isArray(rv.licenses)) {
        errors.push(label + " (" + displayName + "): licenses must be an array.");
        return;
      }

      var licenses = [];
      var rawLicenses = Array.isArray(rv.licenses) ? rv.licenses : [];
      if (rawLicenses.length > MAX_LICENSES_PER_VENUE) {
        errors.push(label + " (" + displayName + "): " + rawLicenses.length + " licenses exceed the limit of " + MAX_LICENSES_PER_VENUE + " per venue.");
      }

      rawLicenses.slice(0, MAX_LICENSES_PER_VENUE).forEach(function (rl, li) {
        var llabel = label + " (" + displayName + ") license " + (li + 1);
        if (!isPlainObject(rl)) { errors.push(llabel + " is not an object."); return; }

        var pro = typeof rl.pro === "string" && PROS.indexOf(rl.pro) !== -1 ? rl.pro : null;
        if (!pro) errors.push(llabel + ": PRO must be one of " + PROS.join(", ") + ".");
        var customPro = cleanText(rl.customPro, 60);
        if (pro === "Custom" && !customPro) errors.push(llabel + ": custom PRO name is required when PRO is Custom.");

        var startRaw = rl.startDate === undefined || rl.startDate === null ? "" : rl.startDate;
        var renewalRaw = rl.renewalDate === undefined || rl.renewalDate === null ? "" : rl.renewalDate;
        var startDate = "";
        var renewalDate = "";
        if (typeof startRaw !== "string") errors.push(llabel + ": start date must be a YYYY-MM-DD string.");
        else {
          startDate = startRaw.trim();
          if (startDate && (startDate.length !== 10 || parseISODate(startDate) === null)) errors.push(llabel + ": start date \"" + cleanText(startRaw, 30) + "\" is not a valid YYYY-MM-DD date.");
        }
        if (typeof renewalRaw !== "string") errors.push(llabel + ": renewal date must be a YYYY-MM-DD string.");
        else {
          renewalDate = renewalRaw.trim();
          if (renewalDate && (renewalDate.length !== 10 || parseISODate(renewalDate) === null)) errors.push(llabel + ": renewal date \"" + cleanText(renewalRaw, 30) + "\" is not a valid YYYY-MM-DD date.");
        }
        if (startDate && renewalDate && startDate.length === 10 && renewalDate.length === 10 && startDate >= renewalDate) {
          errors.push(llabel + ": renewal date must be after the coverage start date.");
        }
        if (rl.pending !== undefined && typeof rl.pending !== "boolean") errors.push(llabel + ": pending must be true or false.");
        if (rl.autoRenew !== undefined && typeof rl.autoRenew !== "boolean") errors.push(llabel + ": autoRenew must be true or false.");
        var pending = rl.pending === true;
        if (!pending && !renewalDate) errors.push(llabel + ": renewal date is required unless the license is marked pending.");

        var annualFee = 0;
        if (rl.annualFee !== undefined && rl.annualFee !== null && rl.annualFee !== "") {
          var fee = toFiniteNumber(rl.annualFee);
          if (fee === null || fee < 0 || fee > 10000000) errors.push(llabel + ": annual fee must be a number between 0 and 10,000,000.");
          else annualFee = round2(fee);
        }

        var licenseId = cleanText(rl.id, 64);
        if (!licenseId || seenLicenseIds.has(licenseId)) licenseId = newId("l");
        seenLicenseIds.add(licenseId);

        var feeHistory = [];
        if (rl.feeHistory !== undefined && rl.feeHistory !== null && !Array.isArray(rl.feeHistory)) {
          errors.push(llabel + ": feeHistory must be an array.");
        } else {
          var rawHistory = Array.isArray(rl.feeHistory) ? rl.feeHistory : [];
          if (rawHistory.length > MAX_HISTORY_PER_LICENSE) errors.push(llabel + ": fee history exceeds the limit of " + MAX_HISTORY_PER_LICENSE + " entries.");
          rawHistory.slice(0, MAX_HISTORY_PER_LICENSE).forEach(function (re, ei) {
            var elabel = llabel + " fee entry " + (ei + 1);
            if (!isPlainObject(re)) { errors.push(elabel + " is not an object."); return; }
            var year = toFiniteNumber(re.year);
            if (year === null || !Number.isInteger(year) || year < 1990 || year > 2200) errors.push(elabel + ": year must be a whole year between 1990 and 2200.");
            var amount = toFiniteNumber(re.amount);
            if (amount === null || amount < 0 || amount > 10000000) errors.push(elabel + ": amount must be between 0 and 10,000,000.");
            var kind = re.kind === "quote" ? "quote" : (re.kind === "paid" ? "paid" : null);
            if (!kind) errors.push(elabel + ": type must be \"paid\" or \"quote\".");
            var recordedAt = Number(re.recordedAt);
            feeHistory.push({
              id: cleanText(re.id, 64) || newId("fh"),
              year: year === null ? 0 : year,
              amount: amount === null ? 0 : round2(amount),
              kind: kind || "paid",
              note: cleanText(re.note, 160),
              recordedAt: isFinite(recordedAt) ? recordedAt : Date.now() + ei
            });
          });
        }

        licenses.push({
          id: licenseId,
          pro: pro || "Custom",
          customPro: customPro,
          accountNumber: cleanText(rl.accountNumber, 80),
          licenseNumber: cleanText(rl.licenseNumber, 80),
          startDate: startDate,
          renewalDate: renewalDate,
          annualFee: annualFee,
          autoRenew: rl.autoRenew !== false,
          pending: pending,
          contactName: cleanText(rl.contactName, 120),
          contactEmail: cleanText(rl.contactEmail, 160),
          contactPhone: cleanText(rl.contactPhone, 60),
          notes: cleanText(rl.notes, 2000),
          feeHistory: feeHistory
        });
      });

      venues.push({
        id: venueId,
        name: name,
        address: cleanText(rv.address, 200),
        type: type || VENUE_TYPES[0],
        musicType: musicType || MUSIC_TYPES[0],
        capacity: capacity,
        licenses: licenses
      });
    });

    // dedupe fee entry ids within each license
    venues.forEach(function (venue) {
      venue.licenses.forEach(function (license) {
        var seen = new Set();
        license.feeHistory.forEach(function (entry) {
          if (!entry.id || seen.has(entry.id)) entry.id = newId("fh");
          seen.add(entry.id);
        });
      });
    });

    if (errors.length) return { ok: false, errors: errors };
    return { ok: true, errors: [], venues: venues };
  }

  /* ------------------------------------------------------------------ */
  /* 7. Demo data                                                        */
  /* ------------------------------------------------------------------ */

  function buildDemoVenues(now) {
    var t = todayUTC(now);
    var d = function (n) { return isoFromUTC(t + n * DAY_MS); };
    var yearOf = function (n) { return new Date(t + n * DAY_MS).getUTCFullYear(); };
    var yy = function (n) { return String(yearOf(n)).slice(-2); };

    return [
      {
        id: "demo-copper-tap", name: "The Copper Tap", address: "218 Harbor Ave, Portland, OR",
        type: "Bar", musicType: "Live", capacity: 140,
        licenses: [
          {
            id: "demo-copper-ascap", pro: "ASCAP", customPro: "", accountNumber: "ASC-884120", licenseNumber: "ASC-BAR-4417-" + yy(38),
            startDate: d(38 - 365), renewalDate: d(38), annualFee: 2480, autoRenew: false, pending: false,
            contactName: "Dana Whitfield", contactEmail: "dana@coppertap.example", contactPhone: "(503) 555-0142",
            notes: "Live bands Friday and Saturday. Rate based on 140 occupancy.",
            feeHistory: [
              { id: "demo-fh-01", year: yearOf(38) - 2, amount: 1980, kind: "paid", note: "Prior license year", recordedAt: 1700000000001 },
              { id: "demo-fh-02", year: yearOf(38) - 1, amount: 2480, kind: "paid", note: "Last license year", recordedAt: 1700000000002 },
              { id: "demo-fh-03", year: yearOf(38), amount: 2930, kind: "quote", note: "Renewal quote received", recordedAt: 1700000000003 }
            ]
          },
          {
            id: "demo-copper-bmi", pro: "BMI", customPro: "", accountNumber: "BMI-5521903", licenseNumber: "BMI-LIC-20931",
            startDate: d(214 - 365), renewalDate: d(214), annualFee: 1920, autoRenew: true, pending: false,
            contactName: "BMI Licensing", contactEmail: "licensing@bmi.example", contactPhone: "(800) 555-0101",
            notes: "Auto-renews annually.",
            feeHistory: [
              { id: "demo-fh-04", year: yearOf(214) - 1, amount: 1920, kind: "paid", note: "Last license year", recordedAt: 1700000000004 }
            ]
          },
          {
            id: "demo-copper-sesac", pro: "SESAC", customPro: "", accountNumber: "SES-3391", licenseNumber: "SESAC-77210",
            startDate: d(-17 - 365), renewalDate: d(-17), annualFee: 1410, autoRenew: false, pending: false,
            contactName: "", contactEmail: "", contactPhone: "",
            notes: "Renewal invoice received. Not yet paid.",
            feeHistory: [
              { id: "demo-fh-05", year: yearOf(-17), amount: 1410, kind: "paid", note: "License year that just ended", recordedAt: 1700000000005 }
            ]
          }
        ]
      },
      {
        id: "demo-harbor-grille", name: "Harbor Grille", address: "44 Bayfront Way, Portland, OR",
        type: "Restaurant", musicType: "Background", capacity: 210,
        licenses: [
          {
            id: "demo-harbor-ascap", pro: "ASCAP", customPro: "", accountNumber: "ASC-221904", licenseNumber: "ASC-RES-8802-" + yy(150),
            startDate: d(150 - 365), renewalDate: d(150), annualFee: 2870, autoRenew: true, pending: false,
            contactName: "Maria Cordero", contactEmail: "maria@harborgrille.example", contactPhone: "(503) 555-0177",
            notes: "Dining room and patio speakers.",
            feeHistory: [
              { id: "demo-fh-06", year: yearOf(150) - 1, amount: 2870, kind: "paid", note: "Last license year", recordedAt: 1700000000006 },
              { id: "demo-fh-07", year: yearOf(150), amount: 3260, kind: "quote", note: "Renewal quote", recordedAt: 1700000000007 }
            ]
          },
          {
            id: "demo-harbor-bmi", pro: "BMI", customPro: "", accountNumber: "BMI-1187742", licenseNumber: "BMI-LIC-55108",
            startDate: d(96 - 365), renewalDate: d(96), annualFee: 2890, autoRenew: true, pending: false,
            contactName: "", contactEmail: "", contactPhone: "",
            notes: "",
            feeHistory: [
              { id: "demo-fh-08", year: yearOf(96) - 1, amount: 2890, kind: "paid", note: "Last license year", recordedAt: 1700000000008 }
            ]
          },
          {
            id: "demo-harbor-gmr", pro: "GMR", customPro: "", accountNumber: "GMR-AP-4471", licenseNumber: "",
            startDate: "", renewalDate: "", annualFee: 640, autoRenew: true, pending: true,
            contactName: "GMR Licensing", contactEmail: "", contactPhone: "",
            notes: "Application submitted. Awaiting license documents.",
            feeHistory: [
              { id: "demo-fh-09", year: yearOf(0) - 1, amount: 0, kind: "paid", note: "Temporary waiver on file", recordedAt: 1700000000009 },
              { id: "demo-fh-10", year: yearOf(0), amount: 640, kind: "quote", note: "First annual quote", recordedAt: 1700000000010 }
            ]
          }
        ]
      },
      {
        id: "demo-southside-lounge", name: "Southside Lounge", address: "901 SE Division St, Portland, OR",
        type: "Lounge", musicType: "DJ", capacity: 95,
        licenses: [
          {
            id: "demo-southside-ascap", pro: "ASCAP", customPro: "", accountNumber: "ASC-660213", licenseNumber: "ASC-BAR-5290-" + yy(320),
            startDate: d(320 - 365), renewalDate: d(320), annualFee: 1840, autoRenew: true, pending: false,
            contactName: "", contactEmail: "", contactPhone: "",
            notes: "DJ booth plus recorded music.",
            feeHistory: [
              { id: "demo-fh-11", year: yearOf(320) - 1, amount: 1840, kind: "paid", note: "Last license year", recordedAt: 1700000000011 }
            ]
          },
          {
            id: "demo-southside-sesac", pro: "SESAC", customPro: "", accountNumber: "SES-9904", licenseNumber: "SESAC-88130",
            startDate: d(12 - 365), renewalDate: d(12), annualFee: 1120, autoRenew: false, pending: false,
            contactName: "", contactEmail: "", contactPhone: "",
            notes: "",
            feeHistory: [
              { id: "demo-fh-12", year: yearOf(12) - 2, amount: 1160, kind: "paid", note: "Prior license year", recordedAt: 1700000000012 },
              { id: "demo-fh-13", year: yearOf(12) - 1, amount: 1120, kind: "paid", note: "Last license year", recordedAt: 1700000000013 }
            ]
          },
          {
            id: "demo-southside-bmi", pro: "BMI", customPro: "", accountNumber: "BMI-7751302", licenseNumber: "BMI-LIC-60217",
            startDate: d(52 - 365), renewalDate: d(52), annualFee: 980, autoRenew: true, pending: false,
            contactName: "", contactEmail: "", contactPhone: "",
            notes: "",
            feeHistory: [
              { id: "demo-fh-14", year: yearOf(52) - 1, amount: 980, kind: "paid", note: "Last license year", recordedAt: 1700000000014 },
              { id: "demo-fh-15", year: yearOf(52), amount: 1040, kind: "quote", note: "Renewal quote", recordedAt: 1700000000015 }
            ]
          }
        ]
      }
    ];
  }

  /* ------------------------------------------------------------------ */
  /* 8. State and storage                                                */
  /* ------------------------------------------------------------------ */

  var state = {
    data: [],
    demoMode: true,
    demoDirty: false,
    pro: { unlocked: false, key: "", verifiedAt: "" },
    terms: { acceptedAt: "", version: "" },
    revision: 0,
    meta: { lastBackupAt: "", dirtySinceBackup: false },
    storageError: null,
    conflict: false,
    activeTab: "dashboard",
    selectedRenewalIds: new Set(),
    proofVenueId: "",
    focusFeeId: null,
    editingVenueId: null,
    editingLicense: null,
    lastRenderedDay: ""
  };

  var persistRequested = false;

  /** Returns null (first visit), {failed:true, raw, errors} (stored data could not be read), or the saved register. */
  function loadStored() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw === null) return null;
      var parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        return { failed: true, raw: raw, errors: ["Saved data is not valid JSON."] };
      }
      var result = validateBackup(parsed);
      if (!result.ok) return { failed: true, raw: raw, errors: result.errors };
      var pro = isPlainObject(parsed.pro) ? parsed.pro : {};
      var meta = isPlainObject(parsed.meta) ? parsed.meta : {};
      var terms = isPlainObject(parsed.terms) ? parsed.terms : {};
      var proKey = typeof pro.key === "string" ? pro.key : "";
      // Pro only counts as unlocked when a verified key is actually stored with it.
      var proUnlocked = pro.unlocked === true && proKey.trim() !== "";
      return {
        venues: result.venues,
        pro: {
          unlocked: proUnlocked,
          key: proUnlocked ? proKey : "",
          verifiedAt: typeof pro.verifiedAt === "string" ? pro.verifiedAt : ""
        },
        terms: {
          acceptedAt: typeof terms.acceptedAt === "string" ? terms.acceptedAt : "",
          version: typeof terms.version === "string" ? terms.version : ""
        },
        revision: Number.isInteger(parsed.revision) ? parsed.revision : 0,
        meta: {
          lastBackupAt: typeof meta.lastBackupAt === "string" ? meta.lastBackupAt : "",
          dirtySinceBackup: meta.dirtySinceBackup === true
        }
      };
    } catch (err) {
      return { failed: true, raw: "", errors: [String(err && err.message ? err.message : err)] };
    }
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

  /**
   * Persists the register. Returns true on success (or in the unsaved sample sandbox).
   * Returns false when the browser refused the write, or when another tab saved first
   * (a conflict banner is shown in both cases so no success toast is displayed).
   */
  function save(options) {
    var opts = options || {};
    if (state.demoMode) {
      if (!opts.backup) state.demoDirty = true;
      return true;
    }
    if (state.storageError && !opts.force) return false;
    if (state.conflict) { showConflictBanner(); return false; }
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw !== null && !opts.force) {
        var existingRev = state.revision;
        try {
          var parsed = JSON.parse(raw);
          existingRev = Number.isInteger(parsed.revision) ? parsed.revision : 0;
        } catch (parseErr) { existingRev = state.revision; }
        if (existingRev !== state.revision) { showConflictBanner(); return false; }
      }
      var nextRevision = (state.revision || 0) + 1;
      var record = {
        app: "EncoreProof",
        schemaVersion: SCHEMA_VERSION,
        revision: nextRevision,
        savedAt: new Date().toISOString(),
        venues: state.data,
        pro: state.pro,
        terms: state.terms,
        meta: state.meta
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
      state.revision = nextRevision;
      var saveBanner = $("#save-banner");
      if (saveBanner) saveBanner.hidden = true;
      if (!persistRequested && window.navigator && navigator.storage && typeof navigator.storage.persist === "function") {
        persistRequested = true;
        try { navigator.storage.persist().catch(function () {}); } catch (e) { /* ignore */ }
      }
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
    state.revision = 0;
    state.meta = { lastBackupAt: "", dirtySinceBackup: false };
    state.terms = { acceptedAt: "", version: "" };

    var stored = loadStored();
    if (stored && stored.failed) {
      // Never overwrite or replace unreadable data: keep the raw copy and show a recovery notice.
      state.storageError = { raw: stored.raw, errors: stored.errors };
      state.data = [];
      state.demoMode = false;
      state.pro = { unlocked: false, key: "", verifiedAt: "" };
    } else if (stored) {
      state.data = stored.venues;
      state.pro = stored.pro;
      state.revision = stored.revision;
      state.meta = stored.meta;
      state.terms = stored.terms || { acceptedAt: "", version: "" };
      state.demoMode = false;
    } else {
      state.demoMode = true;
      state.data = buildDemoVenues(new Date());
      state.pro = { unlocked: false, key: "", verifiedAt: "" };
    }
    state.activeTab = "dashboard";
    state.selectedRenewalIds = new Set();
    state.proofVenueId = state.data.length ? state.data[0].id : "";
    state.focusFeeId = null;
  }

  /* ------------------------------------------------------------------ */
  /* 9. DOM helpers (text-only rendering, never HTML strings)            */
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
    toastTimer = window.setTimeout(function () { el.hidden = true; }, 3600);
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

  function statusBadge(status) {
    var cls = {
      active: "badge-active", expiring: "badge-expiring", expired: "badge-expired",
      confirm: "badge-confirm", upcoming: "badge-upcoming", pending: "badge-pending"
    }[status.code] || "badge-pending";
    return h("span", { class: "badge " + cls }, status.label);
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

  /* ------------------------------------------------------------------ */
  /* 10. Rendering — Dashboard                                           */
  /* ------------------------------------------------------------------ */

  function statCard(label, value, sub) {
    return h("div", { class: "stat-card" },
      h("div", { class: "stat-label" }, label),
      h("div", { class: "stat-value" }, value),
      sub ? h("div", { class: "stat-sub" }, sub) : null
    );
  }

  function renderAttention() {
    var wrap = $("#dashboard-attention");
    wrap.replaceChildren();

    var items = collectItems(state.data).map(function (item) {
      return { venue: item.venue, license: item.license, status: getLicenseStatus(item.license) };
    });
    var flagged = items.filter(function (it) {
      return it.status.code === "expiring" || it.status.code === "expired" || it.status.code === "confirm";
    }).sort(function (a, b) { return a.status.days - b.status.days; });
    var sharp = items.filter(function (it) { var c = computeFeeChange(it.license.feeHistory); return !!(c && c.sharp); });

    if (!flagged.length && !sharp.length) return;

    if (sharp.length) {
      wrap.appendChild(h("div", { class: "sharp-note" },
        h("span", null, sharp.length + " " + (sharp.length === 1 ? "license" : "licenses") + " increased " + Number(CFG.sharpIncreasePct) + "% or more versus the prior year."),
        h("button", { class: "btn-link", type: "button", "data-goto-tab": "fees" }, "Review fee changes")
      ));
    }

    if (flagged.length) {
      var box = h("div", { class: "attention" });
      box.appendChild(h("div", { class: "attention-head" },
        h("h2", null, "Needs attention"),
        h("button", { class: "btn-link", type: "button", "data-goto-tab": "renewals" }, "Open renewal calendar")
      ));
      flagged.slice(0, 8).forEach(function (it) {
        box.appendChild(h("div", { class: "attention-row" },
          statusBadge(it.status),
          h("div", { class: "a-main" },
            h("strong", null, it.venue.name || "Untitled venue"),
            h("div", { class: "a-meta" }, proLabel(it.license) + (it.license.licenseNumber ? "  #" + it.license.licenseNumber : "") + "  |  renews " + formatDate(it.license.renewalDate))
          ),
          h("div", { class: "a-count" }, countdownText(it.status)),
          h("div", { class: "a-fee" }, formatMoney(it.license.annualFee))
        ));
      });
      if (flagged.length > 8) {
        box.appendChild(h("div", { class: "attention-row" },
          h("div", { class: "a-main muted" }, "+" + (flagged.length - 8) + " more in the renewal calendar")
        ));
      }
      wrap.appendChild(box);
    }
  }

  function buildVenueCard(venue) {
    var licenses = venue.licenses || [];
    var card = h("article", { class: "venue-card", "data-venue-card": venue.id });

    var metaParts = [];
    if (venue.address) metaParts.push(venue.address);
    var countParts = [];
    if (venue.capacity) countParts.push(venue.capacity + " capacity");

    var head = h("div", { class: "venue-head" },
      h("div", null,
        h("div", { class: "venue-title" },
          h("span", null, venue.name || "Untitled venue"),
          h("span", { class: "pill" }, venue.type || "Venue"),
          h("span", { class: "pill" }, venue.musicType || "Music")
        ),
        metaParts.length ? h("p", { class: "venue-meta" }, metaParts.join("")) : null,
        countParts.length ? h("p", { class: "venue-meta" }, countParts[0]) : null
      ),
      h("div", { class: "venue-actions" },
        h("button", { class: "btn btn-sm", type: "button", "data-action": "add-license", "data-venue-id": venue.id }, "Add license"),
        h("button", { class: "btn btn-sm", type: "button", "data-action": "proof-venue", "data-venue-id": venue.id }, "Coverage sheet"),
        h("button", { class: "btn-link", type: "button", "data-action": "edit-venue", "data-venue-id": venue.id }, "Edit"),
        h("button", { class: "btn-link danger", type: "button", "data-action": "delete-venue", "data-venue-id": venue.id }, "Delete")
      )
    );
    card.appendChild(head);

    if (!licenses.length) {
      card.appendChild(h("div", { class: "venue-empty" }, "No music licenses recorded for this venue yet. Use Add license to enter ASCAP, BMI, SESAC, GMR or a custom licensing organization."));
      return card;
    }

    var list = h("div", { class: "license-list" });
    var inForceCount = 0;
    var annualTotal = 0;

    licenses.forEach(function (license) {
      var status = getLicenseStatus(license);
      if (status.code === "active" || status.code === "expiring") inForceCount += 1;
      annualTotal += Number(license.annualFee) || 0;

      var subText;
      if (status.code === "pending") subText = license.renewalDate ? "Not issued yet. Renewal date on record: " + formatDate(license.renewalDate) : "Renewal date not set";
      else if (status.code === "upcoming") subText = "Coverage starts " + formatDate(license.startDate) + ", renews " + formatDate(license.renewalDate);
      else subText = "Renews " + formatDate(license.renewalDate);

      var countText = status.code === "pending" ? (license.renewalDate ? "Not issued yet" : "No date") : countdownText(status);
      var countCls = status.code === "expired" || status.code === "confirm" ? " is-expired" : status.code === "expiring" ? " is-expiring" : "";

      var sub = h("div", { class: "license-sub" },
        subText,
        " ",
        h("span", { class: "sep" }),
        license.autoRenew ? h("span", { class: "auto" }, "Auto-renews") : h("span", null, "Manual renewal")
      );

      list.appendChild(h("div", { class: "license-row", "data-license-row": license.id },
        h("div", { class: "license-main" },
          h("div", { class: "license-title" },
            h("span", null, proLabel(license)),
            license.licenseNumber ? h("span", { class: "license-number" }, "#" + license.licenseNumber) : null
          ),
          sub
        ),
        h("div", { class: "license-status" },
          statusBadge(status),
          h("span", { class: "countdown" + countCls }, countText)
        ),
        h("div", { class: "license-fee" }, formatMoney(license.annualFee), h("span", null, " /yr")),
        h("div", { class: "license-actions" },
          h("button", { class: "btn-link", type: "button", "data-action": "license-history", "data-venue-id": venue.id, "data-license-id": license.id }, "History"),
          h("button", { class: "btn-link", type: "button", "data-action": "edit-license", "data-venue-id": venue.id, "data-license-id": license.id }, "Edit"),
          h("button", { class: "btn-link danger", type: "button", "data-action": "delete-license", "data-venue-id": venue.id, "data-license-id": license.id }, "Delete")
        )
      ));
    });
    card.appendChild(list);

    card.appendChild(h("div", { class: "venue-foot" },
      h("span", null, "Annual total ", h("strong", null, formatMoney(annualTotal))),
      h("span", null, inForceCount + " in force of " + licenses.length + " recorded")
    ));
    return card;
  }

  function renderDashboard() {
    var summary = summarizeGroup(state.data, new Date());
    var stats = $("#stats-grid");
    stats.replaceChildren();

    var intro = $("#dashboard-intro");
    if (intro) intro.hidden = !state.demoMode;

    var planNote;
    if (state.demoMode) planNote = "Sample venues, not saved";
    else if (state.pro.unlocked) planNote = "Up to " + MAX_VENUES + " venues on Pro";
    else planNote = summary.venueCount + " of " + CFG.freeVenueLimit + " used on Free plan";

    var statusBits = [summary.active + " active", summary.expiring + " expiring soon", (summary.expired + summary.confirm) + " expired"];
    if (summary.upcoming) statusBits.push(summary.upcoming + " not started");
    statusBits.push(summary.pending + " pending");

    stats.appendChild(statCard("Venues", String(summary.venueCount), planNote));
    stats.appendChild(statCard("Music licenses", String(summary.licenseCount), statusBits.join(", ")));
    stats.appendChild(statCard("Due within " + CFG.expiringWindowDays + " days", String(summary.expiring),
      summary.expiring ? formatMoney(summary.dueSoonFees) + " in renewals" : "No renewals due"));
    stats.appendChild(statCard("Annual fees on record", formatMoney(summary.annualTotal),
      "In force " + formatMoney(summary.inForceFees) + ", expired or pending " + formatMoney(summary.notInForceFees)));

    renderAttention();

    var body = $("#dashboard-body");
    body.replaceChildren();

    if (state.storageError) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "We couldn't open your saved register"),
        h("p", null, "Nothing was deleted. The saved data is still in this browser but it could not be read. Download the raw copy and send it to support, or start fresh (which replaces the unreadable copy)."),
        h("div", { class: "button-row center-row" },
          h("button", { class: "btn btn-primary", type: "button", id: "btn-recovery-raw" }, "Download raw data"),
          h("button", { class: "btn btn-danger", type: "button", id: "btn-recovery-fresh" }, "Start fresh")
        )
      ));
      return;
    }

    if (!state.demoMode && !state.pro.unlocked && state.data.length > Number(CFG.freeVenueLimit)) {
      body.appendChild(h("div", { class: "notice notice-warn" },
        "Your register has " + state.data.length + " venues, more than the Free plan's " + CFG.freeVenueLimit + ". Existing records stay viewable, editable and exportable; adding another venue needs Pro."
      ));
    }

    body.appendChild(h("div", { class: "section-head" },
      h("h2", null, "Venues and licenses"),
      h("span", { class: "muted" }, state.data.length ? state.data.length + " venue" + (state.data.length === 1 ? "" : "s") : "")
    ));

    if (!state.data.length) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "No venues yet"),
        h("p", null, "Add your first venue, then record each PRO license that covers it. Everything stays in this browser."),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-venue" }, "Add your first venue")
      ));
      return;
    }

    state.data.forEach(function (venue) { body.appendChild(buildVenueCard(venue)); });
  }

  /* ------------------------------------------------------------------ */
  /* 11. Rendering — Renewals                                            */
  /* ------------------------------------------------------------------ */

  function selectDatedItems() {
    return collectItems(state.data)
      .filter(function (it) { return getLicenseStatus(it.license).days !== null; })
      .sort(function (a, b) {
        var diff = parseISODate(a.license.renewalDate) - parseISODate(b.license.renewalDate);
        if (diff !== 0) return diff;
        var byVenue = String(a.venue.name).localeCompare(String(b.venue.name));
        if (byVenue !== 0) return byVenue;
        return proLabel(a.license).localeCompare(proLabel(b.license));
      });
  }

  function renewRow(item) {
    var status = getLicenseStatus(item.license);
    var id = item.license.id;
    var checkbox = h("input", { type: "checkbox", "data-renew-id": id, "aria-label": "Select " + proLabel(item.license) + " renewal for " + (item.venue.name || "venue") });
    if (state.selectedRenewalIds.has(id)) checkbox.checked = true;
    return h("label", { class: "renew-row", "data-renew-row": id },
      checkbox,
      h("span", { class: "renew-date" }, formatDate(item.license.renewalDate), h("span", { class: "renew-count-mobile" }, "  /  " + countdownText(status))),
      h("span", { class: "renew-main" },
        h("strong", null, item.venue.name || "Untitled venue"),
        h("span", null, proLabel(item.license) + (item.license.licenseNumber ? "  #" + item.license.licenseNumber : ""))
      ),
      statusBadge(status),
      h("span", { class: "renew-count" }, countdownText(status)),
      h("span", { class: "renew-fee" }, formatMoney(item.license.annualFee))
    );
  }

  function renderRenewals() {
    var body = $("#renewals-body");
    body.replaceChildren();

    var dated = selectDatedItems();
    var all = collectItems(state.data);
    var pending = all.filter(function (it) { return getLicenseStatus(it.license).days === null; })
      .sort(function (a, b) { return String(a.venue.name).localeCompare(String(b.venue.name)); });

    // prune selection to existing dated ids
    var datedIds = new Set(dated.map(function (it) { return it.license.id; }));
    state.selectedRenewalIds.forEach(function (id) { if (!datedIds.has(id)) state.selectedRenewalIds.delete(id); });

    if (!state.data.length) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "Nothing to schedule yet"),
        h("p", null, "Add a venue and its music licenses on the Home tab, then renewal dates will appear here with reminders you can export."),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-venue" }, "Add a venue")
      ));
      updateRenewSelectionUI();
      return;
    }

    var detailsPref = false;
    var prevDetails = $("#chk-ics-details");
    if (prevDetails) detailsPref = prevDetails.checked;

    body.appendChild(h("div", { class: "renew-toolbar" },
      h("div", { class: "toolbar-checks" },
        h("label", { class: "checkline", for: "renew-select-all" },
          h("input", { type: "checkbox", id: "renew-select-all", disabled: dated.length === 0 }),
          h("span", null, "Select all dated renewals")
        ),
        h("label", { class: "checkline", for: "chk-ics-details" },
          h("input", { type: "checkbox", id: "chk-ics-details" }),
          h("span", null, "Include account and contact details in calendar descriptions")
        )
      ),
      h("span", { class: "toolbar-note" }, dated.length + " dated, " + pending.length + " pending. Exports add reminders 60, 30 and 7 days before each date; Export all leaves out overdue renewals. Some calendar apps ignore imported alerts, so check one event after importing.")
    ));
    var detailsBox = $("#chk-ics-details");
    if (detailsBox) detailsBox.checked = detailsPref;

    var overdue = dated.filter(function (it) { return getLicenseStatus(it.license).days < 0; });
    var soon = dated.filter(function (it) { var d = getLicenseStatus(it.license).days; return d >= 0 && d <= Number(CFG.expiringWindowDays); });
    var later = dated.filter(function (it) { return getLicenseStatus(it.license).days > Number(CFG.expiringWindowDays); });

    function group(title, items) {
      if (!items.length) return;
      var list = h("div", { class: "renew-list" });
      items.forEach(function (it) { list.appendChild(renewRow(it)); });
      body.appendChild(h("section", { class: "renew-group" },
        h("div", { class: "renew-group-title" }, title + " (" + items.length + ")"),
        list
      ));
    }

    group("Overdue", overdue);
    group("Next " + CFG.expiringWindowDays + " days", soon);
    group("Later", later);

    if (pending.length) {
      var plist = h("div", { class: "renew-list" });
      pending.forEach(function (it) {
        var status = getLicenseStatus(it.license);
        plist.appendChild(h("div", { class: "renew-row is-pending" },
          h("span", { class: "renew-date" }, it.license.renewalDate ? formatDate(it.license.renewalDate) : "No date"),
          h("span", { class: "renew-main" },
            h("strong", null, it.venue.name || "Untitled venue"),
            h("span", null, proLabel(it.license) + (it.license.licenseNumber ? "  #" + it.license.licenseNumber : ""))
          ),
          statusBadge(status),
          h("span", { class: "renew-count" }, "No date"),
          h("span", { class: "renew-fee" }, formatMoney(it.license.annualFee))
        ));
      });
      body.appendChild(h("section", { class: "renew-group" },
        h("div", { class: "renew-group-title" }, "Pending date (" + pending.length + ")"),
        plist
      ));
    }

    if (!dated.length && !pending.length) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "No licenses recorded yet"),
        h("p", null, "Add music licenses to your venues and their renewal dates will be listed here."),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-venue" }, "Add a venue")
      ));
    }

    updateRenewSelectionUI();
  }

  function updateRenewSelectionUI() {
    var dated = selectDatedItems();
    var count = dated.filter(function (it) { return state.selectedRenewalIds.has(it.license.id); }).length;
    var btn = $("#btn-ics-selected");
    if (btn) {
      btn.disabled = count === 0;
      btn.textContent = "Export selected (" + count + ")";
    }
    var all = $("#renew-select-all");
    if (all) {
      all.checked = dated.length > 0 && count === dated.length;
      all.indeterminate = count > 0 && count < dated.length;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 12. Rendering — Fee Changes                                         */
  /* ------------------------------------------------------------------ */

  function buildFeeCard(venue, license) {
    var sorted = sortFeeHistory(license.feeHistory);
    var summaries = feeYearSummaries(sorted);
    var latestChange = computeFeeChange(sorted);

    var changeNode;
    if (latestChange) {
      var cls = latestChange.delta > 0 ? "delta-up" : latestChange.delta < 0 ? "delta-down" : "delta-flat";
      var gapNote = latestChange.yearGap > 1 ? " over " + latestChange.yearGap + " years" : "";
      changeNode = h("div", { class: "fee-change-line" },
        h("span", null, latestChange.prevYear + " to " + latestChange.curYear + ":"),
        h("span", { class: cls }, formatSignedMoney(latestChange.delta) + " (" + formatPct(latestChange.pct) + ")" + gapNote),
        latestChange.sharp ? h("span", { class: "badge badge-sharp" }, "Sharp increase") : null,
        latestChange.negotiated !== null && latestChange.negotiated !== undefined
          ? h("span", { class: "negotiated" }, "Negotiated " + formatSignedMoney(latestChange.negotiated) + " vs quote")
          : null
      );
    } else {
      changeNode = h("div", { class: "fee-change-line delta-flat" },
        h("span", null, sorted.length === 0 ? "No fee history recorded yet." : "Add a prior-year amount or a renewal quote to compare.")
      );
    }

    var card = h("section", { class: "fee-card" + (state.focusFeeId === license.id ? " is-focus" : ""), id: "fee-card-" + license.id, "data-fee-card": license.id },
      h("div", { class: "fee-head" },
        h("div", null,
          h("div", { class: "fee-title" }, proLabel(license) + " ", h("span", { class: "muted" }, "at " + (venue.name || "Untitled venue"))),
          h("div", { class: "fee-sub" }, (license.licenseNumber ? "License #" + license.licenseNumber + "  |  " : "") + "Current annual fee " + formatMoney(license.annualFee))
        ),
        changeNode
      )
    );

    if (sorted.length) {
      var tbody = h("tbody");
      sorted.forEach(function (entry) {
        var changeCell;
        var ch = changeAgainstPriorYear(entry, summaries);
        if (!ch) {
          changeCell = h("td", { class: "num delta-flat" }, "—");
        } else {
          var cls = ch.delta > 0 ? "delta-up" : ch.delta < 0 ? "delta-down" : "delta-flat";
          var label = ch.pct === null
            ? formatSignedMoney(ch.delta) + " (n/a, prior $0)"
            : formatSignedMoney(ch.delta) + " (" + formatPct(ch.pct) + ")";
          changeCell = h("td", { class: "num " + cls }, label, ch.sharp ? h("span", { class: "badge badge-sharp badge-inline" }, "Sharp") : null);
        }
        tbody.appendChild(h("tr", { "data-fee-entry": entry.id },
          h("td", { class: "col-year" }, String(entry.year)),
          h("td", null, entry.kind === "quote" ? "Quote" : "Paid"),
          h("td", { class: "num" }, formatMoney(entry.amount)),
          changeCell,
          h("td", { class: "fee-note-cell" }, entry.note || ""),
          h("td", { class: "num" },
            h("button", {
              class: "btn-link danger", type: "button", "data-action": "remove-fee",
              "data-venue-id": venue.id, "data-license-id": license.id, "data-fee-id": entry.id,
              "aria-label": "Remove " + entry.year + " fee entry"
            }, "Remove")
          )
        ));
      });

      card.appendChild(h("div", { class: "table-wrap" },
        h("table", { class: "fee-table" },
          h("thead", null,
            h("tr", null,
              h("th", null, "Year"),
              h("th", null, "Type"),
              h("th", { class: "num" }, "Amount"),
              h("th", { class: "num" }, "Change vs prior year"),
              h("th", null, "Note"),
              h("th", null, "")
            )
          ),
          tbody
        )
      ));
    }

    var latestSummary = summaries.length ? summaries[summaries.length - 1] : null;
    var defaultYear = latestSummary ? latestSummary.year + 1 : new Date().getFullYear();
    var defaultKind = latestSummary && latestSummary.paid && !latestSummary.quote ? "quote" : "paid";

    var form = h("form", { class: "fee-form", "data-venue-id": venue.id, "data-license-id": license.id, novalidate: true },
      h("div", { class: "field f-year" },
        h("label", { for: "fee-year-" + license.id }, "Year"),
        h("input", { id: "fee-year-" + license.id, name: "year", type: "number", min: "1990", max: "2200", step: "1", value: String(defaultYear), inputmode: "numeric" })
      ),
      h("div", { class: "field f-amount" },
        h("label", { for: "fee-amount-" + license.id }, "Amount ($)"),
        h("input", { id: "fee-amount-" + license.id, name: "amount", type: "number", min: "0", step: "0.01", value: license.annualFee ? String(license.annualFee) : "", placeholder: "0.00", inputmode: "decimal" })
      ),
      h("div", { class: "field f-kind" },
        h("label", { for: "fee-kind-" + license.id }, "Type"),
        h("select", { id: "fee-kind-" + license.id, name: "kind" },
          h("option", { value: "paid", selected: defaultKind === "paid" }, "Paid"),
          h("option", { value: "quote", selected: defaultKind === "quote" }, "Renewal quote")
        )
      ),
      h("div", { class: "field f-note" },
        h("label", { for: "fee-note-" + license.id }, "Note"),
        h("input", { id: "fee-note-" + license.id, name: "note", type: "text", maxlength: "160", placeholder: "e.g. 2027 renewal quote, rep call", autocomplete: "off" })
      ),
      h("button", { class: "btn btn-sm btn-primary", type: "submit" }, "Add entry")
    );

    card.appendChild(form);
    return card;
  }

  function renderFees() {
    var summaryEl = $("#fees-summary");
    var body = $("#fees-body");
    summaryEl.replaceChildren();
    body.replaceChildren();

    var s = summarizeGroup(state.data, new Date());

    summaryEl.appendChild(h("div", { class: "fee-summary-row" },
      statCard("Annual fees on record", formatMoney(s.annualTotal), "In force " + formatMoney(s.inForceFees) + ", expired or pending " + formatMoney(s.notInForceFees)),
      statCard("Sharp increases", String(s.sharpCount), "Licenses up " + Number(CFG.sharpIncreasePct) + "% or more vs the prior year"),
      statCard("Renewal quotes on file", String(s.quoteCount), "Quotes recorded against past payments")
    ));

    if (!state.data.length) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "No fee history yet"),
        h("p", null, "Add a venue and its music licenses, then record what you paid last year and the quote for this year."),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-venue" }, "Add a venue")
      ));
      return;
    }

    var anyLicense = false;
    state.data.forEach(function (venue) {
      var licenses = venue.licenses || [];
      if (!licenses.length) {
        body.appendChild(h("h2", { class: "fee-venue-title" }, venue.name || "Untitled venue", h("span", { class: "muted" }, "no licenses recorded")));
        return;
      }
      anyLicense = true;
      body.appendChild(h("h2", { class: "fee-venue-title" }, venue.name || "Untitled venue",
        h("span", { class: "muted" }, licenses.length + " license" + (licenses.length === 1 ? "" : "s"))));
      licenses.forEach(function (license) { body.appendChild(buildFeeCard(venue, license)); });
    });

    if (!anyLicense) {
      body.appendChild(h("div", { class: "empty-state" },
        h("h2", null, "No licenses to compare yet"),
        h("p", null, "Add a music license to a venue on the Home tab first."),
        h("button", { class: "btn btn-primary", type: "button", "data-goto-tab": "dashboard" }, "Go to Home")
      ));
    }
  }

  /* ------------------------------------------------------------------ */
  /* 13. Rendering — Proof of Coverage                                   */
  /* ------------------------------------------------------------------ */

  function proofOptions() {
    var accountsEl = $("#chk-proof-accounts");
    var feesEl = $("#chk-proof-fees");
    return {
      showAccounts: accountsEl ? accountsEl.checked : true,
      showFees: feesEl ? feesEl.checked : true
    };
  }

  function buildProofSheet(venue, now, options) {
    var opts = options || {};
    var showAccounts = opts.showAccounts !== false;
    var showFees = opts.showFees !== false;
    var sample = opts.sample === true;

    var items = (venue.licenses || []).map(function (license) {
      return { license: license, status: getLicenseStatus(license, now) };
    });
    var inForce = items.filter(function (it) { return it.status.code === "active" || it.status.code === "expiring"; })
      .sort(function (a, b) {
        var p = proLabel(a.license).localeCompare(proLabel(b.license));
        if (p !== 0) return p;
        return String(a.license.renewalDate).localeCompare(String(b.license.renewalDate));
      });
    var notInForce = items.filter(function (it) { return it.status.code !== "active" && it.status.code !== "expiring"; });
    var total = 0;
    inForce.forEach(function (it) { total += Number(it.license.annualFee) || 0; });

    var sheet = h("article", { class: "proof-sheet" + (sample ? " is-sample" : ""), "data-proof-sheet": venue.id });

    if (sample) {
      sheet.appendChild(h("div", { class: "sheet-sample-banner" }, "SAMPLE — NOT A REAL LICENSE RECORD"));
    }

    sheet.appendChild(h("header", { class: "sheet-head" },
      h("div", null,
        h("div", { class: "sheet-brand" }, "EncoreProof"),
        h("div", { class: "sheet-kicker" }, "Proof of Coverage"),
        h("h1", { class: "sheet-venue" }, venue.name || "Untitled venue"),
        venue.address ? h("div", { class: "sheet-address" }, venue.address) : null,
        h("div", { class: "sheet-selfreported" }, "Self-reported by the venue. Not issued or verified by any performing rights organization.")
      ),
      h("div", { class: "sheet-issued" },
        h("span", null, "Prepared on"),
        h("strong", null, formatDate(todayISO(now)))
      )
    ));

    sheet.appendChild(h("section", { class: "sheet-facts" },
      h("div", null, h("span", null, "Venue type"), h("strong", null, venue.type || "—")),
      h("div", null, h("span", null, "Music use"), h("strong", null, venue.musicType || "—")),
      h("div", null, h("span", null, "Capacity"), h("strong", null, venue.capacity ? String(venue.capacity) : "—")),
      h("div", null, h("span", null, "Licenses in force"), h("strong", null, String(inForce.length)))
    ));

    sheet.appendChild(h("h2", { class: "sheet-section-title" }, "Licenses currently in force"));

    if (inForce.length) {
      var tbody = h("tbody");
      inForce.forEach(function (it) {
        var l = it.license;
        var period = l.startDate ? formatDate(l.startDate) + " to " + formatDate(l.renewalDate) : "Until " + formatDate(l.renewalDate);
        tbody.appendChild(h("tr", null,
          h("td", { class: "sheet-pro" }, proLabel(l)),
          h("td", { class: "sheet-mono" }, l.licenseNumber || "—"),
          showAccounts ? h("td", { class: "sheet-mono" }, l.accountNumber || "—") : null,
          h("td", null, period),
          h("td", null, it.status.label),
          showFees ? h("td", { class: "num" }, formatMoney(l.annualFee)) : null
        ));
      });
      var headCells = [h("th", null, "PRO"), h("th", null, "License number")];
      if (showAccounts) headCells.push(h("th", null, "Account number"));
      headCells.push(h("th", null, "Coverage period"), h("th", null, "Status"));
      if (showFees) headCells.push(h("th", { class: "num" }, "Annual fee"));
      var footCells = [h("td", { colspan: String(showFees ? 5 : 4) }, "Total annual fees in force")];
      if (showFees) footCells.push(h("td", { class: "num" }, formatMoney(total)));
      sheet.appendChild(h("div", { class: "sheet-table-wrap" },
        h("table", { class: "sheet-table" },
          h("thead", null, h("tr", null, headCells)),
          tbody,
          h("tfoot", null, h("tr", null, footCells))
        )
      ));
    } else {
      sheet.appendChild(h("p", { class: "sheet-empty" }, "No licenses are currently in force in this register."));
    }

    if (notInForce.length) {
      var excluded = notInForce.map(function (it) {
        var extra = "";
        if (it.status.code === "expired" || it.status.code === "confirm") {
          if (it.license.renewalDate) extra = ", renewal date " + formatDate(it.license.renewalDate);
        } else if (it.status.code === "upcoming") {
          extra = ", starts " + formatDate(it.license.startDate);
        } else if (it.license.renewalDate) {
          extra = ", date on record " + formatDate(it.license.renewalDate);
        }
        return proLabel(it.license) + " (" + it.status.label + extra + ")";
      }).join("; ");
      sheet.appendChild(h("p", { class: "sheet-note" }, "Not in force and excluded from the table above: " + excluded + "."));
    }

    var recordedPros = {};
    items.forEach(function (it) { recordedPros[proLabel(it.license)] = true; });
    var missingPros = ["ASCAP", "BMI", "SESAC", "GMR"].filter(function (pro) { return !recordedPros[pro]; });
    if (missingPros.length) {
      sheet.appendChild(h("p", { class: "sheet-note" }, "No record in this register for: " + missingPros.join(", ") + "."));
    }

    sheet.appendChild(h("section", { class: "sheet-disclaimer" },
      h("p", null,
        h("strong", null, "Not legal advice. "),
        "This page is an organizational tracking record prepared from this venue's own license register. It is not a certificate issued by any performing rights organization and does not independently verify coverage. Confirm current license terms and requirements directly with ASCAP, BMI, SESAC, or GMR."
      )
    ));

    sheet.appendChild(h("footer", { class: "sheet-sign" },
      h("div", null, "Prepared by ______________________________"),
      h("div", null, "Date ______________________________")
    ));

    return sheet;
  }

  function renderProof() {
    var select = $("#proof-select");
    var preview = $("#proof-preview");
    var printBtn = $("#btn-print-proof");
    var printRoot = $("#print-root");
    select.replaceChildren();

    if (!state.data.length) {
      select.disabled = true;
      printBtn.disabled = true;
      preview.replaceChildren(h("div", { class: "empty-state" },
        h("h2", null, "No venue to print"),
        h("p", null, "Add a venue and its music licenses first. The coverage summary is generated from your register."),
        h("button", { class: "btn btn-primary", type: "button", "data-action": "add-venue" }, "Add a venue")
      ));
      printRoot.replaceChildren();
      return;
    }

    select.disabled = false;
    printBtn.disabled = false;

    var venue = state.data.filter(function (v) { return v.id === state.proofVenueId; })[0];
    if (!venue) { venue = state.data[0]; state.proofVenueId = venue.id; }

    state.data.forEach(function (v) {
      select.appendChild(h("option", { value: v.id, selected: v.id === venue.id }, v.name || "Untitled venue"));
    });
    select.value = venue.id;

    var options = proofOptions();
    options.sample = state.demoMode;
    var sheet = buildProofSheet(venue, new Date(), options);
    preview.replaceChildren(sheet);
    printRoot.replaceChildren(sheet.cloneNode(true));
  }

  /* ------------------------------------------------------------------ */
  /* 14. Global render                                                   */
  /* ------------------------------------------------------------------ */

  function dateChanged() {
    var today = todayISO();
    if (state.lastRenderedDay && state.lastRenderedDay !== today) return true;
    state.lastRenderedDay = today;
    return false;
  }

  function renderBanners() {
    var saveBanner = $("#save-banner");
    if (saveBanner && state.demoMode) saveBanner.hidden = true;
    var conflictBanner = $("#conflict-banner");
    if (conflictBanner) conflictBanner.hidden = !state.conflict;
    var storageBanner = $("#storage-error-banner");
    if (storageBanner) storageBanner.hidden = !state.storageError;

    var termsBanner = $("#terms-banner");
    if (termsBanner) termsBanner.hidden = !(!state.demoMode && !state.storageError && !termsAccepted() && state.data.length > 0);

    var reminder = $("#backup-reminder");
    if (reminder) {
      var needs = false;
      if (!state.demoMode && !state.storageError && state.data.length > 0) {
        var last = state.meta.lastBackupAt ? Date.parse(state.meta.lastBackupAt) : NaN;
        if (!isFinite(last)) needs = true;
        else if (state.meta.dirtySinceBackup && (Date.now() - last) > 14 * DAY_MS) needs = true;
      }
      reminder.hidden = !needs;
    }
  }

  function render() {
    var pill = $("#plan-pill");
    pill.textContent = state.demoMode ? "Demo data" : (state.pro.unlocked ? "Pro" : "Free plan");
    pill.className = "plan-pill" + (state.demoMode ? " is-demo" : state.pro.unlocked ? " is-pro" : "");
    pill.title = "Current plan on this browser";

    var banner = $("#demo-banner");
    if (banner) banner.hidden = !state.demoMode;

    var acceptBtn = $("#btn-terms-accept");
    if (acceptBtn) acceptBtn.hidden = termsAccepted();

    renderBanners();

    document.body.classList.toggle("print-proof-ready", state.activeTab === "proof");

    $$(".tab").forEach(function (btn) {
      btn.setAttribute("aria-selected", btn.dataset.tab === state.activeTab ? "true" : "false");
    });
    $$(".tab-panel").forEach(function (panel) {
      panel.hidden = panel.id !== "panel-" + state.activeTab;
    });

    dateChanged();
    renderDashboard();
    renderRenewals();
    renderFees();
    renderProof();
  }

  function rerender() {
    var y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  function switchTab(tab) {
    state.activeTab = tab;
    if (tab !== "fees") state.focusFeeId = null;
    render();
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------------ */
  /* 15. Modals                                                          */
  /* ------------------------------------------------------------------ */

  var modalFocusStack = [];

  function openModal(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var prev = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    modalFocusStack.push(prev);
    el.hidden = false;
    // Move keyboard focus into the dialog that just opened (its heading area / first control).
    var target = el.querySelector("[data-close-modal]") || el.querySelector("button, input, select, textarea, a[href]");
    if (target) { try { target.focus(); } catch (e) { /* ignore */ } }
  }

  function closeModal(id) {
    var el = document.getElementById(id);
    if (!el || el.hidden) return;
    el.hidden = true;
    var back = modalFocusStack.length ? modalFocusStack.pop() : null;
    if (back && document.body.contains(back)) {
      try { back.focus(); } catch (e) { /* ignore */ }
    }
  }

  function hideAllModals() {
    $$(".modal-overlay").forEach(function (ov) { if (!ov.hidden) closeModal(ov.id); });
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
    var wrap = $("#venue-terms-wrap");
    if (wrap) wrap.hidden = termsAccepted() || !!editing;
    var box = $("#venue-terms");
    if (box) box.checked = false;
  }

  /* ---- Venue modal ---- */

  function openVenueModal(venue) {
    state.editingVenueId = venue ? venue.id : null;
    $("#venue-modal-title").textContent = venue ? "Edit venue" : "Add venue";
    $("#venue-name").value = venue ? venue.name : "";
    $("#venue-address").value = venue ? venue.address : "";
    $("#venue-type").value = venue ? venue.type : "Bar";
    $("#venue-music").value = venue ? venue.musicType : "Background";
    $("#venue-capacity").value = venue && venue.capacity ? String(venue.capacity) : "";
    hideError("#venue-form-error");
    syncTermsCheckbox(!!venue);
    openModal("modal-venue");
    window.setTimeout(function () { $("#venue-name").focus(); }, 30);
  }

  /** True when this browser already holds a readable saved register behind the sample view. */
  function savedRegisterExists() {
    var stored = loadStored();
    return !!(stored && !stored.failed);
  }

  /**
   * Leave the sample sandbox. If this browser already holds a saved register it is reopened
   * (never overwritten with a blank one); unreadable saved data shows the recovery screen;
   * otherwise a new empty register starts.
   * Returns "restored" | "corrupt" | "blank".
   */
  function leaveDemo() {
    var stored = loadStored();
    if (stored && stored.failed) {
      state.demoMode = false;
      state.demoDirty = false;
      state.storageError = { raw: stored.raw, errors: stored.errors };
      state.data = [];
      state.pro = { unlocked: false, key: "", verifiedAt: "" };
      fillStorageErrorBanner();
      render();
      return "corrupt";
    }
    if (stored) {
      state.demoMode = false;
      state.demoDirty = false;
      state.storageError = null;
      state.conflict = false;
      state.data = stored.venues;
      state.pro = stored.pro;
      state.terms = stored.terms || { acceptedAt: "", version: "" };
      state.revision = stored.revision;
      state.meta = stored.meta;
      state.proofVenueId = state.data.length ? state.data[0].id : "";
      state.selectedRenewalIds = new Set();
      state.focusFeeId = null;
      fillStorageErrorBanner();
      render();
      return "restored";
    }
    state.demoMode = false;
    state.demoDirty = false;
    state.data = [];
    state.proofVenueId = "";
    state.selectedRenewalIds = new Set();
    state.focusFeeId = null;
    save();
    render();
    return "blank";
  }

  function handleAddVenue() {
    if (state.storageError) return;
    if (state.demoMode) {
      if (savedRegisterExists()) {
        var back = window.confirm("Return to your saved register? Changes made to the sample data are not kept.");
        if (!back) return;
        leaveDemo();
      } else {
        var start = window.confirm("Start your own register? The 3 sample venues are removed and your own venues are saved in this browser.");
        if (!start) return;
        leaveDemo();
      }
    }
    if (state.storageError) return;
    if (!state.pro.unlocked && state.data.length >= Number(CFG.freeVenueLimit)) {
      openProModal("venue-limit");
      return;
    }
    openVenueModal(null);
  }

  function submitVenueForm(event) {
    event.preventDefault();
    hideError("#venue-form-error");

    var name = $("#venue-name").value.trim();
    if (!name) { showError("#venue-form-error", "Enter a venue name."); $("#venue-name").focus(); return; }

    var capacityEl = $("#venue-capacity");
    if (capacityEl.validity && capacityEl.validity.badInput) {
      showError("#venue-form-error", "Capacity must be a whole number between 0 and 1,000,000.");
      capacityEl.focus();
      return;
    }
    var capacityRaw = capacityEl.value.trim();
    var capacity = 0;
    if (capacityRaw !== "") {
      var c = Number(capacityRaw);
      if (!isFinite(c) || c < 0 || c > 1000000) { showError("#venue-form-error", "Capacity must be a number between 0 and 1,000,000."); capacityEl.focus(); return; }
      capacity = Math.round(c);
    }

    var editing = state.editingVenueId ? state.data.filter(function (v) { return v.id === state.editingVenueId; })[0] : null;
    if (!editing && !termsAccepted()) {
      var termsBox = $("#venue-terms");
      if (!termsBox || !termsBox.checked) {
        showError("#venue-form-error", "Read and accept the Terms & Limitation of Liability to add a venue.");
        if (termsBox) termsBox.focus();
        return;
      }
    }
    if (!editing) {
      if (state.data.length >= MAX_VENUES) {
        showError("#venue-form-error", "This register is limited to " + MAX_VENUES + " venues.");
        return;
      }
      if (!state.pro.unlocked && state.data.length >= Number(CFG.freeVenueLimit)) {
        closeModal("modal-venue");
        openProModal("venue-limit");
        return;
      }
    }

    var payload = {
      name: name,
      address: $("#venue-address").value.trim(),
      type: $("#venue-type").value,
      musicType: $("#venue-music").value,
      capacity: capacity
    };

    var message;
    if (editing) {
      Object.assign(editing, payload);
      message = "Venue updated.";
    } else {
      acceptTerms();
      var created = { id: newId("v"), name: payload.name, address: payload.address, type: payload.type, musicType: payload.musicType, capacity: payload.capacity, licenses: [] };
      state.data.push(created);
      if (!state.demoMode && !state.proofVenueId) state.proofVenueId = created.id;
      message = state.demoMode ? "Venue updated in the sample data (not saved)." : "Venue added.";
    }

    state.editingVenueId = null;
    var saved = save();
    closeModal("modal-venue");
    rerender();
    if (saved) toast(message);
  }

  /* ---- License modal ---- */

  function toggleCustomPro() {
    var isCustom = $("#license-pro").value === "Custom";
    $("#license-custom-wrap").hidden = !isCustom;
  }

  function openLicenseModal(venueId, license) {
    var venue = state.data.filter(function (v) { return v.id === venueId; })[0];
    if (!venue) return;
    state.editingLicense = { venueId: venueId, licenseId: license ? license.id : null };

    $("#license-modal-title").textContent = license ? "Edit music license" : "Add music license";
    $("#license-modal-sub").textContent = venue.name || "Untitled venue";
    $("#license-pro").value = license ? license.pro : "ASCAP";
    $("#license-custom-pro").value = license ? (license.customPro || "") : "";
    toggleCustomPro();
    $("#license-fee").value = license && license.annualFee ? String(license.annualFee) : "";
    $("#license-account").value = license ? (license.accountNumber || "") : "";
    $("#license-number").value = license ? (license.licenseNumber || "") : "";
    $("#license-start").value = license ? (license.startDate || "") : "";
    $("#license-renewal").value = license ? (license.renewalDate || "") : "";
    $("#license-autorenew").checked = license ? license.autoRenew !== false : true;
    $("#license-pending").checked = license ? !!license.pending : false;
    $("#license-contact-name").value = license ? (license.contactName || "") : "";
    $("#license-contact-email").value = license ? (license.contactEmail || "") : "";
    $("#license-contact-phone").value = license ? (license.contactPhone || "") : "";
    $("#license-notes").value = license ? (license.notes || "") : "";
    hideError("#license-form-error");
    openModal("modal-license");
    window.setTimeout(function () { $("#license-pro").focus(); }, 30);
  }

  function submitLicenseForm(event) {
    event.preventDefault();
    hideError("#license-form-error");

    if (!state.editingLicense) return;
    var venue = state.data.filter(function (v) { return v.id === state.editingLicense.venueId; })[0];
    if (!venue) return;

    var pro = $("#license-pro").value;
    var customPro = $("#license-custom-pro").value.trim();
    if (pro === "Custom" && !customPro) { showError("#license-form-error", "Enter the licensing organization name."); $("#license-custom-pro").focus(); return; }

    var feeEl = $("#license-fee");
    if (feeEl.validity && feeEl.validity.badInput) { showError("#license-form-error", "Annual fee must be a number, for example 1800."); feeEl.focus(); return; }
    var feeRaw = feeEl.value.trim();
    var annualFee = 0;
    if (feeRaw !== "") {
      var f = toFiniteNumber(feeRaw);
      if (f === null || f < 0 || f > 10000000) { showError("#license-form-error", "Annual fee must be a number between $0 and $10,000,000."); feeEl.focus(); return; }
      annualFee = round2(f);
    }

    var startEl = $("#license-start");
    var renewalEl = $("#license-renewal");
    if (startEl.validity && startEl.validity.badInput) { showError("#license-form-error", "Coverage start date is not a valid date."); startEl.focus(); return; }
    if (renewalEl.validity && renewalEl.validity.badInput) { showError("#license-form-error", "Renewal date is not a valid date."); renewalEl.focus(); return; }

    var startDate = startEl.value;
    if (startDate && parseISODate(startDate) === null) { showError("#license-form-error", "Coverage start date is not a valid date."); return; }

    var renewalDate = renewalEl.value;
    var pending = $("#license-pending").checked;
    if (renewalDate && parseISODate(renewalDate) === null) { showError("#license-form-error", "Renewal date is not a valid date."); return; }
    if (!pending && !renewalDate) { showError("#license-form-error", "Add a renewal date, or mark the license as Pending."); renewalEl.focus(); return; }
    if (startDate && renewalDate && startDate >= renewalDate) {
      showError("#license-form-error", "Renewal date must be after the coverage start date.");
      renewalEl.focus();
      return;
    }

    var emailEl = $("#license-contact-email");
    if (emailEl.value.trim() && emailEl.validity && emailEl.validity.typeMismatch) {
      showError("#license-form-error", "Enter a valid email address, or leave it blank.");
      emailEl.focus();
      return;
    }

    var payload = {
      pro: pro,
      customPro: pro === "Custom" ? customPro : "",
      accountNumber: $("#license-account").value.trim(),
      licenseNumber: $("#license-number").value.trim(),
      startDate: startDate,
      renewalDate: renewalDate,
      annualFee: annualFee,
      autoRenew: $("#license-autorenew").checked,
      pending: pending,
      contactName: $("#license-contact-name").value.trim(),
      contactEmail: $("#license-contact-email").value.trim(),
      contactPhone: $("#license-contact-phone").value.trim(),
      notes: $("#license-notes").value.trim()
    };

    var editing = state.editingLicense.licenseId
      ? (venue.licenses || []).filter(function (l) { return l.id === state.editingLicense.licenseId; })[0]
      : null;

    var message;
    if (editing) {
      Object.assign(editing, payload);
      message = "License updated.";
    } else {
      if (!Array.isArray(venue.licenses)) venue.licenses = [];
      if (venue.licenses.length >= MAX_LICENSES_PER_VENUE) {
        showError("#license-form-error", "This venue already has the maximum of " + MAX_LICENSES_PER_VENUE + " licenses.");
        return;
      }
      venue.licenses.push(Object.assign({ id: newId("l"), feeHistory: [] }, payload));
      message = state.demoMode ? "License added to the sample data (not saved)." : "License added.";
    }

    state.editingLicense = null;
    var saved = save();
    closeModal("modal-license");
    rerender();
    if (saved) toast(message);
  }

  /* ---- Pro modal ---- */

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
      try { console.warn("EncoreProof setup: set productId, checkoutUrlMonthly and checkoutUrlAnnual in config.js to enable checkout and license verification."); } catch (e) { /* ignore */ }
    }

    var monthlyBtn = $("#btn-checkout-monthly");
    var annualBtn = $("#btn-checkout-annual");
    monthlyBtn.disabled = !configured || !CFG.checkoutUrlMonthly;
    monthlyBtn.dataset.url = CFG.checkoutUrlMonthly || "";
    annualBtn.disabled = !configured || !CFG.checkoutUrlAnnual;
    annualBtn.dataset.url = CFG.checkoutUrlAnnual || "";

    var monthly = Number(CFG.priceMonthlyUsd) || 0;
    var annual = Number(CFG.priceAnnualUsd) || 0;
    $("#price-monthly").replaceChildren(
      h("span", { class: "plan-amount" }, "$" + monthly),
      h("span", { class: "plan-per" }, "/month")
    );
    $("#price-annual").replaceChildren(
      h("span", { class: "plan-amount" }, "$" + annual),
      h("span", { class: "plan-per" }, "/year")
    );
    var fullYear = monthly * 12;
    var saveAmount = Math.max(0, fullYear - annual);
    var savePct = fullYear > 0 ? Math.round((saveAmount / fullYear) * 100) : 0;
    var saveBadge = $("#annual-save-badge");
    saveBadge.textContent = "Save " + savePct + "%";
    saveBadge.hidden = savePct <= 0;
    var monthlyNote = $("#monthly-note");
    if (monthlyNote) monthlyNote.textContent = "Renews every month at " + formatMoney(monthly) + " until you cancel. Billed by Gumroad.";
    var annualNote = $("#annual-note");
    if (annualNote) {
      annualNote.textContent = "Renews every year at " + formatMoney(annual) + " until you cancel. " +
        (saveAmount > 0 ? formatMoney(saveAmount) + " less than 12 monthly payments." : "One payment for a full year.");
    }

    var ctx = $("#pro-context");
    if (context === "venue-limit") {
      ctx.textContent = "The Free plan includes " + CFG.freeVenueLimit + " venue" + (Number(CFG.freeVenueLimit) === 1 ? "" : "s") + ". Pro adds more venues (up to " + MAX_VENUES + " in total), or verify a license key below if you already purchased.";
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

    openModal("modal-pro");
    if (!active) window.setTimeout(function () { if (keyInput) keyInput.focus(); }, 30);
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
      return { ok: false, pendingConfig: true, message: "Checkout / Product ID pending configuration. Pro is not available to buy yet." };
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
          return { ok: false, expired: true, message: "This license key belongs to a different product, so it cannot unlock EncoreProof." };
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
      return { ok: false, rejected: true, message: reason ? "License not accepted: " + reason : "That license key was not accepted. Check the key in your Gumroad receipt and try again." };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { ok: false, transient: true, message: "Gumroad is temporarily unavailable. Your key may be fine. Try again in a few minutes." };
      }
      return { ok: false, transient: true, message: "Could not reach Gumroad to verify. Check your connection and try again." };
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }

  function lockProAfterRecheck(message) {
    state.pro = { unlocked: false, key: "", verifiedAt: "" };
    save();
    render();
    toast(message, "danger");
  }

  /**
   * While Pro is active, re-check the key about once a week.
   * An explicit Gumroad rejection (refund, dispute, ended membership, wrong product, unknown key)
   * turns Pro off immediately; network errors / outages keep Pro for up to OFFLINE_GRACE_DAYS
   * after the last successful check. A missing or future-dated verification time is due now.
   */
  async function recheckProLicense() {
    if (state.demoMode || state.storageError || !state.pro.unlocked || !state.pro.key) return;
    var verifiedAt = Date.parse(state.pro.verifiedAt || "");
    var nowMs = Date.now();
    if (isFinite(verifiedAt) && verifiedAt <= nowMs && (nowMs - verifiedAt) < RECHECK_DAYS * DAY_MS) return;
    if (!CFG.productId) return;
    var result = await verifyLicenseKey(state.pro.key, { increment: false });
    if (result.ok) {
      state.pro.verifiedAt = new Date().toISOString();
      save();
      render();
      return;
    }
    if (result.transient) {
      if (!isFinite(verifiedAt) || verifiedAt > nowMs || (nowMs - verifiedAt) > OFFLINE_GRACE_DAYS * DAY_MS) {
        lockProAfterRecheck("Could not confirm your Pro license with Gumroad for more than " + OFFLINE_GRACE_DAYS + " days. Pro was turned off on this browser — verify your license key again.");
      }
      return;
    }
    lockProAfterRecheck(result.expired
      ? "Your Pro subscription has ended. Records stay viewable and exportable; adding venues beyond the Free plan needs an active subscription."
      : "Pro on this browser was turned off: " + result.message + " Your records are kept.");
  }

  async function handleVerifySubmit(event) {
    event.preventDefault();
    if (state.pro.unlocked) return;
    if (state.storageError) { setProMessage("Your saved register needs recovery first (see the notice at the top of the page).", "error"); return; }
    if (state.conflict) { setProMessage("This register changed in another tab. Reload before verifying.", "error"); return; }
    var key = $("#license-key").value.trim();
    if (!key) { setProMessage("Enter the license key from your Gumroad receipt.", "error"); $("#license-key").focus(); return; }
    if (!CFG.productId) { setProMessage("Checkout / Product ID pending configuration. Pro is not available to buy yet.", "info"); return; }

    var btn = $("#btn-verify");
    var original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Verifying...";
    setProMessage("", null);

    var result = await verifyLicenseKey(key, { increment: true });

    btn.disabled = false;
    btn.textContent = original;

    if (result.ok) {
      // Unlocking is a real action: leave the sample sandbox first. A saved register in this browser is
      // reopened (never overwritten); unreadable data goes to the recovery screen instead of unlocking.
      if (state.demoMode) leaveDemo();
      if (state.storageError) { setProMessage("License verified, but your saved register needs recovery first. Nothing was changed.", "error"); return; }
      state.pro = { unlocked: true, key: key, verifiedAt: new Date().toISOString() };
      var saved = save();
      render();
      if (saved) {
        closeModal("modal-pro");
        toast("Pro unlocked on this browser.");
      } else {
        setProMessage("License verified, but this browser refused to save it. Reload and verify again.", "error");
      }
    } else {
      setProMessage(result.message, "error");
    }
  }

  /* ---- Backup status ---- */

  function showBackupStatus(kind, title, lines) {
    var el = $("#backup-status");
    if (!el) return;
    el.className = "backup-status" + (kind === "error" ? " is-error" : kind === "ok" ? " is-ok" : "");
    el.replaceChildren(h("strong", null, title));
    if (lines && lines.length) {
      el.appendChild(h("ul", null, lines.map(function (line) { return h("li", null, line); })));
    }
    el.hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* 16. Data actions                                                    */
  /* ------------------------------------------------------------------ */

  function exportICS(items, selectedOnly) {
    if (!items.length) { toast("No dated renewals to export yet.", "danger"); return; }
    var detailsEl = $("#chk-ics-details");
    var includeDetails = !!(detailsEl && detailsEl.checked);
    var sample = state.demoMode;
    var ics = buildICS(items, new Date(), { sample: sample, includeDetails: includeDetails });
    var stamp = todayISO().replace(/-/g, "");
    downloadFile((sample ? "sample-" : "") + "encoreproof-" + (selectedOnly ? "selected-" : "") + "renewals-" + stamp + ".ics", ics, "text/calendar;charset=utf-8");
    toast("Exported " + items.length + " renewal" + (items.length === 1 ? "" : "s") + " to .ics" + (sample ? " (marked SAMPLE)." : "."));
  }

  function downloadBackup() {
    if (state.storageError) { toast("Recover the saved data first. Nothing was changed.", "danger"); return; }
    if (state.demoMode) {
      toast("Backups are available after you start your own register. Select Start my register first.", "danger");
      return;
    }
    var payload = { app: "EncoreProof", schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), venues: state.data };
    downloadFile("encoreproof-backup-" + todayISO().replace(/-/g, "") + ".json", JSON.stringify(payload, null, 2), "application/json");
    state.meta.lastBackupAt = new Date().toISOString();
    state.meta.dirtySinceBackup = false;
    save({ backup: true });
    renderBanners();
    toast("Backup downloaded (" + state.data.length + " venue" + (state.data.length === 1 ? "" : "s") + ").");
  }

  function handleRestoreFile(event) {
    var input = event.target;
    var file = input.files && input.files[0];
    if (!file) return;

    var finish = function () { input.value = ""; };

    file.text().then(function (text) {
      var parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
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

      var wasCorrupt = !!state.storageError;
      var current = wasCorrupt ? "the unreadable saved data" : state.demoMode ? "the 3 sample venues" : state.data.length + " venue" + (state.data.length === 1 ? "" : "s");
      var ok = window.confirm("Replace " + current + " with this backup (" + result.venues.length + " venue" + (result.venues.length === 1 ? "" : "s") + ")? This cannot be undone.");
      if (!ok) {
        showBackupStatus("info", "Restore canceled. Nothing was changed.", []);
        finish();
        return;
      }

      state.data = result.venues;
      state.demoMode = false;
      state.demoDirty = false;
      state.storageError = null;
      state.conflict = false;
      fillStorageErrorBanner();
      state.proofVenueId = result.venues.length ? result.venues[0].id : "";
      state.selectedRenewalIds = new Set();
      state.focusFeeId = null;
      var saved = save({ force: true });
      render();

      var licenseCount = result.venues.reduce(function (sum, v) { return sum + (v.licenses ? v.licenses.length : 0); }, 0);
      if (saved) {
        showBackupStatus("ok", "Backup restored: " + result.venues.length + " venue" + (result.venues.length === 1 ? "" : "s") + " and " + licenseCount + " license" + (licenseCount === 1 ? "" : "s") + ".", []);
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
    downloadFile("encoreproof-recovery-raw-" + todayISO().replace(/-/g, "") + ".txt", state.storageError.raw || "", "text/plain;charset=utf-8");
    toast("Raw saved data downloaded.");
  }

  function startFreshFromRecovery() {
    if (!state.storageError) return;
    if (!window.confirm("Replace the unreadable saved data with a blank register? Download the raw copy first if you might need it.")) return;
    state.storageError = null;
    state.data = [];
    state.demoMode = false;
    state.demoDirty = false;
    state.pro = { unlocked: false, key: "", verifiedAt: "" };
    state.terms = { acceptedAt: "", version: "" };
    state.revision = 0;
    state.conflict = false;
    state.proofVenueId = "";
    save({ force: true });
    render();
    toast("Blank register started.");
  }

  function loadSampleData() {
    if (state.storageError) return;
    if (!state.demoMode && state.data.length > 0) {
      var ok = window.confirm("Replace your current register with 3 sample venues? Export a backup first if you want to keep your data. Your saved register stays in this browser and is reopened when you leave the sample.");
      if (!ok) return;
    }
    state.data = buildDemoVenues(new Date());
    state.demoMode = true;
    state.demoDirty = false;
    state.proofVenueId = state.data.length ? state.data[0].id : "";
    state.selectedRenewalIds = new Set();
    state.focusFeeId = null;
    hideAllModals();
    render();
    window.scrollTo(0, 0);
    toast("Sample data loaded. Changes here are not saved.");
  }

  /* ------------------------------------------------------------------ */
  /* 17. Event wiring                                                    */
  /* ------------------------------------------------------------------ */

  function applyConfigCopy() {
    $$("[data-cfg]").forEach(function (el) {
      var key = el.getAttribute("data-cfg");
      if (key === "price-monthly") el.textContent = "$" + (Number(CFG.priceMonthlyUsd) || 0);
      else if (key === "price-annual") el.textContent = "$" + (Number(CFG.priceAnnualUsd) || 0);
      else if (key === "refund-days") el.textContent = String(CFG.refundDays);
      else if (key === "expiring-days") el.textContent = String(CFG.expiringWindowDays);
    });
  }

  function setSupportLinks() {
    var email = CFG.supportEmail || "";
    ["link-support-footer", "link-support-inline", "link-support-pro", "link-support-help", "link-support-terms"].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      if (email) {
        el.setAttribute("href", "mailto:" + email);
        el.textContent = email;
      } else {
        el.setAttribute("href", "#");
      }
    });
    var daysEl = $("#refund-days");
    if (daysEl) daysEl.textContent = String(CFG.refundDays);
    applyConfigCopy();
  }

  function bindEvents() {
    // Tabs (click + arrow keys)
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

    // Header / banner actions
    $("#btn-add-venue").addEventListener("click", handleAddVenue);
    $("#btn-start-blank").addEventListener("click", function () {
      if (savedRegisterExists()) {
        // A saved register exists behind the sample view: return to it instead of overwriting it.
        if (state.demoDirty && !window.confirm("Discard changes to the sample data and return to your saved register?")) return;
        if (leaveDemo() === "restored") toast("Back to your saved register.");
        return;
      }
      if (state.demoDirty && !window.confirm("Discard changes to the sample data and start your own register?")) return;
      leaveDemo();
      toast("Your register is ready. Changes now save in this browser.");
    });

    // Modal close (buttons + overlay click that both starts and ends on the overlay + Escape)
    document.addEventListener("click", function (event) {
      var closer = event.target.closest ? event.target.closest("[data-close-modal]") : null;
      if (closer) {
        var ov = closer.closest(".modal-overlay");
        if (ov) closeModal(ov.id);
      }
    });
    $$(".modal-overlay").forEach(function (ov) {
      var downOnOverlay = false;
      ov.addEventListener("pointerdown", function (event) { downOnOverlay = event.target === ov; });
      ov.addEventListener("click", function (event) {
        if (event.target === ov && downOnOverlay) closeModal(ov.id);
        downOnOverlay = false;
      });
    });
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      var open = $$(".modal-overlay").filter(function (ov) { return !ov.hidden; });
      if (open.length) closeModal(open[open.length - 1].id);
    });

    // Forms
    $("#venue-form").addEventListener("submit", submitVenueForm);
    $("#license-form").addEventListener("submit", submitLicenseForm);
    $("#license-pro").addEventListener("change", toggleCustomPro);
    $("#verify-form").addEventListener("submit", handleVerifySubmit);

    // Footer + help
    $("#btn-help").addEventListener("click", function () { openModal("modal-help"); });
    $("#btn-open-pro").addEventListener("click", function () { openProModal(null); });
    ["btn-open-terms", "btn-venue-terms-link", "btn-pro-terms-link", "btn-help-terms-link", "btn-terms-banner-open"].forEach(function (id) {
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
    var loadDemoA = $("#btn-load-demo");
    if (loadDemoA) loadDemoA.addEventListener("click", loadSampleData);
    var loadDemoB = $("#btn-load-demo-from-faq");
    if (loadDemoB) loadDemoB.addEventListener("click", loadSampleData);
    $("#btn-reload-conflict").addEventListener("click", function () { window.location.reload(); });
    $("#btn-reminder-backup").addEventListener("click", downloadBackup);

    // Other tabs / windows writing the same register
    window.addEventListener("storage", function (event) {
      if (event.key !== STORAGE_KEY || state.demoMode) return;
      if (!state.storageError) showConflictBanner();
    });
    // Roll the D-day counts over when the tab is left open past midnight
    var maybeRerenderForNewDay = function () {
      if (todayISO() === state.lastRenderedDay) return;
      var open = $$(".modal-overlay").filter(function (ov) { return !ov.hidden; });
      if (open.length) return;
      rerender();
    };
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") maybeRerenderForNewDay();
    });
    window.addEventListener("focus", maybeRerenderForNewDay);

    // Pro modal checkout + deactivate
    function checkout(btn) {
      if (!isCheckoutConfigured() || !btn.dataset.url) { setProMessage("Checkout / Product ID pending configuration.", "info"); return; }
      window.open(btn.dataset.url, "_blank", "noopener");
    }
    $("#btn-checkout-monthly").addEventListener("click", function () { checkout(this); });
    $("#btn-checkout-annual").addEventListener("click", function () { checkout(this); });
    $("#btn-deactivate-pro").addEventListener("click", function () {
      if (!window.confirm("Remove Pro from this browser? You can verify your license key again at any time.")) return;
      state.pro = { unlocked: false, key: "", verifiedAt: "" };
      var saved = save();
      render();
      closeModal("modal-pro");
      if (saved) toast("Pro removed from this browser.");
    });

    // Delegated actions (venue cards, fee cards, empty states, recovery)
    document.addEventListener("click", function (event) {
      if (!event.target.closest) return;

      if (event.target.id === "btn-recovery-raw") { downloadRawRecovery(); return; }
      if (event.target.id === "btn-recovery-fresh") { startFreshFromRecovery(); return; }

      var goto = event.target.closest("[data-goto-tab]");
      if (goto) { switchTab(goto.getAttribute("data-goto-tab")); return; }

      var btn = event.target.closest("[data-action]");
      if (!btn) return;
      var action = btn.getAttribute("data-action");
      var venueId = btn.getAttribute("data-venue-id");
      var licenseId = btn.getAttribute("data-license-id");
      var venue = venueId ? state.data.filter(function (v) { return v.id === venueId; })[0] : null;
      var license = (venue && licenseId) ? (venue.licenses || []).filter(function (l) { return l.id === licenseId; })[0] : null;

      if (action === "add-venue") {
        handleAddVenue();
      } else if (action === "add-license") {
        if (venue) openLicenseModal(venueId, null);
      } else if (action === "edit-venue") {
        if (venue) openVenueModal(venue);
      } else if (action === "delete-venue") {
        if (!venue) return;
        if (!window.confirm("Delete \"" + (venue.name || "Untitled venue") + "\" and its " + (venue.licenses || []).length + " license record" + ((venue.licenses || []).length === 1 ? "" : "s") + " from this browser? This cannot be undone.")) return;
        state.data = state.data.filter(function (v) { return v.id !== venueId; });
        if (state.proofVenueId === venueId) state.proofVenueId = state.data.length ? state.data[0].id : "";
        var savedVenue = save();
        rerender();
        if (savedVenue) toast("Venue deleted.");
      } else if (action === "proof-venue") {
        if (!venue) return;
        state.proofVenueId = venueId;
        switchTab("proof");
      } else if (action === "edit-license") {
        if (venue && license) openLicenseModal(venueId, license);
      } else if (action === "delete-license") {
        if (!venue || !license) return;
        if (!window.confirm("Delete the " + proLabel(license) + " license for \"" + (venue.name || "Untitled venue") + "\"? This cannot be undone.")) return;
        venue.licenses = (venue.licenses || []).filter(function (l) { return l.id !== licenseId; });
        var savedLicense = save();
        rerender();
        if (savedLicense) toast("License deleted.");
      } else if (action === "license-history") {
        state.focusFeeId = licenseId;
        state.activeTab = "fees";
        render();
        window.scrollTo(0, 0);
        var card = document.getElementById("fee-card-" + licenseId);
        if (card && card.scrollIntoView) card.scrollIntoView({ block: "center" });
      } else if (action === "remove-fee") {
        if (!venue || !license) return;
        var feeId = btn.getAttribute("data-fee-id");
        license.feeHistory = (license.feeHistory || []).filter(function (entry) { return entry.id !== feeId; });
        var savedFee = save();
        rerender();
        if (savedFee) toast("Fee entry removed.");
      }
    });

    // Renewal selection
    $("#renewals-body").addEventListener("change", function (event) {
      var target = event.target;
      if (target && target.id === "renew-select-all") {
        var dated = selectDatedItems();
        if (target.checked) dated.forEach(function (it) { state.selectedRenewalIds.add(it.license.id); });
        else state.selectedRenewalIds.clear();
        renderRenewals();
        return;
      }
      if (target && target.matches && target.matches("[data-renew-id]")) {
        var id = target.getAttribute("data-renew-id");
        if (target.checked) state.selectedRenewalIds.add(id);
        else state.selectedRenewalIds.delete(id);
        updateRenewSelectionUI();
      }
    });

    $("#btn-ics-all").addEventListener("click", function () {
      var upcoming = selectDatedItems().filter(function (it) { return getLicenseStatus(it.license).days >= 0; });
      exportICS(upcoming, false);
    });
    $("#btn-ics-selected").addEventListener("click", function () {
      var items = selectDatedItems().filter(function (it) { return state.selectedRenewalIds.has(it.license.id); });
      if (!items.length) { toast("Select at least one renewal first.", "danger"); return; }
      exportICS(items, true);
    });

    // Fee entry form (delegated submit)
    document.addEventListener("submit", function (event) {
      var form = event.target;
      if (!form || !form.classList || !form.classList.contains("fee-form")) return;
      event.preventDefault();
      var venueId = form.getAttribute("data-venue-id");
      var licenseId = form.getAttribute("data-license-id");
      var venue = state.data.filter(function (v) { return v.id === venueId; })[0];
      var license = venue ? (venue.licenses || []).filter(function (l) { return l.id === licenseId; })[0] : null;
      if (!license) return;

      if (form.elements.year.validity && form.elements.year.validity.badInput) { toast("Enter a whole year between 1990 and 2200.", "danger"); form.elements.year.focus(); return; }
      var yearRaw = form.elements.year.value.trim();
      var year = Number(yearRaw);
      if (yearRaw === "" || !Number.isInteger(year) || year < 1990 || year > 2200) {
        toast("Enter a whole year between 1990 and 2200.", "danger");
        form.elements.year.focus();
        return;
      }
      if (form.elements.amount.validity && form.elements.amount.validity.badInput) { toast("Enter a fee amount of $0 or more.", "danger"); form.elements.amount.focus(); return; }
      var amountRaw = form.elements.amount.value.trim();
      var amount = toFiniteNumber(amountRaw);
      if (amountRaw === "" || amount === null || amount < 0 || amount > 10000000) {
        toast("Enter a fee amount of $0 or more.", "danger");
        form.elements.amount.focus();
        return;
      }
      var kind = form.elements.kind.value === "quote" ? "quote" : "paid";
      var note = cleanText(form.elements.note.value, 160);

      if (!Array.isArray(license.feeHistory)) license.feeHistory = [];
      if (license.feeHistory.length >= MAX_HISTORY_PER_LICENSE) {
        toast("This license already has the maximum of " + MAX_HISTORY_PER_LICENSE + " fee entries.", "danger");
        return;
      }
      license.feeHistory.push({ id: newId("fh"), year: year, amount: round2(amount), kind: kind, note: note, recordedAt: Date.now() });
      var savedFeeEntry = save();
      rerender();
      if (savedFeeEntry) toast("Fee entry added.");
    });

    // Proof tab
    $("#proof-select").addEventListener("change", function (event) {
      state.proofVenueId = event.target.value;
      renderProof();
    });
    $("#chk-proof-accounts").addEventListener("change", renderProof);
    $("#chk-proof-fees").addEventListener("change", renderProof);
    $("#btn-print-proof").addEventListener("click", function () {
      renderProof();
      window.print();
    });

    // Backup tab
    $("#btn-download-json").addEventListener("click", downloadBackup);
    $("#btn-restore-json").addEventListener("click", function () { $("#file-restore").click(); });
    $("#file-restore").addEventListener("change", handleRestoreFile);
    $("#btn-export-csv").addEventListener("click", function () {
      var csv = buildCSV(state.data, { formulaGuard: $("#chk-csv-guard").checked, bom: true });
      downloadFile((state.demoMode ? "sample-" : "") + "encoreproof-licenses-" + todayISO().replace(/-/g, "") + ".csv", csv, "text/csv;charset=utf-8");
      toast("CSV exported.");
    });
    $("#btn-clear-data").addEventListener("click", function () {
      if (!window.confirm("Delete all venues, licenses, fee history and your Pro license key from this browser? Export a backup first if you want to keep a copy. This cannot be undone.")) return;
      state.data = [];
      state.demoMode = false;
      state.demoDirty = false;
      state.pro = { unlocked: false, key: "", verifiedAt: "" };
      state.terms = { acceptedAt: "", version: "" };
      state.meta = { lastBackupAt: "", dirtySinceBackup: false };
      state.proofVenueId = "";
      state.selectedRenewalIds = new Set();
      state.focusFeeId = null;
      var saved = save({ force: true });
      render();
      if (saved) {
        showBackupStatus("ok", "All data in this browser was deleted, including the Pro license key.", []);
        toast("All data deleted.");
      } else {
        showBackupStatus("error", "Could not delete the data in this browser. Nothing was deleted.", []);
        toast("Nothing was deleted: this browser refused the change.", "danger");
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 18. Init and test hooks                                             */
  /* ------------------------------------------------------------------ */

  function fillStorageErrorBanner() {
    var inner = $("#storage-error-inner");
    if (!inner || !state.storageError) return;
    inner.replaceChildren(
      h("p", null,
        h("strong", null, "We couldn't open your saved register. Nothing was deleted. "),
        "The saved data is still in this browser but could not be read. Download the raw copy and contact support, or start fresh on the Home tab."
      )
    );
  }

  function init() {
    setSupportLinks();
    initState();
    fillStorageErrorBanner();
    bindEvents();
    render();
    recheckProLicense();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  var IS_LOCAL = location.protocol === "file:" || location.hostname === "localhost" || location.hostname === "127.0.0.1" || location.hostname === "[::1]";

  if (IS_LOCAL) {
    window.EncoreProof = {
      version: "1.1.0",
      config: CFG,
      storageKey: STORAGE_KEY,
      termsVersion: TERMS_VERSION,
      getState: function () { return state; },
      core: {
        parseISODate: parseISODate,
        isoFromUTC: isoFromUTC,
        todayUTC: todayUTC,
        todayISO: todayISO,
        daysUntil: daysUntil,
        addDaysISO: addDaysISO,
        formatDate: formatDate,
        formatMoney: formatMoney,
        formatSignedMoney: formatSignedMoney,
        formatPct: formatPct,
        getLicenseStatus: getLicenseStatus,
        countdownText: countdownText,
        sortFeeHistory: sortFeeHistory,
        feeYearSummaries: feeYearSummaries,
        changeBetween: changeBetween,
        changeAgainstPriorYear: changeAgainstPriorYear,
        computeFeeChange: computeFeeChange,
        summarizeGroup: summarizeGroup,
        proLabel: proLabel,
        escapeICSText: escapeICSText,
        foldICSLine: foldICSLine,
        buildICS: buildICS,
        csvCell: csvCell,
        buildCSV: buildCSV,
        validateBackup: validateBackup,
        membershipEnded: membershipEnded
      },
      ui: {
        render: render,
        switchTab: switchTab,
        openProModal: openProModal,
        verifyLicenseKey: verifyLicenseKey,
        openVenueModal: openVenueModal,
        termsAccepted: termsAccepted
      }
    };
  }
})();
