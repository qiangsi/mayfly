export function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const BASE_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#070b10;--panel:#0f151d;--line:#1d2836;--txt:#e8f0f8;--dim:#7b8a9c;--cyan:#3ee0c4;--amber:#ffbd55;--red:#ff5d6c;--mono:ui-monospace,Consolas,Menlo,monospace}
body{min-height:100vh;background:radial-gradient(900px 500px at 50% -10%,rgba(62,224,196,.10),transparent 65%),var(--bg);color:var(--txt);
font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;padding:24px}
.card{width:100%;max-width:400px;background:linear-gradient(180deg,#121a24,#0e151d);border:1px solid var(--line);border-radius:18px;padding:22px;
box-shadow:0 30px 80px -30px rgba(0,0,0,.9)}
.brand{display:flex;align-items:center;gap:9px;margin-bottom:18px}
.brand h1{font-size:11px;letter-spacing:.26em;font-weight:600;color:var(--dim)}
.brand h1 b{color:var(--cyan);font-weight:600}
h2{font-size:17px;font-weight:600;line-height:1.45;margin-bottom:8px}
.sub{font-size:12.5px;color:#8b9cae;line-height:1.7;margin-bottom:16px}
.box{background:#0b1319;border:1px solid var(--line);border-radius:12px;padding:13px;font-size:12.5px;line-height:1.8;color:#c9d7e6;margin-bottom:14px}
.box .row{display:flex;gap:10px;margin-bottom:6px}
.box .row:last-child{margin-bottom:0}
.box .k{color:#66788b;flex:0 0 62px}
.box .v{flex:1;word-break:break-word}
.mono{font-family:var(--mono);font-size:11px}
.btn{width:100%;appearance:none;border:0;cursor:pointer;border-radius:12px;padding:13px;font-size:13px;font-weight:600;
font-family:inherit;background:linear-gradient(135deg,#3ee0c4,#28b9a6);color:#04231f;box-shadow:0 12px 30px -14px rgba(62,224,196,.8)}
.btn:active{transform:scale(.985)}
.btn[disabled]{opacity:.5;cursor:default}
.btn-ghost{background:#101a23;color:#9fb2c4;border:1px solid var(--line);box-shadow:none;margin-top:8px}
.status{margin-top:14px;font-size:12px;line-height:1.7;color:var(--dim);text-align:center;min-height:20px}
.status.ok{color:var(--cyan)}
.status.bad{color:var(--red)}
.foot{margin-top:16px;font-size:10.5px;color:#4d5e70;line-height:1.7;text-align:center}
`;

const HELPERS = `
function u8(b64){const s=b64.replace(/-/g,"+").replace(/_/g,"/");const p=s.length%4?"=".repeat(4-s.length%4):"";
const bin=atob(s+p);const out=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out}
function b64u(buf){const bytes=buf instanceof Uint8Array?buf:new Uint8Array(buf);let s="";
for(let i=0;i<bytes.length;i++)s+=String.fromCharCode(bytes[i]);return btoa(s).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")}
async function post(url,body){const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const j=await r.json();if(!r.ok||j.ok===false)throw new Error((j.error&&j.error.message)||("HTTP "+r.status));return j}
function setStatus(text,cls){const el=document.getElementById("status");el.textContent=text;el.className="status "+(cls||"")}
function fail(e){setStatus(e.message||String(e),"bad");const b=document.getElementById("go");if(b)b.disabled=false}
`;

export function page({ title, headline, sub, bodyHtml = '', actionLabel, script }) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Mayfly</title><style>${BASE_CSS}</style></head>
<body><div class="card">
  <div class="brand">
    <svg width="20" height="20" viewBox="0 0 64 64" fill="none">
      <line x1="32" y1="19" x2="32" y2="45" stroke="#3ee0c4" stroke-width="3"/>
      <path d="M32 25 C21 13 9 15 4.5 21 C12 27 22 29 32 27" stroke="#3ee0c4" stroke-width="1.8"/>
      <path d="M32 25 C43 13 55 15 59.5 21 C52 27 42 29 32 27" stroke="#3ee0c4" stroke-width="1.8"/>
    </svg>
    <h1>MAY<b>FLY</b></h1>
  </div>
  <h2>${headline}</h2>
  <p class="sub">${sub}</p>
  ${bodyHtml}
  <button class="btn" id="go">${esc(actionLabel)}</button>
  <div class="status" id="status"></div>
  <div class="foot">这是本机 broker 的批准页。签名只发生在这里，不会传回被授权的机器。</div>
</div>
<script>
${HELPERS}
${script}
</script>
</body></html>`;
}

export function consolePage({ origin, counts, events }) {
  const rows = events.map(e => `
    <tr><td class="mono">${esc(new Date(e.ts).toLocaleTimeString())}</td>
    <td class="mono">${esc(e.event)}</td><td>${esc(e.detail)}</td></tr>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Mayfly</title>
<style>${BASE_CSS}
.card{max-width:900px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px}
.stat{background:#0b1319;border:1px solid var(--line);border-radius:11px;padding:12px}
.stat small{display:block;font-size:10.5px;color:#66788b;margin-bottom:6px}
.stat span{font-size:19px;font-family:var(--mono);color:var(--cyan)}
table{width:100%;border-collapse:collapse;font-size:11.5px}
th{text-align:left;color:#66788b;font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:10.5px}
td{padding:7px 8px;border-bottom:1px solid rgba(29,40,54,.55);color:#a9bccf}
</style></head><body><div class="card">
<div class="brand"><h1 style="letter-spacing:.24em">MAY<b>FLY</b> · BROKER</h1></div>
<h2>正在运行</h2>
<p class="sub">${esc(origin)}　·　只在这台机器上持有真相源</p>
<div class="grid">
  <div class="stat"><small>已登记设备</small><span>${counts.devices}</span></div>
  <div class="stat"><small>Passkey</small><span>${counts.passkeys}</span></div>
  <div class="stat"><small>活跃句柄</small><span>${counts.sessions}</span></div>
  <div class="stat"><small>凭据引用</small><span>${counts.secrets}</span></div>
</div>
<table><thead><tr><th>时间</th><th>事件</th><th>详情</th></tr></thead><tbody>${rows || '<tr><td colspan="3" style="color:#4d5e70">还没有事件</td></tr>'}</tbody></table>
</div></body></html>`;
}
