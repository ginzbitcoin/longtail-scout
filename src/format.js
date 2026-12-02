// Small number helpers for the brief and the memo.
// Reserve and volume round to whole dollars with commas.
// Prices keep 3 significant figures. Missing values render as "no data".
// Note: Number(null) is 0, so null must be rejected before converting.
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

export function fmtUsd(value) {
  const n = num(value);
  if (n === null) return "no data";
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

export function fmtPrice(value) {
  const n = num(value);
  if (n === null) return "no data";
  return `$${n.toPrecision(3)}`;
}

export function fmtPct(value) {
  const n = num(value);
  if (n === null) return "no data";
  return `${n.toFixed(1)}%`;
}

export function fmtScore(value) {
  const n = num(value);
  if (n === null) return "no data";
  return n.toFixed(1);
}
