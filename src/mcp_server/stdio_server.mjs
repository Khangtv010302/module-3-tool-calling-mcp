#!/usr/bin/env node
/**
 * JSON-RPC 2.0 stdio MCP server (spec 2026-07-28).
 * - Carries mcp_version & capabilities per request (no initialize handshake).
 * - Deprecated primitives (roots, sampling, logging) are disabled.
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../db/database.mjs";
import { DEFAULT_DB_PATH, seedDatabase } from "../db/seed.mjs";
import { createMockApiService } from "../mock_api/api_service.mjs";
import { handleJsonRpcRequest } from "./tools.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, "..", "..", "config", "app.config.json");
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

const dbPath = process.env.SQLITE_DB_PATH || DEFAULT_DB_PATH;
const dbExists = fs.existsSync(dbPath);
const db = openDatabase(dbPath);
if (!dbExists) {
  seedDatabase(db);
}

const api = createMockApiService({
  db,
  referenceDate: process.env.REFERENCE_DATE || config.reference_date,
  returnWindowDays: config.return_window_days,
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      }) + "\n"
    );
    return;
  }
  const res = handleJsonRpcRequest(api, req);
  process.stdout.write(JSON.stringify(res) + "\n");
});
