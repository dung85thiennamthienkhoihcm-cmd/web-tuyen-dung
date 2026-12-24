# AI Video Editor Pro

Ứng dụng dựng video bất động sản theo video mẫu, chạy trên máy tính cá nhân. Không dùng dịch vụ trả phí, không gửi video ra ngoài.

Hiện có quản lý tư liệu, phân tích phong cách video mẫu, nhận diện lời dẫn, ghép cảnh theo lời nói, sửa trên timeline hoặc bằng chat tiếng Việt, và xuất MP4. Tính năng nào đã xong, tính năng nào chưa: xem [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Cài đặt

Cần Python 3.12+, Node.js 22+ và FFmpeg.

- Windows: `winget install Python.Python.3.12 OpenJS.NodeJS.LTS Gyan.FFmpeg`, rồi mở lại cửa sổ lệnh
- macOS: `brew install python@3.12 node ffmpeg`
- Ubuntu: `sudo apt install python3 python3-venv nodejs npm ffmpeg` (kiểm tra lại phiên bản Python và Node)

## Chạy

```
cd ai-video-editor
python start.py
```

Lần đầu lệnh này cần mạng để tải thư viện. Sau đó mở http://localhost:8000.

## Phân tích video mẫu

Tải video mẫu vào mục C của dự án rồi bấm "Phân tích phong cách". Lần đầu ứng dụng tải khoảng 65 MB mô hình đọc chữ và font miễn phí về `data/resources/`, sau đó chạy ngoại tuyến. Chỉ có tải xuống, video không rời khỏi máy. Video 40 giây mất khoảng 2 đến 3 phút trên máy 4 nhân, không cần card đồ họa.

Mô hình: PP-OCRv6 của PaddlePaddle và bản tinh chỉnh tiếng Việt `antialberteinstein/PP-OCRv6-small-rec-vi` (đều Apache-2.0). Bản tiếng Việt được huấn luyện trên VinText, bộ dữ liệu công bố cho mục đích nghiên cứu: nên xem điều khoản đó trước khi bán ứng dụng này. Font từ Google Fonts (SIL OFL 1.1).

## Lời dẫn và ghép cảnh

Tải video người dẫn (mục A) và các clip căn nhà (mục B), rồi mở "Lời dẫn và ghép cảnh". Lần đầu ứng dụng tải mô hình nghe tiếng Việt (1,6 GB, hoặc 0,5 GB nếu chọn bản nhẹ) và mô hình nhận cảnh (89 MB). Sau đó chạy ngoại tuyến.

Kiểm tra lại chữ nghe sai và loại cảnh có ghi "Chưa chắc": hình được chọn dựa trên hai thứ này.

Mô hình: Whisper của OpenAI (bản CTranslate2) và CLIP ViT-B/32, đều giấy phép MIT.

## Dựng và xuất video

Mở "Dựng video" trong dự án rồi bấm "Dựng từ kịch bản". Lần đầu ứng dụng tải thêm khoảng 35 MB (mô hình tách người, tìm mặt và font). Chọn đoạn hình hoặc cụm chữ trên timeline để sửa; "Tạo bản xem nhanh" để phát thử; "Xuất MP4" để lấy bản Full HD.

Mô hình: MODNet (Apache-2.0) và YuNet của OpenCV (MIT).

## Sửa bằng chat

Khung "Nhắn để sửa" nằm trong trang Dựng video. Gõ có dấu hoặc không dấu đều được; mỗi tin nhắn là một bước hoàn tác. Các việc làm được:

- Chữ: "đổi chữ mở đầu thành: ...", "đổi chữ giá sang màu vàng", "phụ đề nhỏ lại", "thêm chữ \"...\" ở giây 8", "xóa chữ ở giây 7", "chữ đoạn đầu giống video mẫu". Chọn một cụm chữ trên timeline rồi nói "chữ này" cũng được.
- Hình: "đoạn nói về phòng khách chèn cảnh phòng khách", "bỏ cảnh bếp", "cho tôi xuất hiện lại ở phần kết", "đổi chuyển cảnh thành chớp sáng".
- Thời lượng: "cắt khoảng lặng ở đoạn giữa", "cắt từ giây 5 đến giây 7".
- Khác: "hoàn tác", "xem thử", "xuất video".

Đụng tới giá, số liệu, pháp lý, hoặc cắt mất lời nói thì ứng dụng hỏi lại trước. Câu nào không hiểu thì ứng dụng nói rõ và không sửa gì. Chat dùng bộ luật tiếng Việt viết sẵn, không phải mô hình AI trò chuyện, nên không trả lời câu hỏi chung và không tự viết nội dung.

## Bản chạy ngay trên điện thoại

`phone/` là trang web tĩnh, dựng video ngay trong Safari hoặc Chrome trên điện thoại, không cần máy tính. Build: `cd phone && npm ci && npm test && npm run build`, rồi đặt nội dung `phone/dist/` lên một địa chỉ HTTPS. Mô hình tải từ Hugging Face về điện thoại (tới 270 MB lần đầu); video không được gửi đi đâu.

Dùng PhoWhisper của VinAI (BSD-3-Clause), Whisper và CLIP (MIT), Mediabunny (MPL-2.0), Transformers.js (Apache-2.0), React (MIT), YuNet của OpenCV (MIT), các font Be Vietnam Pro, Inter, Roboto, Montserrat, Playfair Display, Source Serif 4 (OFL, đã rút gọn chỉ còn chữ Latin và tiếng Việt).

## Dữ liệu

Mọi thứ nằm trong `ai-video-editor/data/` (không đưa lên Git). Video gốc được đặt chỉ-đọc và không bao giờ bị sửa; ứng dụng chỉ tạo thêm ảnh đại diện và bản xem thử. Xóa video hoặc dự án trong ứng dụng là xóa hẳn các file đó khỏi `data/`. Sao lưu: tắt ứng dụng rồi chép thư mục `data/`.

## Tùy chỉnh (biến môi trường)

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `AVE_DATA_DIR` | `data/` | Nơi lưu dữ liệu |
| `AVE_MAX_UPLOAD_GB` | `10` | Dung lượng tối đa mỗi video |
| `AVE_PORT` | `8000` | Cổng |
| `AVE_HOST` | `127.0.0.1` | Đặt `0.0.0.0` để mở từ điện thoại cùng Wi-Fi |
| `AVE_ALLOWED_HOSTS` | trống | Địa chỉ IP của máy tính khi mở từ điện thoại, ví dụ `192.168.1.10` |

Ứng dụng chưa có đăng nhập: khi đặt `AVE_HOST=0.0.0.0`, ai cùng mạng cũng xem và xóa được video. Chỉ dùng ở mạng nhà tin cậy.

## Phát triển

```
.venv/bin/pip install -r backend/requirements-dev.txt
cd backend && AVE_TEST_RESOURCES=../data/resources ../.venv/bin/pytest
cd backend && ../.venv/bin/uvicorn app.main:create_app --factory --reload
cd frontend && npm run dev
```

`AVE_TEST_RESOURCES` để kiểm thử dùng lại mô hình đã tải; bỏ đi thì mỗi lần chạy sẽ tải lại. Hai bài thử lời dẫn và cảnh với mô hình thật chỉ chạy khi có `AVE_TEST_FOOTAGE` trỏ tới thư mục chứa `loi.wav`, `loi.mp4`, `nha.mp4`; các tệp này không nằm trong repo.

Trên Windows thay `.venv/bin/` bằng `.venv\Scripts\`.
