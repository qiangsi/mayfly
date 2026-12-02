#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMayflyServer } from '../src/server.mjs';

const HOME = path.join(os.homedir(), '.mayfly');
const CLIENT = path.join(HOME, 'client.json');
const SESSION = path.join(HOME, 'session.json');

const C = {
  dim: s => '\x1b[2m' + s + '\x1b[0m',
  cyan: s => '\x1b[36m' + s + '\x1b[0m',
  amber: s => '\x1b[33m' + s + '\x1b[0m',
  red: s => '\x1b[31m' + s + '\x1b[0m',
  bold: s => '\x1b[1m' + s + '\x1b[0m'
};

function ensureHome() { fs.mkdirSync(HOME, { recursive: true }); }
function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, obj) {
  ensureHome();
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), { mode: 0o600 });
}

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { opt[k] = next; i++; }
      else opt[k] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}

function serverUrl(opt) {
  const u = String(opt.server || process.env.MAYFLY_SERVER || 'http://localhost:7419').replace(/\/$/, '');
  return u.replace('127.0.0.1', 'localhost');
}

async function api(server, pathname, { method = 'GET', body, auth } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = auth;
  const res = await fetch(server + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    const msg = (j.error && j.error.message) || 'HTTP ' + res.status;
    throw new Error(msg);
  }
  return j;
}

function deviceAuth() {
  const c = readJson(CLIENT);
  if (!c) throw new Error('这台机器还没登记。先跑 mayfly enroll --name <名字>');
  return 'Device ' + c.deviceId + '.' + c.secret;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ------------------------------------------------------------ serve ---- */
async function cmdServe(opt) {
  const port = Number(opt.port || process.env.MAYFLY_PORT || 7419);
  const host = String(opt.host || '127.0.0.1');
  const srv = createMayflyServer({
    dir: HOME,
    publicOrigin: opt.origin || process.env.MAYFLY_PUBLIC_ORIGIN || null
  });
  await srv.start(port, host);
  const shown = 'http://' + (host === '0.0.0.0' ? 'localhost' : host === '127.0.0.1' ? 'localhost' : host) + ':' + port;
  console.log('');
  console.log('  ' + C.bold('MAYFLY') + ' ' + C.dim('broker running'));
  console.log('  ' + C.cyan(shown));
  console.log('  ' + C.dim('数据目录: ' + HOME));
  console.log('');
  const pk = srv.store.state.passkeys.filter(p => !p.revokedAt).length;
  if (!pk) {
    console.log('  ' + C.amber('还没有 passkey。另开一个终端跑：') + ' mayfly init');
  }
  console.log('  ' + C.dim('Ctrl+C 停止'));
  console.log('');
  process.on('SIGINT', async () => {
    await srv.stop();
    process.exit(0);
  });
}

/* ------------------------------------------------------------- init ---- */
async function cmdInit(opt) {
  const server = serverUrl(opt);
  let r;
  try {
    r = await api(server, '/api/passkey/ticket', { method: 'POST', body: { label: opt.label || '本机认证器', userName: opt.user || 'mayfly-owner' } });
  } catch (e) {
    throw new Error('连不上 broker。先在另一个终端跑 mayfly serve。(' + e.message + ')');
  }
  console.log('');
  console.log('  ' + C.bold('注册一枚 Passkey'));
  console.log('  ' + C.dim('用手机或笔记本的浏览器打开下面这个链接：'));
  console.log('  ' + C.cyan(r.approveUrl));
  console.log('');
  console.log('  ' + C.dim('建议至少注册两枚（手机 + 笔记本），否则设备丢了就进不去。'));
  console.log('');
}

/* ------------------------------------------------------------ enroll ---- */
async function cmdEnroll(opt) {
  const server = serverUrl(opt);
  const name = String(opt.name || os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 24));
  const roles = opt.roles ? String(opt.roles).split(',').map(s => s.trim()).filter(Boolean) : [];

  const r = await api(server, '/api/enroll/ticket', { method: 'POST', body: { name, roles } });
  console.log('');
  console.log('  ' + C.bold('登记这台设备: ' + name));
  console.log('  ' + C.dim('在手机或浏览器里打开，用 passkey 批准：'));
  console.log('  ' + C.cyan(r.approveUrl));
  console.log('');
  console.log('  ' + C.dim('等待批准…（Ctrl+C 取消）'));
  console.log('');

  const deadline = Date.now() + 10 * 60 * 1000;
  process.stdout.write('  ');
  while (Date.now() < deadline) {
    const s = await api(server, '/api/enroll/status', { method: 'POST', body: { ticket: r.ticket, pollKey: r.pollKey } });
    if (s.status === 'enrolled') {
      writeJson(CLIENT, { server, deviceId: s.deviceId, secret: s.secret, name, enrolledAt: new Date().toISOString() });
      process.stdout.write('\n\n');
      console.log('  ' + C.cyan('已登记 ') + s.deviceId + ' ' + C.dim('(' + name + ')'));
      console.log('  ' + C.dim('凭据写到了 ' + CLIENT + '（权限 600）'));
      console.log('');
      return;
    }
    process.stdout.write('.');
    await sleep(2000);
  }
  throw new Error('等待超时，链接可能过期了');
}

/* ----------------------------------------------------------- request ---- */
async function cmdRequest(opt) {
  const server = serverUrl(opt);
  if (!opt.ref) throw new Error('缺少 --ref（例如 op://prod/github-app/token，或本地 ref 名）');
  if (!opt.to) throw new Error('缺少 --to（例如 api.github.com）');
  if (!opt.scope) throw new Error('缺少 --scope（例如 repo:read）');

  const auth = deviceAuth();
  const r = await api(server, '/v1/request', {
    method: 'POST',
    auth,
    body: {
      secretRef: opt.ref,
      destination: opt.to,
      scope: String(opt.scope).split(',').map(s => s.trim()).filter(Boolean),
      ttlSeconds: Number(opt.ttl || 900),
      reason: opt.reason || ''
    }
  });

  console.log('');
  console.log('  ' + C.bold('请求已发出') + ' ' + C.dim(r.requestId));
  console.log('  ' + C.amber('去手机上按一次指纹：'));
  console.log('  ' + C.cyan(r.approveUrl));
  console.log('');
  console.log('  ' + C.dim('等待批准…'));
  console.log('');

  const deadline = Date.now() + 10 * 60 * 1000;
  let status = 'pending';
  while (Date.now() < deadline) {
    const s = await api(server, '/v1/request/' + r.requestId, { auth });
    status = s.status;
    if (status !== 'pending') break;
    await sleep(2000);
  }
  if (status !== 'approved') throw new Error('没有被批准（状态 ' + status + '）');

  const call = await api(server, '/v1/redeem', { method: 'POST', auth, body: { requestId: r.requestId, redeemCode: (await api(server, '/v1/request/' + r.requestId, { auth })).redeemCode } });
  writeJson(SESSION, {
    server,
    sessionId: call.sessionId,
    token: call.token,
    destination: call.destination,
    expiresAt: call.expiresAt
  });

  const mins = Math.round((call.expiresAt - Date.now()) / 60000);
  console.log('  ' + C.cyan('句柄已签发 ') + call.sessionId + ' ' + C.dim('· ' + mins + ' 分钟后失效'));
  console.log('  ' + C.dim('接下来用: mayfly call GET https://' + call.destination + '/…'));
  console.log('  ' + C.dim('注意：这台机器上只有会话 id，没有凭据本身。'));
  console.log('');
}

/* -------------------------------------------------------------- call ---- */
async function cmdCall(pos, opt) {
  const server = serverUrl(opt);
  const method = (pos[1] || 'GET').toUpperCase();
  const rawUrl = pos[2];
  if (!rawUrl) throw new Error('用法: mayfly call <METHOD> <url>');

  const session = readJson(SESSION);
  if (!session) throw new Error('没有可用句柄。先跑 mayfly request …');
  if (Date.now() > session.expiresAt) throw new Error('句柄已过期。重新 mayfly request。');
  if (session.server !== server) throw new Error('句柄来自另一台 broker，请先切回 ' + session.server);

  const u = new URL(rawUrl);
  const dest = String(session.destination || '').toLowerCase();
  if (dest && u.host.toLowerCase() !== dest && u.hostname.toLowerCase() !== dest) {
    throw new Error('句柄只对 ' + session.destination + ' 有效，不能拿去访问 ' + u.host);
  }

  const target = server + '/v1/proxy/' + session.sessionId + u.pathname + (u.search || '');
  const headers = {
    authorization: deviceAuth(),
    'x-mayfly-token': session.token,
    accept: 'application/json'
  };
  const body = opt.data ? opt.data : undefined;

  const res = await fetch(target, { method, headers, body });
  const text = await res.text();

  if (!res.ok) {
    console.error('  ' + C.red(String(res.status) + ' ' + text.slice(0, 300)));
    process.exitCode = 2;
    return;
  }
  console.log(text);
}

/* ------------------------------------------------------------ revoke ---- */
async function cmdRevoke(opt) {
  const server = serverUrl(opt);
  const sid = opt.session || (readJson(SESSION) || {}).sessionId;
  if (!sid) throw new Error('没有句柄可吊销');
  await api(server, '/v1/revoke', { method: 'POST', auth: deviceAuth(), body: { sessionId: sid } });
  try { fs.unlinkSync(SESSION); } catch {}
  console.log('  ' + C.red('已吊销 ') + sid + ' ' + C.dim('· 立即失效'));
}

/* -------------------------------------------------------------- secret ---- */
async function cmdSecret(pos, opt) {
  const action = pos[1];
  if (action === 'add') {
    if (!opt.ref) throw new Error('缺少 --ref');
    if (!opt.value) throw new Error('缺少 --value（或先把它存进 1Password，再用 --from-1password）');
    // 本机管理命令：直接写密钥库，不经过 HTTP
    const { Store } = await import('../src/store.mjs');
    const store = new Store(HOME);
    store.setSecret(opt.ref, String(opt.value), {
      note: opt.note || '',
      destination: opt.dest || '',
      allowedRoles: opt.roles ? String(opt.roles).split(',').map(s => s.trim()).filter(Boolean) : []
    });
    store.audit('secret.added', opt.ref);
    console.log('  ' + C.cyan('已写入 ') + opt.ref + ' ' + C.dim('· 只在 broker 本机解密'));
    return;
  }
  if (action === 'list' || !action) {
    const { Store } = await import('../src/store.mjs');
    const store = new Store(HOME);
    const list = store.listSecrets();
    if (!list.length) { console.log('  ' + C.dim('还没有任何引用')); return; }
    for (const s of list) {
      console.log('  ' + s.ref);
      console.log('  ' + C.dim('    destination=' + (s.destination || '未绑定') + '  roles=' + (s.allowedRoles.join(',') || '任意') + '  fp=' + s.fingerprint));
    }
    return;
  }
  throw new Error('用法: mayfly secret add --ref <ref> --value <v> [--dest host] [--roles a,b]');
}

/* ------------------------------------------------------------ status ---- */
async function cmdStatus(opt) {
  const server = serverUrl(opt);
  const c = readJson(CLIENT);
  if (c) {
    try {
      const me = await api(server, '/v1/me', { auth: deviceAuth() });
      console.log('  ' + C.bold('设备 ') + me.name + ' ' + C.dim(me.deviceId));
      console.log('  ' + C.dim('活跃句柄: ' + me.sessions));
    } catch (e) {
      console.log('  ' + C.red('设备凭据失效: ' + e.message));
    }
  } else {
    console.log('  ' + C.dim('这台机器还没登记'));
  }
  const s = readJson(SESSION);
  if (s) {
    const left = Math.max(0, Math.round((s.expiresAt - Date.now()) / 1000));
    console.log('  ' + C.dim('当前句柄: ' + s.sessionId + ' · ' + s.destination + ' · 剩 ' + left + 's'));
  }
}

/* -------------------------------------------------------------- help ---- */
function help() {
  console.log('');
  console.log('  ' + C.bold('MAYFLY') + ' ' + C.dim('短命凭据经纪层'));
  console.log('');
  console.log('  ' + C.cyan('broker 侧（部署在自有机器上）'));
  console.log('    mayfly serve           启动 broker');
  console.log('    mayfly init            生成 passkey 注册链接');
  console.log('    mayfly secret add ...  写入一个真相源引用');
  console.log('    mayfly secret list     列出引用（不含值）');
  console.log('');
  console.log('  ' + C.cyan('客户端侧（云电脑 / Linux）'));
  console.log('    mayfly enroll --name claude-01    登记这台设备');
  console.log('    mayfly request --ref R --to H --scope S --reason "..."   请求一个句柄');
  console.log('    mayfly call GET https://H/path    用句柄发请求');
  console.log('    mayfly revoke                    握住的手立刻松开');
  console.log('    mayfly status                    看当前状态');
  console.log('');
  console.log('  ' + C.dim('通用参数: --server http://host:7419'));
  console.log('');
}

/* -------------------------------------------------------------- main ---- */
const argv = process.argv.slice(2);
const { pos, opt } = parseArgs(argv);
const cmd = pos[0];

try {
  if (!cmd || cmd === 'help' || cmd === '--help') help();
  else if (cmd === 'serve') await cmdServe(opt);
  else if (cmd === 'init') await cmdInit(opt);
  else if (cmd === 'enroll') await cmdEnroll(opt);
  else if (cmd === 'request') await cmdRequest(opt);
  else if (cmd === 'call') await cmdCall(pos, opt);
  else if (cmd === 'revoke') await cmdRevoke(opt);
  else if (cmd === 'secret') await cmdSecret(pos, opt);
  else if (cmd === 'status') await cmdStatus(opt);
  else if (cmd === 'version') console.log('mayfly 0.1.0');
  else { console.log('  ' + C.red('不认识的命令: ' + cmd)); help(); process.exitCode = 1; }
} catch (e) {
  console.error('  ' + C.red(e.message));
  process.exitCode = 1;
}
