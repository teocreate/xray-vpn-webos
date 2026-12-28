// Root shell on the TV via the Homebrew Channel service (luna://org.webosbrew.hbchannel.service/exec).
(function (root) {
  'use strict';

  var LANG_RU = /^(ru|uk|be|kk)/i.test((root.navigator && root.navigator.language) || 'ru');
  var DIR = '/media/developer/xrayvpn';
  var APP_DIR = '/media/developer/apps/usr/palm/applications/com.teocreate.xrayvpn';

  // timeoutMs: reject if the service never answers. The Homebrew Channel service exits when idle and
  // webOS sometimes keeps a stale registration for it, after which calls hang forever without an error.
  function call(uri, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!root.PalmServiceBridge) { reject(new Error(LANG_RU ? 'Нет PalmServiceBridge (не на ТВ)' : 'No PalmServiceBridge (not running on a TV)')); return; }
      var done = false, timer = null;
      function fin(fn, v) { if (done) return; done = true; if (timer) clearTimeout(timer); fn(v); }
      var b = new root.PalmServiceBridge();
      b.onservicecallback = function (msg) {
        var r;
        try { r = JSON.parse(msg); } catch (e) { fin(reject, e); return; }
        if (r.returnValue === false) fin(reject, new Error(r.errorText || 'luna error'));
        else fin(resolve, r);
      };
      if (timeoutMs) timer = setTimeout(function () { var e = new Error(LANG_RU ? 'Сервис root-команд не отвечает (таймаут)' : 'The root command service is not answering (timeout)'); e.timeout = true; fin(reject, e); }, timeoutMs);
      b.call(uri, JSON.stringify(params || {}));
    });
  }

  var HB = 'luna://org.webosbrew.hbchannel.service/exec';

  // Consecutive timeouts of the exec service: lets the UI tell "service is stuck" from "command failed".
  var fails = 0;

  // ---- vpnd: the root command server started at boot by `vpnctl daemon start` (tv/vpnd.js) ----
  // The Homebrew Channel service is stopped by webOS when idle and sometimes stays registered but dead, which
  // hangs every command. vpnd does not idle out, so it is tried first; the Homebrew Channel is the fallback
  // (and how the daemon is installed and its token obtained the first time).
  var PORT = 18099, TOKEN_KEY = 'xv_token';
  var token = '';
  try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* storage unavailable */ }
  var daemonDownUntil = 0;   // after a connection failure leave the daemon alone for a while
  var daemonOkUntil = 0;     // last successful daemon reply + 25 s: the Homebrew Channel keep-alive can rest

  function setToken(v) {
    token = v || '';
    try { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
    daemonDownUntil = 0;
  }

  function daemonReq(method, path, body, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest(), e;
      x.open(method, 'http://127.0.0.1:' + PORT + path);
      x.timeout = timeoutMs;
      if (body) { x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('X-Token', token); }
      function bad(msg, auth) { e = new Error(msg); e.daemon = true; e.auth = !!auth; reject(e); }
      x.onload = function () {
        if (x.status === 200) { try { resolve(JSON.parse(x.responseText)); } catch (err) { bad('bad reply from vpnd'); } }
        else bad('vpnd HTTP ' + x.status, x.status === 403);
      };
      x.onerror = function () { bad('vpnd unreachable'); };
      x.ontimeout = function () { bad('vpnd timeout'); };
      x.send(body ? JSON.stringify(body) : null);
    });
  }

  // Resolves with stdout+stderr (string). The command runs in a subshell and the call always exits 0: the
  // Homebrew Channel service rejects any non-zero exit with a message that holds only the command, losing the output.
  function sh(cmd, timeoutMs) {
    var full = '( ' + cmd + '\n) 2>&1; true', ms = timeoutMs || 45000;
    function viaHb() {
      return call(HB, { command: full }, ms).then(function (r) {
        fails = 0;
        return (r.stdoutString || '') + (r.stderrString || '');
      }, function (e) {
        if (e && e.timeout) fails++;
        throw e;
      });
    }
    if (token && Date.now() >= daemonDownUntil) {
      return daemonReq('POST', '/exec', { cmd: full, timeout: ms }, ms + 4000).then(function (r) {
        fails = 0; daemonOkUntil = Date.now() + 25000;
        return r.out;
      }, function (e) {
        daemonDownUntil = Date.now() + 30000;   // not running yet / wrong token / hung: use the fallback
        daemonOkUntil = 0;
        return viaHb();
      });
    }
    return viaHb();
  }

  // Quick check that some root path answers: vpnd first, then the Homebrew Channel (two tries, 6 s each).
  function probe() {
    function hb() {
      function once() { return call(HB, { command: 'true' }, 6000); }
      return once().catch(function () { return once(); }).then(function () { fails = 0; return true; }, function (e) { fails++; throw e; });
    }
    if (token && Date.now() >= daemonDownUntil) {
      return daemonReq('GET', '/ping', null, 3000).then(function () { fails = 0; daemonOkUntil = Date.now() + 25000; return true; },
        function () { daemonDownUntil = Date.now() + 30000; daemonOkUntil = 0; return hb(); });
    }
    return hb();
  }

  // Keep the Homebrew Channel service from idling out (it exits ~30 s after the last call) while it is the only
  // path. One call in flight at most; skipped whenever vpnd is configured and healthy.
  var kaBusy = false;
  function keepAlive() {
    setInterval(function () {
      if (kaBusy || (token && Date.now() >= daemonDownUntil) || Date.now() < daemonOkUntil) return;
      kaBusy = true;
      call(HB, { command: 'true' }, 8000)
        .then(function () { kaBusy = false; }, function () { kaBusy = false; });
    }, 10000);
  }
  keepAlive();

  function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

  function b64(s) { return btoa(unescape(encodeURIComponent(s))); }

  function writeFile(path, text) {
    return sh('echo ' + b64(text) + ' | base64 -d > ' + q(path) + ' && echo ok');
  }

  root.Luna = { DIR: DIR, APP_DIR: APP_DIR, call: call, sh: sh, probe: probe, fails: function () { return fails; }, setToken: setToken, hasToken: function () { return !!token; }, daemonUp: function () { return Date.now() < daemonOkUntil; }, q: q, writeFile: writeFile };
})(window);
