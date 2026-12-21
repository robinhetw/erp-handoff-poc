#!/usr/bin/env node
/**
 * V1 自動化驗證執行器。
 * 用法：node verification/run-v1.js <stage>
 * 執行 verification/checks/<stage>.js，並把輸出存到 verification/logs/<stage>-V1-<時間>.log
 *
 * 檢查檔需 export async function run(ctx)，以 ctx.check(name, ok, detail?) / ctx.pending(name, reason) 回報。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const stage = process.argv[2];
const checksDir = path.join(__dirname, 'checks');
if (!stage) {
  const list = fs.readdirSync(checksDir).filter((f) => f.endsWith('.js')).map((f) => f.replace(/\.js$/, ''));
  console.error(`用法：node verification/run-v1.js <stage>\n可用階段：${list.join(', ')}`);
  process.exit(2);
}
const file = path.join(checksDir, `${stage}.js`);
if (!fs.existsSync(file)) { console.error(`找不到檢查檔：${file}`); process.exit(2); }

const ROOT = path.resolve(__dirname, '..');
const lines = [];
const log = (s) => { lines.push(s); console.log(s); };
let pass = 0, fail = 0, pend = 0;
const ctx = {
  root: ROOT,
  read: (p) => fs.readFileSync(path.join(ROOT, p), 'utf8'),
  exists: (p) => fs.existsSync(path.join(ROOT, p)),
  check(name, ok, detail) {
    if (ok) pass++; else fail++;
    log(`${ok ? '✅' : '❌'} ${name}${detail ? `  — ${detail}` : ''}`);
  },
  pending(name, reason) { pend++; log(`⏳ ${name}  — ${reason}`); },
  info: (s) => log(`   ${s}`),
};

(async () => {
  const started = new Date();
  log(`# V1 ${stage}  ${started.toISOString()}`);
  try {
    await require(file).run(ctx);
  } catch (e) {
    fail++;
    log(`❌ 檢查程式本身出錯：${e.message}`);
  }
  log(`\n結果：通過 ${pass}、失敗 ${fail}、待後續 ${pend}`);
  // 精確到毫秒，避免同一秒內兩次執行互相覆蓋；變異測試另加標記
  const stamp = started.toISOString().replace(/[:.]/g, '-').slice(0, 23) + (process.env.V1_DATA_CSV ? '-MUTANT' : '');
  const logDir = path.join(__dirname, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const out = path.join(logDir, `${stage}-V1-${stamp}.log`);
  if (process.env.V1_DATA_CSV) lines.splice(1, 0, `（變異測試：資料來源 ${path.basename(process.env.V1_DATA_CSV)}）`);
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  console.log(`紀錄已存：${path.relative(ROOT, out)}`);
  process.exit(fail ? 1 : 0);
})();
