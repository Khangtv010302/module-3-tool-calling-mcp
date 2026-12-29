import { TOOL_POLICIES, validateToolArgs } from "../schemas/tool_schemas.mjs";

function canonicalize(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalize).join(",")}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

export function createPolicyGate({ maxDuplicateCalls = 2 } = {}) {
  const callCounts = new Map();

  return {
    resetCounts() {
      callCounts.clear();
    },

    evaluate({ toolName, args, confirmed = false, grantedScopes = null }) {
      // T01: Strict schema validation first
      const schemaCheck = validateToolArgs(toolName, args);
      if (!schemaCheck.valid) {
        return {
          allowed: false,
          decision: "deny",
          errorCode: schemaCheck.errorCode,
          reason: schemaCheck.errors.join("; "),
        };
      }

      const policy = TOOL_POLICIES[toolName];
      if (!policy) {
        return {
          allowed: false,
          decision: "deny",
          errorCode: "VALIDATION_ERROR",
          reason: `Tool '${toolName}' is not in the allow-list.`,
        };
      }

      // Duplicate call loop protection
      const sig = `${toolName}:${canonicalize(args)}`;
      const count = (callCounts.get(sig) || 0) + 1;
      callCounts.set(sig, count);
      if (count > maxDuplicateCalls) {
        return {
          allowed: false,
          decision: "deny",
          errorCode: "DUPLICATE_CALL_LIMIT",
          reason: `Duplicate identical call '${toolName}' exceeded limit (${maxDuplicateCalls}).`,
        };
      }

      // Optional least-privilege scope check
      if (Array.isArray(grantedScopes) && !grantedScopes.includes(policy.scope)) {
        return {
          allowed: false,
          decision: "deny",
          errorCode: "FORBIDDEN_ORDER_ACCESS",
          reason: `Missing required scope '${policy.scope}' for tool '${toolName}'.`,
        };
      }

      // T03: Write operations require explicit user confirmation (ask)
      if (policy.requires_confirmation && !confirmed) {
        return {
          allowed: false,
          decision: "ask",
          errorCode: "CONFIRMATION_REQUIRED",
          reason: `Tool '${toolName}' changes state and requires explicit user confirmation before execution.`,
        };
      }

      return {
        allowed: true,
        decision: "allow",
        errorCode: null,
        reason: "Schema valid and permitted by host policy gate.",
      };
    },
  };
}
