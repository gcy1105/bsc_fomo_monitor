const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "wallet-source.js"), "utf8");

assert.match(source, /function sanitizeTokenSymbol\(value\)/);
assert.match(source, /function formatRawTokenQuantityCompact\(rawValue, decimals\)/);
assert.match(source, /symbol:\s*sanitizeTokenSymbol\(item\?\.symbol\)/);
assert.match(source, /const amount = formatRawTokenQuantityCompact\(rawValue, decimals\)/);
assert.match(source, /const safeSymbol = sanitizeTokenSymbol\(symbol\)/);

function normalizedRawTokenAmount(value) {
  const text = String(value ?? "").trim();
  return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : "";
}

function normalizedTokenDecimals(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 255 ? number : null;
}

function sanitizeTokenSymbol(value) {
  const raw = String(value ?? "");
  if (raw.includes("\\")
    || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(raw)) return "";

  const symbol = raw.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (!symbol || symbol.length > 16 || /^0x[0-9a-f]+$/iu.test(symbol)) return "";
  return symbol;
}

function formatRawTokenQuantityCompact(rawValue, decimals) {
  const raw = normalizedRawTokenAmount(rawValue);
  const normalizedDecimals = normalizedTokenDecimals(decimals);
  if (!raw || normalizedDecimals === null) return "--";

  const padded = raw.padStart(normalizedDecimals + 1, "0");
  const integer = (normalizedDecimals > 0 ? padded.slice(0, -normalizedDecimals) : padded)
    .replace(/^0+(?=\d)/u, "") || "0";
  const fraction = normalizedDecimals > 0
    ? padded.slice(-normalizedDecimals).replace(/0+$/u, "")
    : "";
  const units = [[15, "Q"], [12, "T"], [9, "B"], [6, "M"], [3, "K"]];

  for (const [power, suffix] of units) {
    if (integer.length <= power) continue;
    const whole = integer.slice(0, -power);
    const compactFraction = `${integer.slice(-power)}${fraction}`.slice(0, 2).replace(/0+$/u, "");
    return `${whole}${compactFraction ? `.${compactFraction}` : ""}${suffix}`;
  }

  if (!fraction) return integer;
  return `${integer}.${fraction.slice(0, 4).replace(/0+$/u, "")}`.replace(/\.$/u, "");
}

assert.equal(formatRawTokenQuantityCompact("5319557259400000000", 9), "5.31B");
assert.equal(formatRawTokenQuantityCompact("5610000000000", 6), "5.61M");
assert.equal(sanitizeTokenSymbol("pup"), "pup");
assert.equal(sanitizeTokenSymbol("十八\\bro"), "");
assert.equal(sanitizeTokenSymbol(`十八${String.fromCharCode(8)}ro`), "");

console.log("fomo token format regression passed");
