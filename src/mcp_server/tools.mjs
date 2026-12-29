import { TOOL_SCHEMAS, validateToolArgs } from "../schemas/tool_schemas.mjs";
import { ToolApiError } from "../mock_api/api_service.mjs";

export const MCP_SPEC_VERSION = "2026-07-28";

export function listMcpTools() {
  return Object.entries(TOOL_SCHEMAS).map(([name, def]) => ({
    name,
    description: def.description,
    inputSchema: def.inputSchema,
  }));
}

export function executeMcpTool(api, name, args, session, requestId = null) {
  const check = validateToolArgs(name, args);
  if (!check.valid) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error_code: check.errorCode,
            message: check.errors.join("; "),
            retryable: false,
          }),
        },
      ],
    };
  }

  try {
    let data;
    switch (name) {
      case "get_order_status":
        data = api.getOrderStatus(args, session);
        break;
      case "search_policy_docs":
        data = api.searchPolicyDocs(args);
        break;
      case "check_return_eligibility":
        data = api.checkReturnEligibility(args);
        break;
      case "create_refund_request":
        data = api.createRefundRequest(args, session);
        break;
      case "escalate_to_human":
        data = api.escalateToHuman(args, session, requestId);
        break;
      default:
        throw new ToolApiError("VALIDATION_ERROR", `Unknown tool: ${name}`);
    }

    return {
      isError: false,
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    };
  } catch (err) {
    const code = err instanceof ToolApiError ? err.code : "INTERNAL_ERROR";
    const retryable = err instanceof ToolApiError ? err.retryable : false;
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error_code: code,
            message: err.message,
            retryable,
          }),
        },
      ],
    };
  }
}

export function handleJsonRpcRequest(api, request, session = { customer_id: process.env.SESSION_CUSTOMER_ID || "CUST-A" }) {
  const { jsonrpc, id, method, params } = request || {};
  if (jsonrpc !== "2.0" || !method) {
    return {
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
    };
  }

  // MCP 2026-07-28: No initialize handshake; reject deprecated primitives cleanly.
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: "Deprecated in MCP 2026-07-28: initialize handshake removed. Include mcp_version/capabilities per request.",
      },
    };
  }
  if (/^(roots|sampling|logging)\//.test(method)) {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method '${method}' is deprecated in MCP 2026-07-28 and disabled.`,
      },
    };
  }

  const requestVersion = params?._meta?.mcp_version || MCP_SPEC_VERSION;
  const meta = {
    mcp_version: requestVersion,
    capabilities: { tools: {}, resources: { readOnly: true } },
    untrusted_data: true,
  };

  try {
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: listMcpTools(), _meta: meta } };
    }
    if (method === "tools/call") {
      const toolResult = executeMcpTool(
        api,
        params?.name,
        params?.arguments,
        session,
        params?._meta?.request_id || null
      );
      return { jsonrpc: "2.0", id, result: { ...toolResult, _meta: meta } };
    }
    if (method === "resources/list") {
      return { jsonrpc: "2.0", id, result: { resources: api.listPolicyResources(), _meta: meta } };
    }
    if (method === "resources/read") {
      const resource = api.readPolicyResource(params?.uri);
      return { jsonrpc: "2.0", id, result: { contents: [resource], _meta: meta } };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: err.message },
    };
  }
}
