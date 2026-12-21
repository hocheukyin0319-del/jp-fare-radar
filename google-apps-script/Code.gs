/**
 * 日本機票雷達 (JP Fare Radar) — 免費全自動 RSS → Google Sheet → Gmail 通知 & JSON 同步腳本
 *
 * 【重要說明】
 * 1. 國泰官網 Asia Miles 即時獎勵機位需要登入且設有防機械人保護，沒有免費公開 API，無法 100% 全自動免費爬取。
 * 2. 此腳本使用完全免費的「公開 RSS / Google Alerts RSS」方案，每小時自動抓取最新的日本機票 Big Sale / 放位消息：
 *    - 寫入 Google Sheet
 *    - 有新消息即刻發送 Gmail 通知給你
 *    - 透過 Web App `doGet()` 輸出 JSON，直接給 GitHub Pages 網頁「免費同步」分頁讀取
 * 3. 安全提醒：此腳本可放在你自己 Google 帳號的 Apps Script 入面，不需要在 GitHub 填入任何密碼或電郵。
 */

const SHEET_NAME = 'Feed';
const MAX_RETURN = 15;

// 把你在 Google Alerts (https://www.google.com/alerts) 設好、Delivery 選「RSS 資訊提供」的網址貼到這裡：
const RSS_FEEDS = [
  // 範例（請替換為你自己的 Google Alerts RSS 網址）：
  // 'https://www.google.com/alerts/feeds/你的ID/你的ALERT_ID_1',
];

const DEST_KEYWORDS = [
  { code: 'HND', keys: ['HND', '羽田', 'Haneda'] },
  { code: 'NRT', keys: ['NRT', '成田', '東京', 'Tokyo', 'Narita'] },
  { code: 'KIX', keys: ['KIX', '關西', '大阪', 'Osaka', 'Kansai'] },
  { code: 'CTS', keys: ['CTS', '新千歲', '札幌', '北海道', 'Sapporo'] },
  { code: 'FUK', keys: ['FUK', '福岡', '九州', 'Fukuoka'] },
  { code: 'NGO', keys: ['NGO', '名古屋', '中部', 'Nagoya'] },
  { code: 'OKA', keys: ['OKA', '沖繩', '那霸', 'Okinawa', 'Naha'] },
];

const CABIN_KEYWORDS = [
  { code: 'F', keys: ['頭等', 'First'] },
  { code: 'J', keys: ['商務', 'Business'] },
  { code: 'PY', keys: ['特選經濟', 'Premium Economy'] },
  { code: 'Y', keys: ['經濟', 'Economy'] },
];

const AIRLINE_KEYWORDS = ['國泰', 'Cathay', 'CX', 'Asia Miles', 'ANA', 'NH', 'JAL', 'JL', 'HK Express', 'UO', 'Peach', 'MM', '大灣區', 'HB'];

/**
 * 步驟 1：首次使用時手動執行一次，建立工作表標題列
 */
function setupSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
  }
  if (sh.getLastRow() === 0) {
    sh.appendRow(['dest', 'month', 'cabin', 'status', 'taxEst', 'note', 'link', 'createdAt']);
  }
  Logger.log('工作表已準備完成：' + SHEET_NAME);
}

/**
 * 步驟 2：設定每小時自動執行此函數（Apps Script → 觸發條件 → fetchRssAndNotify）
 */
function fetchRssAndNotify() {
  if (!RSS_FEEDS.length) {
    Logger.log('尚未設定 RSS_FEEDS，請先填入 Google Alerts RSS 網址。');
    return;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() === 0) {
    sh.appendRow(['dest', 'month', 'cabin', 'status', 'taxEst', 'note', 'link', 'createdAt']);
  }

  // 讀取既有連結避免重複寫入
  const existingRows = sh.getDataRange().getValues();
  const seenLinks = new Set(existingRows.slice(1).map(r => String(r[6] || '').trim()));

  const newItems = [];
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd HH:mm');

  RSS_FEEDS.forEach(feedUrl => {
    try {
      const xml = UrlFetchApp.fetch(feedUrl, { muteHttpExceptions: true }).getContentText();
      const entries = parseFeedEntries(xml);
      entries.forEach(entry => {
        const cleanTitle = stripHtml(entry.title).trim();
        const cleanDesc = stripHtml(entry.description).trim();
        const link = String(entry.link || '').trim();
        if (!link || seenLinks.has(link)) return;

        const text = (cleanTitle + ' ' + cleanDesc);
        const matchesAirline = AIRLINE_KEYWORDS.some(k => text.toLowerCase().includes(k.toLowerCase()));
        if (!matchesAirline) return;

        const dest = detectDest(text);
        if (!dest) return;

        const cabin = detectCabin(text);
        const isAward = /asia miles|放位|里數|兌換|award/i.test(text);
        const status = isAward ? '剛放位' : '有位';
        const month = detectMonth(text);
        const note = `[${nowStr}] ${cleanTitle}`.slice(0, 120) + (link ? ` (${link})` : '');

        sh.appendRow([dest, month, cabin, status, 420, note, link, nowStr]);
        seenLinks.add(link);
        newItems.push({ dest, month, cabin, status, title: cleanTitle, link });
      });
    } catch (err) {
      Logger.log('RSS 讀取失敗: ' + feedUrl + ' => ' + err.message);
    }
  });

  if (newItems.length > 0) {
    sendGmailDigest(newItems);
  }
}

/**
 * 步驟 3：部署為 Web App 後，前端 `免費同步` 分頁會直接 fetch 此 URL 讀取最新 JSON
 */
function doGet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME);
  if (!sh || sh.getLastRow() <= 1) {
    return jsonResponse([]);
  }
  const values = sh.getDataRange().getValues();
  const rows = values.slice(1).reverse().slice(0, MAX_RETURN).map(r => ({
    dest: String(r[0] || 'NRT'),
    month: String(r[1] || '2027 - 4'),
    cabin: String(r[2] || 'Y'),
    status: String(r[3] || '有位'),
    taxEst: Number(r[4]) || 420,
    note: String(r[5] || ''),
  }));
  return jsonResponse(rows);
}

function jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function sendGmailDigest(items) {
  const to = Session.getEffectiveUser().getEmail();
  if (!to) return;
  const subject = `[日本機票雷達] 偵測到 ${items.length} 則新優惠／放位消息`;
  const lines = items.map((it, i) =>
    `${i + 1}. [${it.dest} / ${it.cabin} / ${it.status}] ${it.title}\n   連結：${it.link}`
  );
  const body = `你好！日本機票雷達剛剛抓到以下最新消息：\n\n${lines.join('\n\n')}\n\n— 已同步到你的 Google Sheet，打開網站「里數近況 → 免費同步」即可更新顯示。`;
  MailApp.sendEmail(to, subject, body);
}

function parseFeedEntries(xmlText) {
  const doc = XmlService.parse(xmlText);
  const root = doc.getRootElement();
  const out = [];

  // Atom format (Google Alerts uses Atom)
  const atomNs = XmlService.getNamespace('http://www.w3.org/2005/Atom');
  const atomEntries = root.getChildren('entry', atomNs);
  if (atomEntries.length > 0) {
    atomEntries.forEach(e => {
      const linkEl = e.getChild('link', atomNs);
      out.push({
        title: e.getChildText('title', atomNs) || '',
        description: e.getChildText('content', atomNs) || e.getChildText('summary', atomNs) || '',
        link: linkEl ? (linkEl.getAttribute('href') ? linkEl.getAttribute('href').getValue() : '') : '',
      });
    });
    return out;
  }

  // Standard RSS 2.0 format
  const channel = root.getChild('channel');
  if (channel) {
    channel.getChildren('item').forEach(item => {
      out.push({
        title: item.getChildText('title') || '',
        description: item.getChildText('description') || '',
        link: item.getChildText('link') || '',
      });
    });
  }
  return out;
}

function detectDest(text) {
  for (const d of DEST_KEYWORDS) {
    if (d.keys.some(k => text.toLowerCase().includes(k.toLowerCase()))) return d.code;
  }
  return null;
}

function detectCabin(text) {
  for (const c of CABIN_KEYWORDS) {
    if (c.keys.some(k => text.toLowerCase().includes(k.toLowerCase()))) return c.code;
  }
  return 'Y';
}

function detectMonth(text) {
  const m = text.match(/(202[67])\s*[年\/-]\s*(\d{1,2})/);
  if (m) return `${m[1]} - ${parseInt(m[2], 10)}`;
  const now = new Date();
  return `${now.getFullYear()} - ${now.getMonth() + 1}`;
}

function stripHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
