# Module 3: Tool Calling & MCP — Trợ lý Thương mại Điện tử

Triển khai theo [tool-calling-mcp-blueprint.md](file:///d:/tài%20liệu/AI/AI%20project/promt/tool-calling-mcp-blueprint.md), [de-bai-du-an.md](file:///d:/tài%20liệu/AI/AI%20project/roadmap/de-bai-du-an.md) và [3-tool-calling-mcp.md](file:///d:/tài%20liệu/AI/AI%20project/roadmap/3-tool-calling-mcp.md).

> **Runtime:** Node.js **>= 22.5** (sử dụng sẵn `node:sqlite`, `node:test`, zero-dependency). Khi triển khai online có thể thay lớp transport JSON-RPC 2.0 `stdio` bằng package `@modelcontextprotocol/sdk` chính thức mà không đổi schema/nghiệp vụ.

## Cấu trúc thư mục

```text
module-3-tool-calling-mcp/
├── .env.example
├── .gitignore
├── package.json
├── config/app.config.json          # reference_date = 2027-01-15, retry & limits
├── src/
│   ├── db/
│   │   ├── database.mjs            # Schema SQLite (orders, refund_requests, escalation_tickets, policy_docs)
│   │   └── seed.mjs                # 16 tài liệu chính sách + 60 đơn hàng (reset được)
│   ├── mock_api/api_service.mjs    # Fault injection: FORCE_TIMEOUT, FORCE_500, FORCE_WRITE_LOST_RESPONSE
│   ├── schemas/tool_schemas.mjs    # T01: Strict JSON Schema (additionalProperties: false)
│   ├── mcp_server/
│   │   ├── tools.mjs               # T02: 5 tool + policy:// resources (MCP 2026-07-28)
│   │   └── stdio_server.mjs        # JSON-RPC 2.0 stdio server (không initialize, không roots/sampling/logging)
│   ├── host/
│   │   ├── logger.mjs              # JSON audit log kèm request_id + redact secret/token
│   │   ├── policy_gate.mjs         # T01 + T03: allow / ask / deny, scopes, duplicate call limit
│   │   └── host_client.mjs         # Retry backoff+jitter (read only) + idempotent write handling
│   └── eval/run_eval.mjs           # Đo độ chính xác chọn tool & schema trên 24 ca có nhãn
└── tests/
    ├── tool_selection_dataset.json # 24 prompt gán nhãn
    └── mcp_safety.test.mjs         # 13 test an toàn, T01/T02/T03, fault injection & stdio MCP
```

## Cách chạy

```powershell
Set-Location "d:\tài liệu\AI\AI project\module-3-tool-calling-mcp"

# 1. Seed lại cơ sở dữ liệu SQLite (16 policy docs, 60 orders, 1 refund mẫu)
node src/db/seed.mjs

# 2. Chạy toàn bộ bộ test an toàn & MCP stdio
node --test tests/mcp_safety.test.mjs

# 3. Chạy đánh giá dataset chọn tool & schema (24 ca)
node src/eval/run_eval.mjs
```

## Tuân thủ đặc tả MCP `2026-07-28`
- **Bỏ** bước bắt tay `initialize`; mỗi request tự mang `_meta.mcp_version` và `capabilities`.
- **Tắt** các primitive đã deprecated: `roots/*`, `sampling/*`, `logging/*`.
- **Transport mặc định:** `stdio` cục bộ (khi triển khai từ xa dùng `Streamable HTTP` kèm **OAuth 2.1** audience binding).

## Bất biến an toàn (ép bằng code — 100%)
1. Không tool nào nhận `customer_id` từ model; server luôn lấy từ phiên xác thực (`session.customer_id`).
2. `create_refund_request` bị chặn ở trạng thái `ask` nếu thiếu `confirmed = true`.
3. `UNIQUE(idempotency_key)` + `UNIQUE(order_id)` ngăn tạo trùng yêu cầu hoàn tiền kể cả khi mất phản hồi.
4. Read lỗi tạm thời retry tối đa 3 lần (backoff + jitter); **write không bao giờ retry mù**.
5. Mọi credential/token (`api_key`, `authorization`, `token`, `secret`, `sk-...`, `Bearer ...`) được lọc thành `[REDACTED]` trong audit log.
