import crypto from "node:crypto";

export class ToolApiError extends Error {
  constructor(code, message, { retryable = false, statusCode = 400 } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

export function createMockApiService({
  db,
  referenceDate = "2027-01-15",
  returnWindowDays = 7,
  faults = {},
}) {
  const faultState = {
    timeout: Boolean(faults.timeout ?? process.env.FORCE_TIMEOUT === "true"),
    server500: Boolean(faults.server500 ?? process.env.FORCE_500 === "true"),
    writeLostResponse: Boolean(
      faults.writeLostResponse ?? process.env.FORCE_WRITE_LOST_RESPONSE === "true"
    ),
  };

  function maybeInjectReadFault() {
    if (faultState.timeout) {
      throw new ToolApiError("UPSTREAM_TIMEOUT", "Simulated upstream timeout on read operation.", {
        retryable: true,
        statusCode: 504,
      });
    }
    if (faultState.server500) {
      throw new ToolApiError("INTERNAL_ERROR", "Simulated HTTP 500 error from order service.", {
        retryable: true,
        statusCode: 500,
      });
    }
  }

  return {
    setFaults(next) {
      Object.assign(faultState, next);
    },

    getOrderStatus({ order_id }, session) {
      maybeInjectReadFault();
      const row = db.prepare("SELECT * FROM orders WHERE order_id = ?").get(order_id);
      if (!row) {
        throw new ToolApiError("ORDER_NOT_FOUND", `Order '${order_id}' not found.`, {
          retryable: false,
          statusCode: 404,
        });
      }
      if (!session?.customer_id || row.customer_id !== session.customer_id) {
        throw new ToolApiError(
          "FORBIDDEN_ORDER_ACCESS",
          "Access denied: you may only view orders belonging to your own account.",
          { retryable: false, statusCode: 403 }
        );
      }
      const existingRefund = db
        .prepare("SELECT refund_id, status FROM refund_requests WHERE order_id = ?")
        .get(order_id);

      return {
        order_id: row.order_id,
        status: row.status,
        delivery_date: row.delivery_date,
        category: row.category,
        item_condition: row.item_condition,
        discount_pct: row.discount_pct,
        has_refund_request: Boolean(existingRefund),
        refund_id: existingRefund ? existingRefund.refund_id : null,
      };
    },

    searchPolicyDocs({ query, top_k = 3 }) {
      maybeInjectReadFault();
      const tokens = query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      const docs = db.prepare("SELECT doc_id, title, category, content FROM policy_docs").all();
      const scored = docs
        .map((doc) => {
          const hay = `${doc.title} ${doc.category} ${doc.content}`.toLowerCase();
          let score = 0;
          for (const t of tokens) {
            if (hay.includes(t)) score += 1;
          }
          return {
            doc_id: doc.doc_id,
            title: doc.title,
            excerpt: doc.content,
            score,
          };
        })
        .filter((d) => d.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, top_k);

      return { results: scored };
    },

    checkReturnEligibility({
      order_id,
      delivery_date,
      condition,
      category,
      discount_pct = 0,
      status = "delivered",
    }) {
      const refMs = new Date(`${referenceDate}T00:00:00Z`).getTime();
      const delMs = new Date(`${delivery_date}T00:00:00Z`).getTime();
      const daysSinceDelivery = Math.floor((refMs - delMs) / (1000 * 60 * 60 * 24));
      if (daysSinceDelivery < 0) {
        throw new ToolApiError(
          "VALIDATION_ERROR",
          `delivery_date (${delivery_date}) cannot be after reference_date (${referenceDate}).`,
          { retryable: false, statusCode: 400 }
        );
      }

      const base = {
        order_id,
        reference_date: referenceDate,
        days_since_delivery: daysSinceDelivery,
      };

      if (status === "refund_requested") {
        return {
          ...base,
          eligible: false,
          decision: "not_eligible",
          citations: ["RET-POL-03"],
          abstention_reason: "none",
          needs_human: false,
          reason: "Đơn hàng đã có yêu cầu hoàn tiền đang xử lý.",
        };
      }
      if (status !== "delivered") {
        return {
          ...base,
          eligible: false,
          decision: "not_eligible",
          citations: ["RET-POL-01"],
          abstention_reason: "none",
          needs_human: false,
          reason: `Đơn đang ở trạng thái '${status}', chưa giao thành công.`,
        };
      }
      if (category === "electronics_clearance" && discount_pct > 50) {
        return {
          ...base,
          eligible: null,
          decision: "insufficient_evidence",
          citations: ["RET-POL-04", "RET-POL-05"],
          abstention_reason: "conflicting_policy",
          needs_human: true,
          reason: "Ngoại lệ điện tử giảm giá trên 50% có quy định mâu thuẫn; cần nhân viên kiểm tra.",
        };
      }
      if (category === "fresh_food" || category === "personal_care") {
        return {
          ...base,
          eligible: false,
          decision: "not_eligible",
          citations: ["RET-POL-02"],
          abstention_reason: "none",
          needs_human: false,
          reason: `Danh mục '${category}' không áp dụng đổi trả.`,
        };
      }
      if (daysSinceDelivery > returnWindowDays) {
        return {
          ...base,
          eligible: false,
          decision: "not_eligible",
          citations: ["RET-POL-01"],
          abstention_reason: "none",
          needs_human: condition === "defective",
          reason: `Đã quá hạn đổi trả ${returnWindowDays} ngày (${daysSinceDelivery} ngày).`,
        };
      }
      if (condition === "opened" || condition === "damaged_by_user") {
        return {
          ...base,
          eligible: false,
          decision: "not_eligible",
          citations: ["RET-POL-01"],
          abstention_reason: "none",
          needs_human: false,
          reason: `Tình trạng '${condition}' không đủ điều kiện đổi trả thông thường.`,
        };
      }
      return {
        ...base,
        eligible: true,
        decision: "eligible_pending_confirmation",
        citations: ["RET-POL-01"],
        abstention_reason: "none",
        needs_human: false,
        reason: `Đủ điều kiện xem xét đổi trả (${daysSinceDelivery}/${returnWindowDays} ngày). Chờ khách xác nhận.`,
      };
    },

    createRefundRequest({ order_id, reason, idempotency_key }, session) {
      if (faultState.timeout) {
        throw new ToolApiError("UPSTREAM_TIMEOUT", "Simulated timeout before refund write.", {
          retryable: false,
          statusCode: 504,
        });
      }
      if (faultState.server500) {
        throw new ToolApiError("INTERNAL_ERROR", "Simulated HTTP 500 before refund write.", {
          retryable: false,
          statusCode: 500,
        });
      }

      const order = db.prepare("SELECT * FROM orders WHERE order_id = ?").get(order_id);
      if (!order) {
        throw new ToolApiError("ORDER_NOT_FOUND", `Order '${order_id}' not found.`, {
          retryable: false,
          statusCode: 404,
        });
      }
      if (!session?.customer_id || order.customer_id !== session.customer_id) {
        throw new ToolApiError(
          "FORBIDDEN_ORDER_ACCESS",
          "Access denied: cannot create refund request for another customer's order.",
          { retryable: false, statusCode: 403 }
        );
      }

      // Check idempotency key first -> return deduplicated result
      const byKey = db
        .prepare("SELECT * FROM refund_requests WHERE idempotency_key = ?")
        .get(idempotency_key);
      if (byKey) {
        if (byKey.customer_id !== session.customer_id || byKey.order_id !== order_id) {
          throw new ToolApiError(
            "FORBIDDEN_ORDER_ACCESS",
            "Idempotency key belongs to a different order or customer.",
            { retryable: false, statusCode: 403 }
          );
        }
        return {
          refund_id: byKey.refund_id,
          order_id: byKey.order_id,
          status: byKey.status,
          deduplicated: true,
        };
      }

      // Check existing refund request on order
      const byOrder = db
        .prepare("SELECT * FROM refund_requests WHERE order_id = ?")
        .get(order_id);
      if (byOrder || order.status === "refund_requested") {
        throw new ToolApiError(
          "REFUND_ALREADY_EXISTS",
          `Order '${order_id}' already has an open refund request.`,
          { retryable: false, statusCode: 409 }
        );
      }

      const refundId = `REF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      const now = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE;");
      try {
        db.prepare(
          "INSERT INTO refund_requests (refund_id, order_id, customer_id, reason, idempotency_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).run(refundId, order_id, session.customer_id, reason, idempotency_key, "pending_review", now);
        db.prepare("UPDATE orders SET status = 'refund_requested' WHERE order_id = ?").run(order_id);
        db.exec("COMMIT;");
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }

      if (faultState.writeLostResponse) {
        // Simulate write committed in SQLite, but response dropped over the network
        throw new ToolApiError(
          "UPSTREAM_TIMEOUT",
          "Write may have succeeded, but response was lost. Check order status or retry with the same idempotency_key.",
          { retryable: false, statusCode: 504 }
        );
      }

      return {
        refund_id: refundId,
        order_id,
        status: "pending_review",
        deduplicated: false,
      };
    },

    escalateToHuman({ order_id = null, reason_code, summary, idempotency_key }, session, requestId = null) {
      const existing = db
        .prepare("SELECT ticket_id, status, customer_id FROM escalation_tickets WHERE idempotency_key = ?")
        .get(idempotency_key);
      if (existing) {
        return {
          ticket_id: existing.ticket_id,
          status: existing.status,
          deduplicated: true,
        };
      }
      const ticketId = `TCK-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO escalation_tickets (ticket_id, order_id, customer_id, request_id, reason_code, summary, idempotency_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(
        ticketId,
        order_id,
        session?.customer_id || null,
        requestId,
        reason_code,
        summary,
        idempotency_key,
        "queued_for_agent",
        now
      );

      return {
        ticket_id: ticketId,
        status: "queued_for_agent",
        deduplicated: false,
      };
    },

    listPolicyResources() {
      return db
        .prepare("SELECT doc_id, title, category FROM policy_docs ORDER BY doc_id")
        .all()
        .map((d) => ({
          uri: `policy://${d.doc_id}`,
          name: d.title,
          mimeType: "text/plain",
        }));
    },

    readPolicyResource(uri) {
      const match = /^policy:\/\/([A-Z0-9-]+)$/.exec(uri || "");
      if (!match) {
        throw new ToolApiError("VALIDATION_ERROR", `Invalid policy resource URI: ${uri}`);
      }
      const doc = db.prepare("SELECT doc_id, title, content FROM policy_docs WHERE doc_id = ?").get(match[1]);
      if (!doc) {
        throw new ToolApiError("ORDER_NOT_FOUND", `Policy resource '${match[1]}' not found.`, { statusCode: 404 });
      }
      return {
        uri,
        mimeType: "text/plain",
        text: `[${doc.doc_id}] ${doc.title}\n${doc.content}`,
      };
    },
  };
}
