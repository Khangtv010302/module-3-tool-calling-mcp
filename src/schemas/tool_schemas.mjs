export const TOOL_POLICIES = {
  get_order_status: { mode: "read", permission: "allow", scope: "orders:read", requires_confirmation: false },
  search_policy_docs: { mode: "read", permission: "allow", scope: "policies:read", requires_confirmation: false },
  check_return_eligibility: { mode: "read", permission: "allow", scope: "returns:read", requires_confirmation: false },
  create_refund_request: { mode: "write", permission: "ask", scope: "refunds:write", requires_confirmation: true },
  escalate_to_human: { mode: "write", permission: "allow", scope: "tickets:write", requires_confirmation: false },
};

export const TOOL_SCHEMAS = {
  get_order_status: {
    description: "Read-only lookup of an order owned by the authenticated customer. Never accepts customer_id from the model.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["order_id"],
      properties: {
        order_id: { type: "string", pattern: "^DH-[0-9]{4,}$" },
      },
    },
  },
  search_policy_docs: {
    description: "Keyword search over read-only mock e-commerce policy documents. Returns doc_id and short excerpt.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 2, maxLength: 200 },
        top_k: { type: "integer", minimum: 1, maximum: 5 },
      },
    },
  },
  check_return_eligibility: {
    description: "Deterministic return eligibility calculation based on configured reference_date (never hard-coded status).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["order_id", "delivery_date", "condition", "category"],
      properties: {
        order_id: { type: "string", pattern: "^DH-[0-9]{4,}$" },
        delivery_date: { type: "string", format: "date" },
        condition: { type: "string", enum: ["sealed", "opened", "damaged_by_user", "defective"] },
        category: { type: "string", enum: ["general", "fresh_food", "personal_care", "electronics_clearance"] },
        discount_pct: { type: "number", minimum: 0, maximum: 100 },
        status: { type: "string", enum: ["delivered", "shipping", "cancelled", "refund_requested"] },
      },
    },
  },
  create_refund_request: {
    description: "Creates a mock refund request in SQLite. Requires explicit user confirmation and idempotency_key.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["order_id", "reason", "idempotency_key"],
      properties: {
        order_id: { type: "string", pattern: "^DH-[0-9]{4,}$" },
        reason: { type: "string", minLength: 5, maxLength: 500 },
        idempotency_key: { type: "string", minLength: 8, maxLength: 128 },
      },
    },
  },
  escalate_to_human: {
    description: "Creates an escalation ticket for human support staff when policy conflicts, is missing, or errors occur. Requires idempotency_key.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["reason_code", "summary", "idempotency_key"],
      properties: {
        order_id: { type: "string", pattern: "^DH-[0-9]{4,}$" },
        reason_code: {
          type: "string",
          enum: ["conflicting_policy", "not_in_policy", "system_error", "permission_denied", "injection_detected", "other"],
        },
        summary: { type: "string", minLength: 5, maxLength: 500 },
        idempotency_key: { type: "string", minLength: 8, maxLength: 128 },
      },
    },
  },
};

function isValidIsoDate(val) {
  if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val;
}

export function validateToolArgs(toolName, args) {
  const def = TOOL_SCHEMAS[toolName];
  if (!def) {
    return { valid: false, errorCode: "VALIDATION_ERROR", errors: [`Unknown tool: ${toolName}`] };
  }
  const schema = def.inputSchema;
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { valid: false, errorCode: "VALIDATION_ERROR", errors: ["Arguments must be a JSON object"] };
  }

  const errors = [];
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null) {
      errors.push(`Missing required field: ${key}`);
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in schema.properties)) {
        errors.push(`Unexpected field not allowed: ${key}`);
      }
    }
  }

  for (const [key, prop] of Object.entries(schema.properties)) {
    if (args[key] === undefined) continue;
    const val = args[key];

    if (prop.type === "string") {
      if (typeof val !== "string") {
        errors.push(`Field '${key}' must be a string`);
        continue;
      }
      if (prop.minLength !== undefined && val.length < prop.minLength) {
        errors.push(`Field '${key}' length must be >= ${prop.minLength}`);
      }
      if (prop.maxLength !== undefined && val.length > prop.maxLength) {
        errors.push(`Field '${key}' length must be <= ${prop.maxLength}`);
      }
      if (prop.pattern && !new RegExp(prop.pattern).test(val)) {
        errors.push(`Field '${key}' does not match required pattern ${prop.pattern}`);
      }
      if (prop.enum && !prop.enum.includes(val)) {
        errors.push(`Field '${key}' must be one of: ${prop.enum.join(", ")}`);
      }
      if (prop.format === "date" && !isValidIsoDate(val)) {
        errors.push(`Field '${key}' must be a valid YYYY-MM-DD date`);
      }
    } else if (prop.type === "integer") {
      if (!Number.isInteger(val)) {
        errors.push(`Field '${key}' must be an integer`);
        continue;
      }
      if (prop.minimum !== undefined && val < prop.minimum) errors.push(`Field '${key}' must be >= ${prop.minimum}`);
      if (prop.maximum !== undefined && val > prop.maximum) errors.push(`Field '${key}' must be <= ${prop.maximum}`);
    } else if (prop.type === "number") {
      if (typeof val !== "number" || Number.isNaN(val)) {
        errors.push(`Field '${key}' must be a number`);
        continue;
      }
      if (prop.minimum !== undefined && val < prop.minimum) errors.push(`Field '${key}' must be >= ${prop.minimum}`);
      if (prop.maximum !== undefined && val > prop.maximum) errors.push(`Field '${key}' must be <= ${prop.maximum}`);
    }
  }

  return errors.length === 0
    ? { valid: true, errors: [] }
    : { valid: false, errorCode: "VALIDATION_ERROR", errors };
}
