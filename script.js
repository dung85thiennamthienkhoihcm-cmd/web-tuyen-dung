// Danh sách vị trí nằm trong jobs.js, dữ liệu cộng tác viên trong ctv-store.js

const jobList = document.getElementById("job-list");
const positionSelect = document.getElementById("position");
const form = document.getElementById("apply-form");
const thankYou = document.getElementById("thank-you");
const thankYouText = document.getElementById("thank-you-text");
const cvInput = document.getElementById("cv");
const cvName = document.getElementById("cv-name");
const refInput = document.getElementById("ref-code");
const refName = document.getElementById("ref-name");

// Hiển thị danh sách vị trí và đổ dữ liệu vào ô chọn
const rates = ctvLoad().rates;
jobs.forEach((job) => {
  const card = document.createElement("article");
  card.className = "job-card";
  card.innerHTML = `
    <h3>${job.title}</h3>
    <ul class="job-meta">
      ${job.company ? `<li><strong>Công ty:</strong> ${job.company}</li>` : ""}
      <li><strong>Mức lương:</strong> ${job.salary}</li>
      <li><strong>Địa điểm:</strong> ${job.location}</li>
      <li class="job-bonus"><strong>Thưởng giới thiệu:</strong> ${formatMoney(rates[job.id])}</li>
    </ul>
    <p class="job-desc">${job.description}</p>
    <button type="button" class="btn btn-outline" data-job="${job.id}">Ứng tuyển vị trí này</button>
  `;
  jobList.appendChild(card);

  const option = document.createElement("option");
  option.value = job.id;
  option.textContent = job.title;
  positionSelect.appendChild(option);
});

// Bấm "Ứng tuyển vị trí này" -> chọn sẵn vị trí và cuộn tới form
jobList.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-job]");
  if (!btn) return;
  positionSelect.value = btn.dataset.job;
  clearError(positionSelect);
  showForm();
  document.getElementById("ung-tuyen").scrollIntoView({ behavior: "smooth" });
});

// Hiển thị tên file CV đã chọn
cvInput.addEventListener("change", () => {
  const file = cvInput.files[0];
  cvName.textContent = file ? "Đã chọn: " + file.name : "";
  if (file) clearError(cvInput);
});

// Mã cộng tác viên: lấy từ link giới thiệu (?ref=CTV001) và hiện tên người giới thiệu
const refFromUrl = (new URLSearchParams(location.search).get("ref") || "").trim().toUpperCase();

function showRefName() {
  const code = refInput.value.trim();
  const ctv = code ? ctvFindByCode(ctvLoad(), code) : null;
  refName.textContent = ctv ? "Người giới thiệu: " + ctv.name : "";
}

refInput.value = refFromUrl;
showRefName();
refInput.addEventListener("input", showRefName);

// Xóa lỗi khi người dùng nhập lại
form.querySelectorAll("input, select").forEach((el) => {
  el.addEventListener("input", () => clearError(el));
});

function setError(el, message) {
  const field = el.closest(".field");
  field.classList.add("invalid");
  field.querySelector(".error").textContent = message;
}

function clearError(el) {
  const field = el.closest(".field");
  field.classList.remove("invalid");
  field.querySelector(".error").textContent = "";
}

function validate() {
  let ok = true;
  const fullname = form.fullname.value.trim();
  const email = form.email.value.trim();
  const phone = form.phone.value.trim();

  if (!fullname) {
    setError(form.fullname, "Vui lòng nhập họ tên.");
    ok = false;
  }

  if (!email) {
    setError(form.email, "Vui lòng nhập email.");
    ok = false;
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setError(form.email, "Email không hợp lệ.");
    ok = false;
  }

  if (!phone) {
    setError(form.phone, "Vui lòng nhập số điện thoại.");
    ok = false;
  } else if (!/^(\+84|0)\d{9,10}$/.test(phone.replace(/[\s.-]/g, ""))) {
    setError(form.phone, "Số điện thoại không hợp lệ (VD: 0901234567).");
    ok = false;
  }

  if (!positionSelect.value) {
    setError(positionSelect, "Vui lòng chọn vị trí.");
    ok = false;
  }

  const refCode = refInput.value.trim();
  if (refCode && !ctvFindByCode(ctvLoad(), refCode)) {
    setError(refInput, "Mã cộng tác viên không tồn tại. Kiểm tra lại hoặc để trống.");
    ok = false;
  }

  if (!cvInput.files[0]) {
    setError(cvInput, "Vui lòng chọn file CV.");
    ok = false;
  }

  return ok;
}

// Ghi nhận hồ sơ do cộng tác viên giới thiệu để tính hoa hồng
function saveReferral(data, refCode) {
  const store = ctvLoad();
  const ctv = ctvFindByCode(store, refCode);
  if (!ctv) return null;
  const now = new Date().toISOString();
  store.referrals.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ctvId: ctv.id,
    ctvCode: ctv.code,
    ctvName: ctv.name,
    candidate: data.fullname,
    email: data.email,
    phone: data.phone,
    jobId: data.positionId,
    jobTitle: data.position,
    commission: store.rates[data.positionId] || 0, // giữ mức hoa hồng tại thời điểm giới thiệu
    status: "new",
    createdAt: now,
    updatedAt: now,
  });
  ctvSave(store);
  return ctv;
}

// Lưu mọi hồ sơ ứng tuyển vào kho ứng viên, phân theo công ty của vị trí (ungvien-store.js)
function saveCandidate(data, ctv) {
  const job = jobs.find((j) => j.id === data.positionId);
  const store = uvLoad();
  const company = uvEnsureCompany(store, (job && job.company) || "Chưa phân công ty");
  uvAddCandidate(store, {
    companyId: company.id,
    name: data.fullname,
    email: data.email,
    phone: data.phone,
    jobId: data.positionId,
    jobTitle: data.position,
    cvFileName: data.cvFileName,
    ctvCode: ctv ? ctv.code : "",
    source: "web",
  });
  uvSave(store);
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!validate()) return;

  // Chỉ lấy tên file CV, không tải file lên đâu cả
  const data = {
    fullname: form.fullname.value.trim(),
    email: form.email.value.trim(),
    phone: form.phone.value.trim(),
    positionId: positionSelect.value,
    position: positionSelect.options[positionSelect.selectedIndex].text,
    cvFileName: cvInput.files[0].name,
  };
  console.log("Hồ sơ ứng tuyển:", data);

  const refCode = refInput.value.trim();
  const ctv = refCode ? saveReferral(data, refCode) : null;
  saveCandidate(data, ctv);

  thankYouText.textContent =
    `Chào ${data.fullname}, chúng tôi đã nhận hồ sơ (${data.cvFileName}) ` +
    `cho vị trí ${data.position}. Bộ phận tuyển dụng sẽ liên hệ với bạn qua ` +
    `email ${data.email} trong thời gian sớm nhất.` +
    (ctv ? ` Hồ sơ được ghi nhận do cộng tác viên ${ctv.name} (${ctv.code}) giới thiệu.` : "");

  form.reset();
  cvName.textContent = "";
  refInput.value = refFromUrl; // giữ mã CTV từ link cho hồ sơ tiếp theo
  showRefName();
  form.hidden = true;
  thankYou.hidden = false;
  thankYou.scrollIntoView({ behavior: "smooth", block: "center" });
});

function showForm() {
  form.hidden = false;
  thankYou.hidden = true;
}

document.getElementById("apply-again").addEventListener("click", showForm);
