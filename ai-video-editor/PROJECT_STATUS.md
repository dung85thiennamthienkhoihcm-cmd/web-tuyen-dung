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
| 5. Phân tích người dẫn và B-roll | Xong bản đầu, chưa thử với video thật của người dùng |
| 6. Timeline và render | Xong bản đầu: xuất được MP4, còn giới hạn bên dưới |
| 7. AI Chat | Xong bản đầu: hiểu bằng luật, chưa thử với người dùng thật |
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
- Nhận diện lời dẫn tiếng Việt trên máy, mốc thời gian từng từ, khoảng lặng (chỉ báo, không tự cắt). Sửa chữ nghe sai được.
- Chia clip căn nhà thành cảnh và đoán loại cảnh (11 loại), nhắc kiểm tra khi chưa chắc, sửa nhãn được.
- Ghép cảnh theo lời nói: nhắc khu vực nào thì dùng cảnh khu vực đó, không lặp hình; giá, pháp lý, liên hệ, mở đầu và kết thúc giữ người dẫn; thiếu cảnh phù hợp thì giữ người dẫn. Mỗi câu ghi rõ lý do và đổi hình được.
- Xem thử hình ghép với giọng gốc ngay trong trình duyệt.
- Dựng timeline từ kịch bản theo Style DNA: kiểu chữ chính và kiểu nhấn cho giá, địa danh, tên phòng; tỷ lệ kiểu chuyển cảnh như video mẫu; phóng nhẹ người dẫn ở chỗ đổi ý; tùy chọn cắt khoảng lặng.
- Chữ lớn sau lưng người dẫn (tách người bằng MODNet). Chữ trước tự tránh mặt và vùng nút của TikTok.
- Sửa trên timeline: nội dung, thời điểm, vị trí, cỡ, kiểu, lớp chữ; đổi hình, dời điểm cắt, tách đoạn, đổi chuyển cảnh. Hoàn tác và làm lại tới 100 bước, còn nguyên khi mở lại ứng dụng.
- Khung xem thử, bản xem nhanh 540p và bản xuất Full HD do cùng một bộ vẽ tạo ra. Xuất H.264/AAC 30 fps, giọng gốc không bị xử lý ngoài việc cắt khoảng lặng.
- Chat tiếng Việt trong trang Dựng video: sửa, thêm, xóa, đổi màu, cỡ, vị trí, lớp chữ; đưa chữ về kiểu video mẫu; chèn hoặc bỏ cảnh; cho người dẫn hiện lại; chuyển cảnh; cắt khoảng lặng hoặc một khoảng thời gian; hoàn tác, xem nhanh, xuất. Mỗi tin nhắn là một phiên bản timeline.
- Chat hỏi lại trước khi đổi giá, số liệu, pháp lý, cắt mất lời nói hoặc xóa nhiều chữ; từ chối câu mẫu còn chỗ trống như `[khu vực]`; một vế không làm được thì không vế nào được áp dụng.
- Video HDR được đưa về màu thường khi tạo bản xem thử và khi xuất (cần FFmpeg có `zscale`).

### Kiểm thử đã chạy

- Video mẫu tự dựng có đáp án biết trước: đúng font, cỡ chữ lệch dưới 10%, đúng màu, viền, vị trí, điểm cắt, hiệu ứng phóng to, hiện từng từ và dấu tiếng Việt.
- Ba video TikTok thật do người dùng gửi (37, 48 và 60 giây, chữ tiếng Anh): phân tích chạy hết, đã đối chiếu bằng mắt.
- Lời dẫn: 6 câu đọc thật tiếng Việt (bộ FLEURS, 65 giây) sai khoảng 7% số từ với mô hình chính xác, 14% với mô hình nhẹ. Kịch bản nhà đất 27 giây đọc bằng giọng tổng hợp: nhận đúng chủ đề của mọi câu.
- Loại cảnh: 38 khung hình nhà trong video mẫu, tự gán nhãn: đúng 31, tự nhận chưa chắc 5, đoán sai 2. Nhà kiểu Mỹ, chưa thử nhà phố Việt Nam.
- Xuất thật qua ứng dụng: đúng kích thước, thời lượng, màu nguồn; tiếng bíp mỗi giây không lệch quá 0,05 giây; bỏ khoảng lặng không mất từ nào; mọi chữ trước đều nằm ngoài khung mặt.
- Video 27 giây với người dẫn thật (lấy từ video mẫu) và giọng tổng hợp: xuất Full HD mất khoảng 1 phút, bản xem nhanh khoảng 22 giây trên máy 4 nhân. Đã xem từng khung quanh điểm cắt và lúc chữ hiện.
- Chat: 114 câu lệnh viết sẵn, gồm 21 câu phải từ chối, đều hiểu đúng sau khi sửa luật. Con số này không phải độ chính xác thực tế vì câu và luật do cùng một người viết. Ở lần chạy đầu, trước khi sửa luật theo chúng, đúng 97/115: 9 câu bị từ chối dù đáng lẽ làm được, 9 câu sẽ sửa sai. Một câu dài vẫn chưa hiểu và bị từ chối.
- 179 bài kiểm thử backend với FFmpeg và mô hình thật: đạt. Đã chat thử trên Chromium cỡ máy tính và điện thoại với dự án 27 giây: mỗi câu trả lời dưới 0,1 giây, trừ câu đầu 1,4 giây.
- Đi hết luồng trên Chromium ở cỡ máy tính và điện thoại: tạo dự án, tải video HEVC và H.264, tệp hỏng, tệp sai loại, phát video, xóa.
- Mới chạy trên Linux. Chưa thử trên Windows/macOS, với video quay thẳng từ điện thoại, với video mẫu tiếng Việt thật, hoặc với tệp nhiều GB.

### Giới hạn đã biết

- Chữ nằm phối cảnh (như in trên mặt đường), bị người che, hoặc trên nền quá rối thì đọc được nhưng chưa đo được kiểu; ứng dụng liệt kê các dòng này.
- Chưa tự nhận ra trong video mẫu chữ nào nằm sau lưng người. Khi dựng, chữ lớn sau lưng người là tùy chọn bật sẵn.
- Biển hiệu, logo trong cảnh có thể bị tính thành kiểu chữ: bấm "Bỏ kiểu chữ này".
- Hiệu ứng vào/ra chỉ là ước lượng, dễ lẫn với chuyển động máy quay. Nhạc và hiệu ứng âm thanh chưa tách riêng.
- Loại cảnh hay lẫn: phòng trống không đồ đạc, phòng tắm và bếp màu trắng, mặt tiền và đường.
- Chủ đề câu nói nhận theo danh sách từ khóa; cách nói lạ có thể bị bỏ sót, khi đó câu giữ người dẫn.
- Lời dẫn mới thử với giọng đọc thu sạch; chưa thử giọng nói tự nhiên theo vùng miền, tiếng ồn ngoài đường, nhạc nền.
- Hàng đợi làm từng việc một: video tải lên trong lúc đang phân tích phải chờ.
- Video HDR mới thử với hình tạo sẵn, chưa thử với file iPhone thật. Bản xem thử tạo trước bản cập nhật này vẫn nhạt màu.
- Chưa có nhạc nền và hiệu ứng âm thanh. Chưa làm chữ nằm trên mặt đường, nét vẽ phát sáng hay đồ họa bản đồ như trong video mẫu.
- Chữ sáng được thêm bóng nhẹ để đọc được trên nền sáng, kể cả khi video mẫu đo không thấy bóng. Sửa mục Bóng đổ của phong cách thì theo số bạn đặt.
- Chat hiểu theo luật: cách nói lạ sẽ bị từ chối, thỉnh thoảng có thể hiểu nhầm (hoàn tác được). Mỗi vế chỉ nhắm một chỗ. Chưa đổi được font, âm lượng, tốc độ, độ sáng bằng chat. Chưa so sánh được hai phiên bản cạnh nhau.
- Timeline chưa kéo thả được bằng chuột: sửa bằng ô nhập.
- Chưa có đăng nhập, chỉ hợp để chạy trên một máy.
- Muốn dùng khi máy tính tắt thì cần máy chủ. Gói cloud miễn phí thường quá nhỏ cho xử lý video và có thể phát sinh phí; chưa bật dịch vụ nào.

## Bản chạy ngay trên điện thoại (`phone/`)

Hướng chính từ 24/12/2026: người dùng dựng video trên vivo X200 Pro và iPhone 12, không muốn phụ thuộc máy tính. Bản máy tính giữ nguyên.

**Đo trên máy thật** bằng trang thử (một nhân CPU, bộ nghe đầy đủ, cả hai chạy trọn luồng):

| | Clip | Nghe | Xuất Full HD |
| --- | --- | --- | --- |
| iPhone 12, Safari 26.6 | 10 giây, 720p 24 hình, H.264 | 14,7 giây | 4,2 giây |
| vivo X200 Pro, Chrome 159 | 31,7 giây, 4K 60 hình, HEVC, 287 MB | 110,3 giây | 48,8 giây |

**Bản đầu đã có:** chọn clip người dẫn và nhiều clip nhà; nghe lời nói; đoán loại cảnh; ghép cảnh theo lời nói (cùng quy tắc với bản máy tính); chữ hiện từng từ, từ khóa tô màu; sửa chữ, đổi hình từng câu, sửa loại cảnh; xem đúng khung sẽ xuất; xuất MP4 1080x1920 với tiếng gốc chép nguyên; nhớ phần phân tích và chỉnh sửa khi mở lại đúng clip.

**Kiểu chữ theo video mẫu:** ba kiểu lấy số đo font, cỡ, giãn chữ, màu, viền, độ cao, hiệu ứng vào và tỷ lệ lia nhòe từ ba video TikTok người dùng gửi, cộng một kiểu cơ bản. Chỗ khác số đo: thêm bóng nhẹ để đọc được trên nền sáng, bớt khít chữ ở mẫu 1 và 2 vì dấu tiếng Việt, số từ mỗi cụm tăng lên, từ khóa của mẫu 2 đổi sang màu vàng cũng đo được trong video đó, từ khóa của mẫu 3 tăng cỡ. Phân tích video mẫu mới vẫn phải làm trên máy tính.

- Tránh mặt: YuNet tìm mặt khoảng mỗi giây một lần; chữ dời xuống dưới cằm, hết chỗ thì lên trên đầu. Mặt quá to, chiếm gần hết khung, thì không có chỗ né.
- Bộ nghe: PhoWhisper-base (182 MB) sai 11% số từ trên 8 câu FLEURS; Whisper base (77 MB) sai 36%.
- PhoWhisper không có mốc từng từ: tách tiếng ở chỗ ngắt hơi rồi chia đều theo phần có tiếng. So với bản máy tính trên clip 27 giây: lệch giữa 0,08 giây, 90% dưới 0,24 giây.
- Chạy nhiều nhân nhờ `sw.js` thêm header (GitHub Pages không cho đặt): trên máy thử 27 giây lời nói từ 40 giây còn 23 giây với 2 nhân. Lỗi thì tự chạy lại một nhân.
- Nhận cảnh chỉ đọc khung chính của video, không giải mã cả clip.
- Nhắn để sửa: bộ hiểu câu chuyển từ bản máy tính, dùng chung 114 câu kiểm thử (`phone/src/chat.cases.json` xuất từ `backend/tests/chat_cases.py`). Một ý không làm được thì cả tin nhắn không sửa gì. Chưa làm trên điện thoại và báo rõ khi được nhắn: chữ sau lưng người, chớp sáng, tối dần, nhạc.
- Chữ thêm: nội dung do người dùng gõ, có giây hiện và độ dài; tự xuống dòng, thu nhỏ tới 60% và dời chỗ để không đè mặt và chữ lời nói.
- Phát thử: tiếng đã cắt làm đồng hồ, hai thẻ video thay phiên nạp trước đoạn kế tiếp. Trên Chromium không có card đồ họa: 23 khung/giây, hình lệch tiếng nhiều nhất 0,07 giây. Chưa đo trên điện thoại thật; mỗi lần phát ghi số đo vào Thông số chạy máy.
- Cắt khoảng lặng: chỗ nghỉ từ 0,55 giây, chừa 0,2 giây sau lời và 0,15 giây trước lời; tiếng nền gần bằng tiếng nói thì không cắt. Gói tiếng được bỏ nguyên gói, không nén lại. Đo trên clip thử: 4/4 chỗ lặng, tiếng lệch hình nhiều nhất 0,03 giây (tiếng 22 kHz; tiếng 48 kHz có gói ngắn hơn nên lệch ít hơn).
- Hoàn tác, làm lại: 20 bước; phần hoàn tác còn sau khi tải lại trang.
- Kiểm thử: 16 bài `npm test` cho ghép cảnh, chia từ, vị trí chữ, lệnh nhắn, cắt thời gian; đi hết luồng trên Chromium cỡ iPhone với người dẫn thật, 5 clip nhà, dừng giữa chừng, xuất lại, tải lại trang.
- **Bản này chưa chạy trên điện thoại thật.** Chưa thử HDR, clip nhà HEVC, hay nhiều clip nặng cùng lúc trên iPhone.

Còn thiếu so với bản máy tính: phân tích video mẫu mới, chữ sau lưng người, dời thời điểm chữ lời nói. Chỉ dùng 90 giây đầu của lời dẫn; video ngang bị cắt hai bên cho vừa khung dọc.

## Quyết định kỹ thuật

- OCR: các mô hình chính thức của PaddleOCR thiếu nhiều chữ có dấu tiếng Việt. Trên 60 dòng thử, mô hình tinh chỉnh tiếng Việt đúng 48 dòng (không tính khoảng trắng), Tesseract 29. Vì vậy: mô hình gốc đọc trước, video có chữ tiếng Việt thì đọc lại bằng bản tinh chỉnh.
- Lời dẫn: faster-whisper, âm thanh do FFmpeg giải mã (bản PyAV mới không tương thích với hàm đọc tệp của thư viện). Mặc định large-v3-turbo (1,6 GB), có bản small (0,5 GB) cho máy yếu.
- Loại cảnh: CLIP ViT-B/32 bản nén 89 MB. Bản đầy đủ nặng gấp 4 chỉ hơn 2 khung trên 38 nên không dùng.
- Kế hoạch ghép cảnh được tính lại mỗi lần đọc từ lời dẫn, nhãn cảnh và lựa chọn của người dùng, nên không bao giờ lệch với chúng.
- Hình được ghép từng khung bằng OpenCV/Pillow rồi đưa vào FFmpeg, thay vì chuỗi filter của FFmpeg: cần để giãn chữ, chuyển màu, đặt chữ sau người và để xem thử giống hệt bản xuất.
- Tách người: MODNet (Apache-2.0, 26 MB) giữ được người đứng xa, 64 ms mỗi khung. Bản nhẹ của MediaPipe nhanh hơn nhưng viền bẩn; Robust Video Matting có giấy phép GPL nên không dùng.
- Chat dùng luật thay vì mô hình ngôn ngữ như tài liệu gợi ý. Đã đo hai mô hình chạy trên máy với 20 câu lệnh: Qwen3 1.7B đúng 5 (RAM 4,2 GB), Qwen3 4B đúng 12 (RAM 8 GB, 2,7 giây mỗi câu), và khi sai thì thường sửa nhầm chứ không từ chối. Mô hình lớn hơn cần card đồ họa; có thể thêm sau, vì mọi câu đều được đổi về cùng một danh sách lệnh trong `backend/app/commands.py`.
- Giữ React, TypeScript, Vite, Tailwind, FastAPI, SQLite, FFmpeg như tài liệu đề xuất.
- Hàng đợi là một luồng trong ứng dụng, trạng thái lưu ở SQLite: không cần cài thêm Redis/Celery, và xử lý từng tệp một để hợp máy yếu.
- Upload gửi thẳng nội dung tệp thay vì multipart, tránh ghi video lớn hai lần ra đĩa.

## Kế hoạch tiếp theo

1. **Giai đoạn 8:** cài được như ứng dụng (PWA).
2. Nhạc nền và hiệu ứng âm thanh do người dùng tự cung cấp.
3. **Giai đoạn 9:** nghiệm thu với tư liệu thật.

Cần từ người dùng: một video người dẫn và 3–5 clip căn nhà, cùng cấu hình máy tính (hệ điều hành, RAM, card đồ họa) để kiểm tra với tư liệu thật và chọn cỡ mô hình.

## Lệnh

- Chạy: `python start.py`
- Kiểm thử: `cd backend && AVE_TEST_RESOURCES=../data/resources ../.venv/bin/pytest`
- Kiểm tra kiểu và build giao diện: `cd frontend && npm run build`
