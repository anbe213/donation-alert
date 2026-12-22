# Hướng dẫn cấu hình Goal Widget (goal.json)

File `goal.json` điều khiển hiển thị thanh Donation Goal (dạng thanh ngang kèm nhân vật chạy phía trên) trên OBS. Bạn có thể chỉnh trực tiếp trong tab **Goal** của Control Panel hoặc sửa file này:

- `title`: (Chuỗi ký tự) Tên của mục tiêu donate.
- `target`: (Số nguyên) Số tiền mục tiêu (VNĐ).
- `current`: (Số) Số tiền hiện tại đã nhận (tự động cộng thêm khi có donate).
- `enemySize`: (Số, mặc định `1`) Hệ số kích thước nhân vật chạy trên thanh.
- `opacity`: (Số từ `0` đến `1`, mặc định `1`) Độ mờ của toàn bộ widget Goal.

## Ví dụ `goal.json`:
```json
{
  "title": "Mục tiêu Stream",
  "target": 1000000,
  "current": 0,
  "enemySize": 3,
  "opacity": 0.7
}
```
