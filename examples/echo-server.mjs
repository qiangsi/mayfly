// 本地演示用的"企业目标服务"。它会原样回显收到的 Authorization 头，
// 用来证明 broker 确实注入了真凭据；而客户端拿到的回包里这一段已被脱敏。
import http from 'node:http';

const port = Number(process.argv[2] || 7420);
const server = http.createServer((req, res) => {
  if (!req.url.startsWith('/echo')) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('use /echo');
    return;
  }
  // 服务端自己的日志：这里能看到真凭据，证明注入不是演的
  console.log('[target] ' + new Date().toISOString() + ' ' + req.method + ' ' + req.url +
    ' authorization=' + (req.headers.authorization || 'none'));

  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({
    service: 'demo-target',
    method: req.method,
    path: req.url,
    receivedAuthorization: req.headers.authorization || null,
    note: '这一行是目标服务真实看到的凭据，客户端永远看不到它'
  }, null, 2));
});

server.listen(port, '127.0.0.1', () => {
  console.log('demo target on http://127.0.0.1:' + port + '/echo');
});
