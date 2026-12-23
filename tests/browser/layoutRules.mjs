// What the layout check reports, and what it leaves alone, on small sample pages 375px wide.
import http from "node:http";
import { buildPreviewScript, readPreviewMessage } from "../../lib/previewBridge.js";
import { runBrowserTest } from "./setup.mjs";

const PORT = 3417;
const ORIGIN = `http://localhost:${PORT}`;
const LONG_WORD = "Averyveryverylongunbrokenheadingthatwillnotfitonasmallphonescreen";

// [name, html, expected kind of problem or ""]
const PAGES = [
  ["overlapping navbar text", '<nav style="display:flex;width:375px;height:50px"><b style="width:60px;white-space:nowrap">Schedly Booking</b><a>Services</a><a>Pricing</a></nav>', "overlap"],
  ["text placed over text", '<h1>Welcome home</h1><p style="position:absolute;top:22px;left:10px">Other text here</p>', "overlap"],
  ["a wide table", '<p>Hi</p><table style="width:900px"><tr><td>Name</td><td>Price</td></tr></table>', "sideways-scroll"],
  ["a long word", `<h1 style="font-size:32px">${LONG_WORD}</h1>`, "sideways-scroll"],
  ["a navbar that is too wide", '<nav style="display:flex;gap:40px"><a>Home</a><a>Dashboard</a><a>Pipeline</a><a>Goals</a><a>Settings</a><a>Account</a></nav>', "sideways-scroll"],
  ["cut-off text", '<div style="width:80px;overflow:hidden;white-space:nowrap">This sentence is cut off</div>', "cut-off-text"],
  ["text ending in dots", '<div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">This sentence is cut off</div>', ""],
  ["a table that scrolls by itself", '<div style="overflow-x:auto"><table style="width:900px"><tr><td>Name</td><td>Price</td></tr></table></div>', ""],
  ["a carousel", '<div style="overflow:hidden;display:flex"><div style="min-width:375px">Slide one</div><div style="min-width:375px">Slide two</div></div>', ""],
  ["a badge on a button", '<button style="position:relative">Cart<span style="position:absolute;top:-8px;right:-14px">3</span></button>', ""],
  ["a fixed bar over content", '<p style="height:20px">Text under bar</p><div style="position:fixed;top:0;left:0;right:0">Bar</div>', ""],
  ["links that wrap", '<p>Some long text with <a href="#">a link that wraps</a> over a couple of lines and <b>bold words</b> in it as well, right.</p>', ""],
  ["hidden menus", '<h1>Title</h1><div style="position:absolute;top:10px;opacity:0">Menu item</div><div style="position:absolute;top:10px;visibility:hidden">Menu item</div>', ""],
  ["text for screen readers", '<h1>Title</h1><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Screen reader text</span>', ""],
  ["a tight heading", '<h1 style="font-size:40px;line-height:.9">Two line<br>heading</h1><p style="margin-top:-6px">Sub</p>', ""],
];

// The check only looks at elements made by React, so these are marked the way React does it.
const MARK_AS_REACT = `const root = document.querySelector("#root");
root.__reactContainer$x = 1;
for (const element of root.querySelectorAll("*")) element.__reactFiber$x = { type: "x" };`;

function sendPage(request, response) {
  response.setHeader("content-type", "text/html");
  const page = PAGES[/^\/(\d+)$/.exec(request.url)?.[1]];
  if (!page) return response.end("<body></body>");
  return response.end(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">
<script>${buildPreviewScript(ORIGIN)}</script><style>body { margin: 0; font-family: sans-serif }</style></head>
<body><div id="root">${page[1]}</div><script>${MARK_AS_REACT}</script></body></html>`);
}

const measure = async (index) => {
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:375px;height:800px;border:0";
  frame.src = `/${index}`;
  document.body.append(frame);
  await new Promise((resolve) => (frame.onload = resolve));
  const answer = new Promise((resolve) => window.addEventListener("message", (event) => resolve(event.data), { once: true }));
  frame.contentWindow.postMessage({ type: "measure", id: 1 }, location.origin);
  const data = await answer;
  frame.remove();
  return data;
};

const server = http.createServer(sendPage).listen(PORT);
await runBrowserTest({}, async ({ browser, check }) => {
  const page = await browser.newPage();
  await page.goto(ORIGIN);
  for (const [index, [name, , expected]] of PAGES.entries()) {
    const { problems } = readPreviewMessage(await page.evaluate(measure, index));
    const found = [...new Set(problems.map((problem) => problem.kind))].join();
    check(`${name}: ${expected || "fine"}`, found === expected, `found ${found || "nothing"}`);
  }
});
server.close();
