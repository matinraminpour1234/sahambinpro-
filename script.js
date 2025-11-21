// سهام‌بین PRO — سطح 2 (EMA/MACD/RSI/ATR + Volume Surge)
// توجه: برای استفاده از API واقعی، CONFIG.apiUrl را با الگوی {symbol},{from},{to} پر کن.
// در غیر این صورت دادهٔ شبیه‌سازی استفاده خواهد شد.

(() => {
  const CONFIG = { apiUrl: "", apiKey: "" };

  // ===== UTILS =====
  function $(id){ return document.getElementById(id); }
  function fmtDate(d){ const yy=d.getFullYear(); const mm=String(d.getMonth()+1).padStart(2,"0"); const dd=String(d.getDate()).padStart(2,"0"); return `${yy}-${mm}-${dd}`; }
  function latest(arr){ return arr && arr.length ? arr[arr.length-1] : null; }
  function clamp(v,min,max){ return Math.max(min, Math.min(max, v)); }

  // ===== UI =====
  const symbolsInput = $("symbolsInput");
  const fromDateInput = $("fromDate");
  const toDateInput = $("toDate");
  const apiUrlInput = $("apiUrl");
  const apiKeyInput = $("apiKey");
  const loadBtn = $("loadBtn");
  const simulateBtn = $("simulateBtn");
  const tpPercentInput = $("tpPercent");
  const slPercentInput = $("slPercent");
  const statusTitle = $("statusTitle");
  const statusMsg = $("statusMsg");
  const resultsTableBody = document.querySelector("#resultsTable tbody");
  const symbolDetails = $("symbolDetails");
  const analysisReason = $("analysisReason");
  const downloadReport = $("downloadReport");
  const capitalPerSymbolInput = $("capitalPerSymbol");

  // default dates
  const today = new Date();
  const prior = new Date(); prior.setDate(today.getDate()-120);
  fromDateInput.value = fmtDate(prior);
  toDateInput.value = fmtDate(today);

  // Chart
  let priceChart = null;

  // ===== DATA FETCH =====
  async function fetchHistorical(symbol, from, to){
    const apiUrlUI = apiUrlInput.value.trim() || CONFIG.apiUrl;
    const apiKeyUI = apiKeyInput.value.trim() || CONFIG.apiKey;
    if(apiUrlUI){
      const url = apiUrlUI.replace("{symbol}", encodeURIComponent(symbol))
                          .replace("{from}", encodeURIComponent(from))
                          .replace("{to}", encodeURIComponent(to));
      const headers = {};
      if(apiKeyUI) headers["Authorization"] = `Bearer ${apiKeyUI}`;
      const res = await fetch(url, { headers });
      if(!res.ok) throw new Error("خطا در دریافت از API: " + res.status);
      const json = await res.json();
      // try common shapes
      let arr = json;
      if(json.data) arr = json.data;
      if(json.historical) arr = json.historical;
      return arr.map(r => ({
        date: r.date || r.time || r.t,
        open: Number(r.open || r.o || 0),
        high: Number(r.high || r.h || 0),
        low: Number(r.low || r.l || 0),
        close: Number(r.close || r.c || 0),
        volume: Number(r.volume || r.v || 0)
      })).sort((a,b)=> a.date.localeCompare(b.date));
    }
    return generateMockHistory();
  }

  function generateMockHistory(days=180, startPrice=10000){
    const arr=[];
    let p=startPrice;
    for(let i=days-1;i>=0;i--){
      const d=new Date(); d.setDate(d.getDate()-i);
      const change=(Math.random()-0.48)*0.04;
      const open=p;
      p=Math.max(50, p*(1+change));
      const close=Math.round(p);
      const high=Math.max(open,close)*(1+Math.random()*0.02);
      const low=Math.min(open,close)*(1-Math.random()*0.02);
      const vol=Math.round(1000 + Math.random()*8000);
      arr.push({date:fmtDate(d), open, high, low, close, volume:vol});
    }
    return arr;
  }

  // ===== INDICATORS =====
  function SMA(values, period){ const out=[]; let sum=0; for(let i=0;i<values.length;i++){ sum += values[i]; if(i>=period) sum -= values[i-period]; out.push(i>=period-1 ? sum/period : null); } return out; }
  function EMA(values, period){
    const out=[]; const k = 2/(period+1); let prev = null;
    for(let i=0;i<values.length;i++){
      const v = values[i];
      if(prev==null){ prev = v; out.push(prev); }
      else { prev = v * k + prev * (1-k); out.push(prev); }
    }
    return out;
  }
  function RSI(values, period=14){
    const out=[]; let gain=0, loss=0;
    for(let i=0;i<values.length;i++){
      if(i===0){ out.push(null); continue; }
      const change = values[i] - values[i-1];
      gain += Math.max(0, change);
      loss += Math.max(0, -change);
      if(i >= period){
        if(i>period){ // rolling
          const prevChange = values[i-period] ? (values[i-period+1]-values[i-period]) : 0;
          gain -= Math.max(0, prevChange);
          loss -= Math.max(0, -prevChange);
        }
        const avgGain = gain / period;
        const avgLoss = loss / period;
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        const rsi = 100 - (100 / (1 + rs));
        out.push(rsi);
      } else out.push(null);
    }
    return out;
  }
  function MACD(values, fast=12, slow=26, signal=9){
    const emaFast = EMA(values, fast);
    const emaSlow = EMA(values, slow);
    const macd = emaFast.map((v,i)=> (v - emaSlow[i]) );
    const signalLine = EMA(macd.map(v=> v ?? 0), signal);
    const hist = macd.map((v,i)=> v - signalLine[i]);
    return { macd, signalLine, hist };
  }
  function ATR(data, period=14){
    const out=[]; let prevClose=null;
    for(let i=0;i<data.length;i++){
      const {high, low, close} = data[i];
      if(prevClose==null){ out.push(null); prevClose = close; continue; }
      const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
      out.push(tr);
      prevClose = close;
    }
    // smooth ATR with SMA of TR
    return SMA(out.map(v=> v==null?0:v), period);
  }

  // ===== SIGNAL GENERATION (RULES سطح 2) =====
  function generateSignal(symbol, history, params){
    const closes = history.map(d=>d.close);
    const vols = history.map(d=>d.volume);
    const ema20 = EMA(closes, 20);
    const ema50 = EMA(closes, 50);
    const rsi = RSI(closes, 14);
    const macdObj = MACD(closes, 12, 26, 9);
    const atr = ATR(history, 14);

    const lastIdx = history.length - 1;
    const last = history[lastIdx];
    if(!last) return { signal: "no-data" };

    const curEMA20 = ema20[lastIdx];
    const curEMA50 = ema50[lastIdx];
    const curRSI = rsi[lastIdx];
    const curMACDHist = macdObj.hist[lastIdx];
    const curATR = atr[lastIdx] || 0;
    const avgVol = Math.round(SMA(vols, 20).slice(-1)[0] || (vols.reduce((a,b)=>a+b,0)/vols.length || 1));
    const volSurge = avgVol ? (last.volume / avgVol) : 1;

    // Decision rules (قواعد ساده و منطقی سطح ۲)
    let decision = "نگهداری";
    let reason = [];
    let entry = last.close;
    const tpPct = Number(params.tpPercent) / 100;
    const slPct = Number(params.slPercent) / 100;
    let tp = Math.round(entry * (1 + tpPct));
    let sl = Math.round(entry * (1 - slPct));

    // Buy conditions
    const bullishEMA = curEMA20 > curEMA50;
    const macdPos = curMACDHist > 0;
    const rsiOk = curRSI != null && curRSI > 40 && curRSI < 70;
    const volumeBoost = volSurge >= 1.3;

    // Sell conditions
    const bearishEMA = curEMA20 < curEMA50;
    const macdNeg = curMACDHist < 0;
    const rsiHigh = curRSI != null && curRSI > 75;

    // Strength / risk estimate using ATR/price
    const volatilityRatio = curATR / entry; // higher -> more volatile -> higher risk
    let riskLevel = "متوسط";
    if(volatilityRatio < 0.015) riskLevel = "کم";
    else if(volatilityRatio > 0.035) riskLevel = "بالا";

    // Compose rules
    if(bullishEMA && macdPos && (rsiOk || volumeBoost)){
      decision = "خرید";
      reason.push("EMA20 بالاتر از EMA50 (روند صعودی)");
      if(macdPos) reason.push("MACD مثبت (شتاب صعود)");
      if(volumeBoost) reason.push("افزایش حجم نسبت به میانگین (Volume Surge)");
      if(curRSI!=null) reason.push("RSI: " + Math.round(curRSI));
      // tighten/loosen TP/SL based on volatility
      if(volatilityRatio > 0.03){ tp = Math.round(entry * 1.10); sl = Math.round(entry * 0.05 + entry * 0.98); }
    } else if(bearishEMA && macdNeg && (rsiHigh || volSurge < 0.7)){
      decision = "فروش";
      reason.push("EMA20 پایین‌تر از EMA50 (روند نزولی)");
      if(macdNeg) reason.push("MACD منفی (شتاب نزولی)");
      if(curRSI!=null) reason.push("RSI: " + Math.round(curRSI));
    } else {
      decision = "نگهداری";
      reason.push("شرایط واضح خرید/فروش برقرار نیست");
      if(bullishEMA) reason.push("EMA20 کمی بالاست ولی معیارهای دیگر تایید نکردند");
      if(bearishEMA) reason.push("EMA20 کمی پایین است ولی معیارهای دیگر تایید نکردند");
    }

    // Make nice formatted output
    return {
      symbol,
      signal: decision,
      lastPrice: entry,
      entry: entry,
      tp,
      sl,
      risk: riskLevel,
      reason: reason.join(" • "),
      indicators: {
        ema20: Math.round(curEMA20 || 0),
        ema50: Math.round(curEMA50 || 0),
        rsi: curRSI != null ? Math.round(curRSI) : null,
        macdHist: curMACDHist != null ? Number(curMACDHist.toFixed(2)) : null,
        atr: Math.round(curATR || 0),
        vol: last.volume,
        avgVol
      }
    };
  }

  // ===== BACKEND WORKFLOW & UI =====
  function setStatus(title, msg){ statusTitle.textContent = title; statusMsg.textContent = msg; }
  function clearTable(){ resultsTableBody.innerHTML = ""; }

  function appendRow(sig){
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${sig.symbol}</td>
      <td>${sig.signal}</td>
      <td>${sig.lastPrice.toLocaleString()}</td>
      <td>${sig.entry.toLocaleString()}</td>
      <td>${sig.tp.toLocaleString()}</td>
      <td>${sig.sl.toLocaleString()}</td>
      <td>${sig.risk}</td>
    `;
    tr.addEventListener("click", ()=> showDetails(sig));
    resultsTableBody.appendChild(tr);
  }

  function showDetails(sig){
    symbolDetails.innerHTML = `
      <p><strong>${sig.symbol}</strong></p>
      <p>قیمت آخر: ${sig.lastPrice.toLocaleString()}</p>
      <p>ورود پیشنهادی: ${sig.entry.toLocaleString()}</p>
      <p>حد سود (TP): ${sig.tp.toLocaleString()}</p>
      <p>حد ضرر (SL): ${sig.sl.toLocaleString()}</p>
      <p>ریسک تخمینی: ${sig.risk}</p>
      <hr/>
      <p><strong>اندیکاتورها:</strong></p>
      <p>EMA20: ${sig.indicators.ema20} — EMA50: ${sig.indicators.ema50}</p>
      <p>MACD(hist): ${sig.indicators.macdHist} — RSI: ${sig.indicators.rsi}</p>
      <p>ATR: ${sig.indicators.atr} — حجم: ${sig.indicators.vol} (میانگین: ${sig.indicators.avgVol})</p>
    `;
    analysisReason.innerHTML = `<p>${sig.reason}</p>`;
  }

  function renderChart(history, symbol){
    const labels = history.map(d=>d.date);
    const prices = history.map(d=>d.close);
    const ctx = document.getElementById("priceChart").getContext("2d");
    if(priceChart) priceChart.destroy();
    priceChart = new Chart(ctx, {
      type: 'line',
      data: { labels, datasets: [{ label: symbol, data: prices, tension:0.15, pointRadius:0 }] },
      options:{
        plugins:{ legend:{ display:false } },
        scales:{ x:{ ticks:{ color:'#9aa6b2' } }, y:{ ticks:{ color:'#9aa6b2' } } },
        maintainAspectRatio:false
      }
    });
  }

  function toCSV(rows){
    return rows.map(r => r.map(c => `"${(c ?? "").toString().replace(/"/g,'""')}"`).join(",")).join("\n");
  }

  // MAIN: load & analyze
  loadBtn.addEventListener("click", async ()=>{
    const raw = symbolsInput.value.trim();
    if(!raw){ setStatus("خطا","نمادی وارد نشده"); return; }
    const symbols = raw.split(",").map(s=>s.trim()).filter(Boolean);
    const from = fromDateInput.value, to = toDateInput.value;
    if(!from || !to){ setStatus("خطا","تاریخ را وارد کن"); return; }

    if(apiUrlInput.value.trim()) CONFIG.apiUrl = apiUrlInput.value.trim();
    if(apiKeyInput.value.trim()) CONFIG.apiKey = apiKeyInput.value.trim();

    setStatus("در حال تحلیل", `در حال پردازش ${symbols.length} نماد...`);
    clearTable();
    analysisReason.innerHTML = "";
    const report = [["نماد","سیگنال","آخرین قیمت","ورود","TP","SL","ریسک","دلیل"]];

    for(let i=0;i<symbols.length;i++){
      const sym = symbols[i];
      setStatus("در حال دریافت", `${sym} (${i+1}/${symbols.length})`);
      try{
        const history = await fetchHistorical(sym, from, to);
        const params = { tpPercent: tpPercentInput.value, slPercent: slPercentInput.value };
        const sig = generateSignal(sym, history, params);
        appendRow(sig);
        if(i===0){ renderChart(history, sym); showDetails(sig); }
        report.push([sig.symbol, sig.signal, sig.lastPrice, sig.entry, sig.tp, sig.sl, sig.risk, sig.reason]);
        await new Promise(r=>setTimeout(r,150));
      } catch(err){
        console.error(err);
        appendRow({ symbol: sym, signal: "خطا", lastPrice: "-", entry: "-", tp: "-", sl: "-", risk: "-" });
      }
    }

    setStatus("تحلیل کامل", `تحلیل ${symbols.length} نماد تمام شد.`);
    const csv = toCSV(report);
    downloadReport.onclick = () => {
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sahambin_signals_${fmtDate(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };
  });

  simulateBtn.addEventListener("click", async ()=>{
    const raw = symbolsInput.value.trim();
    if(!raw){ setStatus("خطا","نمادی وارد کن"); return; }
    const sym = raw.split(",").map(s=>s.trim())[0];
    setStatus("شبیه‌سازی", `شبیه‌سازی ${sym} در حال اجرا...`);
    try{
      const history = await fetchHistorical(sym, fromDateInput.value, toDateInput.value);
      const sig = generateSignal(sym, history, { tpPercent: tpPercentInput.value, slPercent: slPercentInput.value });
      renderChart(history, sym);
      showDetails(sig);
      setStatus("شبیه‌سازی کامل", `شبیه‌سازی ${sym} آماده است.`);
    } catch(err){
      setStatus("خطا", err.message || "خطای نامشخص");
    }
  });

  downloadReport.onclick = () => alert("ابتدا تحلیل را اجرا کن تا گزارش ساخته شود.");

  setStatus("آماده", "نمادها را وارد کن و روی «بارگذاری و تحلیل» کلیک کن.");
})();