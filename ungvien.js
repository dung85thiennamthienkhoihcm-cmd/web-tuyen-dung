// ===== Trang Ứng viên: lưu trữ ứng viên phân theo từng công ty =====
// Dữ liệu dùng chung với form ứng tuyển (ungvien-store.js)

let data = uvLoad();
function save() {
  uvSave(data);
}

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function formatDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

const getCompany = (id) => data.companies.find((c) => c.id === id);
const companyName = (id) => (getCompany(id) || { name: "(Công ty đã xóa)" }).name;
const candidatesOf = (companyId) => data.candidates.filter((c) => c.companyId === companyId);
const sortedCompanies = () => data.companies.slice().sort((a, b) => a.name.localeCompare(b.name, "vi"));

// Công ty đang xem ("" = tất cả); có thể mở thẳng bằng ungvien.html?cty=<id>
let selectedCompany = new URLSearchParams(location.search).get("cty") || "";
if (selectedCompany && !getCompany(selectedCompany)) selectedCompany = "";

// ===== Tabs =====
function showTab(tabId) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tabId));
  document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.id !== tabId));
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    showTab(tab.dataset.tab);
    data = uvLoad(); // có thể có hồ sơ mới từ trang ứng tuyển
    renderAll();
  });
});

// ===== Bộ lọc =====
$("cand-filter-status").innerHTML =
  '<option value="">Tất cả trạng thái</option>' +
  Object.entries(CANDIDATE_STATUSES).map(([k, s]) => `<option value="${k}">${s.text}</option>`).join("");

$("job-titles").innerHTML = [...new Set(jobs.map((j) => j.title))]
  .map((t) => `<option value="${escapeHtml(t)}">`)
  .join("");

// ===== Chọn công ty =====
function renderChips() {
  const chip = (id, label, count) =>
    `<button type="button" class="chip ${id === selectedCompany ? "active" : ""}" data-cty="${id}">
      ${escapeHtml(label)} <span class="chip-count">${count}</span>
    </button>`;
  $("company-chips").innerHTML =
    chip("", "Tất cả công ty", data.candidates.length) +
    sortedCompanies().map((c) => chip(c.id, c.name, candidatesOf(c.id).length)).join("");
}

$("company-chips").addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-cty]");
  if (!btn) return;
  selectedCompany = btn.dataset.cty;
  renderCandidatesTab();
});

// ===== Danh sách ứng viên =====
function filteredCandidates() {
  const q = $("cand-search").value.trim().toLowerCase();
  const status = $("cand-filter-status").value;
  return data.candidates
    .filter((c) => !selectedCompany || c.companyId === selectedCompany)
    .filter((c) => !status || c.status === status)
    .filter((c) => !q || [c.name, c.phone, c.email, c.jobTitle, c.note, c.ctvCode, companyName(c.companyId)]
      .some((v) => String(v || "").toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function renderStats() {
  const list = selectedCompany ? candidatesOf(selectedCompany) : data.candidates;
  const count = (st) => list.filter((c) => c.status === st).length;
  $("cand-stats").innerHTML = `
    <div class="stat"><span>${selectedCompany ? escapeHtml(companyName(selectedCompany)) : "Tổng ứng viên"}</span><strong>${list.length}</strong></div>
    <div class="stat"><span>Mới nhận / xét duyệt</span><strong>${count("new") + count("screening")}</strong></div>
    <div class="stat"><span>Phỏng vấn</span><strong>${count("interview")}</strong></div>
    <div class="stat"><span>Đã nhận việc</span><strong>${count("hired")}</strong></div>`;
}

function renderCandidates() {
  const rows = filteredCandidates();
  if (!rows.length) {
    $("cand-body").innerHTML = `<tr><td colspan="7" class="empty">${
      data.candidates.length ? "Không có ứng viên phù hợp." : "Chưa có ứng viên nào."
    }</td></tr>`;
    return;
  }
  $("cand-body").innerHTML = rows
    .map((c) => {
      const st = CANDIDATE_STATUSES[c.status] || CANDIDATE_STATUSES.new;
      const options = Object.entries(CANDIDATE_STATUSES)
        .map(([k, s]) => `<option value="${k}" ${k === c.status ? "selected" : ""}>${s.text}</option>`)
        .join("");
      const contact = [c.phone, c.email].filter(Boolean).map(escapeHtml).join(" · ");
      const source = c.source === "web" ? "Form ứng tuyển" : "Nhập tay";
      return `<tr>
        <td data-label="Ngày nộp">${formatDate(c.createdAt)}</td>
        <td data-label="Ứng viên">
          <strong>${escapeHtml(c.name)}</strong>
          ${contact ? `<br><small class="hint">${contact}</small>` : ""}
          ${c.cvFileName ? `<br><small class="hint">CV: ${escapeHtml(c.cvFileName)}</small>` : ""}
          ${c.note ? `<br><small class="hint">Ghi chú: ${escapeHtml(c.note)}</small>` : ""}
        </td>
        <td data-label="Vị trí">${escapeHtml(c.jobTitle) || "—"}</td>
        <td data-label="Công ty">${escapeHtml(companyName(c.companyId))}</td>
        <td data-label="Nguồn">${source}${c.ctvCode ? `<br><small class="hint">CTV: ${escapeHtml(c.ctvCode)}</small>` : ""}</td>
        <td data-label="Trạng thái"><span class="badge ${st.cls}">${st.text}</span></td>
        <td class="actions">
          <select class="status-select" data-status="${c.id}" aria-label="Đổi trạng thái">${options}</select>
          <button class="btn btn-small btn-outline" data-edit="${c.id}">Sửa</button>
          <button class="btn btn-small btn-danger" data-del="${c.id}">Xóa</button>
        </td>
      </tr>`;
    })
    .join("");
}

$("cand-body").addEventListener("change", (ev) => {
  const id = ev.target.dataset.status;
  if (!id) return;
  const c = data.candidates.find((x) => x.id === id);
  c.status = ev.target.value;
  c.updatedAt = new Date().toISOString();
  save();
  renderCandidatesTab();
});

$("cand-body").addEventListener("click", (ev) => {
  const { edit, del } = ev.target.dataset;
  if (edit) {
    openCandForm(data.candidates.find((x) => x.id === edit));
  } else if (del) {
    const c = data.candidates.find((x) => x.id === del);
    if (!confirm(`Xóa ứng viên "${c.name}" khỏi ${companyName(c.companyId)}?`)) return;
    data.candidates = data.candidates.filter((x) => x.id !== del);
    save();
    if (editingCandId === del) closeCandForm();
    renderAll();
  }
});

["cand-search", "cand-filter-status"].forEach((id) => $(id).addEventListener("input", renderCandidates));

// ===== Thêm / sửa ứng viên =====
let editingCandId = null;

function fillCompanySelect() {
  $("cand-company").innerHTML = sortedCompanies()
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join("");
}

function openCandForm(cand) {
  if (!data.companies.length) {
    alert("Hãy thêm công ty trước (tab Công ty).");
    return showTab("tab-companies");
  }
  fillCompanySelect();
  editingCandId = cand ? cand.id : null;
  $("cand-form-title").textContent = cand ? `Sửa ứng viên ${cand.name}` : "Thêm ứng viên";
  $("cand-company").value = cand ? cand.companyId : selectedCompany || sortedCompanies()[0].id;
  $("cand-name").value = cand ? cand.name : "";
  $("cand-phone").value = cand ? cand.phone : "";
  $("cand-email").value = cand ? cand.email : "";
  $("cand-job").value = cand ? cand.jobTitle : "";
  $("cand-note").value = cand ? cand.note : "";
  $("cand-form").hidden = false;
  $("cand-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("cand-name").focus();
}

function closeCandForm() {
  editingCandId = null;
  $("cand-form").reset();
  $("cand-form").hidden = true;
}

$("cand-add-btn").addEventListener("click", () => openCandForm(null));
$("cand-cancel").addEventListener("click", closeCandForm);

$("cand-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const name = $("cand-name").value.trim();
  const phone = $("cand-phone").value.trim();
  const email = $("cand-email").value.trim();
  if (!name) return alert("Vui lòng nhập họ tên ứng viên.");
  if (phone && !/^(\+84|0)\d{9,10}$/.test(phone.replace(/[\s.-]/g, ""))) {
    return alert("Số điện thoại không hợp lệ (VD: 0901234567).");
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return alert("Email không hợp lệ.");

  const jobTitle = $("cand-job").value.trim();
  const job = jobs.find((j) => j.title === jobTitle);
  const fields = {
    companyId: $("cand-company").value,
    name,
    phone,
    email,
    jobTitle,
    jobId: job ? job.id : "",
    note: $("cand-note").value.trim(),
  };

  if (editingCandId) {
    const c = data.candidates.find((x) => x.id === editingCandId);
    Object.assign(c, fields, { updatedAt: new Date().toISOString() });
  } else {
    uvAddCandidate(data, { ...fields, source: "manual" });
  }
  save();
  closeCandForm();
  renderAll();
});

// ===== Xuất CSV (mở được bằng Excel) =====
$("cand-export").addEventListener("click", () => {
  const rows = filteredCandidates();
  if (!rows.length) return alert("Không có ứng viên để xuất.");
  const header = ["Ngày nộp", "Công ty", "Họ tên", "Điện thoại", "Email", "Vị trí", "Trạng thái", "Mã CTV", "File CV", "Ghi chú"];
  const csvCell = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const lines = [header].concat(rows.map((c) => [
    formatDate(c.createdAt), companyName(c.companyId), c.name, c.phone, c.email, c.jobTitle,
    (CANDIDATE_STATUSES[c.status] || {}).text, c.ctvCode, c.cvFileName, c.note,
  ]));
  const csv = "﻿" + lines.map((r) => r.map(csvCell).join(",")).join("\r\n");
  const slug = selectedCompany ? companyName(selectedCompany) : "tat-ca-cong-ty";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `ung-vien-${slug}.csv`.replace(/[\\/:*?"<>|]/g, "");
  a.click();
  URL.revokeObjectURL(a.href);
});

// ===== Tab 2: Công ty =====
let editingCompanyId = null;

function resetCompanyForm() {
  editingCompanyId = null;
  $("company-form").reset();
  $("company-form-title").textContent = "Thêm công ty";
  $("company-cancel").hidden = true;
}

function renderCompanies() {
  if (!data.companies.length) {
    $("company-body").innerHTML = '<tr><td colspan="5" class="empty">Chưa có công ty.</td></tr>';
    return;
  }
  $("company-body").innerHTML = sortedCompanies()
    .map((c) => {
      const list = candidatesOf(c.id);
      const contact = [c.contact, c.phone].filter(Boolean).map(escapeHtml).join(" · ") || "—";
      return `<tr>
        <td data-label="Công ty"><strong>${escapeHtml(c.name)}</strong>${c.note ? `<br><small class="hint">${escapeHtml(c.note)}</small>` : ""}</td>
        <td data-label="Liên hệ">${contact}</td>
        <td data-label="Ứng viên">${list.length}</td>
        <td data-label="Đã nhận việc">${list.filter((x) => x.status === "hired").length}</td>
        <td class="actions">
          <button class="btn btn-small btn-primary" data-view="${c.id}">Xem ứng viên</button>
          <button class="btn btn-small btn-outline" data-edit-cty="${c.id}">Sửa</button>
          <button class="btn btn-small btn-danger" data-del-cty="${c.id}">Xóa</button>
        </td>
      </tr>`;
    })
    .join("");
}

$("company-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const name = $("company-name").value.trim();
  if (!name) return alert("Vui lòng nhập tên công ty.");
  const dup = uvFindCompanyByName(data, name);
  if (dup && dup.id !== editingCompanyId) return alert(`Công ty "${dup.name}" đã có trong danh sách.`);

  const fields = {
    name,
    contact: $("company-contact").value.trim(),
    phone: $("company-phone").value.trim(),
    note: $("company-note").value.trim(),
  };
  if (editingCompanyId) Object.assign(getCompany(editingCompanyId), fields);
  else Object.assign(uvEnsureCompany(data, name), fields);
  save();
  resetCompanyForm();
  renderAll();
});

$("company-cancel").addEventListener("click", resetCompanyForm);

$("company-body").addEventListener("click", (ev) => {
  const { view, editCty, delCty } = ev.target.dataset;
  if (view) {
    selectedCompany = view;
    showTab("tab-candidates");
    renderAll();
  } else if (editCty) {
    const c = getCompany(editCty);
    editingCompanyId = c.id;
    $("company-name").value = c.name;
    $("company-contact").value = c.contact || "";
    $("company-phone").value = c.phone || "";
    $("company-note").value = c.note || "";
    $("company-form-title").textContent = `Sửa công ty ${c.name}`;
    $("company-cancel").hidden = false;
    $("company-form").scrollIntoView({ behavior: "smooth" });
  } else if (delCty) {
    const c = getCompany(delCty);
    const n = candidatesOf(delCty).length;
    if (n) return alert(`Không thể xóa "${c.name}": còn ${n} ứng viên. Hãy chuyển hoặc xóa ứng viên trước.`);
    if (jobs.some((j) => uvNormalize(j.company) === uvNormalize(c.name))) {
      return alert(`"${c.name}" đang có vị trí tuyển dụng trong jobs.js nên không xóa được.`);
    }
    if (!confirm(`Xóa công ty "${c.name}"?`)) return;
    data.companies = data.companies.filter((x) => x.id !== delCty);
    if (selectedCompany === delCty) selectedCompany = "";
    if (editingCompanyId === delCty) resetCompanyForm();
    save();
    renderAll();
  }
});

// ===== Khởi động =====
function renderCandidatesTab() {
  if (selectedCompany && !getCompany(selectedCompany)) selectedCompany = "";
  renderChips();
  renderStats();
  renderCandidates();
}

function renderAll() {
  renderCandidatesTab();
  renderCompanies();
}

// Cập nhật khi trang ứng tuyển (tab khác) ghi thêm hồ sơ
window.addEventListener("storage", (ev) => {
  if (ev.key !== UV_STORAGE_KEY) return;
  data = uvLoad();
  renderAll();
});

save();
renderAll();
