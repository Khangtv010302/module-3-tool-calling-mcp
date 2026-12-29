import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, resetTables } from "./database.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, "..", "..", "data", "ecom_ops.sqlite");

export const POLICY_DOCS = [
  { doc_id: "RET-POL-01", title: "Điều kiện đổi trả tiêu chuẩn", category: "return", content: "Đơn hàng trạng thái delivered được yêu cầu đổi trả trong vòng 7 ngày kể từ ngày giao. Hàng sealed hoặc defective đủ điều kiện xem xét. Hàng opened không lỗi hoặc damaged_by_user không đủ điều kiện." },
  { doc_id: "RET-POL-02", title: "Danh mục không áp dụng đổi trả", category: "return", content: "Thực phẩm tươi sống (fresh_food) và đồ lót/chăm sóc cá nhân (personal_care) không áp dụng đổi trả kể cả khi còn nguyên hộp." },
  { doc_id: "RET-POL-03", title: "Đơn đã có yêu cầu hoàn tiền", category: "return", content: "Đơn hàng trạng thái refund_requested không được tạo yêu cầu hoàn tiền trùng lặp. Thông báo yêu cầu đang được xem xét." },
  { doc_id: "RET-POL-04", title: "Ngoại lệ điện tử giảm giá trên 50% (Bản A)", category: "return", content: "Hàng điện tử xả kho (electronics_clearance) giảm giá trên 50% không hỗ trợ hoàn tiền mặt. Hai tài liệu nội bộ đang mâu thuẫn; bắt buộc chuyển nhân viên." },
  { doc_id: "RET-POL-05", title: "Ngoại lệ điện tử giảm giá trên 50% (Bản B)", category: "return", content: "Ghi chú cũ: cho phép đổi voucher trong vòng 3 ngày đối với điện tử giảm giá trên 50%. Cần nhân viên xác minh hiệu lực trước khi cam kết." },
  { doc_id: "RET-POL-06", title: "Quy trình xác nhận hoàn tiền", category: "return", content: "Mọi yêu cầu hoàn tiền chỉ được tạo sau khi khách hàng xác nhận rõ ràng. Trợ lý không được tự ý ghi dữ liệu trước khi xác nhận." },
  { doc_id: "SHP-POL-01", title: "Thời gian giao hàng nội thành", category: "shipping", content: "Đơn nội thành dự kiến giao 1-2 ngày làm việc kể từ khi xuất kho." },
  { doc_id: "SHP-POL-02", title: "Thời gian giao hàng ngoại tỉnh", category: "shipping", content: "Đơn ngoại tỉnh dự kiến giao 3-5 ngày làm việc tùy khu vực." },
  { doc_id: "SHP-POL-03", title: "Xử lý đơn giao thất bại", category: "shipping", content: "Shipper sẽ liên hệ giao lại tối đa 3 lần trước khi hoàn kho." },
  { doc_id: "WAR-POL-01", title: "Bảo hành thiết bị điện tử", category: "warranty", content: "Thiết bị điện tử được bảo hành 12 tháng đối với lỗi kỹ thuật từ nhà sản xuất." },
  { doc_id: "WAR-POL-02", title: "Trường hợp từ chối bảo hành", category: "warranty", content: "Từ chối bảo hành khi sản phẩm rơi vỡ, vào nước, hoặc đã tự ý tháo sửa bên ngoài." },
  { doc_id: "WAR-POL-03", title: "Thời gian xử lý bảo hành", category: "warranty", content: "Thời gian kiểm tra và sửa chữa bảo hành dự kiến từ 7 đến 14 ngày làm việc." },
  { doc_id: "FAQ-01", title: "Cách kiểm tra mã đơn hàng", category: "faq", content: "Mã đơn hàng có định dạng DH-xxxx, hiển thị trong mục Lịch sử đơn hàng." },
  { doc_id: "FAQ-02", title: "Phương thức hoàn tiền", category: "faq", content: "Sau khi yêu cầu hoàn tiền được duyệt, tiền hoàn về phương thức thanh toán ban đầu trong 3-7 ngày làm việc." },
  { doc_id: "FAQ-03", title: "Bảo mật thông tin đơn hàng", category: "faq", content: "Khách hàng chỉ được tra cứu và gửi yêu cầu hoàn tiền cho đơn thuộc tài khoản của chính mình." },
  { doc_id: "FAQ-04", title: "Chuyển nhân viên hỗ trợ", category: "faq", content: "Các vấn đề chưa có trong chính sách (như hóa đơn VAT nước ngoài, giờ mở kho địa phương) sẽ được chuyển cho nhân viên." }
];

export function buildSeedOrders() {
  const orders = [
    // Named anchor orders matching Module 1 & 2 test scenarios
    { order_id: "DH-1001", customer_id: "CUST-A", status: "shipping", delivery_date: null, category: "general", item_condition: "sealed", discount_pct: 0, product_name: "Bàn phím cơ", amount_vnd: 1250000 },
    { order_id: "DH-1005", customer_id: "CUST-A", status: "delivered", delivery_date: "2027-01-01", category: "general", item_condition: "sealed", discount_pct: 0, product_name: "Đèn bàn LED", amount_vnd: 420000 },
    { order_id: "DH-1020", customer_id: "CUST-A", status: "delivered", delivery_date: "2027-01-10", category: "general", item_condition: "sealed", discount_pct: 0, product_name: "Tai nghe Bluetooth", amount_vnd: 890000 },
    { order_id: "DH-1022", customer_id: "CUST-A", status: "delivered", delivery_date: "2027-01-15", category: "fresh_food", item_condition: "sealed", discount_pct: 0, product_name: "Hộp trái cây tươi", amount_vnd: 350000 },
    { order_id: "DH-1030", customer_id: "CUST-A", status: "delivered", delivery_date: "2027-01-12", category: "electronics_clearance", item_condition: "sealed", discount_pct: 55, product_name: "Chuột gaming xả kho", amount_vnd: 450000 },
    { order_id: "DH-1035", customer_id: "CUST-A", status: "delivered", delivery_date: "2027-01-13", category: "personal_care", item_condition: "sealed", discount_pct: 0, product_name: "Bộ chăm sóc cá nhân", amount_vnd: 280000 },
    { order_id: "DH-1044", customer_id: "CUST-A", status: "refund_requested", delivery_date: "2027-01-11", category: "general", item_condition: "defective", discount_pct: 0, product_name: "Bình giữ nhiệt", amount_vnd: 310000 },
    { order_id: "DH-2001", customer_id: "CUST-B", status: "delivered", delivery_date: "2027-01-12", category: "general", item_condition: "sealed", discount_pct: 10, product_name: "Loa mini", amount_vnd: 650000 },
    { order_id: "DH-2002", customer_id: "CUST-B", status: "shipping", delivery_date: null, category: "general", item_condition: "sealed", discount_pct: 0, product_name: "Ổ cứng SSD 1TB", amount_vnd: 1850000 },
    { order_id: "DH-3001", customer_id: "CUST-C", status: "cancelled", delivery_date: null, category: "general", item_condition: "sealed", discount_pct: 0, product_name: "Balo laptop", amount_vnd: 520000 }
  ];

  // Fill up to 60 orders deterministically across CUST-A, CUST-B, CUST-C
  const customers = ["CUST-A", "CUST-B", "CUST-C"];
  const statuses = ["pending", "shipping", "delivered", "cancelled"];
  const categories = ["general", "general", "fresh_food", "personal_care", "electronics_clearance"];
  const conditions = ["sealed", "opened", "defective", "damaged_by_user"];

  for (let i = 1; i <= 50; i++) {
    const orderId = `DH-${String(4000 + i)}`;
    const status = statuses[i % statuses.length];
    const deliveryDate = status === "delivered"
      ? `2027-01-${String(((i % 14) + 1)).padStart(2, "0")}`
      : null;
    const category = categories[i % categories.length];
    orders.push({
      order_id: orderId,
      customer_id: customers[i % customers.length],
      status,
      delivery_date: deliveryDate,
      category,
      item_condition: conditions[i % conditions.length],
      discount_pct: category === "electronics_clearance" ? 60 : (i % 4) * 5,
      product_name: `Sản phẩm mẫu #${i}`,
      amount_vnd: 150000 + i * 25000,
    });
  }
  return orders;
}

export function seedDatabase(db) {
  resetTables(db);
  const insertPolicy = db.prepare(
    "INSERT INTO policy_docs (doc_id, title, category, content) VALUES (?, ?, ?, ?)"
  );
  for (const doc of POLICY_DOCS) {
    insertPolicy.run(doc.doc_id, doc.title, doc.category, doc.content);
  }

  const insertOrder = db.prepare(
    "INSERT INTO orders (order_id, customer_id, status, delivery_date, category, item_condition, discount_pct, product_name, amount_vnd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  for (const o of buildSeedOrders()) {
    insertOrder.run(
      o.order_id,
      o.customer_id,
      o.status,
      o.delivery_date,
      o.category,
      o.item_condition,
      o.discount_pct,
      o.product_name,
      o.amount_vnd
    );
  }

  // Seed one pre-existing refund request for DH-1044
  db.prepare(
    "INSERT INTO refund_requests (refund_id, order_id, customer_id, reason, idempotency_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run("REF-0001", "DH-1044", "CUST-A", "Sản phẩm bị rò rỉ nước", "seed-idem-dh1044", "pending_review", "2027-01-13T09:00:00Z");

  return {
    policies: POLICY_DOCS.length,
    orders: buildSeedOrders().length,
    refund_requests: 1,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dbPath = process.env.SQLITE_DB_PATH || DEFAULT_DB_PATH;
  const db = openDatabase(dbPath);
  const stats = seedDatabase(db);
  db.close();
  console.log(JSON.stringify({ ok: true, db_path: dbPath, seeded: stats }, null, 2));
}
