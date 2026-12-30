# Trang đổi mật khẩu `/change-password`

Tài liệu chi tiết về một route của wrapper. Phần cài đặt tổng thể xem [README](../README.md).

---

## Vì sao cần trang này

Wrapper tự quản lý mật khẩu riêng (không dùng mật khẩu của n8n), nên người dùng cần một chỗ tự đổi mà không phải nhờ admin SSH vào server.

---

## Hành vi

- `GET /change-password` → form HTML
- `POST /change-password` → xử lý, trả lại cùng trang kèm thông báo xanh (thành công) / đỏ (lỗi)

### Form có 4 ô

| Field | Ràng buộc |
|---|---|
| `username` | required |
| `old_password` | required, verify bằng `bcrypt.compareSync` |
| `new_password` | required, **tối thiểu 8 ký tự** (check cả HTML `minlength` lẫn server-side) |
| `confirm_password` | required, phải khớp `new_password` |

### Thứ tự validate trong code

Quan trọng khi debug — lỗi nào bắt trước:

1. `new_password.length < 8` → **400** + "Mat khau moi phai tu 8 ky tu tro len."
2. `new_password !== confirm_password` → **400** + "Hai o mat khau moi khong khop."
3. User không tồn tại **hoặc** sai mật khẩu cũ → **401** + "Sai username hoac mat khau hien tai."
   (gộp chung một thông báo — cố ý, để không tiết lộ username nào có thật)
4. Thành công → ghi `password_hash` mới (bcrypt cost 10) + `updated_at`, lưu file, trả thông báo xanh

### Log

Mỗi lần đổi đều ghi log:

```
[CHANGE-PW] Thanh cong cho user "johnny"
[CHANGE-PW] That bai cho user "johnny"
```

Xem lại:

```bash
docker logs n8n-mcp-oauth | grep CHANGE-PW
```

---

## ⚠️ Giới hạn: không thu hồi phiên cũ

**Đổi mật khẩu không làm mất hiệu lực token đã cấp.**

Lý do: Claude giữ `access_token` + `refresh_token` độc lập với mật khẩu. Mật khẩu chỉ dùng ở bước đăng nhập đầu tiên.

Hệ quả:

| Tình huống | Kết quả |
|---|---|
| User đổi mật khẩu bình thường | ✅ Không cần Reconnect lại Claude, mọi thứ chạy tiếp |
| User đổi mật khẩu **vì nghi bị lộ** | ⚠️ Kẻ đã kết nối trước đó **vẫn truy cập được** |

Cách xử lý tạm thời khi cần cắt phiên của ai đó ngay: restart container (mất token của **tất cả** user, ai cũng phải đăng nhập lại).

```bash
docker restart n8n-mcp-oauth
```

Giải pháp đúng (chưa làm): lưu `token_version` theo user, tăng khi đổi mật khẩu, và kiểm tra ở route `/mcp`.

---

## Hướng dẫn cho người dùng cuối

1. Mở `https://<domain>/change-password`
2. Nhập username, mật khẩu hiện tại, mật khẩu mới (≥8 ký tự), nhập lại
3. Bấm **Doi mat khau** → thấy chữ xanh là xong
4. **Không cần** kết nối lại Claude

---

## Kiểm tra sau khi deploy

```bash
curl -s https://<domain>/change-password | head -5
```

Nếu ra `Cannot GET /change-password`: code đã sửa nhưng **chưa build lại container**.

```bash
cd /opt/n8n-mcp/n8n-mcp-wrapper
docker build -t n8n-mcp-oauth . && docker rm -f n8n-mcp-oauth && docker run -d \
  --name n8n-mcp-oauth \
  --restart unless-stopped \
  --network n8n-mcp-net \
  --env-file .env \
  -v /opt/n8n-mcp/oauth-data:/data \
  -p 127.0.0.1:3001:3001 \
  n8n-mcp-oauth
```
