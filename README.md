# n8n-mcp-wrapper

Lớp OAuth 2.1 đặt trước [n8n-mcp](https://github.com/czlonkowski/n8n-mcp), để **nhiều tài khoản Claude khác nhau cùng dùng chung một MCP server**, mỗi người thao tác trên **instance n8n của riêng họ**.

---

## Vấn đề mà repo này giải quyết

`n8n-mcp` đã hỗ trợ multi-tenant: nó đọc header `x-n8n-url` / `x-n8n-key` trên mỗi request để biết phải gọi vào n8n nào.

Nhưng giao diện **Add custom connector** của claude.ai **không cho mỗi người dùng tự nhập header riêng** — chỉ có OAuth, hoặc một static header dùng chung cho cả tổ chức. Kết quả: nếu nối thẳng Claude vào `n8n-mcp`, mọi người sẽ dùng chung một key, không cách ly được.

Wrapper này lấp đúng mắt xích đó: nó **là một OAuth server**. Người dùng đăng nhập bằng username/password riêng, wrapper tra ra `n8n_url` + `n8n_key` của họ và tự gắn vào mọi request forward xuống `n8n-mcp`.

```
Claude.ai (mỗi người một tài khoản)
      │  OAuth 2.1 + PKCE
      ▼
n8n-mcp-wrapper  (repo này, port 3001)
      │  tự gắn x-n8n-url / x-n8n-key của đúng người đó
      ▼
n8n-mcp          (ENABLE_MULTI_TENANT=true, port 3000)
      │
      ▼
n8n của người đó  (self-hosted, n8n Cloud, hoặc n8n của khách hàng)
```

---

## Tính năng

| | |
|---|---|
| OAuth 2.1 + PKCE | Claude tự đăng ký client (DCR), tự refresh token |
| Multi-tenant thật | Mỗi user một `n8n_url` + `n8n_key` riêng |
| Trang đổi mật khẩu | `/change-password` — user tự đổi, không cần admin |
| Mật khẩu hash bcrypt | Không lưu plain text |
| Log có mã trạng thái | Gắn cờ `<<< RATE_LIMITED` cho request 429, tra cứu lại được sau |
| Không phụ thuộc DB | Lưu user trong một file JSON |

Hỗ trợ mọi loại n8n: self-hosted, **n8n Cloud** (`https://<instance>.app.n8n.cloud/api/v1`), hay n8n riêng của khách hàng — miễn truy cập được từ Internet.

---

## Yêu cầu

- Docker
- Một reverse proxy có HTTPS (nginx / Caddy) — OAuth bắt buộc HTTPS
- `n8n-mcp` đang chạy ở chế độ HTTP multi-tenant

---

## Cài đặt

### Bước 1 — Chạy n8n-mcp (nếu chưa có)

```bash
mkdir -p /opt/n8n-mcp && cd /opt/n8n-mcp

cat > .env << 'EOF'
MCP_MODE=http
PORT=3000
AUTH_TOKEN=THAY_BANG_TOKEN_NGAU_NHIEN
ENABLE_MULTI_TENANT=true
WEBHOOK_SECURITY_MODE=strict
AUTH_RATE_LIMIT_WINDOW=900000
AUTH_RATE_LIMIT_MAX=2000
EOF
```

Sinh token ngẫu nhiên rồi thay vào `AUTH_TOKEN`:

```bash
openssl rand -base64 32
```

> **Quan trọng:** **không** đặt `N8N_API_URL` / `N8N_API_KEY` ở đây. Để trống thì mỗi request bắt buộc phải tự mang header key riêng — đúng điều ta cần. (Phiên bản n8n-mcp cũ có lỗ hổng [CVE-2026-45707](https://nvd.nist.gov/vuln/detail/CVE-2026-45707): request thiếu header sẽ âm thầm rơi về key chung của chủ server. Hãy dùng bản mới nhất.)

Tạo network dùng chung rồi chạy:

```bash
docker network create n8n-mcp-net

docker run -d \
  --name n8n-mcp \
  --restart unless-stopped \
  --network n8n-mcp-net \
  --env-file /opt/n8n-mcp/.env \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/czlonkowski/n8n-mcp:latest

curl http://127.0.0.1:3000/health
```

### Bước 2 — Cài wrapper

```bash
cd /opt/n8n-mcp
git clone https://github.com/nguyenvansuai/n8n-mcp-wrapper.git
cd n8n-mcp-wrapper
cp .env.example .env
nano .env
```

Sửa `.env`:

| Biến | Giá trị |
|---|---|
| `ISSUER_URL` | Domain công khai của wrapper, vd `https://mcpn8n.suai.vn` |
| `N8N_MCP_UPSTREAM` | `http://n8n-mcp:3000` — **dùng tên container**, không dùng `127.0.0.1` |
| `N8N_MCP_AUTH_TOKEN` | Trùng khớp `AUTH_TOKEN` ở bước 1 |

Lấy nhanh token bước 1:

```bash
grep AUTH_TOKEN /opt/n8n-mcp/.env
```

Build và chạy:

```bash
mkdir -p /opt/n8n-mcp/oauth-data

docker build -t n8n-mcp-oauth .

docker run -d \
  --name n8n-mcp-oauth \
  --restart unless-stopped \
  --network n8n-mcp-net \
  --env-file .env \
  -v /opt/n8n-mcp/oauth-data:/data \
  -p 127.0.0.1:3001:3001 \
  n8n-mcp-oauth

curl http://127.0.0.1:3001/
```

Phải ra `n8n-mcp OAuth wrapper dang chay - OK`.

### Bước 3 — nginx + HTTPS

```nginx
server {
    listen 80;
    server_name mcpn8n.suai.vn;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Cần cho MCP streamable HTTP
        proxy_read_timeout 300s;
        proxy_buffering off;
    }
}
```

```bash
ln -s /etc/nginx/sites-available/mcpn8n.suai.vn /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d mcpn8n.suai.vn
```

### Bước 4 — Tạo user

```bash
docker exec -it n8n-mcp-oauth node manage-user.js <username> "<password>" <n8n_url> <n8n_key>
```

Ví dụ:

```bash
docker exec -it n8n-mcp-oauth node manage-user.js johnny "MatKhau12345" https://n8n.suai.vn/api/v1 n8n_api_xxxxx
```

| Tham số | Lưu ý |
|---|---|
| `n8n_url` | **Phải có đuôi `/api/v1`** |
| `n8n_key` | Người dùng tự lấy trong n8n: **Settings → n8n API → Create an API key** |
| `password` | Tối thiểu 8 ký tự, để họ tự đổi lại được |

Liệt kê user đã tạo:

```bash
docker exec -it n8n-mcp-oauth node manage-user.js --list
```

---

## Cách người dùng kết nối

Gửi cho họ 3 thứ: URL `https://mcpn8n.suai.vn/mcp`, username, password.

1. claude.ai → **Settings → Connectors → Add custom connector**
2. URL: `https://mcpn8n.suai.vn/mcp`
3. Authentication: **Sign in now**
4. OAuth client: **Register automatically**
5. Request headers: **để trống**
6. **Add** → **Connect** → đăng nhập username/password
7. Báo **Connected** là xong

Đổi mật khẩu: `https://mcpn8n.suai.vn/change-password`

---

## Cách ly người dùng — điều kiện bắt buộc

Riêng wrapper này **chưa đủ**. Phải đủ cả 3 lớp:

| Lớp | Điều kiện |
|---|---|
| 1. Wrapper | Mỗi user một `n8n_key` riêng (repo này lo) |
| 2. n8n-mcp | `ENABLE_MULTI_TENANT=true`, **không** đặt `N8N_API_KEY` cố định, dùng bản mới nhất |
| 3. **Chính n8n** | Mỗi người một tài khoản n8n **role Member** (không phải Owner/Admin), workflow **không share** cho người khác |

Lớp 3 mới là lớp quyết định. API key chỉ mang đúng quyền của tài khoản tạo ra nó: nếu tài khoản đó là Owner, key vẫn nhìn thấy **toàn bộ** workflow trên instance, dù key là của riêng họ.

n8n Community không có scoped API key (chỉ Enterprise có), nên phân quyền hoàn toàn dựa vào **role** của tài khoản.

---

## Các route

| Route | Chức năng |
|---|---|
| `GET /.well-known/oauth-protected-resource` | Metadata OAuth — Claude tự đọc |
| `GET /.well-known/oauth-authorization-server` | Metadata OAuth — Claude tự đọc |
| `POST /register` | **Dynamic Client Registration của OAuth** — Claude tự đăng ký chính nó làm client. **Không phải** đăng ký user. |
| `GET/POST /authorize` | Trang đăng nhập |
| `POST /token` | Cấp access_token + refresh_token |
| `ALL /mcp` | Proxy sang n8n-mcp |
| `GET/POST /change-password` | Trang đổi mật khẩu |
| `GET /` | Health check |

**Không có route tạo user** — chỉ tạo bằng CLI.

---

## Hành vi cần biết

| Câu hỏi | Trả lời |
|---|---|
| Đổi mật khẩu có phải Reconnect lại Claude không? | **Không.** Token độc lập với mật khẩu. |
| Đổi mật khẩu có thu hồi phiên cũ không? | **Không.** ⚠️ Nếu đổi vì bị lộ, kẻ đã kết nối trước đó **vẫn vào được**. Chưa có chức năng thu hồi token. |
| Restart container thì sao? | Phải đăng nhập lại — token lưu trong RAM. |
| Token hết hạn (12h)? | Claude tự gia hạn bằng refresh token. |
| Đổi `n8n_key` của user? | Có hiệu lực ngay, wrapper đọc file mỗi request. |

### Bảo mật dữ liệu lưu trữ

| Dữ liệu | Trạng thái |
|---|---|
| `password_hash` | ✅ bcrypt cost 10 |
| `n8n_key` | ⚠️ **Plain text** trong `/data/users.json` — ai có quyền root server đều đọc được |

Nếu làm dịch vụ thương mại cho khách ngoài: nên mã hoá key, hoặc làm trang cho khách tự nhập key thay vì bạn cầm hộ.

---

## Khắc phục sự cố

Xem chi tiết: [`docs/troubleshooting.md`](docs/troubleshooting.md)

| Triệu chứng | Nguyên nhân thường gặp |
|---|---|
| `Connection reset by peer` khi curl port 3001 | App bind `127.0.0.1` bên trong container — phải `0.0.0.0` |
| `Loi forward sang n8n-mcp: fetch failed` | Hai container khác network, hoặc `N8N_MCP_UPSTREAM` để `127.0.0.1` |
| Claude báo "authorized, but returned an error" | Wrapper không forward header `mcp-session-id` |
| `Cannot GET /change-password` | Sửa code xong chưa `docker build` lại |
| Sửa `.env` không ăn | `docker restart` không nạp lại `--env-file` — phải `docker rm -f` rồi `docker run` |

Xem log:

```bash
docker logs n8n-mcp-oauth                                    # toàn bộ
docker logs n8n-mcp-oauth | grep -E "RATE_LIMITED|ERROR"     # chỉ lỗi
docker logs n8n-mcp-oauth | grep CHANGE-PW                   # lịch sử đổi mật khẩu
```

---

## Tài liệu

- [`docs/change-password.md`](docs/change-password.md) — chi tiết trang đổi mật khẩu
- [`docs/troubleshooting.md`](docs/troubleshooting.md) — lịch sử lỗi đã gặp và cách sửa

---

## Hạn chế hiện tại

- Không có UI tạo user (chỉ CLI)
- Không thu hồi token khi đổi mật khẩu
- `n8n_key` lưu plain text
- Token lưu trong RAM, mất khi restart container
- Chưa có trang cho khách tự nhập key của họ

PR được hoan nghênh.

---

## Giấy phép

MIT — xem [LICENSE](LICENSE).

Xây dựng bởi [Sự AI](https://suai.vn) · [github.com/nguyenvansuai](https://github.com/nguyenvansuai)
