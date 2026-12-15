// ===== Dữ liệu cộng tác viên (localStorage), dùng chung cho index.html và congtacvien.html =====
// Cần nạp jobs.js trước file này.
const CTV_STORAGE_KEY = "ctv-data";

// Trạng thái hồ sơ giới thiệu
const REFERRAL_STATUSES = {
  new: { text: "Mới nhận", cls: "muted" },
  interview: { text: "Phỏng vấn", cls: "info" },
  hired: { text: "Đã nhận việc", cls: "good" },
  rejected: { text: "Không đạt", cls: "bad" },
  paid: { text: "Đã chi trả", cls: "warn" },
};

function ctvDefaultData() {
  const rates = {};
  jobs.forEach((j) => (rates[j.id] = j.commission));
  return {
    collaborators: [
      { id: "ctv1", code: "CTV001", name: "Lê Văn C", phone: "0912345678", bank: "" },
    ],
    // rates[idViTrí] = số tiền hoa hồng (VNĐ) cho mỗi ứng viên được nhận việc
    rates,
    // referrals: { id, ctvId, ctvCode, ctvName, candidate, email, phone, jobId, jobTitle,
    //              commission, status, createdAt, updatedAt }
    referrals: [],
  };
}

function ctvLoad() {
  try {
    const saved = JSON.parse(localStorage.getItem(CTV_STORAGE_KEY));
    if (saved && saved.collaborators && saved.rates && saved.referrals) {
      // Vị trí mới thêm vào jobs.js thì lấy hoa hồng mặc định
      jobs.forEach((j) => {
        if (!(j.id in saved.rates)) saved.rates[j.id] = j.commission;
      });
      return saved;
    }
  } catch (e) {}
  return ctvDefaultData();
}

function ctvSave(d) {
  localStorage.setItem(CTV_STORAGE_KEY, JSON.stringify(d));
}

function ctvFindByCode(d, code) {
  const c = String(code || "").trim().toUpperCase();
  return d.collaborators.find((x) => x.code === c);
}

function formatMoney(n) {
  return Number(n || 0).toLocaleString("vi-VN") + " đ";
}
