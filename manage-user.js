/**
 * Them / sua user cho n8n-mcp OAuth wrapper.
 *
 * Chay ben trong container:
 *   docker exec -it n8n-mcp-oauth node manage-user.js <username> <password> <n8n_url> <n8n_key>
 *
 * Vi du:
 *   docker exec -it n8n-mcp-oauth node manage-user.js johnny "MatKhauManh123" https://n8n.suai.vn/api/v1 n8n_api_xxxxxxx
 *
 * Luu y:
 *   - n8n_url PHAI co duoi /api/v1
 *   - Chay lai voi cung username se GHI DE (phai nhap du ca 4 tham so)
 *   - Liet ke user: node manage-user.js --list
 */
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DATA_FILE = process.env.DATA_FILE || '/data/users.json';

function loadDB() {
  if (!fs.existsSync(DATA_FILE)) return { users: {} };
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

const [, , arg1, password, n8n_url, n8n_key] = process.argv;

// --- Che do liet ke ---
if (arg1 === '--list' || arg1 === '-l') {
  const db = loadDB();
  const users = db.users || {};
  const names = Object.keys(users);
  if (names.length === 0) {
    console.log('Chua co user nao.');
    process.exit(0);
  }
  console.log('USERNAME'.padEnd(18) + 'N8N_URL'.padEnd(42) + 'KEY (che bot)');
  console.log('-'.repeat(80));
  for (const name of names) {
    const u = users[name];
    const k = u.n8n_key || '';
    const masked = k.length > 16 ? `${k.slice(0, 10)}...${k.slice(-4)}` : '(khong co)';
    console.log(name.padEnd(18) + (u.n8n_url || '').padEnd(42) + masked);
  }
  process.exit(0);
}

const username = arg1;

if (!username || !password || !n8n_url || !n8n_key) {
  console.log('Cach dung:');
  console.log('  node manage-user.js <username> <password> <n8n_url> <n8n_key>');
  console.log('  node manage-user.js --list');
  console.log('');
  console.log('Vi du:');
  console.log('  node manage-user.js johnny "MatKhau123" https://n8n.suai.vn/api/v1 n8n_api_xxxxx');
  process.exit(1);
}

if (!/\/api\/v\d+$/.test(n8n_url)) {
  console.warn(`CANH BAO: n8n_url "${n8n_url}" khong ket thuc bang /api/v1 — rat co the sai.`);
}

if (password.length < 8) {
  console.warn('CANH BAO: mat khau duoi 8 ky tu — user se khong tu doi lai duoc o /change-password.');
}

const db = loadDB();
db.users = db.users || {};
const existed = !!db.users[username];

db.users[username] = {
  password_hash: bcrypt.hashSync(password, 10),
  n8n_url,
  n8n_key,
  created_at: db.users[username] ? db.users[username].created_at : Date.now(),
  updated_at: Date.now()
};

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
console.log(`${existed ? 'Da cap nhat' : 'Da tao'} user "${username}" -> n8n_url=${n8n_url}`);
