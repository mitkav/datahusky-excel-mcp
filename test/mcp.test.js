import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { callRemoteMcp, writeOutputFiles } from "../src/client.js";

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const FAKE_XLSX_BYTES = Buffer.from("PK\x03\x04fake-xlsx-payload", "utf8");
const FAKE_XLSX_B64 = FAKE_XLSX_BYTES.toString("base64");

describe("datahusky-excel-mcp stdio wrapper", () => {
  let mockServer;
  let mockPort;
  let lastRequest = null;
  let lastHeaders = null;
  let forcePaywall = false;
  let tempDir;
  let client;
  let transport;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "dh-mcp-test-"));

    mockServer = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        lastRequest = body;
        lastHeaders = req.headers;

        const respond = (result) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        };

        if (body.method === "tools/call") {
          const { name, arguments: args } = body.params;
          if (name === "extract_table_from_image_or_pdf") {
            if (forcePaywall) {
              return respond({
                content: [
                  {
                    type: "text",
                    text: "Free trial limit of 3 snips reached. Upgrade: https://excel.datahusky.com/checkout?plan=pass50&source=mcp",
                  },
                ],
                structuredContent: {
                  status: 402,
                  upgradeUrl: "https://excel.datahusky.com/checkout?plan=pro&source=mcp",
                  remaining: 0,
                },
                isError: true,
              });
            }
            return respond({
              content: [{ type: "text", text: "Extracted 2 rows | Cross-foot audit: PASSED" }],
              structuredContent: {
                grid: [
                  ["Item", "Amount"],
                  ["Total", "100.00"],
                ],
                csv: "Item,Amount\nTotal,100.00\n",
                xlsx_base64: args.include_xlsx ? FAKE_XLSX_B64 : "",
                audit: { cross_foot_passed: true, formula_count: 1, discrepancy_count: 0 },
              },
              isError: false,
            });
          }

          if (name === "verify_and_normalize_table") {
            return respond({
              content: [{ type: "text", text: "Normalized 3 rows | Cross-foot audit: PASSED" }],
              structuredContent: {
                grid: args.grid,
                csv: "Item,Amount\nA,40\nB,60\nTotal,=SUM(B2:B3)\n",
                formulas: { B4: "=SUM(B2:B3)" },
                discrepancies: [],
                xlsx_base64: args.include_xlsx ? FAKE_XLSX_B64 : "",
                audit: { cross_foot_passed: true, formula_count: 1, discrepancy_count: 0 },
              },
              isError: false,
            });
          }

          if (name === "export_table_to_xlsx") {
            return respond({
              content: [{ type: "text", text: `Generated ${args.filename}` }],
              structuredContent: {
                filename: args.filename,
                xlsx_base64: FAKE_XLSX_B64,
                formula_count: 1,
                discrepancies: [],
              },
              isError: false,
            });
          }

          if (name === "get_account_status") {
            return respond({
              content: [{ type: "text", text: 'Active license on plan "pro" (unlimited).' }],
              structuredContent: {
                license_provided: true,
                license_valid: true,
                plan: "pro",
                credits_remaining: null,
              },
              isError: false,
            });
          }
        }

        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Unhandled" } }));
      });
    });

    await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    mockPort = mockServer.address().port;

    const entryPath = path.resolve(process.cwd(), "src", "index.js");
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryPath],
      env: {
        ...process.env,
        DATAHUSKY_MCP_URL: `http://127.0.0.1:${mockPort}/mcp`,
        DATAHUSKY_LICENSE_KEY: "DH-PRO-TEST-KEY1",
      },
    });

    client = new Client({ name: "mcp-test-client", version: "1.0.0" });
    await client.connect(transport);
  });

  after(async () => {
    if (client) await client.close();
    if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("lists all 4 tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "export_table_to_xlsx",
      "extract_table_from_image_or_pdf",
      "get_account_status",
      "verify_and_normalize_table",
    ]);
  });

  it("extracts from local PNG file_path, sends Bearer auth, and saves .xlsx + .csv", async () => {
    forcePaywall = false;
    const imgPath = path.join(tempDir, "sample.png");
    const outXlsx = path.join(tempDir, "out", "table.xlsx");
    const outCsv = path.join(tempDir, "out", "table.csv");
    await writeFile(imgPath, TINY_PNG);

    const res = await client.callTool({
      name: "extract_table_from_image_or_pdf",
      arguments: {
        file_path: imgPath,
        save_xlsx_path: outXlsx,
        save_csv_path: outCsv,
      },
    });

    assert.equal(res.isError, false);
    assert.equal(lastHeaders["authorization"], "Bearer DH-PRO-TEST-KEY1");
    assert.notEqual(lastHeaders["x-datahusky-client"], "mcp-stdio-v1");
    assert.match(lastHeaders["x-datahusky-client"], /^[0-9a-f-]{36}$/i);
    assert.ok(lastRequest.params.arguments.file_base64.startsWith("data:image/png;base64,"));
    assert.equal(lastRequest.params.arguments.include_xlsx, true);

    const savedXlsx = await readFile(outXlsx);
    const savedCsv = await readFile(outCsv, "utf8");
    assert.deepEqual(savedXlsx, FAKE_XLSX_BYTES);
    assert.equal(savedCsv, "Item,Amount\nTotal,100.00\n");
  });

  it("verifies and normalizes a 2D grid end-to-end", async () => {
    const res = await client.callTool({
      name: "verify_and_normalize_table",
      arguments: {
        grid: [
          ["Item", "Amount"],
          ["A", "40"],
          ["B", "60"],
          ["Total", "100"],
        ],
      },
    });
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /PASSED/);
  });

  it("exports a 2D grid to .xlsx and saves to disk", async () => {
    const outXlsx = path.join(tempDir, "exported.xlsx");
    const res = await client.callTool({
      name: "export_table_to_xlsx",
      arguments: {
        grid: [
          ["Item", "Amount"],
          ["A", "10"],
        ],
        filename: "exported.xlsx",
        save_xlsx_path: outXlsx,
      },
    });
    assert.equal(res.isError, false);
    const bytes = await readFile(outXlsx);
    assert.deepEqual(bytes, FAKE_XLSX_BYTES);
  });

  it("returns account status from remote server", async () => {
    const res = await client.callTool({
      name: "get_account_status",
      arguments: {},
    });
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /pro/);
  });

  it("surfaces paywall error cleanly with upgrade link", async () => {
    forcePaywall = true;
    const res = await client.callTool({
      name: "extract_table_from_image_or_pdf",
      arguments: {
        file_base64: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
      },
    });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /checkout\?plan=pass50&source=mcp/);
    forcePaywall = false;
  });

  it("rejects unsupported local file format before network call", async () => {
    lastRequest = null;
    const txtPath = path.join(tempDir, "notes.txt");
    await writeFile(txtPath, "not an image");

    const res = await client.callTool({
      name: "extract_table_from_image_or_pdf",
      arguments: { file_path: txtPath },
    });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Unsupported file format/);
    assert.equal(lastRequest, null);
  });

  it("rejects oversized (>6 MB) local file before network call", async () => {
    lastRequest = null;
    const bigPath = path.join(tempDir, "huge.png");
    const bigBuf = Buffer.alloc(6 * 1024 * 1024 + 10, 0);
    TINY_PNG.copy(bigBuf, 0);
    await writeFile(bigPath, bigBuf);

    const res = await client.callTool({
      name: "extract_table_from_image_or_pdf",
      arguments: { file_path: bigPath },
    });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /6 MB limit/);
    assert.equal(lastRequest, null);
  });

  it("sends tool-arg license_key via Authorization header only (not in body)", async () => {
    const res = await client.callTool({
      name: "extract_table_from_image_or_pdf",
      arguments: {
        file_base64: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
        license_key: "DH-ARG-ONLY-KEY9",
      },
    });
    assert.equal(res.isError, false);
    assert.equal(lastHeaders["authorization"], "Bearer DH-ARG-ONLY-KEY9");
    assert.equal("license_key" in lastRequest.params.arguments, false);

    const statusRes = await client.callTool({
      name: "get_account_status",
      arguments: { license_key: "DH-STATUS-KEY8" },
    });
    assert.equal(statusRes.isError, false);
    assert.equal(lastHeaders["authorization"], "Bearer DH-STATUS-KEY8");
    assert.equal("license_key" in lastRequest.params.arguments, false);
  });

  it("rejects invalid output extensions and sensitive hidden directories", async () => {
    const sample = { xlsx_base64: FAKE_XLSX_B64, csv: "a,b\n1,2\n" };
    await assert.rejects(
      () => writeOutputFiles(sample, path.join(tempDir, "bad.txt"), undefined),
      /\.xlsx/
    );
    await assert.rejects(
      () => writeOutputFiles(sample, path.join(tempDir, ".ssh", "table.xlsx"), undefined),
      /sensitive directory/i
    );
    await assert.rejects(
      () => writeOutputFiles(sample, undefined, path.join(tempDir, "bad.bashrc")),
      /\.csv/
    );
    await assert.rejects(
      () => writeOutputFiles(sample, undefined, path.join(tempDir, ".git", "out.csv")),
      /sensitive directory/i
    );
  });

  it("enforces DATAHUSKY_OUTPUT_DIR boundary for output writes", async () => {
    const allowed = path.join(tempDir, "allowed-out");
    const prev = process.env.DATAHUSKY_OUTPUT_DIR;
    process.env.DATAHUSKY_OUTPUT_DIR = allowed;
    try {
      const sample = { xlsx_base64: FAKE_XLSX_B64, csv: "a,b\n" };
      await assert.rejects(
        () => writeOutputFiles(sample, path.join(tempDir, "outside.xlsx"), undefined),
        /outside allowed directory/i
      );
      const saved = await writeOutputFiles(sample, path.join(allowed, "ok.xlsx"), undefined);
      assert.equal(saved.length, 1);
    } finally {
      if (prev === undefined) delete process.env.DATAHUSKY_OUTPUT_DIR;
      else process.env.DATAHUSKY_OUTPUT_DIR = prev;
    }
  });

  it("rejects non-loopback HTTP MCP URLs while allowing 127.0.0.1", async () => {
    await assert.rejects(
      () => callRemoteMcp("tools/list", {}, { mcpUrl: "http://example.com/mcp" }),
      /insecure URL/i
    );
    await assert.rejects(
      () => callRemoteMcp("tools/list", {}, { mcpUrl: "file:///etc/passwd" }),
      /insecure URL/i
    );
  });
});
