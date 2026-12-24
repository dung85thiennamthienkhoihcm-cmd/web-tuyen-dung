# Trạng thái dự án

Cập nhật: 24/12/2026. Nguồn yêu cầu: tài liệu "Quy trình AI Video Editor Pro".

## Khảo sát (giai đoạn 0)

- Repo `web-tuyen-dung` là trang tuyển dụng tĩnh (HTML/CSS/JS thuần, lưu bằng `localStorage`): tuyển dụng, ứng viên, cộng tác viên, chấm công. Không có backend, bước build hay kiểm thử. Các file JS đều đúng cú pháp.
- Không có phần nào dùng lại được cho ứng dụng video. Ứng dụng video nằm trọn trong `ai-video-editor/`; không file nào của trang tuyển dụng bị sửa. Có thể tách thư mục này sang repo riêng mà không phải đổi mã.

## Tiến độ

| Giai đoạn | Trạng thái |
| --- | --- |
| 0. Khảo sát | Xong |
| 1. Nền tảng | Xong |
| 2. Upload và quản lý tư liệu | Xong |
| 3. Phân tích video mẫu | Xong bản đầu, còn giới hạn bên dưới |
| 4. Style DNA | Xong: lưu, xem, sửa, nhân bản, áp dụng cho dự án |
| 5. Phân tích người dẫn và B-roll | Chưa làm |
| 6. Timeline và render | Chưa làm |
| 7. AI Chat | Chưa làm |
| 8. PWA và triển khai | Chưa làm (giao diện đã vừa màn hình điện thoại, chưa cài được như ứng dụng) |
| 9. Nghiệm thu với tư liệu thật | Chưa làm |

### Đã chạy được

- Tạo, đổi tỷ lệ khung hình và xóa dự án; dữ liệu còn nguyên khi mở lại. API đổi tên dự án đã có, giao diện chưa có.
- Tải lên một video người dẫn (A), nhiều clip căn nhà (B), một video mẫu (C); có tiến độ và hủy được.
- Đọc thời lượng, kích thước hiển thị (kể cả video điện thoại bị xoay), FPS, codec, HDR, âm thanh. Báo nếu video người dẫn không có tiếng.
- Tạo ảnh đại diện và bản xem thử H.264, nên video HEVC vẫn xem được trên trình duyệt.
- File gốc đặt chỉ-đọc, có mã SHA-256. Tắt ứng dụng giữa chừng thì lần sau xử lý tiếp.
- Từ chối tệp sai định dạng, rỗng, hỏng, quá lớn, và yêu cầu từ trang web lạ.
- Phân tích video mẫu: cảnh và kiểu chuyển cảnh, chữ (Anh và Việt), font miễn phí gần nhất, độ đậm, cỡ, giãn chữ, màu, chuyển màu, viền, bóng, vị trí, hiện từng từ, hiệu ứng vào/ra, nhịp dựng, âm lượng tổng. Đo theo từng từ vì một dòng thường trộn nhiều kiểu.
- Style DNA: mỗi thuộc tính có độ tin cậy và nguồn (đo, ước lượng, người dùng sửa), kèm khung hình bằng chứng. Phong cách vẫn còn khi xóa dự án nguồn.

### Kiểm thử đã chạy

- Video mẫu tự dựng có đáp án biết trước: đúng font, cỡ chữ lệch dưới 10%, đúng màu, viền, vị trí, điểm cắt, hiệu ứng phóng to, hiện từng từ và dấu tiếng Việt.
- Ba video TikTok thật do người dùng gửi (37, 48 và 60 giây, chữ tiếng Anh): phân tích chạy hết, đã đối chiếu bằng mắt.
- 18 bài kiểm thử backend với FFmpeg và mô hình thật: đạt.
- Đi hết luồng trên Chromium ở cỡ máy tính và điện thoại: tạo dự án, tải video HEVC và H.264, tệp hỏng, tệp sai loại, phát video, xóa.
- Mới chạy trên Linux. Chưa thử trên Windows/macOS, với video quay thẳng từ điện thoại, với video mẫu tiếng Việt thật, hoặc với tệp nhiều GB.

### Giới hạn đã biết

- Chữ nằm phối cảnh (như in trên mặt đường), bị người che, hoặc trên nền quá rối thì đọc được nhưng chưa đo được kiểu; ứng dụng liệt kê các dòng này.
- Chưa tự nhận ra chữ nằm sau lưng người: phải chọn tay. Đây là nét chính của cả ba video mẫu nên cần làm ở giai đoạn 6 (tách người khỏi nền).
- Biển hiệu, logo trong cảnh có thể bị tính thành kiểu chữ: bấm "Bỏ kiểu chữ này".
- Hiệu ứng vào/ra chỉ là ước lượng, dễ lẫn với chuyển động máy quay. Nhạc và hiệu ứng âm thanh chưa tách riêng.
- Hàng đợi làm từng việc một: video tải lên trong lúc đang phân tích phải chờ.
- Video HDR của iPhone có thể nhạt màu ở bản xem thử (chưa chuyển HDR sang SDR). File gốc không bị ảnh hưởng. Phải xử lý trước khi render ở giai đoạn 6.
- Chưa có đăng nhập, chỉ hợp để chạy trên một máy.
- Muốn dùng khi máy tính tắt thì cần máy chủ. Gói cloud miễn phí thường quá nhỏ cho xử lý video và có thể phát sinh phí; chưa bật dịch vụ nào.

## Quyết định kỹ thuật

- OCR: các mô hình chính thức của PaddleOCR thiếu nhiều chữ có dấu tiếng Việt. Trên 60 dòng thử, mô hình tinh chỉnh tiếng Việt đúng 48 dòng (không tính khoảng trắng), Tesseract 29. Vì vậy: mô hình gốc đọc trước, video có chữ tiếng Việt thì đọc lại bằng bản tinh chỉnh.
- Giữ React, TypeScript, Vite, Tailwind, FastAPI, SQLite, FFmpeg như tài liệu đề xuất.
- Hàng đợi là một luồng trong ứng dụng, trạng thái lưu ở SQLite: không cần cài thêm Redis/Celery, và xử lý từng tệp một để hợp máy yếu.
- Upload gửi thẳng nội dung tệp thay vì multipart, tránh ghi video lớn hai lần ra đĩa.

## Kế hoạch tiếp theo

1. **Giai đoạn 5:** Whisper cục bộ (faster-whisper) lấy lời dẫn theo từng từ; tìm khoảng lặng; phân loại clip bằng mô hình ảnh-chữ kiểu CLIP, cho sửa nhãn tay.
2. **Giai đoạn 6:** timeline JSON là nguồn duy nhất cho cả preview và bản xuất; dựng bằng FFmpeg; tách người khỏi nền để đặt chữ phía sau.
3. **Giai đoạn 7:** đổi câu lệnh tiếng Việt thành thao tác timeline có kiểm tra, lưu lịch sử để hoàn tác.

Cần từ người dùng: một video người dẫn và 3–5 clip căn nhà, cùng cấu hình máy tính (hệ điều hành, RAM, card đồ họa) để chọn cỡ mô hình.

## Lệnh

- Chạy: `python start.py`
- Kiểm thử: `cd backend && ../.venv/bin/pytest`
- Kiểm tra kiểu và build giao diện: `cd frontend && npm run build`
