# Trạng thái dự án

Cập nhật: 23/12/2026. Nguồn yêu cầu: tài liệu "Quy trình AI Video Editor Pro".

## Khảo sát (giai đoạn 0)

- Repo `web-tuyen-dung` là trang tuyển dụng tĩnh (HTML/CSS/JS thuần, lưu bằng `localStorage`): tuyển dụng, ứng viên, cộng tác viên, chấm công. Không có backend, bước build hay kiểm thử. Các file JS đều đúng cú pháp.
- Không có phần nào dùng lại được cho ứng dụng video. Ứng dụng video nằm trọn trong `ai-video-editor/`; không file nào của trang tuyển dụng bị sửa. Có thể tách thư mục này sang repo riêng mà không phải đổi mã.

## Tiến độ

| Giai đoạn | Trạng thái |
| --- | --- |
| 0. Khảo sát | Xong |
| 1. Nền tảng | Xong |
| 2. Upload và quản lý tư liệu | Xong |
| 3. Phân tích video mẫu | Chưa làm |
| 4. Style DNA | Chưa làm |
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

### Kiểm thử đã chạy

- 11 bài kiểm thử backend với FFmpeg thật: đạt.
- Đi hết luồng trên Chromium ở cỡ máy tính và điện thoại: tạo dự án, tải video HEVC và H.264, tệp hỏng, tệp sai loại, phát video, xóa.
- Chỉ dùng video thử do FFmpeg sinh ra, trên Linux. Chưa thử với video quay thật, trên Windows/macOS, hoặc với tệp nhiều GB.

### Giới hạn đã biết

- Video HDR của iPhone có thể nhạt màu ở bản xem thử (chưa chuyển HDR sang SDR). File gốc không bị ảnh hưởng. Phải xử lý trước khi render ở giai đoạn 6.
- Chưa có đăng nhập, chỉ hợp để chạy trên một máy.
- Muốn dùng khi máy tính tắt thì cần máy chủ. Gói cloud miễn phí thường quá nhỏ cho xử lý video và có thể phát sinh phí; chưa bật dịch vụ nào.

## Quyết định kỹ thuật

- Giữ React, TypeScript, Vite, Tailwind, FastAPI, SQLite, FFmpeg như tài liệu đề xuất.
- Hàng đợi là một luồng trong ứng dụng, trạng thái lưu ở SQLite: không cần cài thêm Redis/Celery, và xử lý từng tệp một để hợp máy yếu.
- Upload gửi thẳng nội dung tệp thay vì multipart, tránh ghi video lớn hai lần ra đĩa.

## Kế hoạch tiếp theo

1. **Giai đoạn 3:** PySceneDetect tìm cảnh; OCR tiếng Việt cục bộ (so sánh PaddleOCR và Tesseract trên video mẫu thật); gộp các khung có cùng chữ thành cụm có thời điểm, vị trí 0–1, cỡ, màu, viền, bóng, chuyển động, kèm độ tin cậy.
2. **Giai đoạn 4:** lưu Style DNA dạng JSON có phiên bản, màn hình xem, sửa, nhân bản.
3. **Giai đoạn 5:** Whisper cục bộ (faster-whisper) lấy lời dẫn theo từng từ; tìm khoảng lặng; phân loại clip bằng mô hình ảnh-chữ kiểu CLIP, cho sửa nhãn tay.
4. **Giai đoạn 6:** timeline JSON là nguồn duy nhất cho cả preview và bản xuất; dựng bằng FFmpeg, chữ bằng ASS.
5. **Giai đoạn 7:** đổi câu lệnh tiếng Việt thành thao tác timeline có kiểm tra, lưu lịch sử để hoàn tác.

Cần từ người dùng: một bộ tư liệu thật (video người dẫn, 3–5 clip căn nhà, video mẫu) và cấu hình máy tính (hệ điều hành, RAM, card đồ họa) để chọn cỡ mô hình.

## Lệnh

- Chạy: `python start.py`
- Kiểm thử: `cd backend && ../.venv/bin/pytest`
- Kiểm tra kiểu và build giao diện: `cd frontend && npm run build`
