// ===== Trang Cộng tác viên: quản lý CTV, hồ sơ giới thiệu và hoa hồng =====
// Dữ liệu dùng chung với form ứng tuyển (ctv-store.js)

let data = ctvLoad();
function save() {
  ctvSave(data);
}

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function formatDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

const getCtv = (id) => data.collaborators.find((c) => c.id === id);

// Link giới thiệu: index.html?ref=MÃ#ung-tuyen (cùng thư mục với trang này)
function referralLink(code) {
  return new URL(`index.html?ref=${encodeURIComponent(code)}#ung-tuyen`, location.href).href;
}

// Mã CTV tiếp theo: CTV + số lớn nhất hiện có + 1
function nextCode() {
  const max = data.collaborators.reduce((m, c) => {
    const n = parseInt(String(c.code).replace(/\D/g, ""), 10);
    return Number.isNaN(n) ? m : Math.max(m, n);
  }, 0);
  return "CTV" + String(max + 1).padStart(3, "0");
}

// Hoa hồng đã đạt (đã nhận việc) và đã chi trả
const isEarned = (r) => r.status === "hired" || r.status === "paid";

// ===== Tabs =====
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.id !== tab.dataset.tab));
    data = ctvLoad(); // có thể có hồ sơ mới từ trang ứng tuyển
    renderAll();
  });
});

// ===== Bộ lọc =====
$("ref-filter-status").innerHTML =
  '<option value="">Tất cả trạng thái</option>' +
  Object.entries(REFERRAL_STATUSES).map(([k, s]) => `<option value="${k}">${s.text}</option>`).join("");

function renderCtvFilter() {
  const sel = $("ref-filter-ctv");
  const current = sel.value;
  sel.innerHTML =
    '<option value="">Tất cả cộng tác viên</option>' +
    data.collaborators.map((c) => `<option value="${c.id}">${escapeHtml(c.code + " - " + c.name)}</option>`).join("");
  sel.value = getCtv(current) ? current : "";
}

// ===== Tab 1: Hồ sơ giới thiệu =====
function renderReferrals() {
  const ctvId = $("ref-filter-ctv").value;
  const status = $("ref-filter-status").value;
  const rows = data.referrals
    .filter((r) => (!ctvId || r.ctvId === ctvId) && (!status || r.status === status))
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (!rows.length) {
    $("referral-body").innerHTML =
      '<tr><td colspan="7" class="empty">Chưa có hồ sơ nào được giới thiệu.</td></tr>';
    return;
  }

  $("referral-body").innerHTML = rows
    .map((r) => {
      const ctv = getCtv(r.ctvId);
      const st = REFERRAL_STATUSES[r.status];
      const options = Object.entries(REFERRAL_STATUSES)
        .map(([k, s]) => `<option value="${k}" ${k === r.status ? "selected" : ""}>${s.text}</option>`)
        .join("");
      return `<tr>
        <td data-label="Ngày nộp">${formatDate(r.createdAt)}</td>
        <td data-label="Ứng viên">${escapeHtml(r.candidate)}<br><small class="hint">${escapeHtml(r.phone)} · ${escapeHtml(r.email)}</small></td>
        <td data-label="Vị trí">${escapeHtml(r.jobTitle)}</td>
        <td data-label="Cộng tác viên">${escapeHtml(r.ctvCode)} - ${escapeHtml(ctv ? ctv.name : r.ctvName)}</td>
        <td data-label="Hoa hồng"><span class="${isEarned(r) ? "money" : "money-muted"}">${formatMoney(r.commission)}</span></td>
        <td data-label="Trạng thái"><span class="badge ${st.cls}">${st.text}</span></td>
        <td class="actions">
          <select class="status-select" data-ref="${r.id}" aria-label="Đổi trạng thái">${options}</select>
          <button class="btn btn-small btn-danger" data-del-ref="${r.id}">Xóa</button>
        </td>
      </tr>`;
    })
    .join("");
}

$("referral-body").addEventListener("change", (ev) => {
  const id = ev.target.dataset.ref;
  if (!id) return;
  const r = data.referrals.find((x) => x.id === id);
  const next = ev.target.value;
  if (next === "paid" && !isEarned(r)) {
    alert("Chỉ chi trả hoa hồng cho hồ sơ đã nhận việc.");
    ev.target.value = r.status;
    return;
  }
  r.status = next;
  r.updatedAt = new Date().toISOString();
  save();
  renderAll();
});

$("referral-body").addEventListener("click", (ev) => {
  const id = ev.target.dataset.delRef;
  if (!id) return;
  const r = data.referrals.find((x) => x.id === id);
  if (!confirm(`Xóa hồ sơ giới thiệu của "${r.candidate}"?`)) return;
  data.referrals = data.referrals.filter((x) => x.id !== id);
  save();
  renderAll();
});

["ref-filter-ctv", "ref-filter-status"].forEach((id) => $(id).addEventListener("change", renderReferrals));

// ===== Tab 2: Cộng tác viên =====
let editingCtvId = null;

function resetCtvForm() {
  editingCtvId = null;
  $("ctv-form").reset();
  $("ctv-form-title").textContent = "Đăng ký cộng tác viên";
  $("ctv-cancel").hidden = true;
}

function renderCollaborators() {
  if (!data.collaborators.length) {
    $("ctv-body").innerHTML = '<tr><td colspan="6" class="empty">Chưa có cộng tác viên.</td></tr>';
    return;
  }
  $("ctv-body").innerHTML = data.collaborators
    .map((c) => `<tr>
        <td data-label="Mã CTV"><strong>${escapeHtml(c.code)}</strong></td>
        <td data-label="Họ tên">${escapeHtml(c.name)}</td>
        <td data-label="Điện thoại">${escapeHtml(c.phone)}</td>
        <td data-label="Tài khoản">${c.bank ? escapeHtml(c.bank) : "—"}</td>
        <td data-label="Link giới thiệu">
          <button class="btn btn-small btn-outline" data-copy="${escapeHtml(c.code)}">Sao chép link</button>
        </td>
        <td class="actions">
          <button class="btn btn-small btn-outline" data-edit="${c.id}">Sửa</button>
          <button class="btn btn-small btn-danger" data-del="${c.id}">Xóa</button>
        </td>
      </tr>`)
    .join("");
}

$("ctv-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const name = $("ctv-name").value.trim();
  const phone = $("ctv-phone").value.trim();
  const bank = $("ctv-bank").value.trim();
  if (!name) return alert("Vui lòng nhập họ tên.");
  if (!/^(\+84|0)\d{9,10}$/.test(phone.replace(/[\s.-]/g, ""))) {
    return alert("Số điện thoại không hợp lệ (VD: 0901234567).");
  }

  if (editingCtvId) {
    Object.assign(getCtv(editingCtvId), { name, phone, bank });
  } else {
    const code = nextCode();
    data.collaborators.push({ id: "ctv" + Date.now().toString(36), code, name, phone, bank });
    alert(`Đã đăng ký cộng tác viên ${name}.\nMã CTV: ${code}\nLink giới thiệu: ${referralLink(code)}`);
  }
  save();
  resetCtvForm();
  renderAll();
});

$("ctv-cancel").addEventListener("click", resetCtvForm);

$("ctv-body").addEventListener("click", async (ev) => {
  const { edit, del, copy } = ev.target.dataset;
  if (copy) {
    const link = referralLink(copy);
    try {
      await navigator.clipboard.writeText(link);
      ev.target.textContent = "Đã sao chép!";
      setTimeout(() => (ev.target.textContent = "Sao chép link"), 1500);
    } catch (e) {
      prompt("Sao chép link giới thiệu:", link);
    }
  } else if (edit) {
    const c = getCtv(edit);
    editingCtvId = c.id;
    $("ctv-name").value = c.name;
    $("ctv-phone").value = c.phone;
    $("ctv-bank").value = c.bank || "";
    $("ctv-form-title").textContent = `Sửa cộng tác viên ${c.code}`;
    $("ctv-cancel").hidden = false;
    $("ctv-form").scrollIntoView({ behavior: "smooth" });
  } else if (del) {
    const c = getCtv(del);
    const owed = data.referrals.some((r) => r.ctvId === del && r.status === "hired");
    if (owed) return alert(`Không thể xóa ${c.name}: còn hoa hồng chưa chi trả.`);
    if (!confirm(`Xóa cộng tác viên "${c.name}" (${c.code})? Hồ sơ đã giới thiệu vẫn được giữ.`)) return;
    data.collaborators = data.collaborators.filter((x) => x.id !== del);
    save();
    if (editingCtvId === del) resetCtvForm();
    renderAll();
  }
});

// ===== Tab 3: Mức hoa hồng =====
function renderRates() {
  $("rates-fields").innerHTML = jobs
    .map((j) => `<div class="field rate-row">
        <label for="rate-${j.id}">${escapeHtml(j.title)}</label>
        <input type="number" id="rate-${j.id}" data-job="${j.id}" min="0" step="100000" value="${data.rates[j.id] || 0}">
      </div>`)
    .join("");
}

$("rates-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  for (const input of $("rates-fields").querySelectorAll("input")) {
    const v = Number(input.value);
    if (!Number.isFinite(v) || v < 0) return alert("Mức hoa hồng phải là số không âm.");
    data.rates[input.dataset.job] = Math.round(v);
  }
  save();
  $("rates-note").textContent = "Đã lưu. Mức mới áp dụng cho hồ sơ nộp từ bây giờ; hồ sơ đã nộp giữ mức hoa hồng cũ.";
});

// ===== Tab 4: Tổng hợp =====
function renderSummary() {
  let totalOwed = 0;
  let totalPaid = 0;

  const rows = data.collaborators.map((c) => {
    const refs = data.referrals.filter((r) => r.ctvId === c.id);
    const hired = refs.filter(isEarned);
    const owed = refs.filter((r) => r.status === "hired").reduce((s, r) => s + r.commission, 0);
    const paid = refs.filter((r) => r.status === "paid").reduce((s, r) => s + r.commission, 0);
    totalOwed += owed;
    totalPaid += paid;
    return `<tr>
      <td data-label="Cộng tác viên">${escapeHtml(c.code)} - ${escapeHtml(c.name)}</td>
      <td data-label="Đã giới thiệu">${refs.length}</td>
      <td data-label="Được nhận">${hired.length}</td>
      <td data-label="Chờ chi trả"><span class="money">${formatMoney(owed)}</span></td>
      <td data-label="Đã chi trả">${formatMoney(paid)}</td>
      <td class="actions">
        ${owed > 0 ? `<button class="btn btn-small btn-primary" data-pay="${c.id}">Đánh dấu đã chi trả</button>` : ""}
      </td>
    </tr>`;
  });

  $("summary-stats").innerHTML = `
    <div class="stat"><span>Hồ sơ giới thiệu</span><strong>${data.referrals.length}</strong></div>
    <div class="stat"><span>Được nhận việc</span><strong>${data.referrals.filter(isEarned).length}</strong></div>
    <div class="stat"><span>Hoa hồng chờ chi trả</span><strong>${formatMoney(totalOwed)}</strong></div>
    <div class="stat"><span>Đã chi trả</span><strong>${formatMoney(totalPaid)}</strong></div>`;

  $("summary-body").innerHTML = rows.length
    ? rows.join("")
    : '<tr><td colspan="6" class="empty">Chưa có cộng tác viên.</td></tr>';
}

$("summary-body").addEventListener("click", (ev) => {
  const id = ev.target.dataset.pay;
  if (!id) return;
  const c = getCtv(id);
  const due = data.referrals.filter((r) => r.ctvId === id && r.status === "hired");
  const amount = due.reduce((s, r) => s + r.commission, 0);
  if (!confirm(`Xác nhận đã chi trả ${formatMoney(amount)} cho ${c.name} (${due.length} hồ sơ)?`)) return;
  const now = new Date().toISOString();
  due.forEach((r) => {
    r.status = "paid";
    r.updatedAt = now;
  });
  save();
  renderAll();
});

// ===== Khởi động =====
function renderAll() {
  renderCtvFilter();
  renderReferrals();
  renderCollaborators();
  renderRates();
  renderSummary();
}

// Cập nhật khi trang ứng tuyển (tab khác) ghi thêm hồ sơ
window.addEventListener("storage", (ev) => {
  if (ev.key !== CTV_STORAGE_KEY) return;
  data = ctvLoad();
  renderAll();
});

save();
renderAll();
