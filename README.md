# DataHusky Excel MCP Server

[![DataHusky Excel MCP server](https://glama.ai/mcp/servers/mitkav/datahusky-excel-mcp/badges/score.svg)](https://glama.ai/mcp/servers/mitkav/datahusky-excel-mcp)

Deterministic visual table extraction, accounting number normalization, live `=SUM()` formula synthesis, 2D cross-footing verification, and native `.xlsx` workbook export for AI agents and coding assistants.

- **Remote Endpoint (Streamable HTTP):** `https://excel.datahusky.com/mcp`
- **Server Card Discovery:** `https://excel.datahusky.com/.well-known/mcp.json`
- **Local Stdio Package (npm):** `npx -y datahusky-excel-mcp`
- **Web Converter & Pricing:** https://excel.datahusky.com/
- **MCP Documentation:** https://excel.datahusky.com/mcp-server.html
- **Glama Directory & Online Inspector:** https://glama.ai/mcp/servers/mitkav/datahusky-excel-mcp

---

## Tools

| Tool | Cost | Description |
| --- | --- | --- |
| `extract_table_from_image_or_pdf` | 3 free trials, then 1 credit (`$10 / 100`) or Pro (`$19/mo`) | 2-pass self-healing vision OCR for PNG, JPEG, WebP, or PDF (max 6 MB). Accepts `file_path` (stdio only), `file_base64`, or HTTPS `file_url`. Normalizes accounting signs, synthesizes `=SUM()`, audits subtotals, returns Markdown/CSV/TSV/JSON/optional `.xlsx`. |
| `verify_and_normalize_table` | **FREE & unlimited** | Deterministic normalizer + `=SUM()` formula synthesizer + 2D cross-footing verifier for any raw `string[][]` grid. Zero credits, no API key needed. |
| `export_table_to_xlsx` | **FREE & unlimited** | Generates a styled native OpenXML `.xlsx` workbook (frozen header, auto column widths, live `=SUM()` formulas, yellow discrepancy highlights). Supports saving directly to `save_xlsx_path` via stdio. |
| `get_account_status` | **FREE & unlimited** | Checks license validity, active plan, credits remaining, trial limit, and supported MIME types. |

### Resources & Prompts
- **Resources:** `datahusky://docs/overview` plus 6 starter CSV templates (chart calibration, Shopify landed cost, construction door/panel schedule, timesheet payroll, trial balance audit, OCR vs LLM verification).
- **Prompts:** `audit-financial-table`, `convert-invoice-to-shopify`.

---

## Quick Setup

### 1. Remote Streamable HTTP (Zero Install — Recommended for URLs / Verification)

#### Claude Code
```bash
claude mcp add --transport http datahusky-excel https://excel.datahusky.com/mcp \
  --header "Authorization: Bearer DH-YOUR-LICENSE-KEY"
```

#### Cursor (`.cursor/mcp.json`) / VS Code (`.vscode/mcp.json`) / Windsurf
```json
{
  "mcpServers": {
    "datahusky-excel": {
      "url": "https://excel.datahusky.com/mcp",
      "headers": {
        "Authorization": "Bearer DH-YOUR-LICENSE-KEY"
      }
    }
  }
}
```
*(Omit `headers` to start immediately with the free tools and 3 free trial OCR extractions.)*

---

### 2. Local Stdio Wrapper (`npx` — Supports Local `file_path` & Saving `.xlsx`/`.csv`)

#### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "datahusky-excel": {
      "command": "npx",
      "args": ["-y", "datahusky-excel-mcp"],
      "env": {
        "DATAHUSKY_LICENSE_KEY": ""
      }
    }
  }
}
```

#### Antigravity / Gemini CLI (`settings.json` / `mcp_config.json`)
```json
{
  "mcpServers": {
    "datahusky-excel": {
      "command": "npx",
      "args": ["-y", "datahusky-excel-mcp"],
      "env": {
        "DATAHUSKY_LICENSE_KEY": ""
      }
    }
  }
}
```

#### Local Development Run
```bash
cd mcp-server
npm install
npm test
node src/index.js
```

---

## Pricing & Limits

- **Free Tools:** `verify_and_normalize_table`, `export_table_to_xlsx`, `get_account_status` — **$0, unlimited**
- **Vision OCR (`extract_table_from_image_or_pdf`):**
  - **3 free trial extractions** (no signup, no key)
  - **Starter Pass:** `$10` one-time (100 credits, never expire) — https://excel.datahusky.com/checkout?plan=pass50&source=mcp
  - **Pro Analyst:** `$19/mo` (unlimited extractions, Paddle VAT invoice) — https://excel.datahusky.com/checkout?plan=pro&source=mcp
- **Input Limits:** PNG, JPEG, WebP, and PDF up to **6 MB** decoded per single-shot extraction.
- **Locale Support:** `en-US` (decimal dot) and `de-DE` (decimal comma).

---

## License

MIT — © DataHusky
