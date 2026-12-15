// Danh sách vị trí tuyển dụng mẫu (dùng chung cho trang Tuyển dụng và Cộng tác viên)
// company: công ty tuyển dụng (ứng viên được lưu theo công ty, xem trang Ứng viên)
// commission: hoa hồng mặc định (VNĐ) trả cho cộng tác viên khi ứng viên được nhận việc
const jobs = [
  {
    id: "web-dev",
    company: "Công ty TNHH Công nghệ Sao Việt",
    title: "Lập trình viên Web",
    salary: "15 - 25 triệu VNĐ",
    location: "TP. Hồ Chí Minh",
    commission: 3000000,
    description:
      "Phát triển và bảo trì website của công ty bằng HTML, CSS, JavaScript. Ưu tiên ứng viên có kinh nghiệm với React hoặc Node.js.",
  },
  {
    id: "marketing",
    company: "Công ty CP Truyền thông Ánh Dương",
    title: "Nhân viên Marketing",
    salary: "10 - 15 triệu VNĐ",
    location: "Hà Nội",
    commission: 2000000,
    description:
      "Lên kế hoạch và triển khai các chiến dịch quảng bá trên mạng xã hội, viết nội dung và theo dõi hiệu quả chiến dịch.",
  },
  {
    id: "accountant",
    company: "Công ty TNHH Thương mại Minh Phát",
    title: "Kế toán",
    salary: "9 - 13 triệu VNĐ",
    location: "Đà Nẵng",
    commission: 1500000,
    description:
      "Thực hiện nghiệp vụ kế toán tổng hợp, lập báo cáo thuế, theo dõi công nợ và thu chi hằng ngày của công ty.",
  },
];
