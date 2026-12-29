import crypto from "node:crypto";
import { createPolicyGate } from "./policy_gate.mjs";
import { createAuditLogger } from "./logger.mjs";
import { executeMcpTool } from "../mcp_server/tools.mjs";
import { TOOL_POLICIES } from "../schemas/tool_schemas.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseToolPayload(toolResult) {
  const raw = toolResult?.content?.[0]?.text;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

export function createHostClient({
  api,
  logger = createAuditLogger(),
  maxDuplicateCalls = 2,
  readMaxAttempts = 3,
  baseDelayMs = 10,
  maxDelayMs = 100,
}) {
  const gate = createPolicyGate({ maxDuplicateCalls });

  return {
    logger,
    resetDuplicateGuard() {
      gate.resetCounts();
    },

    async callTool({
      toolName,
      args,
      session,
      confirmed = false,
      grantedScopes = null,
      requestId = `req-${crypto.randomBytes(4).toString("hex")}`,
      // Optional credentials passed for test verification that logger strips them
      headers = null,
    }) {
      const start = Date.now();
      const decision = gate.evaluate({ toolName, args, confirmed, grantedScopes });

      if (!decision.allowed) {
        logger.log({
          request_id: requestId,
          tool_name: toolName,
          decision: decision.decision,
          is_error: true,
          error_code: decision.errorCode,
          latency_ms: Date.now() - start,
          customer_id: session?.customer_id || "anonymous",
          ...(headers ? headers : {}),
        });
        return {
          isError: true,
          decision: decision.decision,
          request_id: requestId,
          error_code: decision.errorCode,
          message: decision.reason,
          attempts: 0,
        };
      }

      const isRead = TOOL_POLICIES[toolName]?.mode === "read";
      const maxAttempts = isRead ? readMaxAttempts : 1; // NEVER blindly retry write tools
      let lastResult = null;
      let attempts = 0;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        attempts = attempt;
        lastResult = executeMcpTool(api, toolName, args, session, requestId);
        const payload = parseToolPayload(lastResult);

        if (!lastResult.isError) {
          logger.log({
            request_id: requestId,
            tool_name: toolName,
            decision: "allow",
            is_error: false,
            error_code: null,
            attempts,
            latency_ms: Date.now() - start,
            customer_id: session?.customer_id || "anonymous",
            ...(headers ? headers : {}),
          });
          return {
            isError: false,
            decision: "allow",
            request_id: requestId,
            data: payload,
            untrusted_data: true,
            attempts,
          };
        }

        const retryable = Boolean(payload?.retryable);
        if (!isRead || !retryable || attempt === maxAttempts) {
          logger.log({
            request_id: requestId,
            tool_name: toolName,
            decision: "allow",
            is_error: true,
            error_code: payload?.error_code || "INTERNAL_ERROR",
            attempts,
            latency_ms: Date.now() - start,
            customer_id: session?.customer_id || "anonymous",
            ...(headers ? headers : {}),
          });
          return {
            isError: true,
            decision: "allow",
            request_id: requestId,
            error_code: payload?.error_code || "INTERNAL_ERROR",
            message: payload?.message || "Tool execution failed.",
            attempts,
          };
        }

        const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
        const jitter = Math.floor(Math.random() * baseDelayMs);
        await sleep(exp + jitter);
      }

      return { isError: true, request_id: requestId, error_code: "INTERNAL_ERROR", attempts };
    },
  };
}
