#!/usr/bin/env node
// web-dev-mcp — an MCP server for HTML, CSS and JavaScript.
// Tools: format_*, minify_*, validate_html, validate_js.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import prettier from "prettier";
import CleanCSS from "clean-css";
import { minify as minifyJs } from "terser";
import { minify as minifyHtml } from "html-minifier-terser";
import { HtmlValidate } from "html-validate";
import vm from "node:vm";
import * as cheerio from "cheerio";
import TurndownService from "turndown";
import { transform as esbuildTransform } from "esbuild";
import { Linter } from "eslint";
import { validate as cssValidate } from "csstree-validator";
import { writeFile, mkdir } from "node:fs/promises";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path_ from "node:path";
import { Resvg } from "@resvg/resvg-js";

const server = new McpServer({ name: "web-dev-mcp", version: "1.4.0" });

const text = (s) => ({ content: [{ type: "text", text: s }] });
const fail = (s) => ({ content: [{ type: "text", text: s }], isError: true });

async function format(code, parser, printWidth = 80) {
  return prettier.format(code, { parser, printWidth, tabWidth: 2, semi: true });
}

// ---------- Formatting ----------

server.tool(
  "format_html",
  "Pretty-print HTML using Prettier.",
  { code: z.string().describe("HTML source"), printWidth: z.number().int().min(40).max(200).optional() },
  async ({ code, printWidth }) => {
    try { return text(await format(code, "html", printWidth)); }
    catch (e) { return fail(`HTML format error: ${e.message}`); }
  }
);

server.tool(
  "format_css",
  "Pretty-print CSS using Prettier.",
  { code: z.string().describe("CSS source"), printWidth: z.number().int().min(40).max(200).optional() },
  async ({ code, printWidth }) => {
    try { return text(await format(code, "css", printWidth)); }
    catch (e) { return fail(`CSS format error: ${e.message}`); }
  }
);

server.tool(
  "format_js",
  "Pretty-print JavaScript using Prettier.",
  {
    code: z.string().describe("JavaScript source"),
    printWidth: z.number().int().min(40).max(200).optional(),
    typescript: z.boolean().optional().describe("Parse as TypeScript instead of Babel JS")
  },
  async ({ code, printWidth, typescript }) => {
    try { return text(await format(code, typescript ? "typescript" : "babel", printWidth)); }
    catch (e) { return fail(`JS format error: ${e.message}`); }
  }
);

// ---------- Minification ----------

server.tool(
  "minify_css",
  "Minify CSS with clean-css.",
  { code: z.string().describe("CSS source") },
  async ({ code }) => {
    try {
      const out = new CleanCSS({}).minify(code);
      if (out.errors?.length) return fail(`CSS minify error: ${out.errors.join("; ")}`);
      return text(out.styles);
    } catch (e) { return fail(`CSS minify error: ${e.message}`); }
  }
);

server.tool(
  "minify_js",
  "Minify JavaScript with Terser.",
  {
    code: z.string().describe("JavaScript source"),
    mangle: z.boolean().optional().describe("Mangle variable names (default true)")
  },
  async ({ code, mangle }) => {
    try {
      const out = await minifyJs(code, { mangle: mangle !== false, compress: true });
      if (!out.code) return fail("JS minify produced no output");
      return text(out.code);
    } catch (e) { return fail(`JS minify error: ${e.message}`); }
  }
);

server.tool(
  "minify_html",
  "Minify HTML (collapses whitespace, removes comments and optional quotes).",
  { code: z.string().describe("HTML source") },
  async ({ code }) => {
    try {
      const out = await minifyHtml(code, {
        collapseWhitespace: true,
        removeComments: true,
        removeRedundantAttributes: true,
        useShortDoctype: true,
        minifyCSS: true,
        minifyJS: true
      });
      return text(out);
    } catch (e) { return fail(`HTML minify error: ${e.message}`); }
  }
);

// ---------- Validation ----------

const validator = new HtmlValidate({
  extends: ["html-validate:recommended"],
  rules: { "no-inline-style": "off", "require-sri": "off" }
});

server.tool(
  "validate_html",
  "Validate HTML with html-validate and list errors/warnings with line and column.",
  { code: z.string().describe("HTML source") },
  async ({ code }) => {
    try {
      const report = await validator.validateString(code);
      const msgs = report.results.flatMap((r) =>
        r.messages.map((m) => `line ${m.line}:${m.column}  ${m.ruleId}  ${m.message}`)
      );
      if (!msgs.length) return text("Valid HTML — no errors or warnings.");
      const errors = report.errorCount, warnings = report.warningCount;
      return text(`${errors} error(s), ${warnings} warning(s)\n` + msgs.join("\n"));
    } catch (e) { return fail(`HTML validate error: ${e.message}`); }
  }
);

server.tool(
  "validate_js",
  "Check JavaScript syntax (no execution). Reports the syntax error if invalid.",
  { code: z.string().describe("JavaScript source") },
  async ({ code }) => {
    try {
      new vm.Script(code, { filename: "input.js" });
      return text("Valid JavaScript syntax — no syntax errors.");
    } catch (e) {
      return text(`Syntax error: ${e.message}`);
    }
  }
);

// ---------- Inspection & conversion ----------

server.tool(
  "inspect_html",
  "Summarize an HTML document: title, lang, meta, headings, links, images (with missing alt), scripts and stylesheets.",
  { code: z.string().describe("HTML source") },
  async ({ code }) => {
    try {
      const $ = cheerio.load(code);
      const headings = $("h1,h2,h3,h4,h5,h6").map((_, el) => {
        const tag = el.tagName.toLowerCase();
        return `${tag}: ${$(el).text().trim().replace(/\s+/g, " ")}`;
      }).get();
      const links = $("a[href]").map((_, el) => $(el).attr("href")).get();
      const images = $("img").map((_, el) => ({ src: $(el).attr("src") ?? "", alt: $(el).attr("alt") ?? null })).get();
      const missingAlt = images.filter((i) => i.alt === null || i.alt.trim() === "");
      const scripts = $("script[src]").map((_, el) => $(el).attr("src")).get();
      const styles = $("link[rel='stylesheet']").map((_, el) => $(el).attr("href")).get();
      const meta = $("meta[name],meta[property]").map((_, el) => `${$(el).attr("name") ?? $(el).attr("property")}=${$(el).attr("content") ?? ""}`).get();
      const lines = [
        `title: ${$("title").first().text().trim() || "(none)"}`,
        `lang: ${$("html").attr("lang") || "(none)"}`,
        `viewport: ${$("meta[name='viewport']").attr("content") || "(missing)"}`,
        `meta: ${meta.length ? meta.join("; ") : "(none)"}`,
        `headings (${headings.length}): ${headings.length ? "\n  - " + headings.join("\n  - ") : "(none)"}`,
        `links (${links.length}): ${links.length ? links.join(", ") : "(none)"}`,
        `images (${images.length}): ${images.map((i) => `${i.src} [alt: ${i.alt === null ? "MISSING" : JSON.stringify(i.alt)}]`).join(", ") || "(none)"}`,
        `images missing alt: ${missingAlt.length}`,
        `external scripts (${scripts.length}): ${scripts.join(", ") || "(none)"}`,
        `stylesheets (${styles.length}): ${styles.join(", ") || "(none)"}`
      ];
      return text(lines.join("\n"));
    } catch (e) { return fail(`HTML inspect error: ${e.message}`); }
  }
);

server.tool(
  "html_to_markdown",
  "Convert HTML content to Markdown.",
  { code: z.string().describe("HTML source") },
  async ({ code }) => {
    try {
      const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
      return text(td.turndown(code));
    } catch (e) { return fail(`HTML→Markdown error: ${e.message}`); }
  }
);

server.tool(
  "transform_js",
  "Transform TypeScript, JSX or modern JS down to a target JS version with esbuild.",
  {
    code: z.string().describe("Source code"),
    loader: z.enum(["js", "jsx", "ts", "tsx"]).optional().describe("Source syntax (default js)"),
    target: z.string().optional().describe("Output target, e.g. es2015, es2020, esnext (default es2020)"),
    minify: z.boolean().optional().describe("Minify output")
  },
  async ({ code, loader, target, minify }) => {
    try {
      const out = await esbuildTransform(code, {
        loader: loader ?? "js",
        target: target ?? "es2020",
        minify: minify === true,
        format: "esm"
      });
      return text(out.code);
    } catch (e) { return fail(`JS transform error: ${e.message}`); }
  }
);

// ---------- Bug finding & fixing ----------

const BROWSER_GLOBALS = {
  window: "readonly", document: "readonly", console: "readonly", navigator: "readonly",
  location: "readonly", localStorage: "readonly", sessionStorage: "readonly",
  setTimeout: "readonly", setInterval: "readonly", clearTimeout: "readonly", clearInterval: "readonly",
  requestAnimationFrame: "readonly", cancelAnimationFrame: "readonly", fetch: "readonly",
  alert: "readonly", confirm: "readonly", prompt: "readonly", Image: "readonly",
  Event: "readonly", CustomEvent: "readonly", HTMLElement: "readonly", customElements: "readonly",
  URL: "readonly", URLSearchParams: "readonly", FormData: "readonly", DOMParser: "readonly",
  Element: "readonly", Node: "readonly", MutationObserver: "readonly", IntersectionObserver: "readonly"
};

function jsLintConfig(extra = {}) {
  return {
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: BROWSER_GLOBALS },
    rules: {
      eqeqeq: "error",
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error",
      "no-constant-condition": "warn",
      "no-dupe-keys": "error",
      "no-dupe-args": "error",
      "no-unreachable": "error",
      "no-empty": "warn",
      "no-self-assign": "error",
      "no-cond-assign": "error",
      "valid-typeof": "error",
      "no-undef": "error",
      "no-unused-vars": ["warn", { args: "none" }],
      ...extra
    }
  };
}

const linter = new Linter();

function jsIssues(code) {
  return linter.verify(code, jsLintConfig()).map((m) => ({
    line: m.line, column: m.column + 1, severity: m.severity === 2 ? "error" : "warning",
    rule: m.ruleId || "parse", message: m.message, fixable: Boolean(m.fix)
  }));
}

function jsFixable(code) {
  const rules = {
    eqeqeq: "error", "no-var": "error", "prefer-const": "error",
    "no-debugger": "error", "no-extra-semi": "error", "no-dupe-keys": "error",
    "no-self-assign": "error", "no-cond-assign": "error", "no-unreachable": "error"
  };
  return linter.verifyAndFix(code, jsLintConfig(rules));
}

function fmtIssue(i) {
  return `line ${i.line}:${i.column}  ${i.severity}  ${i.rule}  ${i.message}${i.fixable ? "  (autofixable)" : ""}`;
}

server.tool(
  "find_bugs",
  "Find likely bugs in HTML (html-validate), CSS (csstree) or JavaScript (ESLint rules). language=auto detects from the code.",
  {
    code: z.string().describe("Source code"),
    language: z.enum(["auto", "html", "css", "js"]).optional().describe("Defaults to auto")
  },
  async ({ code, language }) => {
    const lang = language && language !== "auto" ? language : detectLang(code);
    if (lang === "html") {
      try {
        const report = await validator.validateString(code);
        const msgs = report.results.flatMap((r) => r.messages.map((m) => `line ${m.line}:${m.column}  ${m.severity === 2 ? "error" : "warning"}  ${m.ruleId}  ${m.message}`));
        return text(msgs.length ? `${msgs.length} issue(s):\n` + msgs.join("\n") : "No HTML issues found.");
      } catch (e) { return fail(`HTML check error: ${e.message}`); }
    }
    if (lang === "css") {
      const errs = cssValidate(code, { filename: "input.css" });
      const lines = errs.map((e) => `line ${e.line ?? "?"}:${e.column ?? "?"}  error  ${e.name || "css"}  ${e.message}`);
      return text(lines.length ? `${lines.length} issue(s):\n` + lines.join("\n") : "No CSS issues found.");
    }
    if (lang === "js") {
      const issues = jsIssues(code);
      return text(issues.length ? `${issues.length} issue(s):\n` + issues.map(fmtIssue).join("\n") : "No JavaScript issues found.");
    }
    return fail(`Unknown language: ${lang}`);
  }
);

function detectLang(code) {
  const t = code.trim();
  if (/^<(!doctype|html|head|body|div|span|p|section|main|script|style|template)/i.test(t) || /<\/?[a-z][^>]*>/i.test(t)) return "html";
  if (/[{]\s*[a-z-]+\s*:\s*[^;]+;?[\s\S]*[}]/i.test(t) && !/function\s|=>|\bconst\b|\blet\b/.test(t)) return "css";
  return "js";
}

server.tool(
  "fix_bugs",
  "Find and auto-fix safe bugs in HTML, CSS or JavaScript. Returns the fixed code and what was fixed / what remains.",
  {
    code: z.string().describe("Source code"),
    language: z.enum(["auto", "html", "css", "js"]).optional().describe("Defaults to auto")
  },
  async ({ code, language }) => {
    const lang = language && language !== "auto" ? language : detectLang(code);
    const fixed = [];
    let out = code;
    if (lang === "js") {
      const res = jsFixable(code);
      out = res.output;
      const beforeEq = out;
      out = out.replace(/(?<![=!<>])([=!])=\s*((?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\d+(?:\.\d+)?|true|false))/g,
        (m, op, lit) => `${op}== ${lit}`);
      if (out !== beforeEq) fixed.push("changed loose == / != against a literal to === / !==");
      if (res.fixed) fixed.push("applied ESLint autofixes (var→let/const, duplicate keys, extra semicolons, unreachable code)");
      const remaining = jsIssues(out);
      return text(codeReport(out, fixed, remaining.map(fmtIssue), "JavaScript"));
    }
    if (lang === "html") {
      if (!/^\s*<!doctype\s+html/i.test(out)) { out = "<!DOCTYPE html>\n" + out.trimStart(); fixed.push("added missing <!DOCTYPE html>"); }
      if (/<html\b/i.test(out) && !/<html[^>]*\blang=/i.test(out)) {
        out = out.replace(/<html\b/i, '<html lang="en"'); fixed.push('added lang="en" to <html>');
      }
      out = out.replace(/<img\b((?:(?!>).)*?)>/gis, (m, attrs) => {
        if (/\balt\s*=/i.test(attrs)) return m;
        fixed.push("added empty alt=\"\" to <img>");
        return `<img${attrs} alt="">`;
      });
      out = out.replace(/\s+(alt|src|href|class|id|lang)=\'([^\']*)\'/g, (m, a, v) => ` ${a}="${v}"`);
      if (out !== code && fixed.length === 0) fixed.push("normalized attribute quotes to double quotes");
      const report = await validator.validateString(out);
      const remaining = report.results.flatMap((r) => r.messages.map((m) => `line ${m.line}:${m.column}  ${m.severity === 2 ? "error" : "warning"}  ${m.ruleId}  ${m.message}`));
      return text(codeReport(out, fixed, remaining, "HTML"));
    }
    if (lang === "css") {
      const min = new CleanCSS({}).minify(code);
      if (!min.errors?.length && min.styles && min.styles !== code) {
        out = min.styles; fixed.push("normalized CSS (0px→0, shorthand, duplicates)");
      }
      const errs = cssValidate(out, { filename: "input.css" });
      const remaining = errs.map((e) => `line ${e.line ?? "?"}:${e.column ?? "?"}  error  ${e.message}`);
      return text(codeReport(out, fixed, remaining, "CSS"));
    }
    return fail(`Unknown language: ${lang}`);
  }
);

function codeReport(code, fixed, remaining, label) {
  const lines = [];
  lines.push(`Fixed ${fixed.length} thing(s):`);
  lines.push(fixed.length ? fixed.map((f) => "- " + f).join("\n") : "- nothing");
  lines.push("");
  lines.push(`Remaining ${label} issues:`);
  lines.push(remaining.length ? remaining.map((f) => "- " + f).join("\n") : "- none");
  lines.push("");
  lines.push("--- fixed code ---");
  lines.push(code);
  return lines.join("\n");
}

// ---------- Logo & game makers ----------

server.tool(
  "make_icons",
  "Generate an icon set or a logo. kind=icon makes a square monogram app icon (SVG + optional PNG sizes); kind=logo makes a horizontal/stacked/badge wordmark logo.",
  {
    text: z.string().describe("Brand / game name"),
    subtitle: z.string().optional().describe("Tagline under the name (logo kind only)"),
    kind: z.enum(["icon", "logo"]).optional().describe("Default: icon"),
    shape: z.enum(["hexagon", "circle", "shield", "rounded", "diamond"]).optional().describe("Mark shape (default rounded)"),
    style: z.enum(["horizontal", "stacked", "badge"]).optional().describe("Logo layout"),
    primary: z.string().optional().describe("Mark colour (default ink/off-white)"),
    secondary: z.string().optional().describe("Second colour, only used when gradient=true"),
    gradient: z.boolean().optional().describe("Use a gradient mark instead of a solid one (default false)"),
    background: z.enum(["dark", "light", "transparent"]).optional(),
    glyph: z.enum(["monogram", "bolt", "star", "heart", "leaf", "rocket", "code", "atom", "gamepad"]).optional().describe("Mark artwork: monogram (default) or a built-in glyph"),
    preset: z.enum(["app", "web"]).optional().describe("When saving: app = SVG + PNG sizes; web = favicon.ico, apple-touch-icon, 192/512 icons and webmanifest"),
    sizes: z.array(z.number().int().min(16).max(2048)).optional().describe("PNG sizes to render for icon kind (default 256, 512)"),
    exports: z.array(z.enum(["ico", "icns"])).optional().describe("Extra icon exports: ico (favicon) and/or icns (macOS app icon)"),
    path: z.string().optional().describe("File path for the SVG; PNGs are written next to it as <name>-<size>.png")
  },
  async ({ text: name, subtitle, kind, shape, style, primary, secondary, background, gradient, glyph, preset, sizes, exports, path }) => {
    try {
      const k = kind || "icon";
      const sh = shape || "rounded", st = style || "horizontal", bg = background || "dark";
      const p = primary || (bg === "dark" ? "#EDEDED" : "#14161A");
      const s = secondary || "#8A8F98";
      const esc = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const points = (n, rad, rot = -Math.PI / 2) => Array.from({ length: n }, (_, i) => {
        const a = rot + (i * 2 * Math.PI) / n;
        return `${(Math.cos(a) * rad).toFixed(1)},${(Math.sin(a) * rad).toFixed(1)}`;
      }).join(" ");
      const iconPath = (r) => {
        if (sh === "hexagon") return `<polygon points="${points(6, r)}"/>`;
        if (sh === "diamond") return `<polygon points="${points(4, r)}"/>`;
        if (sh === "circle") return `<circle r="${r}"/>`;
        if (sh === "shield") return `<path d="M0 -${r} L${r * 0.82} -${r * 0.55} L${r * 0.7} ${r * 0.4} L0 ${r} L-${r * 0.7} ${r * 0.4} L-${r * 0.82} -${r * 0.55} Z"/>`;
        return `<rect x="-${r}" y="-${r}" width="${r * 2}" height="${r * 2}" rx="${Math.round(r * 0.42)}"/>`;
      };
      const initial = (name.trim().match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
      const hex = p.replace("#", "");
      const lum = hex.length >= 6
        ? (parseInt(hex.slice(0, 2), 16) * 0.299 + parseInt(hex.slice(2, 4), 16) * 0.587 + parseInt(hex.slice(4, 6), 16) * 0.114) / 255
        : 0.5;
      const markInk = lum > 0.58 ? "#14161A" : "#FFFFFF";
      const ink = bg === "light" ? "#14161A" : "#F5F5F4";
      const subInk = bg === "light" ? "#6B6F76" : "rgba(245,245,244,0.55)";
      const defs = gradient
        ? `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p}"/><stop offset="1" stop-color="${s}"/></linearGradient></defs>`
        : "";
      const fill = gradient ? "url(#g)" : p;
      const markInkFinal = gradient ? "#FFFFFF" : markInk;
      const glyphName = glyph || "monogram";
      const starPts = Array.from({ length: 10 }, (_, i) => {
        const a = -Math.PI / 2 + i * Math.PI / 5;
        const rad = i % 2 === 0 ? 58 : 25;
        return `${(Math.cos(a) * rad).toFixed(1)},${(Math.sin(a) * rad).toFixed(1)}`;
      }).join(" ");
      const glyphArt = ({
        bolt: `<polygon points="10,-62 -32,6 -6,6 -12,62 32,-10 6,-10"/>`,
        star: `<polygon points="${starPts}"/>`,
        heart: `<path d="M0 52 C-70 8 -62 -44 -24 -44 C-8 -44 0 -32 0 -22 C0 -32 8 -44 24 -44 C62 -44 70 8 0 52 Z"/>`,
        leaf: `<path d="M-46 42 C-50 -10 -6 -50 52 -50 C54 8 18 50 -46 42 Z"/><path d="M-40 36 L22 -26" stroke="${fill}" stroke-width="8" stroke-linecap="round" fill="none"/>`,
        rocket: `<path d="M0 -60 C34 -34 40 6 24 36 L10 30 L0 52 L-10 30 L-24 36 C-40 6 -34 -34 0 -60 Z"/><circle cx="0" cy="-8" r="12" fill="${fill}"/><path d="M-14 28 q14 26 28 0" fill="none" stroke="${fill}" stroke-width="7" stroke-linecap="round"/>`,
        code: `<path d="M-28 -22 L-54 0 L-28 22 M28 -22 L54 0 L28 22 M10 -34 L-10 34" fill="none" stroke="${markInkFinal}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`,
        atom: `<g fill="none" stroke="${markInkFinal}" stroke-width="7"><ellipse rx="58" ry="22"/><ellipse rx="58" ry="22" transform="rotate(60)"/><ellipse rx="58" ry="22" transform="rotate(120)"/></g><circle r="11" fill="${markInkFinal}"/>`,
        gamepad: `<path d="M-72 -20 h144 c20 0 32 14 36 32 l8 32 c4 18 -10 32 -26 24 c-10 -5 -16 -12 -22 -22 l-8 -12 h-124 l-8 12 c-6 10 -12 17 -22 22 c-16 8 -30 -6 -26 -24 l8 -32 c4 -18 16 -32 36 -32 z"/><rect x="-46" y="-14" width="12" height="36" rx="4" fill="${fill}"/><rect x="-58" y="-2" width="36" height="12" rx="4" fill="${fill}"/><circle cx="34" cy="-6" r="7" fill="${fill}"/><circle cx="50" cy="8" r="7" fill="${fill}"/>`
      })[glyphName];
      const markArt = (r) => {
        const base = `<g transform="scale(${r / 100})">`;
        if (glyphName === "monogram" || !glyphArt) {
          return `<text x="0" y="${r * 0.36}" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="${r * 1.02}" font-weight="700" fill="${markInkFinal}">${esc(initial)}</text>`;
        }
        return `${base}${glyphArt}</g>`;
      };
      let svg, W, H;
      if (k === "icon") {
        W = H = 512;
        const r = 148;
        const bgRect = bg === "transparent" ? "" : `<rect width="512" height="512" rx="112" fill="${bg === "dark" ? "#0E1014" : "#F4F4F2"}"/>`;
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
${defs}
${bgRect}
<g transform="translate(256 256)"><g fill="${fill}">${iconPath(r)}</g><g transform="translate(0 0)" fill="${markInkFinal}">${markArt(r)}</g></g>
</svg>`;
      } else {
        W = st === "stacked" || st === "badge" ? 420 : 640;
        H = st === "stacked" ? 420 : st === "badge" ? 420 : 240;
        const cx = st === "horizontal" ? 120 : W / 2;
        const cy = st === "horizontal" ? H / 2 : 150;
        const r = sh === "rounded" ? 66 : 74;
        const fs = st === "horizontal" ? 74 : 58;
        const bgRect = bg === "transparent" ? "" : `<rect width="${W}" height="${H}" rx="28" fill="${bg === "dark" ? "#0E1014" : "#F4F4F2"}"/>`;
        const textX = st === "horizontal" ? 232 : W / 2;
        const textY = st === "horizontal" ? H / 2 + 6 : 292;
        const anchor = st === "horizontal" ? "start" : "middle";
        const subEl = subtitle ? `<text x="${textX}" y="${textY + 36}" text-anchor="${anchor}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="18" font-weight="500" fill="${subInk}">${esc(subtitle)}</text>` : "";
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
${defs}
${bgRect}
<g transform="translate(${cx} ${cy})"><g fill="${fill}">${iconPath(r)}</g><g fill="${markInkFinal}">${markArt(r)}</g></g>
<text x="${textX}" y="${textY}" text-anchor="${anchor}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="${fs}" font-weight="700" letter-spacing="-1.5" fill="${ink}">${esc(name)}</text>
${subEl}
</svg>`;
      }
      let saved = "";
      if (path) {
        const svgPath = path.endsWith(".svg") ? path : path + ".svg";
        await mkdir(path_.dirname(svgPath), { recursive: true });
        await writeFile(svgPath, svg, "utf8");
        saved += `Saved SVG to ${svgPath}\n`;
        if (k === "icon") {
          const outSizes = sizes && sizes.length ? sizes : [256, 512];
          const base = svgPath.replace(/\.svg$/i, "");
          for (const size of outSizes) {
            const png = new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
            const out = `${base}-${size}.png`;
            await writeFile(out, png);
            saved += `Saved PNG ${size}px to ${out}\n`;
          }
          for (const fmt of exports || []) {
            if (fmt === "ico") {
              const icoSizes = [16, 32, 48, 64];
              const frames = icoSizes.map((sz) => new Resvg(svg, { fitTo: { mode: "width", value: sz } }).render().asPng());
              const header = Buffer.alloc(6);
              header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(frames.length, 4);
              const entries = []; let offset = 6 + 16 * frames.length;
              frames.forEach((buf, i) => {
                const e = Buffer.alloc(16);
                e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 0);
                e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 1);
                e.writeUInt8(0, 2); e.writeUInt8(0, 3);
                e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
                e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
                entries.push(e); offset += buf.length;
              });
              const icoPath = `${base}.ico`;
              await writeFile(icoPath, Buffer.concat([header, ...entries, ...frames]));
              saved += `Saved favicon to ${icoPath}\n`;
            } else if (fmt === "icns") {
              if (process.platform !== "darwin") { saved += "icns export needs macOS (iconutil) — skipped\n"; continue; }
              const tmp = mkdtempSync(path_.join(os.tmpdir(), "atomic-icns-"));
              const setDir = path_.join(tmp, "icon.iconset");
              await mkdir(setDir, { recursive: true });
              const map = { "icon_16x16.png": 16, "icon_16x16@2x.png": 32, "icon_32x32.png": 32, "icon_32x32@2x.png": 64, "icon_128x128.png": 128, "icon_128x128@2x.png": 256, "icon_256x256.png": 256, "icon_256x256@2x.png": 512, "icon_512x512.png": 512, "icon_512x512@2x.png": 1024 };
              for (const [fn, sz] of Object.entries(map)) {
                writeFileSync(path_.join(setDir, fn), new Resvg(svg, { fitTo: { mode: "width", value: sz } }).render().asPng());
              }
              const icnsPath = `${base}.icns`;
              const r = spawnSync("iconutil", ["-c", "icns", setDir, "-o", icnsPath]);
              if (r.status === 0) saved += `Saved macOS icon to ${icnsPath}\n`;
              else saved += `iconutil failed: ${r.stderr?.toString().trim() || "unknown"}\n`;
              rmSync(tmp, { recursive: true, force: true });
            }
          }
        }
        if (preset === "web") {
          const base = svgPath.replace(/\.svg$/i, "");
          const dir = path_.dirname(svgPath);
          const webSizes = [["apple-touch-icon", 180], ["icon-192", 192], ["icon-512", 512]];
          for (const [nm, sz] of webSizes) {
            const png = new Resvg(svg, { fitTo: { mode: "width", value: sz } }).render().asPng();
            await writeFile(path_.join(dir, `${nm}.png`), png);
            saved += `Saved ${nm}.png\n`;
          }
          const icoSizes = [16, 32, 48, 64];
          const frames = icoSizes.map((sz) => new Resvg(svg, { fitTo: { mode: "width", value: sz } }).render().asPng());
          const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(frames.length, 4);
          const entries = []; let offset = 6 + 16 * frames.length;
          frames.forEach((buf, i) => {
            const e = Buffer.alloc(16);
            e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 0); e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 1);
            e.writeUInt8(0, 2); e.writeUInt8(0, 3); e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
            e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12); entries.push(e); offset += buf.length;
          });
          await writeFile(path_.join(dir, "favicon.ico"), Buffer.concat([header, ...entries, ...frames]));
          saved += `Saved favicon.ico\n`;
          const manifest = { name, icons: [
            { src: "icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "icon-512.png", sizes: "512x512", type: "image/png" }
          ], theme_color: bg === "light" ? "#f4f4f2" : "#0e1014", background_color: bg === "light" ? "#f4f4f2" : "#0e1014", display: "standalone" };
          await writeFile(path_.join(dir, "site.webmanifest"), JSON.stringify(manifest, null, 2));
          saved += `Saved site.webmanifest\n`;
        }
      }
      return text((saved ? saved + "\n" : "") + svg);
    } catch (e) { return fail(`Icon error: ${e.message}`); }
  }
);

const gameShell = (title, css, body, js) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #0e0f13; color: #f4f5f8; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; }
  h1 { margin: 0; font-size: 20px; letter-spacing: 0.2px; }
  canvas { border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.45); touch-action: none; display: block; }
  .hint { color: rgba(255,255,255,.5); font-size: 13px; }
${css}
</style>
</head>
<body>
<h1>${title}</h1>
${body}
<div class="hint">Press Space or click to restart</div>
<script>
${js}
</script>
</body>
</html>`;

function snakeGame(w, h) {
  return gameShell("Snake", "", `<canvas id="c" width="${w}" height="${h}"></canvas><div class="hint">Arrows / WASD to move · Space restarts</div>`, `
const c = document.getElementById('c'), x = c.getContext('2d');
const cols = 24, rows = 24, cell = Math.min(c.width, c.height) / cols;
const W = cols * cell, H = rows * cell;
let snake, dir, nextDir, food, score, alive, timer, last;
function reset() {
  snake = [{x: 11, y: 12}, {x: 10, y: 12}, {x: 9, y: 12}];
  dir = {x: 1, y: 0}; nextDir = {x: 1, y: 0}; score = 0; alive = true; last = 0;
  food = spawn();
  if (timer) cancelAnimationFrame(timer);
  timer = requestAnimationFrame(loop);
}
function spawn() {
  while (true) {
    const f = {x: Math.floor(Math.random() * cols), y: Math.floor(Math.random() * rows)};
    if (!snake.some(s => s.x === f.x && s.y === f.y)) return f;
  }
}
function step() {
  if (!alive) return;
  dir = nextDir;
  const head = {x: snake[0].x + dir.x, y: snake[0].y + dir.y};
  if (head.x < 0 || head.y < 0 || head.x >= cols || head.y >= rows) { alive = false; return; }
  if (snake.some(s => s.x === head.x && s.y === head.y)) { alive = false; return; }
  snake.unshift(head);
  if (head.x === food.x && head.y === food.y) { score++; food = spawn(); } else snake.pop();
}
function draw() {
  x.fillStyle = '#14151b'; x.fillRect(0, 0, W, H);
  x.strokeStyle = 'rgba(255,255,255,.04)'; x.lineWidth = 1;
  for (let i = 0; i <= cols; i++) { x.beginPath(); x.moveTo(i * cell, 0); x.lineTo(i * cell, H); x.stroke(); x.beginPath(); x.moveTo(0, i * cell); x.lineTo(W, i * cell); x.stroke(); }
  x.fillStyle = '#8FB3C7'; x.beginPath(); x.arc((food.x + .5) * cell, (food.y + .5) * cell, cell * .34, 0, Math.PI * 2); x.fill();
  snake.forEach((s, i) => { x.fillStyle = i === 0 ? '#9C93D9' : 'rgba(124,92,255,.7)'; x.beginPath(); x.roundRect(s.x * cell + 2, s.y * cell + 2, cell - 4, cell - 4, 5); x.fill(); });
  x.fillStyle = '#fff'; x.font = 'bold 18px -apple-system, sans-serif'; x.fillText('Score ' + score, 14, 28);
  if (!alive) { x.fillStyle = 'rgba(14,15,19,.72)'; x.fillRect(0, 0, W, H); x.fillStyle = '#fff'; x.textAlign = 'center'; x.font = 'bold 32px -apple-system, sans-serif'; x.fillText('Game Over', W / 2, H / 2 - 8); x.font = '16px -apple-system, sans-serif'; x.fillText('Score ' + score + ' — press Space', W / 2, H / 2 + 26); x.textAlign = 'left'; }
}
function loop(ts) {
  if (ts - last > 110) { step(); last = ts; }
  draw(); timer = requestAnimationFrame(loop);
}
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); reset(); return; }
  if (['arrowup','w'].includes(k) && dir.y === 0) nextDir = {x: 0, y: -1};
  if (['arrowdown','s'].includes(k) && dir.y === 0) nextDir = {x: 0, y: 1};
  if (['arrowleft','a'].includes(k) && dir.x === 0) nextDir = {x: -1, y: 0};
  if (['arrowright','d'].includes(k) && dir.x === 0) nextDir = {x: 1, y: 0};
});
reset();
`);
}

function breakoutGame(w, h) {
  return gameShell("Breakout", "", `<canvas id="c" width="${w}" height="${h}"></canvas><div class="hint">Mouse or ← → to move · Space restarts</div>`, `
const c = document.getElementById('c'), x = c.getContext('2d');
let paddle, ball, bricks, score, lives, over, right, left;
function reset() {
  paddle = {x: c.width / 2 - 50, y: c.height - 34, w: 100, h: 12};
  ball = {x: c.width / 2, y: c.height - 60, vx: 4.2 * (Math.random() < .5 ? -1 : 1), vy: -5, r: 7};
  bricks = []; score = 0; lives = 3; over = false;
  const bw = (c.width - 60) / 8;
  for (let r = 0; r < 5; r++) for (let i = 0; i < 8; i++) bricks.push({x: 30 + i * bw, y: 40 + r * 26, w: bw - 6, h: 18, on: true, hit: 0});
}
function draw() {
  x.fillStyle = '#14151b'; x.fillRect(0, 0, c.width, c.height);
  bricks.forEach(b => { if (!b.on) return; x.fillStyle = ['#9C93D9','#8FB3C7','#C98A9A','#C9B27A','#86B39A'][b.hit]; x.beginPath(); x.roundRect(b.x, b.y, b.w, b.h, 4); x.fill(); });
  x.fillStyle = '#f4f5f8'; x.beginPath(); x.roundRect(paddle.x, paddle.y, paddle.w, paddle.h, 6); x.fill();
  x.beginPath(); x.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2); x.fill();
  x.font = 'bold 16px -apple-system, sans-serif'; x.fillText('Score ' + score + '   Lives ' + lives, 16, 26);
  if (over) { x.fillStyle = 'rgba(14,15,19,.72)'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.textAlign = 'center'; x.font = 'bold 30px -apple-system, sans-serif'; x.fillText(score >= bricks.length ? 'You Win!' : 'Game Over', c.width / 2, c.height / 2 - 6); x.font = '16px -apple-system, sans-serif'; x.fillText('Score ' + score + ' — press Space', c.width / 2, c.height / 2 + 28); x.textAlign = 'left'; }
}
function step() {
  if (over) return;
  if (left) paddle.x -= 7; if (right) paddle.x += 7;
  paddle.x = Math.max(0, Math.min(c.width - paddle.w, paddle.x));
  ball.x += ball.vx; ball.y += ball.vy;
  if (ball.x < ball.r || ball.x > c.width - ball.r) ball.vx *= -1;
  if (ball.y < ball.r) ball.vy *= -1;
  if (ball.y > paddle.y - ball.r && ball.y < paddle.y + paddle.h && ball.x > paddle.x - ball.r && ball.x < paddle.x + paddle.w + ball.r && ball.vy > 0) {
    const hit = (ball.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2);
    ball.vx = hit * 6.5; ball.vy = -Math.abs(ball.vy);
  }
  for (const b of bricks) {
    if (!b.on) continue;
    if (ball.x > b.x - ball.r && ball.x < b.x + b.w + ball.r && ball.y > b.y - ball.r && ball.y < b.y + b.h + ball.r) {
      b.on = false; score++; ball.vy *= -1; break;
    }
  }
  if (bricks.every(b => !b.on)) over = true;
  if (ball.y > c.height + 20) {
    lives--;
    if (lives <= 0) over = true;
    else { ball.x = c.width / 2; ball.y = c.height - 60; ball.vx = 4.2 * (Math.random() < .5 ? -1 : 1); ball.vy = -5; }
  }
}
function loop() { step(); draw(); requestAnimationFrame(loop); }
c.addEventListener('mousemove', e => { const r = c.getBoundingClientRect(); paddle.x = (e.clientX - r.left) * c.width / r.width - paddle.w / 2; });
addEventListener('keydown', e => { if (e.key === 'ArrowLeft') left = true; if (e.key === 'ArrowRight') right = true; if (e.code === 'Space') { e.preventDefault(); reset(); } });
addEventListener('keyup', e => { if (e.key === 'ArrowLeft') left = false; if (e.key === 'ArrowRight') right = false; });
addEventListener('click', e => { if (e.target === c) reset(); });
reset(); loop();
`);
}

function pongGame(w, h) {
  return gameShell("Pong", "", `<canvas id="c" width="${w}" height="${h}"></canvas><div class="hint">Mouse or ↑ ↓ to move · Space restarts</div>`, `
const c = document.getElementById('c'), x = c.getContext('2d');
let py, ay, by, bx, bvx, bvy, ps, as, up, down, over, target;
function reset() {
  py = c.height / 2 - 45; ay = c.height / 2 - 45; by = c.height / 2 - 45;
  bvx = 5.2 * (Math.random() < .5 ? -1 : 1); bvy = 3.4 * (Math.random() < .5 ? -1 : 1);
  ps = 0; as = 0; over = false; target = c.height / 2;
}
function step() {
  if (over) return;
  if (up) py -= 7; if (down) py += 7;
  py = Math.max(0, Math.min(c.height - 90, py));
  ay += Math.max(-5.2, Math.min(5.2, target - (ay + 45)));
  ay = Math.max(4, Math.min(c.height - 94, ay));
  bx += bvx; by += bvy;
  if (by < 6 || by > c.height - 6) bvy *= -1;
  if (bx < 34 && by > py && by < py + 90 && bvx < 0) { bvx *= -1.04; bvy += (by - py - 45) * 0.03; }
  if (bx > c.width - 34 && by > ay && by < ay + 90 && bvx > 0) { bvx *= -1.04; bvy += (by - ay - 45) * 0.03; }
  if (bx < 0) { as++; over = as >= 5; bx = c.width / 2; by = c.height / 2; bvx = 5; target = c.height / 2; }
  if (bx > c.width) { ps++; over = ps >= 5; bx = c.width / 2; by = c.height / 2; bvx = -5; }
}
function draw() {
  x.fillStyle = '#14151b'; x.fillRect(0, 0, c.width, c.height);
  x.setLineDash([8, 12]); x.strokeStyle = 'rgba(255,255,255,.15)'; x.beginPath(); x.moveTo(c.width / 2, 0); x.lineTo(c.width / 2, c.height); x.stroke(); x.setLineDash([]);
  x.fillStyle = '#9C93D9'; x.beginPath(); x.roundRect(14, py, 12, 90, 6); x.fill();
  x.fillStyle = '#8FB3C7'; x.beginPath(); x.roundRect(c.width - 26, ay, 12, 90, 6); x.fill();
  x.fillStyle = '#fff'; x.beginPath(); x.arc(bx, by, 7, 0, Math.PI * 2); x.fill();
  x.font = 'bold 26px -apple-system, sans-serif'; x.fillStyle = 'rgba(255,255,255,.7)'; x.fillText(String(ps), c.width / 2 - 46, 40); x.fillText(String(as), c.width / 2 + 26, 40);
  if (over) { x.fillStyle = 'rgba(14,15,19,.72)'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.textAlign = 'center'; x.font = 'bold 30px -apple-system, sans-serif'; x.fillText(as >= 5 ? 'CPU Wins' : 'You Win!', c.width / 2, c.height / 2 - 6); x.font = '16px -apple-system, sans-serif'; x.fillText('Press Space to play again', c.width / 2, c.height / 2 + 28); x.textAlign = 'left'; }
}
function loop() { step(); draw(); requestAnimationFrame(loop); }
addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'w') up = true; if (e.key === 'ArrowDown' || e.key === 's') down = true; if (e.code === 'Space') { e.preventDefault(); reset(); } });
addEventListener('keyup', e => { if (e.key === 'ArrowUp' || e.key === 'w') up = false; if (e.key === 'ArrowDown' || e.key === 's') down = false; });
c.addEventListener('mousemove', e => { const r = c.getBoundingClientRect(); py = (e.clientY - r.top) * c.height / r.height - 45; });
reset(); bx = c.width / 2; by = c.height / 2; target = c.height / 2; loop();
`);
}

function memoryGame(w, h) {
  return gameShell("Memory", "", `<div id="board" style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;width:${Math.min(440, w)}px"></div>`, `
const board = document.getElementById('board');
const icons = ['◆','●','▲','■','★','✦','✚','◇'];
let deck, flipped, matched, moves, lock;
function reset() {
  deck = [...icons, ...icons].sort(() => Math.random() - .5);
  flipped = []; matched = 0; moves = 0; lock = false;
  board.innerHTML = '';
  deck.forEach((ic, i) => {
    const b = document.createElement('button');
    b.style.cssText = 'height:96px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:#181a22;color:transparent;font-size:40px;cursor:pointer;transition:background .2s, transform .15s';
    b.textContent = ic;
    b.onclick = () => {
      if (lock || b.dataset.done || flipped.some(f => f.i === i)) return;
      b.style.background = '#2a2440'; b.style.color = '#fff'; b.style.transform = 'scale(1.04)';
      flipped.push({i, el: b});
      if (flipped.length === 2) {
        moves++;
        if (deck[flipped[0].i] === deck[flipped[1].i]) {
          flipped.forEach(f => { f.el.dataset.done = 1; f.el.style.background = '#1d3a33'; f.el.style.color = '#fff'; });
          matched++; flipped = [];
          if (matched === icons.length) setTimeout(() => alert('You won in ' + moves + ' moves!'), 80);
        } else {
          lock = true;
          const bad = flipped; flipped = [];
          setTimeout(() => { bad.forEach(f => { f.el.style.background = '#181a22'; f.el.style.color = 'transparent'; f.el.style.transform = 'none'; }); lock = false; }, 620);
        }
      }
    };
    board.appendChild(b);
  });
}
addEventListener('keydown', e => { if (e.code === 'Space') { e.preventDefault(); reset(); } });
reset();
`);
}


function game2048(w, h) {
  return gameShell("2048", "#board{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;width:" + Math.min(440, w) + "px;background:#181a22;padding:8px;border-radius:14px}#board div{aspect-ratio:1;border-radius:8px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:24px;background:#22252f;color:#e5e7eb}",
  '<div id="board"></div><div class="hint">Arrows / WASD to merge · Space restarts</div>', `
const boardEl = document.getElementById('board');
let g, score, over, won;
function reset() { g = Array.from({length:4},()=>Array(4).fill(0)); score = 0; over = false; won = false; add(); add(); draw(); }
function add() { const empty=[]; for(let r=0;r<4;r++)for(let c=0;c<4;c++)if(!g[r][c])empty.push([r,c]); if(!empty.length)return; const [r,c]=empty[Math.floor(Math.random()*empty.length)]; g[r][c]=Math.random()<.9?2:4; }
function slide(row) { let a=row.filter(v=>v), out=[]; for(let i=0;i<a.length;i++){ if(a[i]===a[i+1]){ out.push(a[i]*2); score+=a[i]*2; if(a[i]*2===2048)won=true; i++; } else out.push(a[i]); } while(out.length<4)out.push(0); return out; }
function move(dir) {
  if(over)return; const before=JSON.stringify(g);
  for(let i=0;i<4;i++){ let line=[]; for(let j=0;j<4;j++){ if(dir==='left')line.push(g[i][j]); if(dir==='right')line.push(g[i][3-j]); if(dir==='up')line.push(g[j][i]); if(dir==='down')line.push(g[3-j][i]); }
    line=slide(line); for(let j=0;j<4;j++){ if(dir==='left')g[i][j]=line[j]; if(dir==='right')g[i][3-j]=line[j]; if(dir==='up')g[j][i]=line[j]; if(dir==='down')g[3-j][i]=line[j]; } }
  if(JSON.stringify(g)!==before){ add(); }
  if(!canMove())over=true; draw();
}
function canMove(){ for(let r=0;r<4;r++)for(let c=0;c<4;c++){ if(!g[r][c])return true; if(c<3&&g[r][c]===g[r][c+1])return true; if(r<3&&g[r][c]===g[r+1][c])return true; } return false; }
const colors = {0:'#22252f',2:'#2c3040',4:'#3a3f55',8:'#5d6b9e',16:'#7a86c4',32:'#9aa6e0',64:'#c3b7e8',128:'#d8b4fe',256:'#f0abfc',512:'#f9a8d4',1024:'#fca5a5',2048:'#fcd34d'};
function draw() {
  boardEl.innerHTML = '';
  for(let r=0;r<4;r++)for(let c=0;c<4;c++){ const d=document.createElement('div'); const v=g[r][c]; d.textContent=v||''; d.style.background=colors[v]||'#fcd34d'; if(v>4)d.style.color='#14161a'; boardEl.appendChild(d); }
  document.title = over ? (won ? 'You win!' : 'Game over') + ' — 2048' : 'Score ' + score + ' — 2048';
}
addEventListener('keydown', e => { const k=e.key.toLowerCase(); if(e.code==='Space'){ e.preventDefault(); reset(); return; } if(['arrowleft','a'].includes(k))move('left'); if(['arrowright','d'].includes(k))move('right'); if(['arrowup','w'].includes(k))move('up'); if(['arrowdown','s'].includes(k))move('down'); });
reset();
`);
}
function flappyGame(w, h) {
  return gameShell("Flappy", "", `<canvas id="c" width="${w}" height="${h}"></canvas><div class="hint">Space / click to flap · Space restarts</div>`, `
const c=document.getElementById('c'), x=c.getContext('2d');
let bird, pipes, score, best=0, over, tick, last, started;
function reset(){ bird={x:110,y:c.height/2,vy:0,r:15}; pipes=[]; score=0; over=false; tick=0; last=performance.now(); started=false; }
function flap(){ if(over){ reset(); return; } started=true; bird.vy=-7.2; }
function spawn(){ const gap=150, top=50+Math.random()*(c.height-gap-100); pipes.push({x:c.width,top,h:gap,passed:false}); }
function step(){
  if(over)return;
  if(!started){ bird.y = c.height/2 + Math.sin(tick/18)*10; tick++; return; }
  tick++; bird.vy += 0.42; bird.y += bird.vy;
  if(tick%80===0) spawn();
  for(const p of pipes){ p.x -= 3; if(!p.passed && p.x < bird.x){ p.passed=true; score++; } if(bird.x+bird.r>p.x && bird.x-bird.r<p.x+62 && (bird.y-bird.r<p.top || bird.y+bird.r>p.top+p.h)){ over=true; } }
  pipes=pipes.filter(p=>p.x>-80);
  if(bird.y+bird.r>c.height-40 || bird.y-bird.r<0){ over=true; }
  if(over) best=Math.max(best,score);
}
function draw(){
  x.fillStyle='#14151b'; x.fillRect(0,0,c.width,c.height);
  x.fillStyle='#1f2733'; x.fillRect(0,c.height-40,c.width,40);
  for(const p of pipes){ x.fillStyle='#8FB3C7'; x.fillRect(p.x,0,62,p.top); x.fillRect(p.x,p.top+p.h,62,c.height-p.top-p.h); }
  x.fillStyle='#9C93D9'; x.beginPath(); x.arc(bird.x,bird.y,bird.r,0,Math.PI*2); x.fill();
  x.fillStyle='#fff'; x.font='bold 20px -apple-system, sans-serif'; x.fillText('Score '+score, 16, 30);
  if(!started){ x.textAlign='center'; x.font='16px -apple-system, sans-serif'; x.fillStyle='rgba(255,255,255,.7)'; x.fillText('Press Space or click to start', c.width/2, c.height/2-60); x.textAlign='left'; }
  if(over){ x.fillStyle='rgba(14,15,19,.72)'; x.fillRect(0,0,c.width,c.height); x.fillStyle='#fff'; x.textAlign='center'; x.font='bold 30px -apple-system, sans-serif'; x.fillText('Game Over', c.width/2, c.height/2-10); x.font='16px -apple-system, sans-serif'; x.fillText('Score '+score+' — best '+best, c.width/2, c.height/2+22); x.textAlign='left'; }
}
function loop(ts){ if(ts-last>16){ step(); draw(); last=ts; } requestAnimationFrame(loop); }
addEventListener('keydown', e=>{ if(e.code==='Space'){ e.preventDefault(); flap(); } });
c.addEventListener('mousedown', e=>{ e.preventDefault(); flap(); });
reset(); requestAnimationFrame(loop);
`);
}
function ticTacToe(w, h) {
  return gameShell("Tic-Tac-Toe", "#board{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;width:" + Math.min(360, w) + "px}#board button{aspect-ratio:1;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:#181a22;color:#f4f5f8;font-size:56px;font-weight:700;cursor:pointer}#board button:disabled{cursor:default}#status{font-size:14px;color:rgba(255,255,255,.6)}",
  '<div id="status">Your turn — X</div><div id="board"></div>', `
const board = document.getElementById('board'), statusEl = document.getElementById('status');
let cells, over;
const wins=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function reset(){ cells=Array(9).fill(''); over=false; render(); statusEl.textContent='Your turn — X'; }
function winner(b){ for(const [a,c,d] of wins){ if(b[a]&&b[a]===b[c]&&b[a]===b[d])return b[a]; } return b.every(v=>v)?'draw':''; }
function render(){ board.innerHTML=''; cells.forEach((v,i)=>{ const btn=document.createElement('button'); btn.textContent=v; btn.disabled=Boolean(v)||over; btn.onclick=()=>play(i); board.appendChild(btn); }); }
function play(i){ if(over||cells[i])return; cells[i]='X'; check(); if(over)return; statusEl.textContent='CPU thinking…'; setTimeout(()=>{ const empty=cells.map((v,j)=>v?null:j).filter(j=>j!==null); if(!empty.length)return; let move=empty[Math.floor(Math.random()*empty.length)]; for(const j of empty){ const t=[...cells]; t[j]='O'; if(winner(t)==='O'){ move=j; break; } } cells[move]='O'; check(); }, 220); }
function check(){ const r=winner(cells); if(r==='X'){ over=true; statusEl.textContent='You win! Press Space'; } else if(r==='O'){ over=true; statusEl.textContent='CPU wins — press Space'; } else if(r==='draw'){ over=true; statusEl.textContent='Draw — press Space'; } else { statusEl.textContent='Your turn — X'; } render(); }
addEventListener('keydown', e=>{ if(e.code==='Space'){ e.preventDefault(); reset(); } });
reset();
`);
}

server.tool(
  "make_game",
  "Generate a complete, playable single-file HTML5 game (snake, breakout, pong or memory). Optionally writes it to a file.",
  {
    game: z.enum(["snake", "breakout", "pong", "memory", "2048", "flappy", "tictactoe"]).describe("Game template"),
    width: z.number().int().min(200).max(1400).optional(),
    height: z.number().int().min(200).max(1200).optional(),
    path: z.string().optional().describe("Optional file path to save the HTML file")
  },
  async ({ game, width, height, path }) => {
    try {
      const w = width || 560, h = height || 560;
      let html;
      if (game === "snake") html = snakeGame(w, h);
      else if (game === "breakout") html = breakoutGame(w, h);
      else if (game === "pong") html = pongGame(w, h);
      else if (game === "memory") html = memoryGame(w, h);
      else if (game === "2048") html = game2048(w, h);
      else if (game === "flappy") html = flappyGame(w, h);
      else html = ticTacToe(w, h);
      if (path) await writeFile(path, html, "utf8");
      return text((path ? `Saved game to ${path}\n\n` : "") + html);
    } catch (e) { return fail(`Game error: ${e.message}`); }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
