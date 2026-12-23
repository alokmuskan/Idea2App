import assert from "node:assert/strict";
import { test } from "node:test";
import { createStreamParser } from "../lib/parser.js";

function parse(text, chunkSize = text.length) {
  const parser = createStreamParser();
  const events = [];
  for (let i = 0; i < text.length; i += chunkSize) events.push(...parser.push(text.slice(i, i + chunkSize)));
  return events.concat(parser.flush());
}

const files = (events) => events.filter((e) => e.type === "file");

test("keeps entities that are part of raw JSX", () => {
  const [file] = files(parse('<file path="a.jsx"><p>1 &lt; 2</p></file>'));
  assert.equal(file.content, "<p>1 &lt; 2</p>");
});

test("decodes files that were escaped as XML", () => {
  const [file] = files(parse('<file path="a.jsx">&lt;p&gt;x&lt;/p&gt;</file>'));
  assert.equal(file.content, "<p>x</p>");
});

test("unwraps files in CDATA without decoding them", () => {
  const text = '<file path="a.jsx">\n<![CDATA[<p>1 &lt; 2</p>\n]]>\n</file><file path="b.js">const s = "<![CDATA[";</file>';
  for (let size = 1; size <= text.length; size += 1) {
    assert.deepEqual(files(parse(text, size)).map((f) => f.content), ["<p>1 &lt; 2</p>\n", 'const s = "<![CDATA[";'], `chunk ${size}`);
  }
});

test("finds every file and command at any chunk size", () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  const body = names.map((n) => `  <file path="${n}.js">code ${n}</file>`).join("\n");
  const text = `<plan>\n1. x\n</plan>\n<project>\n${body}\n  <shell>npm install</shell>\n</project>`;
  for (let size = 1; size <= text.length; size += 1) {
    const events = parse(text, size);
    assert.deepEqual(files(events).map((f) => f.path + f.content), names.map((n) => `${n}.jscode ${n}`), `chunk ${size}`);
    assert.equal(events.filter((e) => e.type === "shell").length, 1, `chunk ${size}`);
  }
});
