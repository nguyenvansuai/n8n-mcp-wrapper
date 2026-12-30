/**
 * n8n-mcp OAuth wrapper
 * -----------------------------------------------------------
 * Dat truoc n8n-mcp (ENABLE_MULTI_TENANT=true) de:
 *  - Cho moi tai khoan Claude tu dang nhap (OAuth 2.1 + PKCE)
 *  - Map dang nhap do -> dung n8n_url / n8n_key rieng cua ho
 *  - Forward request sang n8n-mcp that, kem header x-n8n-url / x-n8n-key
 *
 * Bien moi truong:
 *  PORT                - port lang nghe (mac dinh 3001)
 *  ISSUER_URL          - URL cong khai cua wrapper, vd https://mcpn8n.suai.vn
 *  N8N_MCP_UPSTREAM    - dia chi n8n-mcp that, vd http://n8n-mcp:3000
 *  N8N_MCP_AUTH_TOKEN  - AUTH_TOKEN da dat khi deploy n8n-mcp
 *  DATA_FILE           - file luu user (mac dinh /data/users.json)
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const PORT = process.env.PORT || 3001;
const ISSUER = (process.env.ISSUER_URL || '').replace(/\/$/, '');
const N8N_MCP_UPSTREAM = (process.env.N8N_MCP_UPSTREAM || 'http://127.0.0.1:3000').replace(/\/$/, '');
const N8N_MCP_AUTH_TOKEN = process.env.N8N_MCP_AUTH_TOKEN || '';
const DATA_FILE = process.env.DATA_FILE || '/data/users.json';

if (!ISSUER) {
  console.error('FATAL: thieu bien moi truong ISSUER_URL (vd https://mcpn8n.suai.vn)');
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Log moi request kem ma trang thai, de tra cuu lai khi co su co.
// Request bi chan (429) duoc danh dau <<< RATE_LIMITED de grep nhanh.
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const flag = res.statusCode === 429
      ? ' <<< RATE_LIMITED'
      : (res.statusCode >= 400 ? ' <<< ERROR' : '');
    console.log(
      `[${new Date().toISOString()}] ${req.method} ${req.path} -> ${res.statusCode} (${Date.now() - t0}ms)${flag}`
    );
  });
  next();
});

// ---------- JSON store don gian ----------
function loadDB() {
  if (!fs.existsSync(DATA_FILE)) return { users: {} };
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    console.error('Loi doc DATA_FILE, tao moi:', e.message);
    return { users: {} };
  }
}
function saveDB(db) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

// ---------- Luu tam authorization code / token (trong RAM) ----------
const authCodes = new Map();     // code -> { username, redirect_uri, code_challenge, expires }
const accessTokens = new Map();  // token -> { username, expires }
const refreshTokens = new Map(); // refresh_token -> { username }

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of authCodes) if (v.expires < now) authCodes.delete(k);
  for (const [k, v] of accessTokens) if (v.expires < now) accessTokens.delete(k);
}, 60_000);

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// ========== OAuth discovery (MCP client tu dong doc) ==========
app.get('/.well-known/oauth-protected-resource', (req, res) => {
  res.json({
    resource: `${ISSUER}/mcp`,
    authorization_servers: [ISSUER]
  });
});

app.get('/.well-known/oauth-authorization-server', (req, res) => {
  res.json({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    registration_endpoint: `${ISSUER}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none']
  });
});

// ========== Dynamic Client Registration ==========
// LUU Y: day la dang ky OAuth CLIENT (Claude tu goi), KHONG PHAI dang ky user.
app.post('/register', (req, res) => {
  const db = loadDB();
  const client_id = crypto.randomUUID();
  db.clients = db.clients || {};
  db.clients[client_id] = {
    redirect_uris: req.body.redirect_uris || [],
    client_name: req.body.client_name || 'MCP Client',
    created_at: Date.now()
  };
  saveDB(db);
  res.status(201).json({
    client_id,
    redirect_uris: db.clients[client_id].redirect_uris,
    token_endpoint_auth_method: 'none'
  });
});

// ========== Trang dang nhap ==========
app.get('/authorize', (req, res) => {
  const { client_id, redirect_uri, state, code_challenge, code_challenge_method, response_type } = req.query;
  if (response_type !== 'code' || !redirect_uri) {
    return res.status(400).send('Thieu tham so hoac response_type khong ho tro');
  }
  res.send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Dang nhap n8n-mcp</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;max-width:380px;margin:80px auto;padding:0 16px">
  <h2>Dang nhap n8n-mcp</h2>
  <form method="POST" action="/authorize">
    <input type="hidden" name="client_id" value="${escapeHtml(client_id)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirect_uri)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(code_challenge)}">
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(code_challenge_method)}">
    <p><label>Username<br>
      <input name="username" required style="width:100%;padding:8px;box-sizing:border-box">
    </label></p>
    <p><label>Password<br>
      <input type="password" name="password" required style="width:100%;padding:8px;box-sizing:border-box">
    </label></p>
    <button type="submit" style="padding:10px 20px;cursor:pointer">Dang nhap &amp; Cho phep</button>
  </form>
  <p style="color:#888;font-size:13px;margin-top:24px">
    Quen mat khau? Lien he quan tri vien. Doi mat khau tai <a href="/change-password">/change-password</a>.
  </p>
</body></html>`);
});

app.post('/authorize', (req, res) => {
  const { redirect_uri, state, code_challenge, code_challenge_method, username, password } = req.body;
  const db = loadDB();
  const user = db.users[username];
  if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
    return res.status(401).send('Sai username hoac password. <a href="javascript:history.back()">Quay lai</a>');
  }
  const code = crypto.randomBytes(24).toString('hex');
  authCodes.set(code, {
    username, redirect_uri, code_challenge, code_challenge_method,
    expires: Date.now() + 5 * 60_000
  });
  const url = new URL(redirect_uri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  res.redirect(url.toString());
});

// ========== Token endpoint ==========
app.post('/token', (req, res) => {
  const { grant_type, code, code_verifier, refresh_token } = req.body;

  if (grant_type === 'authorization_code') {
    const entry = authCodes.get(code);
    if (!entry) return res.status(400).json({ error: 'invalid_grant' });
    authCodes.delete(code);

    if (entry.code_challenge) {
      const hash = crypto.createHash('sha256').update(code_verifier || '').digest('base64url');
      if (hash !== entry.code_challenge) {
        return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
      }
    }
    const access_token = crypto.randomBytes(32).toString('hex');
    const refresh_tok = crypto.randomBytes(32).toString('hex');
    accessTokens.set(access_token, { username: entry.username, expires: Date.now() + 12 * 3600_000 });
    refreshTokens.set(refresh_tok, { username: entry.username });
    return res.json({
      access_token, token_type: 'Bearer', expires_in: 12 * 3600, refresh_token: refresh_tok
    });
  }

  if (grant_type === 'refresh_token') {
    const entry = refreshTokens.get(refresh_token);
    if (!entry) return res.status(400).json({ error: 'invalid_grant' });
    const access_token = crypto.randomBytes(32).toString('hex');
    accessTokens.set(access_token, { username: entry.username, expires: Date.now() + 12 * 3600_000 });
    return res.json({ access_token, token_type: 'Bearer', expires_in: 12 * 3600 });
  }

  res.status(400).json({ error: 'unsupported_grant_type' });
});

// ========== MCP proxy — forward sang n8n-mcp ==========
app.all('/mcp', async (req, res) => {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const entry = token && accessTokens.get(token);

  if (!entry || entry.expires < Date.now()) {
    res.setHeader('WWW-Authenticate',
      `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource"`);
    return res.status(401).json({ error: 'unauthorized' });
  }

  const db = loadDB();
  const user = db.users[entry.username];
  if (!user || !user.n8n_url || !user.n8n_key) {
    return res.status(403).json({ error: 'Tai khoan chua duoc cau hinh n8n_url/n8n_key, lien he admin' });
  }

  try {
    const upstream = await fetch(`${N8N_MCP_UPSTREAM}/mcp`, {
      method: req.method,
      headers: {
        'content-type': req.headers['content-type'] || 'application/json',
        'accept': req.headers['accept'] || 'application/json, text/event-stream',
        'authorization': `Bearer ${N8N_MCP_AUTH_TOKEN}`,
        'x-n8n-url': user.n8n_url,
        'x-n8n-key': user.n8n_key,
        // BAT BUOC: thieu mcp-session-id thi n8n-mcp tra 400 "no session ID"
        ...(req.headers['mcp-session-id'] ? { 'mcp-session-id': req.headers['mcp-session-id'] } : {}),
        ...(req.headers['mcp-protocol-version'] ? { 'mcp-protocol-version': req.headers['mcp-protocol-version'] } : {})
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body)
    });

    res.status(upstream.status);
    upstream.headers.forEach((v, k) => {
      if (!['content-encoding', 'transfer-encoding', 'connection'].includes(k)) res.setHeader(k, v);
    });

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (e) {
    console.error('Loi forward sang n8n-mcp:', e.message);
    res.status(502).json({ error: 'bad_gateway', detail: e.message });
  }
});

// ========== Trang doi mat khau ==========
function changePwPage(msg, ok) {
  const color = ok ? '#0a7' : '#c22';
  const note = msg ? `<p style="color:${color};font-weight:600">${escapeHtml(msg)}</p>` : '';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Doi mat khau - n8n-mcp</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;max-width:380px;margin:60px auto;padding:0 16px">
  <h2>Doi mat khau</h2>
  ${note}
  <form method="POST" action="/change-password">
    <p><label>Username<br>
      <input name="username" required style="width:100%;padding:8px;box-sizing:border-box"></label></p>
    <p><label>Mat khau hien tai<br>
      <input type="password" name="old_password" required style="width:100%;padding:8px;box-sizing:border-box"></label></p>
    <p><label>Mat khau moi<br>
      <input type="password" name="new_password" required minlength="8" style="width:100%;padding:8px;box-sizing:border-box"></label></p>
    <p><label>Nhap lai mat khau moi<br>
      <input type="password" name="confirm_password" required minlength="8" style="width:100%;padding:8px;box-sizing:border-box"></label></p>
    <button type="submit" style="padding:10px 20px;cursor:pointer">Doi mat khau</button>
  </form>
  <p style="color:#888;font-size:13px;margin-top:24px">Mat khau moi toi thieu 8 ky tu.</p>
</body></html>`;
}

app.get('/change-password', (req, res) => res.send(changePwPage('', false)));

app.post('/change-password', (req, res) => {
  const { username, old_password, new_password, confirm_password } = req.body;

  if (!new_password || new_password.length < 8) {
    return res.status(400).send(changePwPage('Mat khau moi phai tu 8 ky tu tro len.', false));
  }
  if (new_password !== confirm_password) {
    return res.status(400).send(changePwPage('Hai o mat khau moi khong khop.', false));
  }

  const db = loadDB();
  const user = db.users[username];
  if (!user || !bcrypt.compareSync(old_password || '', user.password_hash)) {
    console.log(`[CHANGE-PW] That bai cho user "${username}"`);
    return res.status(401).send(changePwPage('Sai username hoac mat khau hien tai.', false));
  }

  user.password_hash = bcrypt.hashSync(new_password, 10);
  user.updated_at = Date.now();
  saveDB(db);
  console.log(`[CHANGE-PW] Thanh cong cho user "${username}"`);
  res.send(changePwPage('Doi mat khau thanh cong.', true));
});

// ========== Health check ==========
app.get('/', (req, res) => res.send('n8n-mcp OAuth wrapper dang chay - OK'));

// Bat moi loi khong luong truoc, tranh im lang / connection reset
app.use((err, req, res, next) => {
  console.error('[UNCAUGHT ERROR]', req.method, req.path, err);
  if (!res.headersSent) res.status(500).json({ error: 'internal_error', detail: err.message });
});
process.on('unhandledRejection', (err) => console.error('[UNHANDLED REJECTION]', err));

// Bind 0.0.0.0 (trong container). An toan nho `-p 127.0.0.1:3001:3001` o phia host.
app.listen(PORT, '0.0.0.0', () => {
  console.log(`n8n-mcp OAuth wrapper listening on 0.0.0.0:${PORT}`);
  console.log(`Issuer: ${ISSUER}`);
  console.log(`Upstream: ${N8N_MCP_UPSTREAM}`);
});
