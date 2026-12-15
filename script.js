// Danh sách vị trí tuyển dụng mẫu
const jobs = [
  {
    id: "web-dev",
    title: "Lập trình viên Web",
    salary: "15 - 25 triệu VNĐ",
    location: "TP. Hồ Chí Minh",
    description:
      "Phát triển và bảo trì website của công ty bằng HTML, CSS, JavaScript. Ưu tiên ứng viên có kinh nghiệm với React hoặc Node.js.",
  },
  {
    id: "marketing",
    title: "Nhân viên Marketing",
    salary: "10 - 15 triệu VNĐ",
    location: "Hà Nội",
    description:
      "Lên kế hoạch và triển khai các chiến dịch quảng bá trên mạng xã hội, viết nội dung và theo dõi hiệu quả chiến dịch.",
  },
  {
    id: "accountant",
    title: "Kế toán",
    salary: "9 - 13 triệu VNĐ",
    location: "Đà Nẵng",
    description:
      "Thực hiện nghiệp vụ kế toán tổng hợp, lập báo cáo thuế, theo dõi công nợ và thu chi hằng ngày của công ty.",
  },
];

const jobList = document.getElementById("job-list");
const positionSelect = document.getElementById("position");
const form = document.getElementById("apply-form");
const thankYou = document.getElementById("thank-you");
const thankYouText = document.getElementById("thank-you-text");
const cvInput = document.getElementById("cv");
const cvName = document.getElementById("cv-name");

// Hiển thị danh sách vị trí và đổ dữ liệu vào ô chọn
jobs.forEach((job) => {
  const card = document.createElement("article");
  card.className = "job-card";
  card.innerHTML = `
    <h3>${job.title}</h3>
    <ul class="job-meta">
      <li><strong>Mức lương:</strong> ${job.salary}</li>
      <li><strong>Địa điểm:</strong> ${job.location}</li>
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

  if (!cvInput.files[0]) {
    setError(cvInput, "Vui lòng chọn file CV.");
    ok = false;
  }

  return ok;
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!validate()) return;

  // Chỉ lấy tên file CV, không tải file lên đâu cả
  const data = {
    fullname: form.fullname.value.trim(),
    email: form.email.value.trim(),
    phone: form.phone.value.trim(),
    position: positionSelect.options[positionSelect.selectedIndex].text,
    cvFileName: cvInput.files[0].name,
  };
  console.log("Hồ sơ ứng tuyển:", data);

  thankYouText.textContent =
    `Chào ${data.fullname}, chúng tôi đã nhận hồ sơ (${data.cvFileName}) ` +
    `cho vị trí ${data.position}. Bộ phận tuyển dụng sẽ liên hệ với bạn qua ` +
    `email ${data.email} trong thời gian sớm nhất.`;

  form.reset();
  cvName.textContent = "";
  form.hidden = true;
  thankYou.hidden = false;
  thankYou.scrollIntoView({ behavior: "smooth", block: "center" });
});

function showForm() {
  form.hidden = false;
  thankYou.hidden = true;
}

document.getElementById("apply-again").addEventListener("click", showForm);
