# SafeDrive AI — PWA Cảnh báo tài xế buồn ngủ (độc lập trên điện thoại)

Phiên bản **Progressive Web App (PWA)** chuyển đổi toàn bộ logic từ `main.py` sang chạy **100% trực tiếp trên điện thoại** (Android & iPhone) bằng **MediaPipe Tasks Vision Web (WebAssembly / WebGL)** — **không cần máy tính, không cần DroidCam, không gửi video lên máy chủ**.

## Tính năng chính
### Phát hiện buồn ngủ (từ `main.py`)
- **MediaPipe FaceLandmarker**: EAR (tự hiệu chuẩn 4s, lọc trung vị 5 khung hình), PERCLOS (cửa sổ trượt 60s), MAR / đếm ngáp, góc gật đầu (`head_pitch` từ ma trận 3D 4×4), quay ngang (`face_yaw`), phát hiện mất mặt / gục đầu (`head_drop`).
- **MediaPipe PoseLandmarker Lite** (bật/tắt được): phát hiện gục đầu xuống vai (`head_slump`) và nghiêng đầu (`head_lean`).
- **Tự động bù sáng ban đêm**: tăng gamma & tương phản tự thích nghi khi độ sáng yếu.

### Trải nghiệm lái xe & báo cáo STEM (bản v2)
- **Khung oval căn chỉnh mặt & vai** trong 4 giây hiệu chuẩn + **thanh tiến trình tải mô hình AI** (% và MB thực tế).
- **Giọng nói cảnh báo tiếng Việt (TTS)** đọc đúng lý do để tài xế không cần nhìn màn hình (có nút thử giọng nói).
- **Nút "Đã tỉnh táo · Tạm im 30s" (Snooze)** tạm tắt còi/bíp/giọng nói/rung trong 30 giây mà không tắt tiếng cả phiên.
- **Chế độ đêm (chống chói)**: tối đen nền camera để không phản chiếu lên kính lái ban đêm.
- **Chớp sáng màn hình khi `NGUY HIỂM`** (hỗ trợ môi trường ồn / mở nhạc to).
- **Giới hạn FPS (15 / 24 / 30 / Tối đa)** để tiết kiệm pin và giảm nóng máy.
- **Biểu đồ EAR theo thời gian thực (sparkline)** kèm đường ngưỡng trong bảng chi tiết thông số.
- **Chạy thử bằng file video** để thuyết trình / demo dễ dàng ngay cả khi không quay mặt trực tiếp.
- **Nhật ký chuyến đi & xuất CSV chuẩn UTF-8 (có BOM)** — mở trực tiếp bằng Microsoft Excel không lỗi dấu tiếng Việt, gồm tổng hợp phiên, nhật ký sự kiện và chuỗi mẫu 1 giây/lần để vẽ biểu đồ trong báo cáo STEM.

## Cấu trúc thư mục
```text
drowsiness-pwa/
├── index.html            # Giao diện chính tối ưu di động
├── styles.css            # Hệ thống giao diện tối chuẩn buồng lái
├── app.js                # Camera/video demo, MediaPipe AI, sparkline, cài đặt
├── detector.js           # Logic EAR/MAR/PERCLOS/Pose từ main.py
├── audio.js              # Web Audio API, giọng nói tiếng Việt (TTS), snooze 30s & rung
├── lowlight.js           # Tự động bù sáng ban đêm (LUT nhanh)
├── trip-logger.js        # Nhật ký phiên lái, lưu lịch sử & xuất CSV UTF-8 BOM
├── sw.js                 # Service Worker cache app + mô hình AI dùng offline
├── manifest.webmanifest  # Cấu hình PWA cài ra màn hình chính
└── icons/                # Biểu tượng app (192, 512, maskable, apple-touch-icon)
```

---

## Cách đưa lên điện thoại (bắt buộc HTTPS)
Trình duyệt điện thoại (Chrome / Safari) **chỉ cho phép mở camera khi trang chạy trên HTTPS**.
1. Kéo thả thư mục `drowsiness-pwa` vào <https://app.netlify.com/drop> (hoặc đẩy lên GitHub Pages / Cloudflare Pages).
2. Mở link `https://...` trên điện thoại:
   - **Android (Chrome / Edge):** nhấn **Cài ra màn hình chính** (hoặc menu `⋮` → *Cài đặt ứng dụng*).
   - **iPhone (Safari):** nhấn **Chia sẻ** → **Thêm vào MH chính** (không mở trong trình duyệt Zalo/Messenger).
3. Lần đầu bấm **Bắt đầu giám sát** khi có mạng để tải mô hình AI (~10 MB); các lần sau chạy được kể cả khi mất mạng.

## Chạy thử trên máy tính (local)
**Không bấm đúp mở trực tiếp `index.html`** (`file://`). Hãy chạy local server:
```cmd
cd D:\drowsiness-pwa
python -m http.server 8080
```
Mở Chrome vào `http://localhost:8080`.
- Phím tắt: **`c`** hiệu chuẩn lại · **`m`** tắt/bật tiếng · **`n`** chế độ đêm · **`s`** tạm im 30s · **`q`** / **`Esc`** dừng giám sát.

## Lưu ý thực tế trên thiết bị di động
- **iPhone (Safari):** Web không hỗ trợ rung (`navigator.vibrate`), và cần **tắt nút gạt im lặng** để nghe rõ còi/giọng nói cảnh báo.
- **Android & iOS:** Trình duyệt sẽ tạm dừng camera nếu khóa màn hình hoặc chuyển sang app khác (như Google Maps).
- Ban đêm nên bật **Chế độ đêm** và cắm sạc khi đi đường dài.
