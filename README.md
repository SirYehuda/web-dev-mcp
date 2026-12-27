# web-dev-mcp

A small MCP server for HTML, CSS and JavaScript work. Runs locally over stdio.

## Tools

| Tool | What it does |
| --- | --- |
| `format_html` | Pretty-print HTML (Prettier) |
| `format_css` | Pretty-print CSS (Prettier) |
| `format_js` | Pretty-print JS / TypeScript (Prettier) |
| `minify_css` | Minify CSS (clean-css) |
| `minify_js` | Minify JS (Terser) |
| `minify_html` | Minify HTML including inline CSS/JS |
| `validate_html` | Validate HTML and report line/column errors (html-validate) |
| `validate_js` | Check JS syntax without executing it |
| `inspect_html` | Summarize title, lang, meta, headings, links, images (missing alt), scripts, stylesheets |
| `html_to_markdown` | Convert HTML content to Markdown |
| `transform_js` | Transform TypeScript/JSX/modern JS with esbuild (target, minify) |
| `find_bugs` | Detect bugs in HTML/CSS/JS (html-validate, csstree, ESLint) with auto language detection |
| `fix_bugs` | Auto-fix safe bugs (JS lint fixes, missing doctype/lang/img alt, CSS normalization) and report what remains |
| `make_icons` | Icons & logos: monogram or glyph marks (bolt, star, heart, leaf, rocket, code, atom, gamepad), PNG sizes, .ico/.icns exports, and `preset: web` bundles (favicon, apple-touch-icon, 192/512, webmanifest) |
| `make_game` | Generate a complete single-file HTML5 game: snake, breakout, pong, memory, 2048, flappy, tictactoe |

## Install & run

```sh
cd web-dev-mcp
npm install
npm start
```

## MCP client config

Add to your MCP client config (e.g. `~/.free-pi/agent/mcp.json`):

```json
{
  "mcpServers": {
    "web-dev": {
      "command": "node",
      "args": ["/Users/Yehud/Desktop/web-dev-mcp/src/index.js"]
    }
  }
}
```

## Test

```sh
npm test
```
