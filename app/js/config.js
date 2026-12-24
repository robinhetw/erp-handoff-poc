// 欄位對應與判定參數。換客戶時，先改這裡（欄名、門檻），其他模組不用動。

export const COLUMNS = [
  { key: 'date', label: '單據日期' },
  { key: 'orderNo', label: '訂單單號' },
  { key: 'code', label: '客戶代號' },
  { key: 'name', label: '客戶名稱' },
  { key: 'ubn', label: '統一編號' },
  { key: 'contact', label: '聯絡人' },
  { key: 'phone', label: '聯絡電話' },
  { key: 'email', label: 'Email' },
  { key: 'address', label: '送貨地址' },
  { key: 'rep', label: '業務員' },
  { key: 'sku', label: '品號' },
  { key: 'pname', label: '品名' },
  { key: 'qty', label: '數量' },
  { key: 'unit', label: '單位' },
  { key: 'price', label: '單價' },
  { key: 'cost', label: '單位成本' },
  { key: 'amount', label: '未稅金額' },
  { key: 'due', label: '帳款到期日' },
  { key: 'paid', label: '收款日期' },
  { key: 'note', label: '備註' },
];

export const RULES = {
  marginDropPp: 5,        // 毛利異常：較前月下降 ≥ 5 個百分點
  minSample: 3,           // 交接包小樣本門檻：有效筆數 < 3 不給金額
  totalRound: 10000,      // 全公司金額取整到萬元
  totalRoundSmall: 1000,  // 取整到萬元會讓某月收入或毛利變 0 元時，改取整到千元
  overdueRound: 1000,     // 逾期金額取整到千元
  custRound: 1000,        // 客戶月收入、業務員虧損：2 位有效數字、最少取整到千元（泛化，防止精確反推單價）
};

// 外洩自檢要比對的文字欄位（原始值）
export const TEXT_FIELDS_FOR_LEAK = ['name', 'ubn', 'code', 'contact', 'phone', 'email', 'address', 'rep', 'orderNo', 'sku', 'pname'];
