/**
 * V1 階段 0：範圍界定（A1）與資料處理設計表（A2）的結構檢查。
 * 只檢查「有沒有寫到」題目與評分表要求的元素；寫得好不好交給 V2。
 */
'use strict';
const FIELDS = ['單據日期', '訂單單號', '客戶代號', '客戶名稱', '統一編號', '聯絡人', '聯絡電話', 'Email', '送貨地址', '業務員',
  '品號', '品名', '數量', '單位', '單價', '單位成本', '未稅金額', '帳款到期日', '收款日期', '備註'];

exports.run = async (ctx) => {
  // ---- A1 範圍界定 ----
  const scope = ctx.read('docs/01-scope.md');
  ctx.check('A1 有「做什麼」段落', /這次 POC 做什麼/.test(scope));
  ctx.check('A1 有「刻意不做」與理由表', /刻意不做/.test(scope) && /\| 不做 \| 理由 \|/.test(scope));
  ctx.check('A1 有「為什麼下週就夠」', /為什麼這個範圍下週就夠/.test(scope));
  ctx.check('A1 點出真正要說服的人', /真正要說服的人/.test(scope) && /老闆/.test(scope));
  ctx.check('A1 回應經理三個原始問題', ['毛利', '帳款', '成本'].every((k) => scope.includes(k)));
  ctx.check('A1 涵蓋四項報表要求', ['毛利異常', '逐月毛利率', '逾期', '低於成本'].every((k) => scope.includes(k)));
  ctx.check('A1 提到待處理清單（不靜默補零）', /待處理/.test(scope));
  ctx.check('A1 文件沒有殘留「待拍板」', !/待拍板/.test(scope));

  // ---- A2 資料處理設計 ----
  const dh = ctx.read('docs/02-data-handling.md');
  const tableRows = dh.split('\n').filter((l) => /^\| \d+ \|/.test(l));
  ctx.check('A2 逐欄表共 20 列', tableRows.length === 20, `實際 ${tableRows.length} 列`);
  for (const [i, f] of FIELDS.entries()) {
    const row = tableRows.find((l) => l.startsWith(`| ${i + 1} | ${f} |`));
    const cells = row ? row.split('|').map((s) => s.trim()) : [];
    // cells: ['', '#', '欄位', '處理', '交接包', '理由', '']
    const ok = row && cells[3] && cells[4] && cells[5];
    ctx.check(`A2 欄位 ${i + 1} ${f}：處理、交接包、理由都有寫`, !!ok);
  }
  ctx.check('A2 沒有殘留「待拍板」', !/🔸|待拍板\*\*/.test(dh));
  ctx.check('A2 依統一編號合併法人', /統一編號為合併鍵|以統一編號/.test(dh));
  ctx.check('A2 價格只在瀏覽器計算', /只在瀏覽器計算/.test(dh));
  ctx.check('A2 備註處理有說明', tableRows.some((l) => l.includes('| 備註 |') && /刪除/.test(l)));
  ctx.check('A2 提到準識別資訊', /準識別/.test(dh));
  const risks = (dh.split('## 殘餘風險')[1] || '').split('\n').filter((l) => /^\d+\. /.test(l));
  ctx.check('A2 殘餘風險至少 3 項', risks.length >= 3, `實際 ${risks.length} 項`);
  ctx.check('A2 假名代號設計有寫對照表存放位置', /分頁記憶體/.test(dh));

  // ---- 第 1 輪 V2 審查後新增（防止回歸） ----
  ctx.check('A1 寫明基準日可在畫面上修改', /基準日/.test(scope) && /可以在畫面上修改/.test(scope));
  ctx.check('A1 寫明毛利異常判定規則', /毛利異常/.test(scope) && /判定規則/.test(scope) && !/判定規則：🔸/.test(scope));
  ctx.check('A1 不使用性別代名詞稱呼經理、老闆', !/(經理|老闆)[^。\n]{0,12}[他她]/.test(scope) && !/讓[他她]/.test(scope));
  ctx.check('A2 有清洗規則表', /## 清洗規則/.test(dh));
  for (const k of ['BOM', '民國年', '全形', '前導零', '檢查碼不通過', '單價空白', '統編空白']) {
    ctx.check(`A2 清洗規則涵蓋：${k}`, (dh.split('## 清洗規則')[1] || '').split('## ')[0].includes(k));
  }
  ctx.check('A2 有交接包內容清單（含基準日、提示詞）', /## 交接包內容清單/.test(dh) && /基準日/.test(dh) && /提示詞/.test(dh));
  ctx.check('A2 定義同統編多名稱的還原顯示規則', /多種名稱寫法/.test(dh));
  ctx.check('A2 定義同代號對到不同統編的處理', /同一客戶代號對到不同統編/.test(dh));
  ctx.check('A2 有準識別組合分析表', /## 準識別資訊分析/.test(dh));
  ctx.check('A2 有處理「單筆可反推價格」的規則', /單筆/.test(dh) && !/🔸\*\*待拍板\*\*（見決策 C）/.test(dh));

  // ---- 第 2 輪 V2 審查後新增 ----
  ctx.check('A2 差值保護：全公司金額取整到萬元', /四捨五入到萬元/.test(dh));
  ctx.check('A2 差值保護：小樣本不給毛利率', /毛利率也不給|也不給毛利率/.test(dh));
  ctx.check('A2 差值保護：虧損只依業務員彙總', /虧損合計\*\*只依業務員代號\*\*/.test(dh));
  const selfCheck = (dh.split('**外洩自檢**')[1] || '').split('\n- **決策')[0]; // 以段落標題定位（初版用第幾個「外洩自檢」定位，文件新增段落後失準）
  ctx.check('A2 外洩自檢涵蓋聯絡人與業務員姓名', /聯絡人/.test(selfCheck) && /業務員姓名/.test(selfCheck));
  ctx.check('A2 外洩自檢定義價格以數值相等比對（非子字串）', /數值相等/.test(dh) && /不做子字串比對/.test(dh));
  ctx.check('A2 代號編號不受基準日影響', /不會重新編號/.test(dh));
  ctx.check('A2 必要欄位包含數量', /必要計算欄位（[^）]*數量/.test(dh));
  ctx.check('A2 寫明逾期只計正數應收、收款晚於基準日視為未收', /正數應收/.test(dh) && /晚於基準日/.test(dh));
  ctx.check('A2 寫明逾期筆數計算單位（決策 F）', /決策 F/.test(dh));
  ctx.check('A2 寫明待處理列不納入全公司總額', /不納入任何計算與彙總/.test(dh));
  ctx.check('A2 定義前月不適用時的下降判定', /第一個月、或前月收入/.test(dh));
  ctx.check('A2 退貨不算低於成本', /退貨列（數量為負）不算/.test(dh));
  ctx.check('A1 與 A2 不互相矛盾（不再宣稱交接包只有百分比）', !/只有 C001、C002 和百分比/.test(scope));

  // ---- 第 3 輪 V2 審查後新增 ----
  ctx.check('A2 自檢的價格比對只看「元」金額欄位', /只檢查交接包裡標示為「元」的金額欄位/.test(dh));
  ctx.check('A2 自檢價格命中只遮該格、不擋整份（避免公開網址跑不完）', /只把那一格改成/.test(dh));
  ctx.check('A2 代號避開原始值', /代號避開原始值/.test(dh));
  ctx.check('A2 較前月變化在小樣本時不給', /只在當月與前月都不是小樣本時才給/.test(dh));
  ctx.check('A2 有效筆數扣除退貨列', /有效筆數 = 出貨列數 − 退貨列數/.test(dh));
  ctx.check('A2 逾期金額取整到千元（決策 G）', /逾期金額（\*\*四捨五入到千元\*\*）/.test(dh) && /決策 G/.test(dh));
  ctx.check('A2 低於成本定義：單價（含回推）< 單位成本、以明細列計', /單價（空白時用回推值）< 單位成本/.test(dh) && /以\*\*明細列\*\*計/.test(dh));
  // 聚焦 V2 後規則由「完整值 ≥ 2」改為「≥ 4 且非 6 位以下純數字」（避免 001 ⊂ C001 誤擋）
  ctx.check('A2 文字比對長度規則寫清楚（完整值 ≥ 4、備註片段 ≥ 4）', /長度 ≥ 4、且不是 6 位以下純數字/.test(dh) && /長度 ≥ 4 的片段/.test(dh) && !/長度 ≥ 2 的完整值/.test(dh));
  const items = (dh.split('## 交接包內容清單')[1] || '').split('\n\n')[0].split('\n').filter((l) => /^\d+\. /.test(l)).map((l) => +l.split('.')[0]);
  ctx.check('A2 交接包清單編號連續 1–8', items.join(',') === '1,2,3,4,5,6,7,8', items.join(','));

  // ---- 聚焦 V2 後新增 ----
  ctx.check('A2 自檢只比對資料區、不比對固定提示詞', /只比對交接包的\*\*資料區\*\*/.test(dh));
  ctx.check('A2 短原始值（<4 或 6 位以下純數字）不做文字比對，並列為殘餘風險', /長度 ≥ 4、且不是 6 位以下純數字/.test(dh) && /短原始值不在自檢範圍/.test(dh));
  ctx.check('A2 隱含值檢查（推算成本、毛利也比對）', /隱含值檢查/.test(dh));
  ctx.check('A2 每客戶不給毛利金額（只給收入與毛利率）', /不給毛利金額/.test(dh) && !/各代號月收入、毛利、虧損合計/.test(dh));
  ctx.check('A2 逾期金額少於 3 列也隱藏', /逾期的正數明細\*\*少於 3 列\*\*就不給金額/.test(dh));
  ctx.check('A2 金額一律完整數字加「元」', /完整數字加「元」/.test(dh));
  ctx.check('A2 寫明取整不是萬靈丹（整千、整萬單價）', /取整不是萬靈丹/.test(dh));
  for (const k of ['數量為 0 但單價有值', '未稅金額 ≠ 數量×單價', '到期日空白', '同一張單正負列混合']) ctx.check(`A2 口徑已定義：${k}`, dh.includes(k));
  ctx.check('A2 代號避開原始值含「互為子字串」', /互為子字串/.test(dh));
};
