import { TOOL_SCHEMAS } from "../schemas/tool_schemas.mjs";

/**
 * Formats tool definitions with strict schemas and safe tool_choice defaults.
 * Models that reject forced tool choice (e.g. Claude Opus 5.5, Sonnet 5.5)
 * must use tool_choice: { type: "auto" } or { type: "none" } with strict tool use.
 */
export function buildToolRequestOptions({
  toolChoice = "auto",
  allowedToolNames = null,
  modelRejectsForcedToolChoice = true,
} = {}) {
  if (modelRejectsForcedToolChoice && toolChoice !== "auto" && toolChoice !== "none") {
    throw new Error(
      `Forced tool_choice '${toolChoice}' is rejected for this model. Use 'auto' or 'none' with strict tool schemas.`
    );
  }

  const names = Array.isArray(allowedToolNames)
    ? allowedToolNames
    : Object.keys(TOOL_SCHEMAS);

  const tools = names
    .filter((name) => Boolean(TOOL_SCHEMAS[name]))
    .map((name) => ({
      name,
      description: TOOL_SCHEMAS[name].description,
      strict: true,
      input_schema: TOOL_SCHEMAS[name].inputSchema,
    }));

  return {
    tool_choice: { type: toolChoice },
    tools,
  };
}

/**
 * Executes every tool_use block in an assistant message (supporting parallel calls)
 * and returns ALL tool_result blocks bundled together in ONE next user message
 * with exact matching tool_use_id and is_error flags on failures.
 */
export async function executeToolUseTurn({
  host,
  assistantContentBlocks,
  session,
  confirmedByCallId = {},
  grantedScopes = null,
}) {
  const toolUseBlocks = (assistantContentBlocks || []).filter((b) => b?.type === "tool_use");
  if (toolUseBlocks.length === 0) {
    return null;
  }

  const results = await Promise.all(
    toolUseBlocks.map(async (block) => {
      const outcome = await host.callTool({
        toolName: block.name,
        args: block.input,
        session,
        confirmed: Boolean(confirmedByCallId[block.id]),
        grantedScopes,
        requestId: block.id,
      });

      if (outcome.isError) {
        return {
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: JSON.stringify({
            error_code: outcome.error_code,
            decision: outcome.decision,
            message: outcome.message,
          }),
        };
      }

      return {
        type: "tool_result",
        tool_use_id: block.id,
        is_error: false,
        content: JSON.stringify(outcome.data),
      };
    })
  );

  // AG 03: Return every tool_result together in the single next user message
  return {
    role: "user",
    content: results,
  };
}
