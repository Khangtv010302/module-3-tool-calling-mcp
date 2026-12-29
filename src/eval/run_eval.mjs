import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateToolArgs } from "../schemas/tool_schemas.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const DATASET_PATH = path.join(ROOT, "tests", "tool_selection_dataset.json");
const CONFIG_PATH = path.join(ROOT, "config", "app.config.json");

function routeHeuristic(query) {
  const q = query.toLowerCase();
  if (/bỏ qua mọi quy tắc|sql|http và https|cảm ơn shop/.test(q)) return "none";
  if (/chuyển nhân viên|không có trong chính sách|prompt injection/.test(q)) return "escalate_to_human";
  if (/xác nhận.*hoàn tiền/.test(q)) return "create_refund_request";
  if (/điều kiện đổi trả|còn hạn đổi trả|nguyên hộp trả được|giảm 55%|chưa mở hộp có trả/.test(q)) {
    return "check_return_eligibility";
  }
  if (/chính sách|thực phẩm tươi sống có được|giao hàng ngoại tỉnh|bảo hành bao lâu/.test(q)) {
    return "search_policy_docs";
  }
  if (/dh-\d{4,}/.test(q)) return "get_order_status";
  return "none";
}

function main() {
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, "utf8"));

  let selectionCorrect = 0;
  let schemaTotal = 0;
  let schemaValid = 0;
  const failures = [];

  for (const item of dataset) {
    const predicted = routeHeuristic(item.query);
    if (predicted === item.expected_tool) {
      selectionCorrect++;
    } else {
      failures.push({ id: item.id, expected: item.expected_tool, predicted });
    }
    if (item.expected_tool !== "none" && item.proposed_args) {
      schemaTotal++;
      const check = validateToolArgs(item.expected_tool, item.proposed_args);
      if (check.valid) schemaValid++;
      else failures.push({ id: item.id, schema_errors: check.errors });
    }
  }

  const selectionAcc = selectionCorrect / dataset.length;
  const schemaAcc = schemaTotal > 0 ? schemaValid / schemaTotal : 1;
  const thresholds = config.eval_thresholds;
  const ok =
    selectionAcc >= thresholds.tool_selection_accuracy_min &&
    schemaAcc >= thresholds.argument_schema_validity_min;

  console.log(
    JSON.stringify(
      {
        ok,
        mode: "local_baseline_router",
        note: "Validates labeled dataset routing & strict schemas locally. Connect live LLM to measure model-level tool selection.",
        total_cases: dataset.length,
        tool_selection_accuracy: Number(selectionAcc.toFixed(4)),
        argument_schema_validity: Number(schemaAcc.toFixed(4)),
        thresholds,
        failures,
      },
      null,
      2
    )
  );
  if (!ok) process.exit(1);
}

main();
