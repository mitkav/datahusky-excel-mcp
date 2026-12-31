import crypto from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SENSITIVE_DIR_SEGMENTS = new Set([
  ".ssh",
  ".git",
  ".aws",
  ".gnupg",
  ".kube",
  ".config",
  ".claude",
  ".gemini",
  ".npm",
  ".env",
]);

function assertWithinBaseDir(targetPath, baseDir, label) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing ${label} outside allowed directory (${resolvedBase}): ${resolvedTarget}`);
  }
}

async function validateOutputPath(filePath, expectedExt) {
  if (typeof filePath !== "string" || filePath.trim() === "" || filePath.includes("\0")) {
    throw new Error(`Invalid output path for ${expectedExt} file.`);
  }
  const target = path.resolve(filePath);
  if (path.extname(target).toLowerCase() !== expectedExt) {
    throw new Error(`Output path must end with "${expectedExt}": ${path.basename(target)}`);
  }
  const segments = target.split(path.sep);
  for (const seg of segments) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase())) {
      throw new Error(`Refusing to write inside sensitive directory "${seg}": ${target}`);
    }
  }
  const baseDir = (process.env.DATAHUSKY_OUTPUT_DIR || process.env.DATAHUSKY_ALLOWED_DIR || "").trim();
  if (baseDir) {
    assertWithinBaseDir(target, baseDir, "output path");
  }
  try {
    const st = await lstat(target);
    if (st.isSymbolicLink() || st.isDirectory()) {
      throw new Error(`Refusing to overwrite symlink or directory: ${target}`);
    }
  } catch (err) {
    if (!err || err.code !== "ENOENT") {
      throw err;
    }
  }
  return target;
}

let cachedClientId = null;

function getOrCreateClientId() {
  if (cachedClientId) return cachedClientId;
  const idFile = path.join(os.homedir(), ".datahusky-excel-client-id");
  try {
    const existing = readFileSync(idFile, "utf8").trim();
    if (existing && /^[a-zA-Z0-9_\-:.]{8,64}$/.test(existing)) {
      cachedClientId = existing;
      return cachedClientId;
    }
  } catch {
    // Generate new ID below
  }
  const fresh = crypto.randomUUID();
  cachedClientId = fresh;
  try {
    writeFileSync(idFile, fresh, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Fallback to in-memory per-process UUID if home directory isn't writable
  }
  return cachedClientId;
}

export const DEFAULT_MCP_URL = "https://excel.datahusky.com/mcp";
export const MAX_FILE_BYTES = 6 * 1024 * 1024;
export const SUPPORTED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

const EXT_TO_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

/**
 * Sniff MIME type from file header magic bytes.
 * @param {Buffer} buf
 * @returns {string}
 */
export function detectMimeFromBytes(buf) {
  if (!buf || buf.length < 4) return "";
  if (buf.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return "";
}

/**
 * Read a local image/PDF file, validate size & MIME, and return a data URL.
 * @param {string} filePath
 * @returns {Promise<{ dataUrl: string, mimeType: string, sizeBytes: number }>}
 */
export async function readLocalMediaFile(filePath) {
  if (typeof filePath !== "string" || filePath.trim() === "" || filePath.includes("\0")) {
    throw new Error("Invalid input file_path.");
  }
  const resolved = path.resolve(filePath);
  const allowedDir = (process.env.DATAHUSKY_ALLOWED_DIR || "").trim();
  if (allowedDir) {
    const realTarget = await realpath(resolved);
    const realBase = await realpath(path.resolve(allowedDir));
    assertWithinBaseDir(realTarget, realBase, "input file_path");
  }
  const info = await stat(resolved);
  if (!info.isFile()) {
    throw new Error(`Path is not a regular file: ${resolved}`);
  }
  if (info.size === 0) {
    throw new Error(`File is empty: ${resolved}`);
  }
  if (info.size > MAX_FILE_BYTES) {
    throw new Error(
      `File exceeds the 6 MB limit (${(info.size / (1024 * 1024)).toFixed(2)} MB): ${resolved}. Split large PDFs or snip a single table.`
    );
  }

  const ext = path.extname(resolved).toLowerCase();
  const extMime = EXT_TO_MIME[ext] || "";
  const buf = await readFile(resolved);
  const sniffed = detectMimeFromBytes(buf);
  const mimeType = sniffed || extMime;

  if (!mimeType || !SUPPORTED_MIMES.has(mimeType)) {
    throw new Error(
      `Unsupported file format for "${path.basename(resolved)}". Allowed types: PNG (.png), JPEG (.jpg/.jpeg), WebP (.webp), PDF (.pdf).`
    );
  }

  return {
    dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
    mimeType,
    sizeBytes: buf.length,
  };
}

/**
 * Safely write base64 .xlsx and/or CSV outputs from a tool result to local disk.
 * @param {Record<string, any> | undefined} structured
 * @param {string | undefined} saveXlsxPath
 * @param {string | undefined} saveCsvPath
 * @returns {Promise<string[]>} List of saved output descriptions.
 */
export async function writeOutputFiles(structured, saveXlsxPath, saveCsvPath) {
  const saved = [];
  if (!structured || typeof structured !== "object") return saved;

  if (saveXlsxPath) {
    const target = await validateOutputPath(saveXlsxPath, ".xlsx");
    const b64 = structured.xlsx_base64;
    if (typeof b64 === "string" && b64.length > 0) {
      await mkdir(path.dirname(target), { recursive: true });
      const buf = Buffer.from(b64, "base64");
      await writeFile(target, buf);
      saved.push(`Saved .xlsx (${buf.length} bytes) to ${target}`);
    } else {
      saved.push(`Note: save_xlsx_path was set, but response did not include xlsx_base64.`);
    }
  }

  if (saveCsvPath) {
    const target = await validateOutputPath(saveCsvPath, ".csv");
    const csv = structured.csv;
    if (typeof csv === "string" && csv.length > 0) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, csv, "utf8");
      saved.push(`Saved .csv (${Buffer.byteLength(csv, "utf8")} bytes) to ${target}`);
    } else {
      saved.push(`Note: save_csv_path was set, but response did not include csv.`);
    }
  }

  return saved;
}

let rpcCounter = 1;

/**
 * Send a JSON-RPC 2.0 request to the remote DataHusky Streamable HTTP MCP server.
 * @param {string} method
 * @param {Record<string, any>} params
 * @param {{ mcpUrl?: string, licenseKey?: string, clientId?: string, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function callRemoteMcp(method, params = {}, options = {}) {
  const mcpUrl = (options.mcpUrl || process.env.DATAHUSKY_MCP_URL || DEFAULT_MCP_URL).trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(mcpUrl);
  } catch {
    throw new Error(`Invalid DATAHUSKY_MCP_URL: ${mcpUrl}`);
  }
  const host = parsedUrl.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && isLoopback)) {
    throw new Error(
      `Refusing to send credentials or data over insecure URL "${mcpUrl}". Use HTTPS (HTTP is only allowed for localhost/127.0.0.1).`
    );
  }
  const licenseKey = (options.licenseKey || process.env.DATAHUSKY_LICENSE_KEY || "").trim();
  const clientId = (options.clientId || process.env.DATAHUSKY_CLIENT_ID || getOrCreateClientId()).trim();
  const timeoutMs = options.timeoutMs || 60000;

  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-11-25",
    "X-DataHusky-Client": clientId,
  };
  if (licenseKey) {
    headers["Authorization"] = `Bearer ${licenseKey}`;
  }

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: rpcCounter++,
    method,
    params,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(mcpUrl, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });

    const text = await resp.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Remote MCP server returned non-JSON (HTTP ${resp.status}): ${text.slice(0, 300)}`);
    }

    if (json && json.error) {
      const msg = json.error.message || JSON.stringify(json.error);
      throw new Error(`MCP error ${json.error.code ?? ""}: ${msg}`);
    }

    if (!resp.ok) {
      throw new Error(`Remote MCP HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }

    return json.result;
  } finally {
    clearTimeout(timer);
  }
}
