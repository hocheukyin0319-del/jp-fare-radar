#!/usr/bin/env node
/**
 * 日本機票雷達 (JP Fare Radar) — GitHub Actions 自動抓取公開機票優惠與 Asia Miles 消息
 * 零外部依賴，使用 Node.js 22 內建 fetch 解析公開 RSS，輸出 data/feed.json 供前端自動載入。
 */

import fs from 'node:fs';
import path from 'node:path';

const OUTPUT_PATH = path.resolve('data/feed.json');
const MAX_MILES_ITEMS = 20;
const MAX_DEAL_ITEMS = 20;

const RSS_QUERIES = [
  {
    kind: 'miles',
    label: 'Asia Miles 日本放位',
    url: 'https://news.google.com/rss/search?q=%22Asia+Miles%22+(%E6%97%A5%E6%9C%AC+OR+%E6%9D%B1%E4%BA%AC+OR+%E5%A4%A7%E9%98%AA+OR+%E6%9C%AD%E5%B9%8C+OR+%E7%A6%8F%E5%B2%A1+OR+%E6%B2%96%E7%B9%A9)+when:30d&hl=zh-HK&gl=HK&ceid=HK:zh-Hant'
  },
  {
    kind: 'miles',
    label: '國泰里數換日本機票',
    url: 'https://news.google.com/rss/search?q=(%E5%9C%8B%E6%B3%B0+OR+Cathay)+(%E9%87%8C%E6%95%B8+OR+%E6%94%BE%E4%BD%8D+OR+%E5%85%8C%E6%8F%9B)+(%E6%97%A5%E6%9C%AC+OR+%E6%9D%B1%E4%BA%AC+OR+%E5%A4%A7%E9%98%AA)+when:30d&hl=zh-HK&gl=HK&ceid=HK:zh-Hant'
  },
  {
    kind: 'deal',
    label: '香港去日本平機票優惠',
    url: 'https://news.google.com/rss/search?q=(%22HK+Express%22+OR+%E5%9C%8B%E6%B3%B0+OR+Peach+OR+%E5%A4%A7%E7%81%A3%E5%8D%80%E8%88%AA%E7%A9%BA+OR+ANA+OR+JAL)+(%E6%97%A5%E6%9C%AC+OR+%E6%9D%B1%E4%BA%AC+OR+%E5%A4%A7%E9%98%AA+OR+%E7%A6%8F%E5%B2%A1+OR+%E6%9C%AD%E5%B9%8C+OR+%E6%B2%96%E7%B9%A9)+(%E6%A9%9F%E7%A5%A8+OR+%E5%84%AA%E6%83%A0+OR+%E5%BF%AB%E9%96%83)+when:14d&hl=zh-HK&gl=HK&ceid=HK:zh-Hant'
  },
  {
    kind: 'deal',
    label: 'HK Express / 國泰 Big Sale',
    url: 'https://news.google.com/rss/search?q=(%E9%A6%99%E6%B8%AF%E5%BF%AB%E9%81%8B+OR+%E5%9C%8B%E6%B3%B0%E8%88%AA%E7%A9%BA)+(%E6%97%A5%E6%9C%AC%E6%A9%9F%E7%A5%A8+OR+%E5%84%AA%E6%83%A0+OR+%E6%8E%A8%E5%BB%A3)+when:14d&hl=zh-HK&gl=HK&ceid=HK:zh-Hant'
  }
];

const CX_HUBS = ['NRT', 'HND', 'KIX', 'FUK', 'CTS', 'NGO', 'OKA'];

const DEST_KEYWORDS = [
  { code: 'HND', keys: ['HND', '羽田', 'Haneda'] },
  { code: 'NRT', keys: ['NRT', '成田', '東京', 'Tokyo', 'Narita'] },
  { code: 'KIX', keys: ['KIX', '關西', '大阪', 'Osaka', 'Kansai'] },
  { code: 'CTS', keys: ['CTS', '新千歲', '札幌', '北海道', 'Sapporo'] },
  { code: 'FUK', keys: ['FUK', '福岡', '九州', 'Fukuoka'] },
  { code: 'NGO', keys: ['NGO', '名古屋', '中部', 'Nagoya'] },
  { code: 'OKA', keys: ['OKA', '沖繩', '那霸', 'Okinawa', 'Naha'] },
  { code: 'SDJ', keys: ['SDJ', '仙台', 'Sendai'] },
  { code: 'HIJ', keys: ['HIJ', '廣島', 'Hiroshima'] },
  { code: 'TAK', keys: ['TAK', '高松', 'Takamatsu'] },
  { code: 'ISG', keys: ['ISG', '石垣', 'Ishigaki'] },
  { code: 'KOJ', keys: ['KOJ', '鹿兒島', 'Kagoshima'] },
  { code: 'FSZ', keys: ['FSZ', '靜岡', 'Shizuoka'] },
  { code: 'KMJ', keys: ['KMJ', '熊本', 'Kumamoto'] }
];

const AIRLINE_KEYWORDS = [
  { code: 'CX', keys: ['國泰', 'Cathay', 'Asia Miles', 'CX'] },
  { code: 'UO', keys: ['HK Express', '香港快運', '快運', 'UO'] },
  { code: 'MM', keys: ['Peach', '樂桃', 'MM'] },
  { code: 'HB', keys: ['大灣區航空', '大灣區', 'Greater Bay', 'HB'] },
  { code: 'NH', keys: ['ANA', '全日空', 'NH'] },
  { code: 'JL', keys: ['JAL', '日本航空', '日航', 'JL'] }
];

const CABIN_KEYWORDS = [
  { code: 'F', keys: ['頭等', 'First Class'] },
  { code: 'J', keys: ['商務', 'Business'] },
  { code: 'PY', keys: ['特選經濟', 'Premium Economy'] },
  { code: 'Y', keys: ['經濟', 'Economy'] }
];

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function parseRssItems(xml) {
  const items = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of itemMatches) {
    const title = extractTag(block, 'title');
    const link = extractTag(block, 'link');
    const pubDate = extractTag(block, 'pubDate');
    const source = extractTag(block, 'source');
    const description = extractTag(block, 'description');
    if (title && link) {
      items.push({ title, link, pubDate, source, description });
    }
  }
  return items;
}

function detectByKeywords(text, table, fallback = null) {
  const lower = text.toLowerCase();
  for (const row of table) {
    if (row.keys.some(k => lower.includes(k.toLowerCase()))) return row.code;
  }
  return fallback;
}

function detectPriceHKD(text) {
  const m = text.match(/(?:HK\$|\$|港幣|港元)\s*([0-9][0-9,]{2,5})/i) || text.match(/([0-9][0-9,]{2,4})\s*(?:元|蚊|起)/);
  if (!m) return null;
  const val = parseInt(m[1].replace(/,/g, ''), 10);
  if (val >= 200 && val <= 30000) return val;
  return null;
}

function detectMonth(text, pubDateStr) {
  const m = text.match(/(202[67])\s*[年\/-]\s*(\d{1,2})/);
  if (m) return `${m[1]} - ${parseInt(m[2], 10)}`;
  const d = pubDateStr ? new Date(pubDateStr) : new Date();
  const valid = Number.isNaN(d.getTime()) ? new Date() : d;
  return `${valid.getFullYear()} - ${valid.getMonth() + 1}`;
}

function formatTimeHK(pubDateStr) {
  const d = pubDateStr ? new Date(pubDateStr) : new Date();
  if (Number.isNaN(d.getTime())) return '近期';
  const fmt = new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  return fmt.format(d);
}

async function fetchWithTimeout(url, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'JP-Fare-Radar-Bot/1.0 (+https://github.com/hocheukyin0319-del/jp-fare-radar)' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const seen = new Set();
  const milesFeed = [];
  const dealsFeed = [];
  const errors = [];

  for (const q of RSS_QUERIES) {
    try {
      const xml = await fetchWithTimeout(q.url);
      const items = parseRssItems(xml);
      for (const item of items) {
        const dedupKey = item.title.replace(/\s*-\s*[^-]+$/, '').trim();
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        const combined = `${item.title} ${item.description}`;
        const ts = item.pubDate ? Date.parse(item.pubDate) || 0 : 0;
        const cleanTitle = item.title.replace(/\s*-\s*[^-]+$/, '').trim();
        const publisher = item.source || '公開消息';

        // Exclude shopping coupon / credit card listicle noise
        if (/唐吉訶德|松本清|BIC CAMERA|藥妝|必辦.*卡|推薦信用卡|信用卡總整理|飯店.*折扣碼/i.test(cleanTitle)) continue;

        const detectedAirline = detectByKeywords(combined, AIRLINE_KEYWORDS, null);
        const detectedDest = detectByKeywords(combined, DEST_KEYWORDS, null);
        const isMilesNews = /asia miles|亞洲萬里通|國泰.*里數|里數.*(放位|兌換|換機票)|獎勵機票/i.test(combined);
        const isFlightDeal = Boolean(detectedAirline) && /機票|平飛|航線|直航|mega sale|big sale|快閃|促銷|減價|單程|來回|飛日本/i.test(combined);

        if (q.kind === 'miles' || isMilesNews) {
          if (!isMilesNews) continue;
          const dest = (detectedDest && CX_HUBS.includes(detectedDest)) ? detectedDest : 'NRT';
          const cabin = detectByKeywords(combined, CABIN_KEYWORDS, 'Y');
          const isHot = /放位|最新|快閃|即搶|大量|加推/i.test(combined);
          milesFeed.push({
            id: `ghm_${Buffer.from(dedupKey).toString('base64url').slice(0, 12)}`,
            dest,
            month: detectMonth(combined, item.pubDate),
            cabin,
            status: isHot ? '剛放位' : '有位',
            taxEst: 420,
            source: `GitHub 自動同步 • ${publisher}`,
            time: formatTimeHK(item.pubDate),
            note: cleanTitle,
            link: item.link,
            ts
          });
        } else if (isFlightDeal) {
          const isBigSale = /mega sale|big sale|快閃|限時|突發|低至|8折|半價|促銷|平機票|聖誕優惠|減高達/i.test(cleanTitle);
          dealsFeed.push({
            id: `ghd_${Buffer.from(dedupKey).toString('base64url').slice(0, 12)}`,
            airline: detectedAirline,
            dest: detectedDest || 'NRT',
            month: detectMonth(combined, item.pubDate),
            isBigSale,
            title: cleanTitle,
            priceEst: detectPriceHKD(combined),
            publisher,
            time: formatTimeHK(item.pubDate),
            link: item.link,
            ts
          });
        }
      }
    } catch (err) {
      errors.push(`${q.label}: ${err.message}`);
    }
  }

  milesFeed.sort((a, b) => b.ts - a.ts);
  dealsFeed.sort((a, b) => b.ts - a.ts);

  const output = {
    updatedAt: new Date().toISOString(),
    updatedAtHK: new Intl.DateTimeFormat('zh-HK', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date()),
    milesFeed: milesFeed.slice(0, MAX_MILES_ITEMS).map(({ ts, ...rest }) => rest),
    dealsFeed: dealsFeed.slice(0, MAX_DEAL_ITEMS).map(({ ts, ...rest }) => rest),
    errors
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUTPUT_PATH}: ${output.milesFeed.length} miles items, ${output.dealsFeed.length} deal items, ${errors.length} errors.`);
  if (errors.length) console.warn('Errors:', errors);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
