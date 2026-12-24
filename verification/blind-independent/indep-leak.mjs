// 獨立檢查（只讀交接包文字＋原始 CSV，不 import 網站程式）：每個金額格 ÷ 同代號看得到的筆數、÷3～5（樣本少門檻），
// 以及同代號各月收入兩兩最大公因數 ÷1～10，是否等於任何單價／成本／單位虧損。另列出「任意 2～50 可整除」的格數供參考（讀者不知道除數，不算可反推）。
import fs from 'node:fs';
const [csvPath, handoffPath] = process.argv.slice(2);
const txt = fs.readFileSync(csvPath,'utf8').replace(/^\uFEFF/,'');
// 簡易 CSV（含引號）
const rows=[];let cur=[''],q=false,row=[];let f='';
for (let i=0;i<txt.length;i++){const ch=txt[i];
 if(q){ if(ch==='"'){ if(txt[i+1]==='"'){f+='"';i++;} else q=false;} else f+=ch; }
 else if(ch==='"') q=true; else if(ch===','){row.push(f);f='';} else if(ch==='\n'){row.push(f.replace(/\r$/,''));rows.push(row);row=[];f='';} else f+=ch;}
if(f||row.length){row.push(f);rows.push(row);}
const H=rows[0];const ix=(n)=>H.indexOf(n);
const num=(s)=>{s=String(s||'').replace(/[０-９]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xFEE0)).replace(/[,\s元]/g,'').replace('－','-');return s===''?null:Number(s)};
const prices=new Set();
for(const r of rows.slice(1)){const p=num(r[ix('單價')]),c=num(r[ix('單位成本')]),a=num(r[ix('未稅金額')]),qq=num(r[ix('數量')]);
 const pp=p ?? (a!=null&&qq?a/qq:null);
 for(const v of [p,pp,c,(c!=null&&pp!=null)?c-pp:null]) if(v!=null&&isFinite(v)&&v>0) prices.add(Math.round(v*100));}
const h=fs.readFileSync(handoffPath,'utf8');
const lines=h.split('\n');
const countsByCode=new Map();
let section='';
for(const l of lines){ if(l.startsWith('[')) section=l; const m=l.match(/^([CS]X?\d+) \| (.*)$/); if(!m) continue;
  const cells=m[2].split(' | '); const s=countsByCode.get(m[1])||new Set();
  for(const c of cells) if(/^\d+$/.test(c)&&+c>1) s.add(+c); countsByCode.set(m[1],s);}
let linkedHits=0, anyHits=0, cellsN=0; const ex=[]; const revByCode=new Map(); let inCust=false;
for(const l of lines){ if(l.startsWith('[')) inCust=l.startsWith('[各客戶逐月'); const m=l.match(/^([CS]X?\d+) \| (.*)$/); if(!m) continue;
  for(const c of m[2].split(' | ')){const mm=c.match(/^(-?[\d,]+) 元$/); if(!mm) continue; cellsN++;
    const v=Math.abs(+mm[1].replace(/,/g,''))*100;
    if(prices.has(v)) { linkedHits++; ex.push('相等 '+l); }
    const divs=new Set(countsByCode.get(m[1])); if(inCust){[3,4,5].forEach(n=>divs.add(n)); (revByCode.get(m[1])||revByCode.set(m[1],[]).get(m[1])).push(v/100);}
    for(const n of divs) if(v%n===0&&prices.has(v/n)){linkedHits++;ex.push(`÷${n} `+l);}
    for(let n=2;n<=50;n++) if(v%n===0&&prices.has(v/n)){anyHits++;break;}}}
const g=(a,b)=>b?g(b,a%b):a; let gcdHits=0;
for(const [cd,l] of revByCode) for(let a=0;a<l.length;a++) for(let b=a+1;b<l.length;b++){const gg=g(l[a],l[b]); for(let d=1;d<=10;d++) if(gg/d>=100&&prices.has(Math.round(gg/d*100))){gcdHits++;ex.push(`gcd ${cd} ${gg}/${d}`);}}
console.log(JSON.stringify({最大公因數可反推:gcdHits,金額格:cellsN, 連得到的筆數可反推:linkedHits, 任意除數可整除:anyHits, ex:ex.slice(0,5)}));
