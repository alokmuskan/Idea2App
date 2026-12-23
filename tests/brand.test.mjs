import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBrand, parseBrand, renderLogo, sanitizeBrand } from "../lib/brand.js";

test("reads the brand tag in any attribute order", () => {
  const brand = parseBrand(`<brand to="#112233" name="Bob's Caf\u00e9" symbol="LINK" from="#0f766e" />`);
  assert.deepEqual(brand, { name: "Bob's Caf\u00e9", symbol: "link", from: "#0f766e", to: "#112233" });
  assert.equal(parseBrand("no tag"), null);
});

test("replaces unusable values", () => {
  assert.equal(sanitizeBrand({ name: " <> " }), null);
  assert.equal(sanitizeBrand({ name: "a", symbol: "constructor" }).symbol, "star");
  assert.notEqual(sanitizeBrand({ name: "a", from: "#ffffff" }).from, "#ffffff", "white on white is invisible");
});

test("hostile values cannot add markup to the logo", () => {
  const bad = '"/><script>';
  assert.doesNotMatch(renderLogo({ name: `x${bad}`, symbol: bad, from: `#000${bad}`, to: bad }), /script/);
});

test("sets the page title and icon and replaces the model's logo", () => {
  const [index, logo, ...rest] = applyBrand(
    [
      { path: "./index.html", content: '<html><head><title>Vite App</title>\n<link rel="icon" href="/vite.svg" />\n<link rel="stylesheet" href="a.css" /></head></html>' },
      { path: "public/logo.svg", content: "<script>" },
    ],
    { name: "R&D Co" }
  );
  assert.match(index.content, /<title>R&amp;D Co<\/title>/);
  assert.match(index.content, /a\.css/);
  assert.doesNotMatch(index.content, /vite/i);
  assert.doesNotMatch(logo.content, /script/);
  assert.equal(rest.length, 0);
});

test("adds a head when the page has none", () => {
  const [index] = applyBrand([{ path: "index.html", content: '<html lang="en"><body>' }], { name: "A" });
  assert.match(index.content, /<html lang="en">\n {2}<head>\n {4}<title>A/);
});
