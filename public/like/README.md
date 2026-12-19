# Hướng dẫn cấu hình Like Goal Widget (like.json)

Tính năng này giúp bạn hiển thị một **Bình Thủy Tinh Ma Thuật chứa dung dịch xanh biển** trên luồng livestream để theo dõi tiến trình Like Goal (Mục tiêu lượt thích) theo thời gian thực. Mỗi khi có người bấm Like trên YouTube Live, sẽ có các giọt nước xanh ma thuật rơi từ trên cao xuống bình và làm dâng mực nước lên.

---

## 1. Cách gắn vào phần mềm OBS

1. Trong OBS Studio, tại mục **Sources (Nguồn)**, bấm dấu `+` và chọn **Browser (Trình duyệt)**.
2. Đặt tên nguồn: `Like Goal`.
3. Điền thông số:
   - **URL**: `http://localhost:3000/like/index.html`
   - **Width (Chiều rộng)**: `350`
   - **Height (Chiều cao)**: `500`
4. Bấm **OK**.

---

## 2. File Cấu Hình (`like.json`)

Mở file `public/like/like.json` bằng Notepad để điều chỉnh các thông số:

```json
{
  "title": "SỐ LIKE",
  "current": 0,
  "target": 100,
  "youtube_video_id": "jfKfPfyJRdk",
  "poll_interval_seconds": 15,
  "opacity": 1
}
```

- **`title`**: Tiêu đề hiển thị phía trên số like (Mặc định: `"SỐ LIKE"`).
- **`current`**: Số like hiện tại. Hệ thống sẽ tự động cập nhật số này từ YouTube Live hoặc bạn có thể chỉnh tay số khởi đầu.
- **`target`**: Mục tiêu số like bạn mong muốn đạt được (Ví dụ: `100` hoặc `500`).
- **`youtube_video_id`**: Mã Video ID hoặc toàn bộ đường link buổi stream trên YouTube.
  - *Hỗ trợ nhập trực tiếp bất kỳ định dạng link YouTube nào, hệ thống tự động nhận diện:*
    1. Dạng thông thường trên trình duyệt: `https://www.youtube.com/watch?v=jfKfPfyJRdk` ➔ Video ID là **`jfKfPfyJRdk`** (chuỗi sau `v=`).
    2. Dạng link chia sẻ rút gọn: `https://youtu.be/jfKfPfyJRdk` ➔ Video ID là **`jfKfPfyJRdk`**.
    3. Dạng link YouTube Live: `https://www.youtube.com/live/jfKfPfyJRdk` ➔ Video ID là **`jfKfPfyJRdk`**.
    4. *Mẹo:* Bạn có thể dán nguyên cả link (ví dụ `"https://www.youtube.com/watch?v=jfKfPfyJRdk"`) hoặc chỉ chuỗi 11 ký tự `"jfKfPfyJRdk"` vào `youtube_video_id` đều được!
  - *Nếu để trống `""`:* Hệ thống sẽ chạy ở chế độ thủ công (bạn có thể tự sửa số `current` hoặc dùng link test bên dưới).
- **`poll_interval_seconds`**: Thời gian giữa mỗi lần quét số like trên YouTube (Mặc định: `15` giây).
- **`opacity`**: Độ trong suốt của toàn bộ widget bình Like (giá trị từ `0` đến `1`, mặc định `1` là rõ 100%, ví dụ `0.7` là mờ còn 70%).

---

## 3. Cách Test Nhanh Hiệu Ứng Giọt Nước Rơi

Khi Server đang chạy, bạn có thể mở một tab mới trên trình duyệt và truy cập:

- Thử rơi **1 giọt nước** (+1 Like):
  `http://localhost:3000/api/like/test?delta=1`
- Thử rơi **5 giọt nước** (+5 Like):
  `http://localhost:3000/api/like/test?delta=5`
- Reset số like về 0:
  `http://localhost:3000/api/like/test?reset=0`
