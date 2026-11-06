// vpnd - tiny root command server for the Xray VPN app (Node 0.12, ES5).
//
// The app normally runs root commands through the Homebrew Channel service, which webOS stops when idle and
// sometimes leaves registered but dead, after which every command hangs. This daemon is started at boot by
// `vpnctl daemon start`, does not idle out, and gives the app a second, independent path.
//
// Listens on 127.0.0.1 only. POST /exec needs the secret from /media/developer/xrayvpn/.token (readable by root
// only) in the X-Token header; GET /ping answers without it so the app can tell whether the daemon is up.
var http = require('http');
var fs = require('fs');
var cp = require('child_process');

var DIR = '/media/developer/xrayvpn';
var PORT = 18099;
var TOKEN = fs.readFileSync(DIR + '/.token', 'utf8').trim();

function same(a, b) {
  if (a.length !== b.length) return false;
  var r = 0, i;
  for (i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'X-Token, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '600'
};

function send(res, code, obj) {
  var body = JSON.stringify(obj), h = { 'Content-Type': 'application/json; charset=utf-8' }, k;
  for (k in CORS) h[k] = CORS[k];
  res.writeHead(code, h);
  res.end(body);
}

http.createServer(function (req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  if (req.method === 'GET' && req.url === '/ping') { send(res, 200, { ok: true, v: 1 }); return; }
  if (req.method === 'POST' && req.url === '/exec') {
    if (!same(String(req.headers['x-token'] || ''), TOKEN)) { send(res, 403, { error: 'forbidden' }); return; }
    var body = '';
    req.on('data', function (c) { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', function () {
      var j;
      try { j = JSON.parse(body); } catch (e) { send(res, 400, { error: 'bad json' }); return; }
      if (typeof j.cmd !== 'string') { send(res, 400, { error: 'no cmd' }); return; }
      cp.exec(j.cmd, { cwd: '/', timeout: Math.min(+j.timeout || 120000, 600000), maxBuffer: 4 * 1024 * 1024, killSignal: 'SIGKILL' },
        function (err, so, se) {
          send(res, 200, { out: (so || '') + (se || ''), code: err ? (err.code !== undefined ? err.code : 1) : 0 });
        });
    });
    return;
  }
  send(res, 404, { error: 'not found' });
}).listen(PORT, '127.0.0.1');

// Never let the low-memory killer pick the daemon.
try { fs.writeFileSync('/proc/' + process.pid + '/oom_score_adj', '-1000'); } catch (e) { /* not fatal */ }
process.on('uncaughtException', function (e) {
  try { fs.appendFileSync(DIR + '/vpnd.log', new Date().toISOString() + ' ' + (e && e.stack || e) + '\n'); } catch (x) { /* ignore */ }
});
