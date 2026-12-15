// ===== Kho lưu trữ ứng viên theo công ty (localStorage), dùng chung cho index.html và ungvien.html =====
// Cần nạp jobs.js trước file này.
const UV_STORAGE_KEY = "ungvien-data";

// Trạng thái xử lý hồ sơ ứng viên
const CANDIDATE_STATUSES = {
  new: { text: "Mới nhận", cls: "muted" },
  screening: { text: "Đang xét duyệt", cls: "warn" },
  interview: { text: "Phỏng vấn", cls: "info" },
  hired: { text: "Đã nhận việc", cls: "good" },
  rejected: { text: "Không đạt", cls: "bad" },
};

function uvNewId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const uvNormalize = (s) => String(s || "").trim().toLowerCase();

function uvFindCompanyByName(d, name) {
  return d.companies.find((c) => uvNormalize(c.name) === uvNormalize(name));
}

// Tìm công ty theo tên, chưa có thì tạo mới
function uvEnsureCompany(d, name) {
  const existing = uvFindCompanyByName(d, name);
  if (existing) return existing;
  const c = { id: uvNewId("cty"), name: String(name).trim(), contact: "", phone: "", note: "" };
  d.companies.push(c);
  return c;
}

function uvLoad() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(UV_STORAGE_KEY));
  } catch (e) {}
  if (!d || !Array.isArray(d.companies) || !Array.isArray(d.candidates)) {
    // companies:  { id, name, contact, phone, note }
    // candidates: { id, companyId, name, email, phone, jobId, jobTitle, cvFileName,
    //               ctvCode, status, note, source, createdAt, updatedAt }
    d = { companies: [], candidates: [] };
  }
  // Công ty của các vị trí trong jobs.js luôn có trong danh sách
  jobs.forEach((j) => j.company && uvEnsureCompany(d, j.company));
  return d;
}

function uvSave(d) {
  localStorage.setItem(UV_STORAGE_KEY, JSON.stringify(d));
}

// Lưu hồ sơ ứng tuyển vào công ty của vị trí đã chọn
function uvAddCandidate(d, info) {
  const now = new Date().toISOString();
  const cand = {
    id: uvNewId("uv"),
    companyId: info.companyId,
    name: info.name,
    email: info.email || "",
    phone: info.phone || "",
    jobId: info.jobId || "",
    jobTitle: info.jobTitle || "",
    cvFileName: info.cvFileName || "",
    ctvCode: info.ctvCode || "",
    status: "new",
    note: info.note || "",
    source: info.source || "web",
    createdAt: now,
    updatedAt: now,
  };
  d.candidates.push(cand);
  return cand;
}
