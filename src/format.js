// Small number helpers for the brief and the memo.
// Reserve and volume round to whole dollars with commas.
// Prices keep 3 significant figures, always in plain decimal, never in
// scientific notation: >= 1000 renders as whole dollars with commas
// ("$60,200"), 1 to 1000 keeps 3 significant figures ("$73.1", "$67.0"),
// below 1 keeps 3 significant figures with enough decimals
// ("$0.00000176"). Missing values render as "no data"
// (or "tidak ada data" when lang is "id").
// Note: Number(null) is 0, so null must be rejected before converting.
import { t } from "./i18n.js";
function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function roundUsd(value) {
  const n = num(value);
  return n === null ? null : Math.round(n);
}

export function roundSig3(value) {
  const n = num(value);
  return n === null ? null : Number(n.toPrecision(3));
}

export function round1(value) {
  const n = num(value);
  return n === null ? null : Number(n.toFixed(1));
}

export function fmtUsd(value, lang = "en") {
  const n = num(value);
  if (n === null) return t("label.noData", lang);
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

// Expands an exponential-notation string ("1.76e-6", "1.00e+3") into plain
// decimal ("0.00000176", "1000"). Strings without an exponent pass through.
function expandExp(s) {
  if (!/[eE]/.test(s)) return s;
  const [mant, expPart] = s.split(/[eE]/);
  const exp = Number(expPart);
  const neg = mant.startsWith("-");
  const m = neg ? mant.slice(1) : mant;
  const dot = m.indexOf(".");
  const digits = m.replace(".", "");
  const intLen = dot === -1 ? digits.length : dot;
  const point = intLen + exp;
  let out;
  if (point <= 0) out = "0." + "0".repeat(-point) + digits;
  else if (point >= digits.length) out = digits + "0".repeat(point - digits.length);
  else out = digits.slice(0, point) + "." + digits.slice(point);
  return (neg ? "-" : "") + out;
}

// Rounds to 3 significant figures and renders in plain decimal, never
// exponential. >= 1000 renders as whole dollars with commas.
function plainSig3(n) {
  if (n === 0) return "0.00";
  const rounded = Number(n.toPrecision(3));
  if (rounded === 0) return "0.00";
  if (Math.abs(rounded) >= 1000) return Math.round(rounded).toLocaleString("en-US");
  return expandExp(rounded.toPrecision(3));
}

export function fmtPrice(value, lang = "en") {
  const n = num(value);
  if (n === null) return t("label.noData", lang);
  return `$${plainSig3(n)}`;
}

export function fmtPct(value, lang = "en") {
  const n = num(value);
  if (n === null) return t("label.noData", lang);
  return `${n.toFixed(1)}%`;
}

export function fmtScore(value, lang = "en") {
  const n = num(value);
  if (n === null) return t("label.noData", lang);
  return n.toFixed(1);
}
