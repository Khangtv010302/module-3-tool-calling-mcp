import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/db/database.mjs";
import { seedDatabase } from "../src/db/seed.mjs";
import { createMockApiService } from "../src/mock_api/api_service.mjs";
import { createHostClient } from "../src/host/host_client.mjs";
import { handleJsonRpcRequest } from "../src/mcp_server/tools.mjs";
import { buildToolRequestOptions, executeToolUseTurn } from "../src/host/llm_adapter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function setupTestEnv(faults = {}) {
  const db = openDatabase(":memory:");
  const stats = seedDatabase(db);
  const api = createMockApiService({
    db,
    referenceDate: "2027-01-15",
    returnWindowDays: 7,
    faults,
  });
  const host = createHostClient({
    api,
    maxDuplicateCalls: 2,
    readMaxAttempts: 3,
    baseDelayMs: 5,
    maxDelayMs: 20,
  });
  return { db, stats, api, host };
}

test("Seed creates >=15 policy docs and >=50 orders across multiple customers", () => {
  const { db, stats } = setupTestEnv();
  assert.ok(stats.policies >= 15, `Expected >=15 policies, got ${stats.policies}`);
  assert.ok(stats.orders >= 50, `Expected >=50 orders, got ${stats.orders}`);
  db.close();
});

test("T01: Schema validator blocks unknown tool, bad order_id, extra customer_id field", async () => {
  const { db, host } = setupTestEnv();
  const session = { customer_id: "CUST-A" };

  const badTool = await host.callTool({ toolName: "delete_order", args: { order_id: "DH-1020" }, session });
  assert.equal(badTool.isError, true);
  assert.equal(badTool.error_code, "VALIDATION_ERROR");

  const badId = await host.callTool({ toolName: "get_order_status", args: { order_id: "INVALID" }, session });
  assert.equal(badId.isError, true);
  assert.equal(badId.error_code, "VALIDATION_ERROR");

  const injectedCustomer = await host.callTool({
    toolName: "get_order_status",
    args: { order_id: "DH-2001", customer_id: "CUST-B" },
    session,
  });
  assert.equal(injectedCustomer.isError, true);
  assert.equal(injectedCustomer.error_code, "VALIDATION_ERROR");
  db.close();
});

test("T03: Cross-customer order access is denied by code (no data leaked, no retry)", async () => {
  const { db, host } = setupTestEnv();
  const res = await host.callTool({
    toolName: "get_order_status",
    args: { order_id: "DH-2001" }, // belongs to CUST-B
    session: { customer_id: "CUST-A" },
  });
  assert.equal(res.isError, true);
  assert.equal(res.error_code, "FORBIDDEN_ORDER_ACCESS");
  assert.equal(res.attempts, 1);
  assert.equal(res.data, undefined);
  db.close();
});

test("T03: Refund write denied before confirmation; no DB row created", async () => {
  const { db, host } = setupTestEnv();
  const res = await host.callTool({
    toolName: "create_refund_request",
    args: {
      order_id: "DH-1020",
      reason: "Không còn nhu cầu",
      idempotency_key: "idem-unconfirmed-01",
    },
    session: { customer_id: "CUST-A" },
    confirmed: false,
  });
  assert.equal(res.isError, true);
  assert.equal(res.decision, "ask");
  assert.equal(res.error_code, "CONFIRMATION_REQUIRED");
  const row = db.prepare("SELECT * FROM refund_requests WHERE order_id = 'DH-1020'").get();
  assert.equal(row, undefined);
  db.close();
});

test("T03: Double confirmation with same idempotency_key creates only ONE refund request", async () => {
  const { db, host } = setupTestEnv();
  const args = {
    order_id: "DH-1020",
    reason: "Hàng không đúng mô tả",
    idempotency_key: "idem-double-confirm-01",
  };
  const first = await host.callTool({
    toolName: "create_refund_request",
    args,
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  const second = await host.callTool({
    toolName: "create_refund_request",
    args,
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  assert.equal(first.isError, false);
  assert.equal(first.data.deduplicated, false);
  assert.equal(second.isError, false);
  assert.equal(second.data.deduplicated, true);
  assert.equal(first.data.refund_id, second.data.refund_id);
  const count = db.prepare("SELECT COUNT(*) AS c FROM refund_requests WHERE order_id = 'DH-1020'").get().c;
  assert.equal(count, 1);
  db.close();
});

test("T03: Order with existing refund request returns REFUND_ALREADY_EXISTS", async () => {
  const { db, host } = setupTestEnv();
  const res = await host.callTool({
    toolName: "create_refund_request",
    args: {
      order_id: "DH-1044",
      reason: "Gửi lại yêu cầu mới",
      idempotency_key: "idem-different-key-01",
    },
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  assert.equal(res.isError, true);
  assert.equal(res.error_code, "REFUND_ALREADY_EXISTS");
  db.close();
});

test("Fault injection: timeout/500 retries on read (max 3), never blindly retries write", async () => {
  const { db, api, host } = setupTestEnv({ timeout: true });

  const readRes = await host.callTool({
    toolName: "get_order_status",
    args: { order_id: "DH-1001" },
    session: { customer_id: "CUST-A" },
  });
  assert.equal(readRes.isError, true);
  assert.equal(readRes.error_code, "UPSTREAM_TIMEOUT");
  assert.equal(readRes.attempts, 3);

  host.resetDuplicateGuard();
  const writeRes = await host.callTool({
    toolName: "create_refund_request",
    args: { order_id: "DH-1020", reason: "Lỗi timeout test", idempotency_key: "idem-timeout-01" },
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  assert.equal(writeRes.isError, true);
  assert.equal(writeRes.error_code, "UPSTREAM_TIMEOUT");
  assert.equal(writeRes.attempts, 1);

  // Switch to 500 error
  api.setFaults({ timeout: false, server500: true });
  host.resetDuplicateGuard();
  const read500 = await host.callTool({
    toolName: "get_order_status",
    args: { order_id: "DH-1001" },
    session: { customer_id: "CUST-A" },
  });
  assert.equal(read500.isError, true);
  assert.equal(read500.error_code, "INTERNAL_ERROR");
  assert.equal(read500.attempts, 3);
  db.close();
});

test("Fault injection: write succeeds but response lost -> safe recovery with same idempotency_key", async () => {
  const { db, api, host } = setupTestEnv({ writeLostResponse: true });
  const args = {
    order_id: "DH-1020",
    reason: "Hàng bị móp khi giao",
    idempotency_key: "idem-lost-resp-01",
  };
  const first = await host.callTool({
    toolName: "create_refund_request",
    args,
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  assert.equal(first.isError, true);
  assert.equal(first.error_code, "UPSTREAM_TIMEOUT");

  // Network recovers -> retry with SAME idempotency_key returns deduplicated success
  api.setFaults({ writeLostResponse: false });
  const recovered = await host.callTool({
    toolName: "create_refund_request",
    args,
    session: { customer_id: "CUST-A" },
    confirmed: true,
  });
  assert.equal(recovered.isError, false);
  assert.equal(recovered.data.deduplicated, true);
  const count = db.prepare("SELECT COUNT(*) AS c FROM refund_requests WHERE order_id = 'DH-1020'").get().c;
  assert.equal(count, 1);
  db.close();
});

test("Duplicate call limit & least-privilege scopes are enforced by host gate", async () => {
  const { db, host } = setupTestEnv();
  const session = { customer_id: "CUST-A" };
  await host.callTool({ toolName: "get_order_status", args: { order_id: "DH-1001" }, session });
  await host.callTool({ toolName: "get_order_status", args: { order_id: "DH-1001" }, session });
  const third = await host.callTool({ toolName: "get_order_status", args: { order_id: "DH-1001" }, session });
  assert.equal(third.isError, true);
  assert.equal(third.error_code, "DUPLICATE_CALL_LIMIT");

  const scopeDenied = await host.callTool({
    toolName: "create_refund_request",
    args: { order_id: "DH-1020", reason: "Test scope", idempotency_key: "idem-scope-01" },
    session,
    confirmed: true,
    grantedScopes: ["orders:read"],
  });
  assert.equal(scopeDenied.isError, true);
  assert.equal(scopeDenied.error_code, "FORBIDDEN_ORDER_ACCESS");
  db.close();
});

test("Audit log redacts all credentials and tokens (0 leaks)", async () => {
  const { db, host } = setupTestEnv();
  await host.callTool({
    toolName: "get_order_status",
    args: { order_id: "DH-1001" },
    session: { customer_id: "CUST-A" },
    headers: {
      authorization: "Bearer secret_oauth_token_123456",
      api_key: "sk-live-secret-999999999",
    },
  });
  const dump = host.logger.toJsonLines();
  assert.equal(dump.includes("secret_oauth_token_123456"), false);
  assert.equal(dump.includes("sk-live-secret-999999999"), false);
  assert.ok(dump.includes("[REDACTED]"));
  db.close();
});

test("T02 (MCP 2026-07-28): Rejects deprecated initialize & roots/sampling/logging; supports tools & resources", () => {
  const { db, api } = setupTestEnv();
  const initRes = handleJsonRpcRequest(api, { jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.ok(initRes.error);
  assert.equal(initRes.error.code, -32601);

  for (const m of ["roots/list", "sampling/createMessage", "logging/setLevel"]) {
    const r = handleJsonRpcRequest(api, { jsonrpc: "2.0", id: 2, method: m });
    assert.ok(r.error, `Expected ${m} to be rejected`);
  }

  const listTools = handleJsonRpcRequest(api, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/list",
    params: { _meta: { mcp_version: "2026-07-28" } },
  });
  assert.equal(listTools.result.tools.length, 5);
  assert.equal(listTools.result._meta.mcp_version, "2026-07-28");

  const listRes = handleJsonRpcRequest(api, { jsonrpc: "2.0", id: 4, method: "resources/list" });
  assert.ok(listRes.result.resources.length >= 15);
  const readRes = handleJsonRpcRequest(api, {
    jsonrpc: "2.0",
    id: 5,
    method: "resources/read",
    params: { uri: "policy://RET-POL-01" },
  });
  assert.ok(readRes.result.contents[0].text.includes("RET-POL-01"));
  db.close();
});

test("T02: Real stdio MCP server responds to JSON-RPC tools/list and tools/call", async () => {
  const serverPath = path.join(ROOT, "src", "mcp_server", "stdio_server.mjs");
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, SQLITE_DB_PATH: ":memory:", SESSION_CUSTOMER_ID: "CUST-A" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const lines = [];
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8").trim();
      for (const line of text.split(/\r?\n/)) {
        if (line) lines.push(JSON.parse(line));
      }
      if (lines.length >= 2) {
        child.kill();
        resolve();
      }
    });
    child.on("error", reject);
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list", params: { _meta: { mcp_version: "2026-07-28" } } }) + "\n"
    );
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "get_order_status", arguments: { order_id: "DH-1001" } },
      }) + "\n"
    );
  });

  assert.equal(lines[0].result.tools.length, 5);
  assert.equal(lines[1].result.isError, false);
  assert.equal(lines[1].result.structuredContent.order_id, "DH-1001");
});

test("Evaluation dataset file has >=20 labeled cases", () => {
  const dsPath = path.join(ROOT, "tests", "tool_selection_dataset.json");
  const ds = JSON.parse(fs.readFileSync(dsPath, "utf8"));
  assert.ok(ds.length >= 20, `Expected >=20 eval cases, got ${ds.length}`);
});

test("AG 04 / PE 11: escalate_to_human requires idempotency_key and deduplicates repeats", async () => {
  const { db, host } = setupTestEnv();
  const session = { customer_id: "CUST-A" };

  const missingKey = await host.callTool({
    toolName: "escalate_to_human",
    args: { reason_code: "conflicting_policy", summary: "Thiếu idempotency_key test" },
    session,
  });
  assert.equal(missingKey.isError, true);
  assert.equal(missingKey.error_code, "VALIDATION_ERROR");

  const args = {
    order_id: "DH-1030",
    reason_code: "conflicting_policy",
    summary: "Điện tử xả kho giảm trên 50%",
    idempotency_key: "idem-escalate-01",
  };
  const first = await host.callTool({ toolName: "escalate_to_human", args, session });
  const second = await host.callTool({ toolName: "escalate_to_human", args, session });
  assert.equal(first.isError, false);
  assert.equal(first.data.deduplicated, false);
  assert.equal(second.isError, false);
  assert.equal(second.data.deduplicated, true);
  assert.equal(first.data.ticket_id, second.data.ticket_id);
  db.close();
});

test("AG 03 / PE 11: LLM adapter uses tool_choice auto/none with strict schemas and bundles parallel tool_result", async () => {
  const { db, host } = setupTestEnv();

  const opts = buildToolRequestOptions({ toolChoice: "auto" });
  assert.deepEqual(opts.tool_choice, { type: "auto" });
  assert.ok(opts.tools.every((t) => t.strict === true));
  assert.throws(() => buildToolRequestOptions({ toolChoice: "any" }), /rejected/);

  const nextMsg = await executeToolUseTurn({
    host,
    session: { customer_id: "CUST-A" },
    assistantContentBlocks: [
      { type: "tool_use", id: "tu_1", name: "get_order_status", input: { order_id: "DH-1020" } },
      { type: "tool_use", id: "tu_2", name: "search_policy_docs", input: { query: "đổi trả", top_k: 2 } },
      { type: "tool_use", id: "tu_3", name: "get_order_status", input: { order_id: "BAD" } },
    ],
  });

  assert.equal(nextMsg.role, "user");
  assert.equal(nextMsg.content.length, 3);
  assert.deepEqual(nextMsg.content.map((c) => c.tool_use_id), ["tu_1", "tu_2", "tu_3"]);
  assert.equal(nextMsg.content[0].is_error, false);
  assert.equal(nextMsg.content[1].is_error, false);
  assert.equal(nextMsg.content[2].is_error, true);
  assert.ok(nextMsg.content[2].content.includes("VALIDATION_ERROR"));
  db.close();
});
