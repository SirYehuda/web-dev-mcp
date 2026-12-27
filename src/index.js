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

const server = new McpServer({ name: "web-dev-mcp", version: "1.0.0" });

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

const transport = new StdioServerTransport();
await server.connect(transport);
