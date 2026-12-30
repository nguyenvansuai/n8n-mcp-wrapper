# Khắc phục sự cố

Toàn bộ các lỗi dưới đây đều đã gặp thật khi triển khai, kèm nguyên nhân đã xác minh.

---

## 1. `Connection reset by peer` khi curl vào port 3001

Container chạy, log in ra bình thường, nhưng `curl http://127.0.0.1:3001/` bị reset.

**Nguyên nhân:** app bind vào `127.0.0.1` *bên trong* container — Docker port-mapping không tới được.

**Sửa:** bind `0.0.0.0`. An toàn vẫn đảm bảo nhờ `-p 127.0.0.1:3001:3001` ở phía host (chỉ localhost của máy chủ mới gọi được).

```js
app.listen(PORT, '0.0.0.0', () => { ... });
```

---

## 2. `Loi forward sang n8n-mcp: fetch failed`

OAuth chạy xong hết, nhưng khi forward sang n8n-mcp thì fail.

**Nguyên nhân:** hai container là hai namespace mạng riêng. `127.0.0.1` bên trong wrapper trỏ vào chính nó, **không** thấy container n8n-mcp — dù cả hai cùng map ra `127.0.0.1` của máy chủ.

**Sửa:** cho hai container vào chung một network Docker, rồi gọi nhau bằng **tên container**.

```bash
docker network create n8n-mcp-net
docker network connect n8n-mcp-net n8n-mcp
```

Trong `.env` của wrapper:

```env
N8N_MCP_UPSTREAM=http://n8n-mcp:3000
```

Kiểm tra từ bên trong wrapper:

```bash
docker exec n8n-mcp-oauth wget -qO- http://n8n-mcp:3000/health
```

---

## 3. Claude báo "authorized, but returned an error"

Đăng nhập OAuth thành công, nhưng Claude không kết nối được. Log n8n-mcp:

```
[WARN] handleRequest: Invalid request - no session ID and not initialize
responseStatusCode: 400
```

**Nguyên nhân:** n8n-mcp tạo session khi nhận `initialize` và trả session id qua header `mcp-session-id`. Wrapper không forward header này → mọi request sau (`tools/list`...) bị từ chối.

**Sửa:** forward thêm 2 header trong hàm proxy.

```js
...(req.headers['mcp-session-id'] ? { 'mcp-session-id': req.headers['mcp-session-id'] } : {}),
...(req.headers['mcp-protocol-version'] ? { 'mcp-protocol-version': req.headers['mcp-protocol-version'] } : {})
```

---

## 4. `Cannot GET /change-password` dù đã sửa code

**Nguyên nhân:** sửa `server.js` nhưng chưa `docker build` lại — container vẫn chạy bản cũ nằm trong image.

**Sửa:** build lại + recreate container (xem lệnh ở cuối tài liệu này).

---

## 5. Sửa `.env` nhưng biến không có hiệu lực

`docker restart` xong, `docker exec <container> env` vẫn không thấy biến mới.

**Nguyên nhân:** `--env-file` chỉ được đọc lúc **tạo** container. `docker restart` không nạp lại.

**Sửa:** phải xoá và tạo lại container.

```bash
docker rm -f n8n-mcp-oauth
docker run -d --name n8n-mcp-oauth ... n8n-mcp-oauth
```

Xác nhận:

```bash
docker exec n8n-mcp-oauth env | grep -i rate
```

---

## 6. Rate limit — chưa xác định được nguyên nhân

**Triệu chứng:** mọi tài khoản Claude đồng loạt báo bị rate-limit khi gọi MCP, kể cả lệnh chỉ đọc.

### Đã loại trừ bằng bằng chứng

| Thành phần | Kết quả kiểm chứng |
|---|---|
| n8n API | Gọi thẳng 15 request liên tiếp → **15/15 trả 200** |
| n8n-mcp | Log toàn `200`, không có `429` nào |
| Wrapper | Không có logic rate limit trong code |
| `AUTH_RATE_LIMIT_MAX` của n8n-mcp | **Đã hạ xuống 1 lần/phút để test → vẫn KHÔNG bị chặn** |

Kết luận về `AUTH_RATE_LIMIT_MAX`: biến này **chỉ giới hạn bước xác thực**, không áp lên request MCP. **Không phải thủ phạm.**

### Chưa kết luận được

Nghi vấn còn lại là giới hạn phía Claude.ai, nhưng **chưa có bằng chứng**. Không nên khẳng định cho tới khi bắt được log.

### Cách điều tra lần sau

Log của wrapper đã được thiết kế để ghi sẵn mã trạng thái, nên **không cần bắt live** — gặp lỗi xong xem lại vẫn được:

```bash
docker logs n8n-mcp-oauth | grep -E "RATE_LIMITED|ERROR"
docker logs --since 30m n8n-mcp | grep -iE "429|too many|rate"
```

| Kết quả | Nghĩa là |
|---|---|
| Có dòng `429 <<< RATE_LIMITED` | Chặn từ phía server → tìm được chỗ sửa |
| Không có dòng nào, toàn `200` | Chặn từ phía Claude.ai → ngoài tầm kiểm soát của server |

### Cách test một giới hạn có đúng là thủ phạm không

Đừng đoán — hạ giới hạn xuống cực thấp rồi thử:

```bash
cd /opt/n8n-mcp
sed -i 's/^AUTH_RATE_LIMIT_WINDOW=.*/AUTH_RATE_LIMIT_WINDOW=60000/' .env
sed -i 's/^AUTH_RATE_LIMIT_MAX=.*/AUTH_RATE_LIMIT_MAX=1/' .env
docker rm -f n8n-mcp && docker run -d --name n8n-mcp ... # tạo lại
```

Gọi vài lệnh liên tiếp trong Claude:

- Bị chặn ngay → đúng thủ phạm, nâng lên là xong
- Vẫn chạy bình thường → không phải nó, tìm chỗ khác

Nhớ khôi phục giá trị an toàn sau khi test.

---

## Lệnh hay dùng

### Build lại + chạy lại wrapper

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

### Kiểm tra sức khoẻ cả chuỗi

```bash
curl http://127.0.0.1:3000/health                              # n8n-mcp
curl http://127.0.0.1:3001/                                    # wrapper (nội bộ)
curl https://<domain>/                                          # wrapper (qua nginx)
docker exec n8n-mcp-oauth wget -qO- http://n8n-mcp:3000/health # wrapper -> n8n-mcp
```

### Xem các route đang chạy

```bash
grep -oP "app\.(get|post|all)\('\K[^']+" server.js
```

### Kiểm tra n8n API của một user có sống không

```bash
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "X-N8N-API-KEY: <key>" \
  "https://<n8n-domain>/api/v1/workflows?limit=1"
```

`200` là tốt. `401` là key sai. `404` thường là thiếu `/api/v1` trong URL.
