#!/usr/bin/env node
/**
 * 本機靜態伺服器（只綁 127.0.0.1，不需安裝套件）。
 * 用法：node scripts/serve.js [埠號，預設 8123]
 * 網站使用 ES 模組，直接雙擊 index.html（file://）無法載入，所以需要這支。
 * 安全：採白名單，只提供網站需要的檔案（index.html、app/、data/），其他一律 404
 * （黑名單擋不住 Windows 短檔名，例如 GIT~1 會對到 .git）。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.argv[2] || 8123);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
// 允許的路徑：只能是英數、底線、連字號、點組成的檔名，且位於白名單目錄、副檔名在 TYPES 內
const ALLOWED = /^\/(index\.html|app\/(js|css)\/[\w-]+\.(js|css)|data\/[\w-]+\.csv)$/;

http.createServer((req, res) => {
  try {
    let rel = new URL(req.url, 'http://localhost').pathname;
    if (rel === '/') rel = '/index.html';
    if (!ALLOWED.test(rel)) { res.writeHead(404); return res.end('Not found'); }
    const file = path.join(ROOT, rel);
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] });
      res.end(buf);
    });
  } catch {
    res.writeHead(400); res.end('Bad request'); // 任何異常網址都不讓伺服器當掉
  }
}).listen(PORT, '127.0.0.1', () => console.log(`網站已在 http://127.0.0.1:${PORT}/ 執行（Ctrl+C 停止）`));
