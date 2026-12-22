// AI 交接包：只含代號、比率與彙總。先組成結構化表格 → 外洩自檢 → 才轉成文字。
import { RULES, TEXT_FIELDS_FOR_LEAK } from './config.js';
import { fmtDate } from './parse.js';

const HIDE = '樣本少，不提供';
const SELF_HIDE = '不提供（自檢）';
const fmtMoney = (n) => `${(Math.round(n) || 0).toLocaleString('en-US')} 元`; // || 0 避免顯示「-0 元」
const fmtPct = (m) => (m === null ? '不適用' : `${(m * 100).toFixed(1)}%`);
const fmtPp = (pp) => (pp === null ? '—' : Math.abs(pp) < 0.05 ? '0.0' : `${pp > 0 ? '+' : '−'}${Math.abs(pp).toFixed(1)}`);
const roundTo = (n, unit) => Math.round(n / unit) * unit;

// 儲存格型別：code（代號）、month、money（元）、pct、pp、count、days、flag、label（固定文字）
const C = {
  code: (v) => ({ t: 'code', v }),
  month: (v) => ({ t: 'month', v }),
  money: (v, exact = null) => ({ t: 'money', v, exact }), // exact：取整前的原值（只有取整欄位才有）
  pct: (v) => ({ t: 'pct', v }),
  pp: (v) => ({ t: 'pp', v }),
  count: (v) => ({ t: 'count', v }),
  days: (v) => ({ t: 'days', v }),
  flag: (v) => ({ t: 'flag', v }),
  label: (v) => ({ t: 'label', v }),
};
const show = (c) => {
  if (c.hidden) return c.hidden;
  switch (c.t) {
    case 'money': return fmtMoney(c.v);
    case 'pct': return fmtPct(c.v);
    case 'pp': return fmtPp(c.v);
    case 'count': return `${c.v}`;
    case 'days': return `${c.v} 天`;
    case 'flag': return c.v ? '是' : '否';
    default: return String(c.v);
  }
};

const RULE_LABEL = { drop: `較前月降 ≥${RULES.marginDropPp} 個百分點`, neg: '當月毛利率為負' };

/**
 * 組出交接包的結構化表格（尚未自檢）。
 */
export function buildHandoffTables(report, pseudo, pendingList) {
  const { months, total, byEntity, flags, overdue, belowCost } = report;
  const code = (ubn) => pseudo.customerByUbn.get(ubn);
  const isSmall = (c) => !c || c.effective < RULES.minSample;
  const flagSet = new Map(flags.map((f) => [`${f.ubn}|${f.month}`, f]));
  const tables = [];

  tables.push({
    title: '全公司逐月（金額四捨五入到萬元）',
    head: ['月份', '收入', '毛利', '毛利率', '較前月（百分點）'],
    // 較前月：只是比率差、不涉及金額；給 AI 現成數字，避免它自行相減（ChatGPT 實測時自行算出「提升 1.2 個百分點」）
    rows: months.map((k, i) => {
      const t = total[k];
      const prev = i > 0 ? total[months[i - 1]] : null;
      // 用顯示到小數一位的毛利率相減，讓讀者自己驗算得到同一個數字（25.5% → 24.6% 顯示 −0.9，不會出現 −0.8）
      const r1 = (m) => Math.round(m * 1000) / 10;
      const pp = prev && t.margin !== null && prev.margin !== null ? r1(t.margin) - r1(prev.margin) : null;
      return [C.month(k), C.money(roundTo(t.rev, RULES.totalRound), t.rev), C.money(roundTo(t.rev - t.cost, RULES.totalRound), t.rev - t.cost), C.pct(t.margin), C.pp(pp)];
    }),
  });

  const custRows = [];
  const ents = [...byEntity.values()].sort((a, b) => code(a.ubn).localeCompare(code(b.ubn)));
  for (const e of ents) {
    months.forEach((k, i) => {
      const c = e.m[k];
      if (!c) return;
      const small = isSmall(c);
      const prevSmall = i === 0 || isSmall(e.m[months[i - 1]]);
      const rev = C.money(c.rev);
      const mg = C.pct(c.margin);
      if (small) { rev.hidden = HIDE; mg.hidden = HIDE; }
      const pp = C.pp(small || prevSmall ? null : c.changePp);
      const row = [C.code(code(e.ubn)), C.month(k), rev, mg, pp, C.flag(flagSet.has(`${e.ubn}|${k}`))];
      row.meta = { rev: c.rev, margin: c.margin, small };
      custRows.push(row);
    });
  }
  tables.push({ title: '各客戶逐月（樣本少＝有效筆數少於 3）', head: ['客戶代號', '月份', '收入', '毛利率', '較前月（百分點）', '毛利異常'], rows: custRows });

  tables.push({
    title: '毛利異常清單',
    head: ['客戶代號', '月份', '觸發規則'],
    rows: flags.map((f) => [C.code(code(f.ubn)), C.month(f.month),
      C.label([f.why.some((w) => w.startsWith('較前月')) && RULE_LABEL.drop, f.margin < 0 && RULE_LABEL.neg].filter(Boolean).join('；'))])
      .sort((a, b) => a[0].v.localeCompare(b[0].v) || a[1].v.localeCompare(b[1].v)),
  });

  tables.push({
    title: '逾期清單（筆數以訂單計；金額四捨五入到千元）',
    head: ['客戶代號', '逾期筆數（訂單）', '逾期金額', '最長逾期天數'],
    rows: [...overdue.values()].sort((a, b) => b.amount - a.amount).map((o) => {
      const amt = C.money(roundTo(o.amount, RULES.overdueRound), o.amount);
      if (o.lines < RULES.minSample) amt.hidden = HIDE;
      return [C.code(code(o.ubn)), C.count(o.orders.size), amt, C.days(o.maxDays)];
    }),
  });

  const bcCust = new Map();
  const bcRep = new Map();
  for (const b of belowCost) {
    bcCust.set(b.rec.ubn, (bcCust.get(b.rec.ubn) || 0) + 1);
    const r = bcRep.get(b.rec.rep) || { n: 0, loss: 0 };
    r.n++; r.loss += b.loss; bcRep.set(b.rec.rep, r);
  }
  tables.push({
    title: '低於成本出貨：依客戶（只給筆數，以明細列計）',
    head: ['客戶代號', '筆數'],
    rows: [...bcCust.entries()].sort((a, b) => b[1] - a[1] || code(a[0]).localeCompare(code(b[0]))).map(([u, n]) => [C.code(code(u)), C.count(n)]),
  });
  tables.push({
    title: '低於成本出貨：依業務員（虧損合計＝數量×(單位成本−單價)）',
    head: ['業務代號', '筆數', '虧損合計'],
    rows: [...bcRep.entries()].sort((a, b) => b[1].loss - a[1].loss).map(([rep, r]) => {
      const loss = C.money(r.loss);
      if (r.n < RULES.minSample) loss.hidden = HIDE;
      return [C.code(pseudo.repByName.get(rep)), C.count(r.n), loss];
    }),
  });

  // 合計列：只放筆數（計數不涉及金額，不會洩露價格），讓 AI 不必自行加總（Claude.ai 實測時自行加總出「13 筆」）。
  // 金額不給合計：逾期與虧損的合計減掉看得到的各列，就能算回被隱藏的小樣本金額。
  const T = (...cells) => cells;
  const sum = (rows, col) => rows.reduce((n, r) => n + (r[col].t === 'count' ? r[col].v : 0), 0);
  tables[2].rows.push(T(C.label('合計'), C.label('—'), C.label(`${tables[2].rows.length} 筆`)));
  tables[3].rows.push(T(C.label('合計'), C.count(sum(tables[3].rows, 1)), C.label('不提供合計'), C.label('—')));
  tables[4].rows.push(T(C.label('合計'), C.count(sum(tables[4].rows, 1))));
  tables[5].rows.push(T(C.label('合計'), C.count(sum(tables[5].rows, 1)), C.label('不提供合計')));

  const reasonCount = new Map();
  for (const p of pendingList) reasonCount.set(p.reasons[0], (reasonCount.get(p.reasons[0]) || 0) + 1);
  tables.push({
    title: '待處理（未納入計算）',
    head: ['原因', '筆數'],
    rows: [...reasonCount.entries()].map(([r, n]) => [C.label(r), C.count(n)]),
  });
  return tables;
}

/** 收集上傳檔的原始值，供外洩自檢使用 */
export function collectRawValues(records, pendingList) {
  const all = [...records, ...pendingList.map((p) => p.rec)];
  const texts = new Set();
  const notes = new Set();
  const prices = new Set();
  for (const r of all) {
    for (const k of TEXT_FIELDS_FOR_LEAK) {
      const v = String(r.raw[k] ?? '').trim();
      if (v.length >= 4 && !/^\d{1,6}$/.test(v)) texts.add(v);
    }
    for (const frag of String(r.note || '').split(/[\s,，。；;、：:!！?？()（）「」"'\n\r]+/)) {
      const f = frag.trim();
      if (f.length >= 4 && !/^[\d\s.,:/%\-年月日]+$/.test(f)) notes.add(f); // 純數字／日期／百分比片段不比對
    }
    const unitLoss = typeof r.price === 'number' && typeof r.cost === 'number' ? r.cost - r.price : null; // 業務員虧損÷筆數 可能等於它
    for (const v of [r.priceRaw, r.price, r.cost, unitLoss]) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) { prices.add(v); prices.add(Math.round(v)); }
    }
  }
  return { texts: [...texts, ...notes], prices: [...prices] };
}

/**
 * 外洩自檢。會直接修改 tables（把命中的金額格改成「不提供（自檢）」）。
 * @returns {{ blocked: boolean, textHits: number, moneyHidden: number, impliedHidden: number }}
 */
export function leakCheck(tables, raw) {
  const priceSet = new Set(raw.prices.map((p) => Math.round(p * 100)));
  const isPrice = (n) => priceSet.has(Math.round(n * 100));
  // 除法反推：交接包另有筆數欄（低於成本筆數、逾期訂單數…），金額 ÷ 筆數 若剛好整除成某個單價／成本／單位虧損，就可能還原原值
  // （聚焦 V2：收入 2,811 ÷ 低於成本 3 筆 ＝ 單價 937）。檢查 ÷2 到 ÷50 的整除結果。
  const dividesBy = (v, n) => { const cents = Math.abs(v) * 100; return cents % n === 0 && priceSet.has(cents / n); };
  const dividesToPrice = (v) => {
    const cents = Math.abs(v) * 100;
    for (let n = 2; n <= 50; n++) if (cents % n === 0 && priceSet.has(cents / n)) return true;
    return false;
  };
  let moneyHidden = 0;
  let impliedHidden = 0;

  for (const tb of tables) {
    for (const row of tb.rows) {
      // 1. 顯示出來的金額：數值相等比對
      for (const c of row) {
        // 比對「實際顯示的數字」（取整到元之後），也比對原值（V2：12,344.7 顯示成 12,345 剛好等於單價）
        if (c.t !== 'money' || c.hidden) continue;
        // 未取整的金額：÷2 到 ÷50 都檢查。取整欄位（萬元／千元）：只除以「同一列顯示的筆數」——讀者只能拿看得到的數字去除
        // （聚焦 V2 第 4 輪：1000、1000、1002 三列 → 顯示 3,000 ÷ 3 筆 ＝ 1,000）
        const shownCount = row.find((x) => x.t === 'count' && !x.hidden);
        const leaks = isPrice(Math.round(c.v)) || isPrice(c.v)
          || (c.exact === null ? dividesToPrice(Math.round(c.v)) : (shownCount && shownCount.v > 1 && dividesBy(Math.round(c.v), shownCount.v)));
        if (leaks) { c.hidden = SELF_HIDE; moneyHidden++; }
      }
      // 2. 隱含值：收入 ×（1 − 毛利率）≈ 成本、收入 × 毛利率 ≈ 毛利。
      //    毛利率顯示到 0.1%，所以推算值的誤差範圍是 收入 × 0.05%；只有誤差範圍 ≤ 1 元時才可能「精確還原」。
      if (row.meta && !row.meta.small && row.meta.margin !== null && !row[2].hidden) {
        const rev = Math.round(row.meta.rev); // 以顯示值推算
        const m = Math.round(row.meta.margin * 1000) / 1000;
        const hw = rev * 0.0005 + 0.5;
        if (hw <= 1.5) {
          const near = (x) => raw.prices.some((p) => Math.abs(p - x) <= hw);
          if (near(rev * (1 - m)) || near(rev * m)) {
            row[2].hidden = SELF_HIDE; row[3].hidden = SELF_HIDE; row[4] = C.pp(null);
            impliedHidden++;
          }
        }
      }
    }
  }

  // 3. 文字值：只比對「會放文字的資料格」＝代號格。月份、數字、判定格的格式由程式固定，不可能含原始文字；
  //    比對它們只會誤擋（V2：備註「延至 2026-09 補單」撞到月份 2026-09）
  // 逐格比對（不把各格串起來，避免格與格的交界拼出原始值而誤擋）
  const codeCells = tables.flatMap((tb) => tb.rows.flatMap((row) => row.filter((c) => c.t === 'code').map(show)));
  const textHits = raw.texts.filter((v) => codeCells.some((cell) => cell.includes(v))).length;
  return { blocked: textHits > 0, textHits, moneyHidden, impliedHidden };
}

export const PROMPT = `你是協助中小企業管理部的月結分析助理。以下是本月 ERP 月結的「去識別化彙總」，客戶以 C 開頭代號、業務員以 S 開頭代號表示。
請寫一份給老闆看的月結摘要（300 字以內）與 3 項下一步建議。規則：
1. 只能使用代號，不要猜測或編造任何真實身分。
2. 只能引用下方資料中的數字，不要自行重算或推估；資料寫「不提供」的地方就說「資料不足」。
3. 措辭中性，不指責個人；建議要具體到「做什麼」。只有在資料中直接對應到某個代號時才指名（例如低於成本依業務員代號）；資料沒有提供負責人的事項，寫「由管理部指派」，不要自行推定負責人。
4. 資料寫「樣本少」代表交易筆數太少，不要據此下結論。`;

/** 把（已自檢的）表格轉成可複製的交接包文字 */
export function renderHandoff(tables, report) {
  const lines = ['【AI 交接包】', PROMPT, '', '===資料開始===',
    `結帳基準日：${fmtDate(report.cutoff)}`,
    `資料期間：${report.months[0] || '—'} ～ ${report.months[report.months.length - 1] || '—'}`];
  for (const tb of tables) {
    lines.push('', `[${tb.title}]`, tb.head.join(' | '));
    if (!tb.rows.length) lines.push('（無）');
    for (const row of tb.rows) lines.push(row.map(show).join(' | '));
  }
  lines.push('===資料結束===');
  return lines.join('\n');
}

export { show as showCell };
