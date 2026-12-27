import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert";
import { mkdtempSync, rmSync, existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const t = new StdioClientTransport({ command: "node", args: ["src/index.js"] });
const c = new Client({ name: "smoke", version: "1.0.0" });
await c.connect(t);
const call = async (name, args) => (await c.callTool({ name, arguments: args })).content[0].text;

const list = await c.listTools();
console.log("tools:", list.tools.map(x => x.name).join(", "));
assert.equal(list.tools.length, 15, "expected 15 tools");

assert.match(await call("format_html", { code: "<div><p>hi</p></div>" }), /<div><p>hi<\/p><\/div>/);
assert.match(await call("format_css", { code: ".a{color:red}" }), /\.a \{\n\s+color: red;\n\}/);
assert.match(await call("format_js", { code: "const x={a:1}" }), /const x = \{ a: 1 \};/);
assert.match(await call("format_js", { code: "const x: number = 1", typescript: true }), /const x: number = 1;/);
assert.equal(await call("minify_css", { code: ".btn { color: #ff0000; margin: 0px 0px 0px 0px; }" }), ".btn{color:red;margin:0}");
assert.match(await call("minify_js", { code: "function add(a, b) { return a + b; } console.log(add(1, 2));" }), /function add\(.,.\)\{return/);
assert.match(await call("minify_html", { code: "<!-- c --><div>  <p>hi</p>  </div>" }), /^<div><p>hi<\/p><\/div>$/);
assert.match(await call("validate_html", { code: "<div><span>hi</div>" }), /close-order/);
assert.match(await call("validate_html", { code: '<!DOCTYPE html><html lang="en"><head><title>T</title></head><body><p>ok</p></body></html>' }), /Valid HTML/);
assert.match(await call("validate_js", { code: "function oops( {" }), /Syntax error/);
assert.match(await call("validate_js", { code: "const a = 1;" }), /Valid JavaScript/);

const info = await call("inspect_html", { code: "<html lang='en'><head><title>My Page</title><meta name='description' content='desc'></head><body><h1>Hello</h1><img src='a.png'><a href='/x'>x</a></body></html>" });
assert.match(info, /title: My Page/); assert.match(info, /images missing alt: 1/); assert.match(info, /h1: Hello/);

const md = await call("html_to_markdown", { code: "<h1>Title</h1><p>Hello <strong>world</strong></p>" });
assert.match(md, /# Title/); assert.match(md, /\*\*world\*\*/);

const jsx = await call("transform_js", { code: "const el = <div className='a'>hi</div>;", loader: "jsx" });
assert.match(jsx, /React\.createElement|jsx/);
const ts = await call("transform_js", { code: "const n: number = 1; console.log(n);", loader: "ts" });
assert.match(ts, /const n = 1;/);

const jsBugs = await call("find_bugs", { code: "var x = 1; if (x == '1') { debugger; }", language: "js" });
assert.match(jsBugs, /eqeqeq/); assert.match(jsBugs, /no-var/); assert.match(jsBugs, /no-debugger/);
const jsFix = await call("fix_bugs", { code: "var x = 1; if (x == '1') { debugger; } y = 2;", language: "js" });
assert.match(jsFix, /const x = 1/); assert.match(jsFix, /x === '1'/); assert.match(jsFix, /no-debugger/); assert.match(jsFix, /no-undef/);
const cssBugs = await call("find_bugs", { code: "a { widht: 2px; }", language: "css" });
assert.match(cssBugs, /widht|Unknown property/i);
const htmlFix = await call("fix_bugs", { code: "<html><body><img src='a.png'><p>hi</p></body></html>", language: "html" });
assert.match(htmlFix, /<!DOCTYPE html>/); assert.match(htmlFix, /lang="en"/); assert.match(htmlFix, /alt=""/);
const autoLang = await call("find_bugs", { code: "const a = 1; a == 2;", language: "auto" });
assert.match(autoLang, /eqeqeq/);
const icon = await call("make_icons", { text: "Pixel Forge", kind: "icon" });
assert.match(icon, /^<svg xmlns/); assert.match(icon, /viewBox="0 0 512 512"/); assert.match(icon, />P</);
const glyphIcon = await call("make_icons", { text: "Zap", kind: "icon", glyph: "bolt" });
assert.match(glyphIcon, /polygon points="10,-62/);
const logo = await call("make_icons", { text: "Pixel Forge", subtitle: "Make games", kind: "logo", shape: "hexagon", style: "horizontal", glyph: "rocket" });
assert.match(logo, /^<svg xmlns/); assert.match(logo, /Pixel Forge/); assert.doesNotMatch(logo, /linearGradient/);
const logoBadge = await call("make_icons", { text: "Arcade", kind: "logo", style: "badge", background: "light", shape: "rounded", gradient: true });
assert.match(logoBadge, /linearGradient/);
assert.match(logoBadge, /Arcade/); assert.match(logoBadge, /#F4F4F2/);
for (const game of ["snake", "breakout", "pong", "memory", "2048", "flappy", "tictactoe"]) {
  const html = await call("make_game", { game, width: 480, height: 480 });
  assert.match(html, /^<!DOCTYPE html>/); assert.match(html, /<canvas|<div id="board"/); assert.match(html, /requestAnimationFrame|onclick|addEventListener/);
  const script = html.split("<script>")[1].split("</script>")[0];
  new Function(script);
}
const tmp = mkdtempSync(path.join(os.tmpdir(), "webdevmcp-"));
const out = await call("make_icons", { text: "Fav", kind: "icon", sizes: [64], exports: ["ico", "icns"], path: path.join(tmp, "fav.svg") });
assert.match(out, /Saved favicon/); assert.match(out, /Saved macOS icon/);
assert.ok(existsSync(path.join(tmp, "fav.ico"))); assert.ok(existsSync(path.join(tmp, "fav.icns")));
assert.ok(statSync(path.join(tmp, "fav.ico")).size > 100); assert.ok(statSync(path.join(tmp, "fav.icns")).size > 1000);
const webDir = mkdtempSync(path.join(os.tmpdir(), "webpreset-"));
const webOut = await call("make_icons", { text: "Site", kind: "icon", glyph: "code", preset: "web", path: path.join(webDir, "site.svg") });
for (const f of ["favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "site.webmanifest"]) assert.ok(existsSync(path.join(webDir, f)), "missing " + f);
assert.match(webOut, /Saved site.webmanifest/);
rmSync(webDir, { recursive: true, force: true });
rmSync(tmp, { recursive: true, force: true });
console.log("all 15 tools OK");
await c.close();
