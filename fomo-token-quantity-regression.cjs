const assert = require("node:assert/strict");
const fs = require("node:fs");

const sourcePath = new URL("./wallet-source.js", `file://${__dirname}/`).pathname;
const source = fs.readFileSync(sourcePath, "utf8");

assert.equal(
  (source.match(/function sanitizeTokenSymbol\s*\(/g) || []).length,
  1,
  "sanitizeTokenSymbol must have exactly one implementation",
);
assert.equal(
  (source.match(/function formatRawTokenQuantityCompact\s*\(/g) || []).length,
  1,
  "formatRawTokenQuantityCompact must have exactly one implementation",
);

const start = source.indexOf("  function normalizedRawTokenAmount");
const end = source.indexOf("  function normalizeChainSnapshot", start);
assert.ok(start >= 0 && end > start, "token formatting helpers must be extractable");

const helpers = new Function(
  `${source.slice(start, end)}\nreturn { sanitizeTokenSymbol, formatRawTokenQuantityCompact };`,
)();

assert.equal(helpers.sanitizeTokenSymbol("pup"), "pup");
assert.equal(helpers.sanitizeTokenSymbol("十八\\bro"), "");
assert.equal(helpers.sanitizeTokenSymbol("P\u0000UP"), "");

assert.equal(helpers.formatRawTokenQuantityCompact("5319557259400000000000000000", 18), "5.31B");
assert.equal(helpers.formatRawTokenQuantityCompact("5319557259", 0), "5.31B");
assert.equal(helpers.formatRawTokenQuantityCompact("5610000", 0), "5.61M");
assert.equal(helpers.formatRawTokenQuantityCompact("5610000000000000000000000", 18), "5.61M");
assert.equal(helpers.formatRawTokenQuantityCompact("123456789", 6), "123.4567");
assert.equal(helpers.formatRawTokenQuantityCompact("", 18), "--");
assert.equal(helpers.formatRawTokenQuantityCompact("1.2", 18), "--");

console.log("fomo token quantity regression: ok");
