// AI 交接包：只含代號、比率與彙總。先組成結構化表格 → 外洩自檢 → 才轉成文字。
import { RULES, TEXT_FIELDS_FOR_LEAK } from './config.js';
import { fmtDate } from './parse.js';

const HIDE = '樣本少，不提供';
const SELF_HIDE = '不提供（自檢）';
const fmtMoney = (n) => `${(Math.round(n) || 0).toLocaleString('en-US')} 元`; // || 0 避免顯示「-0 元」
const fmtPct = (m) => (m === null ? '不適用' : `${(m * 100).toFixed(1)}%`);
const fmtPp = (pp) => (pp === null ? '—' : Math.abs(pp) < 0.05 ? '0.0' : `${pp > 0 ? '+' : '−'}${Math.abs(pp).toFixed(1)}`);
const roundTo = (n, unit) => Math.round(n / unit) * unit;
// 取整後的金額格；取整後變 0（實際不是 0）時改寫「未滿 X 元」，避免「0 元、毛利率 16.7%」的矛盾
// neg：負數時的前綴（毛利寫「虧損」，收入寫「負值，」）
const roundedMoney = (v, unit, neg = '虧損') => (v !== 0 && roundTo(v, unit) === 0
  ? C.label(`${v > 0 ? '' : neg}未滿 ${(unit / 2).toLocaleString('en-US')} 元`) : C.money(roundTo(v, unit), v));
// 客戶月收入、業務員虧損：保留約 2 位有效數字、最少千元（1,145,000 → 1,100,000；97,500 → 98,000）。
// 只取整到千元時，單一料號＋多個月份可以把各月區間取交集推回精確單價（V2 第 4 輪）；有效位數固定後區間隨金額變寬，交集推不回去。
export const sigUnit = (v) => Math.max(RULES.custRound, 10 ** (Math.floor(Math.log10(Math.max(Math.abs(v), 1))) - 1));
// 取整單位再不小於「相關明細最高單價」往上取的 10 的次方（V2 第 5 輪）：每格代表的區間寬度 ≥ 任何單價，區間裡一定有每個單價的倍數，
// 「多月份區間交集」「總額減其他客戶」都夾不出單價。四份資料檔最高單價 717 元 → 單位仍是千元，不受影響。
export const priceFloor = (maxUnit) => (maxUnit > 0 ? 10 ** Math.ceil(Math.log10(maxUnit)) : 0);
const sigMoney = (v, neg, maxUnit = 0) => roundedMoney(v, Math.max(sigUnit(v), priceFloor(maxUnit)), neg);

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

/**
 * 毛利異常在交接包裡怎麼呈現（畫面與交接包共用）：
 * - 當月樣本少 → 不列代號，只計入「另有 N 筆」（寫出規則或「否」都會透露被隱藏毛利率的範圍）
 * - 「較前月降」只有在前月也不是樣本少時才寫（否則透露被隱藏的前月毛利率至少高 5 個百分點）
 * @returns {{ listed: boolean, rules: string[] }}
 */
export function handoffFlagView(report, f) {
  const e = report.byEntity.get(f.ubn);
  const isSmall = (c) => !c || c.effective < RULES.minSample;
  const i = report.months.indexOf(f.month);
  if (isSmall(e?.m[f.month])) return { listed: false, rules: [] };
  const prevSmall = i <= 0 || isSmall(e.m[report.months[i - 1]]);
  const rules = [!prevSmall && f.why.some((w) => w.startsWith('較前月')) && RULE_LABEL.drop, f.margin < 0 && RULE_LABEL.neg].filter(Boolean);
  return { listed: rules.length > 0, rules };
}

const RULE_LABEL = { drop: `較前月降 ≥${RULES.marginDropPp} 個百分點`, neg: '當月毛利率為負' };

/**
 * 組出交接包的結構化表格（尚未自檢）。
 */
export function buildHandoffTables(report, pseudo, pendingList) {
  const { months, total, byEntity, flags, overdue, belowCost } = report;
  const code = (ubn) => pseudo.customerByUbn.get(ubn);
  const isSmall = (c) => !c || c.effective < RULES.minSample;
  const views = flags.map((f) => ({ f, ...handoffFlagView(report, f) }));
  const flagSet = new Set(views.filter((v) => v.listed).map((v) => `${v.f.ubn}|${v.f.month}`));
  const unlistedSet = new Set(views.filter((v) => !v.listed).map((v) => `${v.f.ubn}|${v.f.month}`));
  const tables = [];

  // 取整單位：預設萬元。只有取整到萬元會讓某月收入或毛利變成 0 元（實際不是 0）時，才改千元，避免「毛利 0 元、毛利率 16.7%」的矛盾。
  // 不再往下到百元：差值保護（總額 − 其他客戶）會變太弱。千元仍變 0 的極小檔，該格改寫「未滿 500 元」。
  const zeroes = (unit) => months.some((k) => [total[k].rev, total[k].rev - total[k].cost].some((v) => v !== 0 && roundTo(v, unit) === 0));
  const totalUnit = zeroes(RULES.totalRound) ? RULES.totalRoundSmall : RULES.totalRound;
  const totalMoney = (v, neg, maxUnit = 0) => roundedMoney(v, Math.max(totalUnit, priceFloor(maxUnit)), neg);
  tables.push({
    title: `全公司逐月（金額四捨五入到${totalUnit === 10000 ? '萬' : '千'}元，且不小於當月最高單價的位數）`,
    head: ['月份', '收入', '毛利', '毛利率', '較前月（百分點）'],
    // 較前月：只是比率差、不涉及金額；給 AI 現成數字，避免它自行相減（ChatGPT 實測時自行算出「提升 1.2 個百分點」）
    rows: months.map((k, i) => {
      const t = total[k];
      const prev = i > 0 ? total[months[i - 1]] : null;
      // 用顯示到小數一位的毛利率相減，讓讀者自己驗算得到同一個數字（25.5% → 24.6% 顯示 −0.9，不會出現 −0.8）
      const r1 = (m) => Math.round(m * 1000) / 10;
      const pp = prev && t.margin !== null && prev.margin !== null ? r1(t.margin) - r1(prev.margin) : null;
      return [C.month(k), totalMoney(t.rev, '負值，', t.maxUnit), totalMoney(t.rev - t.cost, '虧損', t.maxUnit), C.pct(t.margin), C.pp(pp)];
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
      // 客戶月收入泛化（2 位有效數字、最少千元）：精確金額會被「各月最大公因數」「月份相減」反推出單價（聚焦 V2 第 2、3 輪），只取整到千元又被「多月份區間交集」推回（第 4 輪）
      const rev = sigMoney(c.rev, '負值，', c.maxUnit);
      const mg = C.pct(c.margin);
      if (small) { rev.hidden = HIDE; mg.hidden = HIDE; }
      const pp = C.pp(small || prevSmall ? null : c.changePp);
      // 樣本少的月份、以及因前月樣本少而不列出的異常，異常欄一律「—」：寫「是」或「否」都會透露被隱藏毛利率的範圍，或和本機報表矛盾
      const row = [C.code(code(e.ubn)), C.month(k), rev, mg, pp, small || unlistedSet.has(`${e.ubn}|${k}`) ? C.label('—') : C.flag(flagSet.has(`${e.ubn}|${k}`))];
      row.meta = { rev: c.rev, margin: c.margin, small };
      custRows.push(row);
    });
  }
  tables.push({ title: '各客戶逐月（收入取 2 位有效數字、最少到千元，且不小於當月最高單價的位數；樣本少＝有效筆數少於 3）', head: ['客戶代號', '月份', '收入', '毛利率', '較前月（百分點）', '毛利異常'], rows: custRows });

  tables.push({
    title: '毛利異常清單',
    head: ['客戶代號', '月份', '觸發規則'],
    // 只列不會透露被隱藏數字的異常（見 handoffFlagView）；其餘只在合計列給筆數
    rows: views.filter((v) => v.listed).map(({ f, rules }) => [C.code(code(f.ubn)), C.month(f.month), C.label(rules.join('；'))])
      .sort((a, b) => a[0].v.localeCompare(b[0].v) || a[1].v.localeCompare(b[1].v)),
  });

  tables.push({
    title: '逾期清單（依最長逾期天數排序；筆數以訂單計；金額四捨五入到千元，且不小於最高單價的位數）',
    head: ['客戶代號', '逾期筆數（訂單）', '逾期金額', '最長逾期天數'],
    // 依天數排序（V2 第 5 輪：依金額排序時，被隱藏的金額會被上下兩列夾出範圍）
    rows: [...overdue.values()].sort((a, b) => b.maxDays - a.maxDays || code(a.ubn).localeCompare(code(b.ubn))).map((o) => {
      const amt = roundedMoney(o.amount, Math.max(RULES.overdueRound, priceFloor(o.maxUnit)));
      if (o.lines < RULES.minSample) amt.hidden = HIDE;
      return [C.code(code(o.ubn)), C.count(o.orders.size), amt, C.days(o.maxDays)];
    }),
  });

  const bcCust = new Map();
  const bcRep = new Map();
  for (const b of belowCost) {
    bcCust.set(b.rec.ubn, (bcCust.get(b.rec.ubn) || 0) + 1);
    const r = bcRep.get(b.rec.rep) || { n: 0, loss: 0, maxUnit: 0 };
    r.n++; r.loss += b.loss; r.maxUnit = Math.max(r.maxUnit, b.rec.cost - b.rec.price); bcRep.set(b.rec.rep, r);
  }
  tables.push({
    title: '低於成本出貨：依客戶（只給筆數，以明細列計）',
    head: ['客戶代號', '筆數'],
    rows: [...bcCust.entries()].sort((a, b) => b[1] - a[1] || code(a[0]).localeCompare(code(b[0]))).map(([u, n]) => [C.code(code(u)), C.count(n)]),
  });
  tables.push({
    title: '低於成本出貨：依業務員（虧損合計＝數量×(單位成本−單價)，取 2 位有效數字、最少到千元，且不小於最高單位虧損的位數）',
    head: ['業務代號', '筆數', '虧損合計'],
    // 依代號排序（V2 第 6 輪：依虧損金額排序時，被隱藏的金額會被上下兩列夾出範圍，和逾期清單同理）
    rows: [...bcRep.entries()].sort((a, b) => pseudo.repByName.get(a[0]).localeCompare(pseudo.repByName.get(b[0]))).map(([rep, r]) => {
      const loss = sigMoney(r.loss, '虧損', r.maxUnit); // 同理泛化（V2 第 3 輪：三個業務員虧損的最大公因數＝單位虧損）
      if (r.n < RULES.minSample) loss.hidden = HIDE;
      return [C.code(pseudo.repByName.get(rep)), C.count(r.n), loss];
    }),
  });

  // 合計列：只放筆數（計數不涉及金額，不會洩露價格），讓 AI 不必自行加總（Claude.ai 實測時自行加總出「13 筆」）。
  // 金額不給合計：逾期與虧損的合計減掉看得到的各列，就能算回被隱藏的小樣本金額。
  const T = (...cells) => cells;
  const sum = (rows, col) => rows.reduce((n, r) => n + (r[col].t === 'count' ? r[col].v : 0), 0);
  const nUnlisted = flags.length - tables[2].rows.length;
  tables[2].rows.push(T(C.label('合計'), C.label('—'), C.label(nUnlisted
    ? `列出 ${tables[2].rows.length} 筆；另有 ${nUnlisted} 筆因當月或前月樣本少，不列代號，請在本機報表確認`
    : `${tables[2].rows.length} 筆`)));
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
 * @returns {{ blocked: boolean, textHits: number, moneyHidden: number }}
 */
export function leakCheck(tables, raw) {
  const priceSet = new Set(raw.prices.map((p) => Math.round(p * 100)));
  const isPrice = (n) => priceSet.has(Math.round(n * 100));
  // 除法反推：交接包另有筆數欄（低於成本筆數、逾期訂單數…），金額 ÷ 筆數 若剛好整除成某個單價／成本／單位虧損，就可能還原原值
  // （聚焦 V2：收入 2,811 ÷ 低於成本 3 筆 ＝ 單價 937）。
  const dividesBy = (v, n) => { const cents = Math.abs(v) * 100; return cents % n === 0 && priceSet.has(cents / n); };
  // 讀者能拿來除的，只有「看得到、且能連到同一個代號」的筆數：同一列的筆數，以及其他表同一代號的筆數
  // （例：C010 收入 ÷ 低於成本表 C010 的 3 筆）。舊版不論是否看得到，一律試 ÷2～÷50，
  // 獨立盲測檔 B 約 1/3 的金額被誤擋（業務員虧損 4,034 ÷ 10 剛好等於某單價，但那列顯示的是 7 筆）。
  const countsByCode = new Map();
  for (const tb of tables) for (const row of tb.rows) {
    const cd = row.find((x) => x.t === 'code');
    if (!cd) continue;
    const set = countsByCode.get(cd.v) || new Set();
    for (const x of row) if (x.t === 'count' && !x.hidden && x.v > 1) set.add(x.v);
    countsByCode.set(cd.v, set);
  }
  // 客戶月收入與業務員虧損已泛化（2 位有效數字、最少千元），「各月最大公因數」「÷3～5」這類精確反推失效，不再逐一偵測（逐條補偵測規則會一直被構造出新繞法）
  let moneyHidden = 0;

  for (const tb of tables) {
    for (const row of tb.rows) {
      // 1. 顯示出來的金額：數值相等比對
      for (const c of row) {
        // 比對「實際顯示的數字」（取整到元之後），也比對原值（V2：12,344.7 顯示成 12,345 剛好等於單價）
        if (c.t !== 'money' || c.hidden) continue;
        // 除數＝同一列顯示的筆數＋其他表同一代號的筆數（聚焦 V2 第 4 輪：1000、1000、1002 三列 → 顯示 3,000 ÷ 3 筆 ＝ 1,000）
        const cd = row.find((x) => x.t === 'code');
        const divisors = new Set(cd ? countsByCode.get(cd.v) : []);
        for (const x of row) if (x.t === 'count' && !x.hidden && x.v > 1) divisors.add(x.v);
        const leaks = isPrice(Math.round(c.v)) || isPrice(c.v)
          || [...divisors].some((n) => dividesBy(Math.round(c.v), n));
        if (leaks) { c.hidden = SELF_HIDE; moneyHidden++; }
      }
      // 收入 × 毛利率推成本：收入已取整（最少千元），推算誤差至少 ±500 × (1 − 毛利率)，不會精確還原，不再另做檢查（V2 第 4 輪確認原檢查已不會觸發）。
    }
  }

  // 3. 文字值：只比對「會放文字的資料格」＝代號格。月份、數字、判定格的格式由程式固定，不可能含原始文字；
  //    比對它們只會誤擋（V2：備註「延至 2026-09 補單」撞到月份 2026-09）
  // 逐格比對（不把各格串起來，避免格與格的交界拼出原始值而誤擋）
  const codeCells = tables.flatMap((tb) => tb.rows.flatMap((row) => row.filter((c) => c.t === 'code').map(show)));
  const textHits = raw.texts.filter((v) => codeCells.some((cell) => cell.includes(v))).length;
  return { blocked: textHits > 0, textHits, moneyHidden };
}

export const PROMPT = `你是協助中小企業管理部的月結分析助理。以下是本月 ERP 月結的「去識別化彙總」，客戶以 C 開頭代號、業務員以 S 開頭代號表示。
請寫一份給老闆看的月結摘要（300 字以內）與 3 項下一步建議。規則：
1. 只能使用代號，不要猜測或編造任何真實身分。
2. 只能引用下方資料中的數字，不要自行重算或推估；資料寫「不提供」的地方就說「資料不足」。
3. 措辭中性，不指責個人；建議要具體到「做什麼」。只有在資料中直接對應到某個代號時才指名（例如低於成本依業務員代號）；資料沒有提供負責人的事項，寫「由管理部指派」，不要自行推定負責人。
4. 資料寫「樣本少」代表交易筆數太少，不要據此下結論；毛利異常清單若寫「另有 N 筆因當月或前月樣本少」，只要提醒經理在本機報表確認，不要猜是哪些客戶。
5. 代號要原樣照抄（例如 C005、S02），不要加空格、連字號或改寫，否則還原時對不回真實名稱。
6. 只描述資料呈現的現象與數字，不推測原因；異常請寫成「需確認原因」。`;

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
