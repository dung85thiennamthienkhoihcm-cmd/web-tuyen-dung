// ===== Lưu trữ dữ liệu (localStorage của trình duyệt) =====
const STORAGE_KEY = "chamcong-data";
const DAY_LABELS = { 1: "T2", 2: "T3", 3: "T4", 4: "T5", 5: "T6", 6: "T7", 0: "CN" };
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function defaultData() {
  return {
    companies: [
      { id: "c1", name: "Công ty ABC", checkIn: "08:00", checkOut: "17:00" },
      { id: "c2", name: "Công ty XYZ", checkIn: "07:30", checkOut: "16:30" },
    ],
    employees: [
      { id: "e1", name: "Nguyễn Văn A", companyId: "c1", days: [1, 2, 3, 4, 5] },
      { id: "e2", name: "Trần Thị B", companyId: "c2", days: [1, 3, 5, 6] },
    ],
    // records[ngày][idNhânViên] = { in, out, expIn, expOut, empName, companyId, companyName }
    records: {},
  };
}

function loadData() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.companies && saved.employees && saved.records) return saved;
  } catch (e) {}
  return defaultData();
}

let data = loadData();
function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// ===== Tiện ích =====
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nowTime() {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
}

function formatDate(dateStr) {
  const [y, m, d] = dateStr.split("-");
  return `${DAY_LABELS[weekdayOf(dateStr)]}, ${d}/${m}/${y}`;
}

const toMin = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

const getCompany = (id) => data.companies.find((c) => c.id === id);

// Tính trạng thái của một lần chấm công
function statusOf(rec, dateStr) {
  const isPast = dateStr < todayStr();
  if (!rec || !rec.in) {
    return isPast
      ? { text: "Vắng", cls: "bad" }
      : { text: "Chưa chấm", cls: "muted" };
  }
  const parts = [];
  let cls = "good";
  const late = toMin(rec.in) - toMin(rec.expIn);
  if (late > 0) { parts.push(`Đi muộn ${late} phút`); cls = "warn"; }
  if (rec.out) {
    const early = toMin(rec.expOut) - toMin(rec.out);
    if (early > 0) { parts.push(`Về sớm ${early} phút`); cls = "warn"; }
  } else if (isPast) {
    parts.push("Thiếu giờ ra"); cls = "bad";
  } else {
    parts.push("Đang làm");
    if (cls === "good") cls = "info";
  }
  if (!parts.length) parts.push("Đúng giờ");
  return { text: parts.join(", "), cls };
}

// ===== Tabs =====
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.id !== tab.dataset.tab));
    renderAll();
  });
});

// ===== Ô chọn công ty =====
function renderCompanySelects() {
  document.querySelectorAll(".company-filter").forEach((sel) => {
    const current = sel.value;
    sel.innerHTML =
      '<option value="">Tất cả công ty</option>' +
      data.companies.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
    sel.value = getCompany(current) ? current : "";
  });

  const empSel = $("emp-company");
  const current = empSel.value;
  empSel.innerHTML = data.companies
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${c.checkIn} - ${c.checkOut})</option>`)
    .join("");
  if (getCompany(current)) empSel.value = current;
}

// ===== Tab 1: Chấm công =====
function renderToday() {
  const dateStr = $("today-date").value || todayStr();
  const companyId = $("today-company").value;
  const isToday = dateStr === todayStr();
  const dayRecords = data.records[dateStr] || {};
  const weekday = weekdayOf(dateStr);

  $("today-note").textContent = isToday
    ? `${formatDate(dateStr)} — bấm nút để chấm công theo giờ hiện tại.`
    : `${formatDate(dateStr)} — chỉ xem; chỉ chấm công được trong ngày hôm nay.`;

  // Nhân viên có lịch hôm đó, hoặc đã có bản ghi chấm công hôm đó
  const rows = data.employees
    .filter((e) => e.days.includes(weekday) || dayRecords[e.id])
    .filter((e) => !companyId || e.companyId === companyId);

  if (!rows.length) {
    $("today-body").innerHTML =
      '<tr><td colspan="6" class="empty">Không có nhân viên nào có lịch đi làm ngày này.</td></tr>';
    return;
  }

  $("today-body").innerHTML = rows
    .map((e) => {
      const rec = dayRecords[e.id];
      const co = getCompany(e.companyId);
      const expIn = rec ? rec.expIn : co.checkIn;
      const expOut = rec ? rec.expOut : co.checkOut;
      const st = statusOf(rec, dateStr);

      let inCell = rec && rec.in ? rec.in : "—";
      let outCell = rec && rec.out ? rec.out : "—";
      if (isToday && !(rec && rec.in)) {
        inCell = `<button class="btn btn-small btn-primary" data-action="in" data-emp="${e.id}">Chấm vào</button>`;
      } else if (isToday && rec && rec.in && !rec.out) {
        outCell = `<button class="btn btn-small btn-primary" data-action="out" data-emp="${e.id}">Chấm ra</button>`;
      }

      return `<tr>
        <td data-label="Nhân viên">${escapeHtml(e.name)}</td>
        <td data-label="Công ty">${escapeHtml(co ? co.name : rec.companyName)}</td>
        <td data-label="Giờ quy định">${expIn} - ${expOut}</td>
        <td data-label="Giờ vào">${inCell}</td>
        <td data-label="Giờ ra">${outCell}</td>
        <td data-label="Trạng thái"><span class="badge ${st.cls}">${st.text}</span></td>
      </tr>`;
    })
    .join("");
}

$("today-body").addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-action]");
  if (!btn) return;
  const date = todayStr();
  if ($("today-date").value !== date) {
    $("today-date").value = date; // đã qua ngày mới
    renderToday();
    return;
  }
  const emp = data.employees.find((e) => e.id === btn.dataset.emp);
  if (!emp) return;
  const co = getCompany(emp.companyId);
  data.records[date] = data.records[date] || {};
  const dayRecords = data.records[date];

  if (btn.dataset.action === "in") {
    dayRecords[emp.id] = {
      in: nowTime(),
      out: null,
      expIn: co.checkIn,
      expOut: co.checkOut,
      empName: emp.name,
      companyId: co.id,
      companyName: co.name,
    };
  } else {
    dayRecords[emp.id].out = nowTime();
  }
  save();
  renderToday();
});

$("today-date").addEventListener("change", renderToday);
$("today-company").addEventListener("change", renderToday);

// ===== Tab 2: Nhân viên & lịch =====
let editingEmpId = null;

$("emp-days").innerHTML = DAY_ORDER.map(
  (d) => `<label class="day"><input type="checkbox" value="${d}"> ${DAY_LABELS[d]}</label>`
).join("");

function resetEmployeeForm() {
  editingEmpId = null;
  $("employee-form").reset();
  $("emp-days").querySelectorAll("input").forEach((cb) => (cb.checked = Number(cb.value) >= 1 && Number(cb.value) <= 5));
  $("employee-form-title").textContent = "Thêm nhân viên";
  $("emp-cancel").hidden = true;
}

function renderEmployees() {
  if (!data.employees.length) {
    $("employee-body").innerHTML = '<tr><td colspan="4" class="empty">Chưa có nhân viên.</td></tr>';
    return;
  }
  $("employee-body").innerHTML = data.employees
    .map((e) => {
      const co = getCompany(e.companyId);
      const days = DAY_ORDER.filter((d) => e.days.includes(d)).map((d) => DAY_LABELS[d]).join(", ");
      return `<tr>
        <td data-label="Nhân viên">${escapeHtml(e.name)}</td>
        <td data-label="Công ty">${co ? escapeHtml(co.name) : "—"}</td>
        <td data-label="Lịch đi làm">${days}</td>
        <td class="actions">
          <button class="btn btn-small btn-outline" data-edit="${e.id}">Sửa</button>
          <button class="btn btn-small btn-danger" data-del="${e.id}">Xóa</button>
        </td>
      </tr>`;
    })
    .join("");
}

$("employee-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const name = $("emp-name").value.trim();
  const companyId = $("emp-company").value;
  const days = [...$("emp-days").querySelectorAll("input:checked")].map((cb) => Number(cb.value));
  if (!name) return alert("Vui lòng nhập họ tên.");
  if (!companyId) return alert("Vui lòng thêm công ty trước.");
  if (!days.length) return alert("Vui lòng chọn ít nhất một ngày đi làm.");

  if (editingEmpId) {
    Object.assign(data.employees.find((e) => e.id === editingEmpId), { name, companyId, days });
  } else {
    data.employees.push({ id: newId(), name, companyId, days });
  }
  save();
  resetEmployeeForm();
  renderEmployees();
});

$("emp-cancel").addEventListener("click", resetEmployeeForm);

$("employee-body").addEventListener("click", (ev) => {
  const editId = ev.target.dataset.edit;
  const delId = ev.target.dataset.del;
  if (editId) {
    const e = data.employees.find((x) => x.id === editId);
    editingEmpId = e.id;
    $("emp-name").value = e.name;
    $("emp-company").value = e.companyId;
    $("emp-days").querySelectorAll("input").forEach((cb) => (cb.checked = e.days.includes(Number(cb.value))));
    $("employee-form-title").textContent = "Sửa nhân viên";
    $("emp-cancel").hidden = false;
    $("employee-form").scrollIntoView({ behavior: "smooth" });
  } else if (delId) {
    const e = data.employees.find((x) => x.id === delId);
    if (!confirm(`Xóa nhân viên "${e.name}"? Lịch sử chấm công cũ vẫn được giữ.`)) return;
    data.employees = data.employees.filter((x) => x.id !== delId);
    save();
    if (editingEmpId === delId) resetEmployeeForm();
    renderEmployees();
  }
});

// ===== Tab 3: Giờ công ty =====
let editingCoId = null;

function resetCompanyForm() {
  editingCoId = null;
  $("company-form").reset();
  $("company-form-title").textContent = "Thêm công ty";
  $("co-cancel").hidden = true;
}

function renderCompanies() {
  if (!data.companies.length) {
    $("company-body").innerHTML = '<tr><td colspan="5" class="empty">Chưa có công ty.</td></tr>';
    return;
  }
  $("company-body").innerHTML = data.companies
    .map((c) => {
      const count = data.employees.filter((e) => e.companyId === c.id).length;
      return `<tr>
        <td data-label="Công ty">${escapeHtml(c.name)}</td>
        <td data-label="Giờ vào">${c.checkIn}</td>
        <td data-label="Giờ ra">${c.checkOut}</td>
        <td data-label="Số nhân viên">${count}</td>
        <td class="actions">
          <button class="btn btn-small btn-outline" data-edit="${c.id}">Sửa giờ</button>
          <button class="btn btn-small btn-danger" data-del="${c.id}">Xóa</button>
        </td>
      </tr>`;
    })
    .join("");
}

$("company-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const name = $("co-name").value.trim();
  const checkIn = $("co-in").value;
  const checkOut = $("co-out").value;
  if (!name || !checkIn || !checkOut) return alert("Vui lòng nhập đủ tên, giờ vào và giờ ra.");
  if (toMin(checkOut) <= toMin(checkIn)) return alert("Giờ ra phải sau giờ vào.");

  if (editingCoId) {
    Object.assign(getCompany(editingCoId), { name, checkIn, checkOut });
  } else {
    data.companies.push({ id: newId(), name, checkIn, checkOut });
  }
  save();
  resetCompanyForm();
  renderCompanySelects();
  renderCompanies();
});

$("co-cancel").addEventListener("click", resetCompanyForm);

$("company-body").addEventListener("click", (ev) => {
  const editId = ev.target.dataset.edit;
  const delId = ev.target.dataset.del;
  if (editId) {
    const c = getCompany(editId);
    editingCoId = c.id;
    $("co-name").value = c.name;
    $("co-in").value = c.checkIn;
    $("co-out").value = c.checkOut;
    $("company-form-title").textContent = "Sửa giờ chấm công";
    $("co-cancel").hidden = false;
    $("company-form").scrollIntoView({ behavior: "smooth" });
  } else if (delId) {
    const c = getCompany(delId);
    if (data.employees.some((e) => e.companyId === delId)) {
      return alert(`Không thể xóa "${c.name}" vì vẫn còn nhân viên. Hãy chuyển hoặc xóa nhân viên trước.`);
    }
    if (!confirm(`Xóa công ty "${c.name}"?`)) return;
    data.companies = data.companies.filter((x) => x.id !== delId);
    save();
    if (editingCoId === delId) resetCompanyForm();
    renderCompanySelects();
    renderCompanies();
  }
});

// ===== Tab 4: Lịch sử =====
function renderHistory() {
  const from = $("hist-from").value;
  const to = $("hist-to").value;
  const companyId = $("hist-company").value;

  const rows = [];
  Object.keys(data.records)
    .filter((d) => (!from || d >= from) && (!to || d <= to))
    .sort()
    .reverse()
    .forEach((d) => {
      Object.values(data.records[d])
        .filter((r) => !companyId || r.companyId === companyId)
        .forEach((r) => rows.push({ date: d, rec: r }));
    });

  if (!rows.length) {
    $("history-body").innerHTML = '<tr><td colspan="7" class="empty">Chưa có dữ liệu chấm công.</td></tr>';
    return;
  }

  $("history-body").innerHTML = rows
    .map(({ date, rec }) => {
      const st = statusOf(rec, date);
      const co = getCompany(rec.companyId);
      return `<tr>
        <td data-label="Ngày">${formatDate(date)}</td>
        <td data-label="Nhân viên">${escapeHtml(rec.empName)}</td>
        <td data-label="Công ty">${escapeHtml(co ? co.name : rec.companyName)}</td>
        <td data-label="Giờ quy định">${rec.expIn} - ${rec.expOut}</td>
        <td data-label="Giờ vào">${rec.in || "—"}</td>
        <td data-label="Giờ ra">${rec.out || "—"}</td>
        <td data-label="Trạng thái"><span class="badge ${st.cls}">${st.text}</span></td>
      </tr>`;
    })
    .join("");
}

["hist-from", "hist-to", "hist-company"].forEach((id) => $(id).addEventListener("change", renderHistory));

// ===== Đồng hồ =====
function tickClock() {
  const d = new Date();
  $("clock").textContent = `Bây giờ: ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ===== Khởi động =====
function renderAll() {
  renderCompanySelects();
  renderToday();
  renderEmployees();
  renderCompanies();
  renderHistory();
}

$("today-date").value = todayStr();
const monthAgo = new Date();
monthAgo.setDate(monthAgo.getDate() - 30);
$("hist-from").value = `${monthAgo.getFullYear()}-${pad(monthAgo.getMonth() + 1)}-${pad(monthAgo.getDate())}`;
$("hist-to").value = todayStr();

resetEmployeeForm();
save();
renderAll();
tickClock();
setInterval(tickClock, 1000);
