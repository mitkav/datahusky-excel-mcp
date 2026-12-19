#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  callRemoteMcp,
  readLocalMediaFile,
  writeOutputFiles,
} from "./client.js";

const server = new McpServer({
  name: "datahusky-excel",
  version: "1.0.0",
});

/**
 * Normalize a remote tools/call result into an MCP SDK-compatible return value,
 * optionally saving local .xlsx / .csv files first.
 */
async function finalizeToolResult(remoteResult, saveXlsxPath, saveCsvPath) {
  const result = remoteResult && typeof remoteResult === "object" ? remoteResult : {};
  const content = Array.isArray(result.content) ? [...result.content] : [];
  const structured = result.structuredContent;
  const isError = Boolean(result.isError);

  if (!isError && (saveXlsxPath || saveCsvPath)) {
    const savedNotes = await writeOutputFiles(structured, saveXlsxPath, saveCsvPath);
    if (savedNotes.length > 0) {
      content.push({
        type: "text",
        text: savedNotes.join("\n"),
      });
    }
  }

  const out = {
    content: content.length > 0 ? content : [{ type: "text", text: JSON.stringify(result) }],
    isError,
  };
  if (structured && typeof structured === "object") {
    out.structuredContent = structured;
  }
  return out;
}

function errorResult(message) {
  return {
    content: [{ type: "text", text: String(message) }],
    isError: true,
  };
}

// --- Tool 1: extract_table_from_image_or_pdf ---
server.registerTool(
  "extract_table_from_image_or_pdf",
  {
    title: "Extract & Verify Table from Image or PDF",
    description:
      "Extracts a structured, math-verified table from a local file_path, file_base64 (or data URL), or public HTTPS file_url (PNG, JPEG, WebP, or PDF, max 6 MB). Runs 2-pass self-healing vision OCR, normalizes accounting parentheses, synthesizes =SUM() formulas, verifies cross-footing math, and optionally saves .xlsx and .csv locally.",
    inputSchema: {
      file_path: z
        .string()
        .optional()
        .describe("Local path to a PNG, JPEG, WebP, or PDF file (max 6 MB)."),
      file_base64: z
        .string()
        .optional()
        .describe("Base64-encoded image/PDF payload or full data URL (max 6 MB decoded)."),
      file_url: z
        .string()
        .optional()
        .describe("Direct public HTTPS URL to an image or PDF file (max 6 MB, no redirects)."),
      mime_type: z
        .enum(["image/png", "image/jpeg", "image/webp", "application/pdf"])
        .optional()
        .describe("Optional explicit MIME type when passing raw file_base64."),
      locale: z
        .enum(["en-US", "de-DE"])
        .optional()
        .default("en-US")
        .describe("Numeric formatting locale for output display."),
      output_format: z
        .enum(["all", "json", "csv", "tsv", "markdown", "xlsx_base64"])
        .optional()
        .default("all")
        .describe("Primary output format."),
      include_xlsx: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include base64-encoded native .xlsx workbook (automatically enabled if save_xlsx_path is provided)."),
      save_xlsx_path: z
        .string()
        .optional()
        .describe("Optional local path to save the generated native .xlsx file."),
      save_csv_path: z
        .string()
        .optional()
        .describe("Optional local path to save the extracted CSV file."),
      license_key: z
        .string()
        .optional()
        .describe("Optional DataHusky license key (overrides DATAHUSKY_LICENSE_KEY env var)."),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  async (args) => {
    try {
      const remoteArgs = {
        locale: args.locale || "en-US",
        output_format: args.output_format || "all",
        include_xlsx: Boolean(args.include_xlsx || args.save_xlsx_path || args.output_format === "xlsx_base64"),
      };

      if (args.file_path) {
        const media = await readLocalMediaFile(args.file_path);
        remoteArgs.file_base64 = media.dataUrl;
        remoteArgs.mime_type = media.mimeType;
      } else if (args.file_base64) {
        remoteArgs.file_base64 = args.file_base64;
        if (args.mime_type) remoteArgs.mime_type = args.mime_type;
      } else if (args.file_url) {
        remoteArgs.file_url = args.file_url;
      } else {
        return errorResult("Provide one of: 'file_path', 'file_base64', or 'file_url'.");
      }

      if (args.license_key) {
        remoteArgs.license_key = args.license_key;
      }

      const remoteResult = await callRemoteMcp(
        "tools/call",
        {
          name: "extract_table_from_image_or_pdf",
          arguments: remoteArgs,
        },
        { licenseKey: args.license_key }
      );

      return await finalizeToolResult(remoteResult, args.save_xlsx_path, args.save_csv_path);
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  }
);

// --- Tool 2: verify_and_normalize_table (FREE) ---
server.registerTool(
  "verify_and_normalize_table",
  {
    title: "Verify & Normalize Table Grid (FREE)",
    description:
      "FREE unlimited deterministic tool (no credits or license required). Normalizes accounting parentheses, currency, European decimals, and dates; synthesizes live =SUM() formulas; runs 2D cross-footing audit; and optionally saves .xlsx / .csv locally.",
    inputSchema: {
      grid: z
        .array(z.array(z.string()))
        .min(1)
        .describe("2D array of table rows (string[][]), max 5000 rows x 100 columns."),
      locale: z
        .enum(["en-US", "de-DE"])
        .optional()
        .default("en-US")
        .describe("Numeric formatting locale."),
      include_xlsx: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include base64-encoded native .xlsx (automatically enabled if save_xlsx_path is set)."),
      save_xlsx_path: z
        .string()
        .optional()
        .describe("Optional local path to save the generated native .xlsx file."),
      save_csv_path: z
        .string()
        .optional()
        .describe("Optional local path to save the normalized CSV file."),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async (args) => {
    try {
      const remoteResult = await callRemoteMcp("tools/call", {
        name: "verify_and_normalize_table",
        arguments: {
          grid: args.grid,
          locale: args.locale || "en-US",
          include_xlsx: Boolean(args.include_xlsx || args.save_xlsx_path),
        },
      });
      return await finalizeToolResult(remoteResult, args.save_xlsx_path, args.save_csv_path);
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  }
);

// --- Tool 3: export_table_to_xlsx (FREE) ---
server.registerTool(
  "export_table_to_xlsx",
  {
    title: "Export Table Grid to Native .xlsx (FREE)",
    description:
      "FREE unlimited deterministic tool (no credits or license required). Converts a 2D string[][] table into a styled native .xlsx workbook with frozen header row, live =SUM() formulas, and yellow discrepancy highlights. Can save directly to save_xlsx_path.",
    inputSchema: {
      grid: z
        .array(z.array(z.string()))
        .min(1)
        .describe("2D array of table rows (string[][]), max 5000 rows x 100 columns."),
      locale: z
        .enum(["en-US", "de-DE"])
        .optional()
        .default("en-US")
        .describe("Numeric formatting locale."),
      filename: z
        .string()
        .optional()
        .default("datahusky-extracted.xlsx")
        .describe("Suggested output .xlsx filename."),
      save_xlsx_path: z
        .string()
        .optional()
        .describe("Optional local path to save the generated .xlsx file."),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async (args) => {
    try {
      const remoteResult = await callRemoteMcp("tools/call", {
        name: "export_table_to_xlsx",
        arguments: {
          grid: args.grid,
          locale: args.locale || "en-US",
          filename: args.filename || "datahusky-extracted.xlsx",
        },
      });
      return await finalizeToolResult(remoteResult, args.save_xlsx_path, undefined);
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  }
);

// --- Tool 4: get_account_status (FREE) ---
server.registerTool(
  "get_account_status",
  {
    title: "Check License & Quota Status (FREE)",
    description:
      "FREE tool. Checks whether the DataHusky license key is active, returns plan, remaining credits, trial limits, supported MIME types, and upgrade URLs.",
    inputSchema: {
      license_key: z
        .string()
        .optional()
        .describe("Optional license key (overrides DATAHUSKY_LICENSE_KEY env var)."),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async (args) => {
    try {
      const remoteArgs = args.license_key ? { license_key: args.license_key } : {};
      const remoteResult = await callRemoteMcp(
        "tools/call",
        {
          name: "get_account_status",
          arguments: remoteArgs,
        },
        { licenseKey: args.license_key }
      );
      return await finalizeToolResult(remoteResult, undefined, undefined);
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  }
);

// --- Resources (proxied from remote server) ---
const RESOURCE_LIST = [
  {
    name: "overview",
    uri: "datahusky://docs/overview",
    mimeType: "text/markdown",
    description: "DataHusky Excel MCP tools overview, pricing, limits, and checkout links.",
  },
  {
    name: "chart-template",
    uri: "datahusky://templates/chart-to-excel-calibrated-template.csv",
    mimeType: "text/csv",
    description: "Calibrated X/Y chart-to-Excel CSV starter template.",
  },
  {
    name: "shopify-template",
    uri: "datahusky://templates/shopify-landed-cost-inventory-template.csv",
    mimeType: "text/csv",
    description: "Supplier invoice/catalog to Shopify landed-cost CSV starter template.",
  },
  {
    name: "construction-template",
    uri: "datahusky://templates/construction-door-panel-schedule-takeoff-template.csv",
    mimeType: "text/csv",
    description: "Construction door, finish & 42-circuit panelboard schedule CSV template.",
  },
  {
    name: "timesheet-template",
    uri: "datahusky://templates/math-verified-timesheet-payroll-template.csv",
    mimeType: "text/csv",
    description: "Handwritten timesheet 2D cross-footing payroll CSV template.",
  },
  {
    name: "trial-balance-template",
    uri: "datahusky://templates/working-trial-balance-audit-template.csv",
    mimeType: "text/csv",
    description: "Working trial balance Debit/Credit zero-sum audit CSV template.",
  },
  {
    name: "ocr-vs-llm-template",
    uri: "datahusky://templates/deterministic-ocr-vs-llm-verification-template.csv",
    mimeType: "text/csv",
    description: "Deterministic OCR vs LLM truncation verification CSV template.",
  },
];

for (const res of RESOURCE_LIST) {
  server.registerResource(
    res.name,
    res.uri,
    { mimeType: res.mimeType, description: res.description },
    async (uri) => {
      const result = await callRemoteMcp("resources/read", { uri: uri.href });
      return result;
    }
  );
}

// --- Prompts ---
server.registerPrompt(
  "audit-financial-table",
  {
    title: "Audit Financial Table / Trial Balance",
    description: "Extract a financial statement and verify accounting signs, parentheses, and subtotal cross-footing.",
    argsSchema: {
      file_url: z.string().optional().describe("Optional HTTPS URL of the statement/trial balance."),
      locale: z.enum(["en-US", "de-DE"]).optional().describe("Numeric locale (en-US or de-DE)."),
    },
  },
  async (args) => {
    return await callRemoteMcp("prompts/get", {
      name: "audit-financial-table",
      arguments: args || {},
    });
  }
);

server.registerPrompt(
  "convert-invoice-to-shopify",
  {
    title: "Convert Supplier Invoice/Catalog to Shopify CSV",
    description: "Extract a supplier invoice or size matrix, verify totals, and map to Shopify variant CSV with landed cost.",
    argsSchema: {
      file_url: z.string().optional().describe("Optional HTTPS URL of the supplier PDF invoice/catalog."),
      freight_total: z.string().optional().describe("Optional freight/duty total to prorate across SKUs."),
    },
  },
  async (args) => {
    return await callRemoteMcp("prompts/get", {
      name: "convert-invoice-to-shopify",
      arguments: args || {},
    });
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[datahusky-excel-mcp] Ready on stdio transport.");
}

main().catch((err) => {
  console.error("[datahusky-excel-mcp] Fatal error:", err);
  process.exit(1);
});
