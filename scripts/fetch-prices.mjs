#!/usr/bin/env node
/**
 * 日本機票雷達 (JP Fare Radar) — 真實機票價錢自動抓取腳本
 *
 * 支援雙重免費額度來源（皆為零外部依賴，Node.js 22 內建 fetch）：
 * 1. SerpApi (engine=google_flights)：涵蓋全部 6 間航空（CX/NH/JL/UO/MM/HB）。
 *    內置每日輪換機制（每次只查 3 個航點，每月約 90 次 < 免費 100 次上限），並自動保留先前快取的航點價錢。
 * 2. Amadeus Self-Service API（可選補充／後備）：免費開發者額度（每月約 2,000 次），補充傳統航空（CX/NH/JL）實價。
 *
 * 所需 GitHub Actions Secrets（至少設定一組即可啟用實價抓取）：
 * - SERPAPI_KEY
 * - AMADEUS_CLIENT_ID & AMADEUS_CLIENT_SECRET (可選)
 */

import fs from 'node:fs';
import path from 'node:path';

const OUTPUT_PATH = path.resolve('data/prices.json');
const ALLOWED_AIRLINES = new Set(['CX', 'NH', 'JL', 'UO', 'MM', 'HB']);
const AIRLINE_NAME_TO_CODE = [
  { code: 'CX', keys: ['cathay', '國泰'] },
  { code: 'NH', keys: ['ana', 'all nippon', '全日空'] },
  { code: 'JL', keys: ['japan airlines', 'jal', '日本航空'] },
  { code: 'UO', keys: ['hk express', 'hong kong express', '香港快運'] },
  { code: 'MM', keys: ['peach', '樂桃'] },
  { code: 'HB', keys: ['greater bay', '大灣區'] }
];

// 每日輪換查詢 3 個航點（覆蓋全部 7 大熱門航點，每月約 90 次查詢 <= 100 次免費上限）
const TRACKED_HUBS = ['NRT', 'KIX', 'FUK', 'HND', 'CTS', 'OKA', 'NGO'];
const MAX_SERPAPI_CALLS_PER_RUN = 3;

function formatDateYMD(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTargetDates() {
  // 查詢約 45 天後出發、玩 5 日的來回機票
  const out = new Date();
  out.setUTCDate(out.getUTCDate() + 45);
  const ret = new Date(out);
  ret.setUTCDate(ret.getUTCDate() + 5);
  return {
    outbound: formatDateYMD(out),
    returnDate: formatDateYMD(ret),
    monthLabel: `${out.getUTCFullYear()} - ${out.getUTCMonth() + 1}`
  };
}

function detectAirlineCode(airlineName, flightNumber) {
  const fnPrefix = String(flightNumber || '').trim().slice(0, 2).toUpperCase();
  if (ALLOWED_AIRLINES.has(fnPrefix)) return fnPrefix;
  const lower = String(airlineName || '').toLowerCase();
  for (const row of AIRLINE_NAME_TO_CODE) {
    if (row.keys.some(k => lower.includes(k))) return row.code;
  }
  return null;
}

function formatDuration(mins) {
  const n = Number(mins);
  if (!Number.isFinite(n) || n <= 0) return '約 4h';
  const h = Math.floor(n / 60);
  const m = n % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function googleFlightsUrl(dest, outbound, returnDate) {
  return `https://www.google.com/travel/flights?hl=zh-HK&curr=HKD&q=Flights%20to%20${dest}%20from%20HKG%20on%20${outbound}%20through%20${returnDate}`;
}

async function fetchJsonWithTimeout(url, options = {}, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${(json && (json.error || json.error_description)) || text.slice(0, 120)}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

function isBigSaleFare(code, totalPrice) {
  const isLcc = code === 'UO' || code === 'MM' || code === 'HB';
  return isLcc ? totalPrice <= 1600 : totalPrice <= 2600;
}

async function fetchFromSerpApi(apiKey, dest, dates) {
  const params = new URLSearchParams({
    engine: 'google_flights',
    departure_id: 'HKG',
    arrival_id: dest,
    outbound_date: dates.outbound,
    return_date: dates.returnDate,
    currency: 'HKD',
    hl: 'zh-tw',
    gl: 'hk',
    type: '1', // Round trip
    stops: '1', // Nonstop only
    api_key: apiKey
  });
  const data = await fetchJsonWithTimeout(`https://serpapi.com/search.json?${params.toString()}`);
  const combined = [...(data.best_flights || []), ...(data.other_flights || [])];
  const results = [];

  for (const offer of combined) {
    if (!offer || !Array.isArray(offer.flights) || !offer.flights.length) continue;
    const leg = offer.flights[0];
    const code = detectAirlineCode(leg.airline, leg.flight_number);
    if (!code) continue;
    const price = Number(offer.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const rounded = Math.round(price);

    results.push({
      id: `live_serp_${code}_${dest}_${dates.outbound}`,
      airline: code,
      dest,
      flightNo: String(leg.flight_number || `${code} 直航`).replace(/\s+/g, ''),
      month: dates.monthLabel,
      dates: `${dates.outbound} → ${dates.returnDate}`,
      dep: String(leg.departure_airport?.time || '').slice(11, 16) || '--:--',
      arr: String(leg.arrival_airport?.time || '').slice(11, 16) || '--:--',
      dur: formatDuration(offer.total_duration || leg.duration),
      totalPrice: rounded,
      isBigSale: isBigSaleFare(code, rounded),
      source: 'Google Flights (SerpApi)',
      bookingUrl: googleFlightsUrl(dest, dates.outbound, dates.returnDate),
      fetchedAt: new Date().toISOString()
    });
  }

  // Keep cheapest per airline for this destination
  const byAirline = new Map();
  for (const r of results) {
    const prev = byAirline.get(r.airline);
    if (!prev || r.totalPrice < prev.totalPrice) byAirline.set(r.airline, r);
  }
  return [...byAirline.values()];
}

async function getAmadeusToken(clientId, clientSecret, baseUrl) {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret
  });
  const data = await fetchJsonWithTimeout(`${baseUrl}/v1/security/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  return data.access_token;
}

async function fetchFromAmadeus(token, baseUrl, dest, dates) {
  const params = new URLSearchParams({
    originLocationCode: 'HKG',
    destinationLocationCode: dest,
    departureDate: dates.outbound,
    returnDate: dates.returnDate,
    adults: '1',
    nonStop: 'true',
    currencyCode: 'HKD',
    max: '15'
  });
  const data = await fetchJsonWithTimeout(`${baseUrl}/v2/shopping/flight-offers?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const offers = Array.isArray(data?.data) ? data.data : [];
  const byAirline = new Map();

  for (const offer of offers) {
    const seg = offer?.itineraries?.[0]?.segments?.[0];
    if (!seg) continue;
    const code = String(seg.carrierCode || '').toUpperCase();
    if (!ALLOWED_AIRLINES.has(code)) continue;
    const price = Math.round(Number(offer?.price?.grandTotal || 0));
    if (!Number.isFinite(price) || price <= 0) continue;

    const item = {
      id: `live_ama_${code}_${dest}_${dates.outbound}`,
      airline: code,
      dest,
      flightNo: `${code}${seg.number || ''}`,
      month: dates.monthLabel,
      dates: `${dates.outbound} → ${dates.returnDate}`,
      dep: String(seg.departure?.at || '').slice(11, 16) || '--:--',
      arr: String(seg.arrival?.at || '').slice(11, 16) || '--:--',
      dur: String(offer?.itineraries?.[0]?.duration || '').replace('PT', '').replace('H', 'h ').replace('M', 'm').toLowerCase() || '約 4h',
      totalPrice: price,
      isBigSale: isBigSaleFare(code, price),
      source: 'Amadeus API',
      bookingUrl: googleFlightsUrl(dest, dates.outbound, dates.returnDate),
      fetchedAt: new Date().toISOString()
    };
    const prev = byAirline.get(code);
    if (!prev || item.totalPrice < prev.totalPrice) byAirline.set(code, item);
  }
  return [...byAirline.values()];
}

function loadExistingCache() {
  try {
    if (!fs.existsSync(OUTPUT_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
    if (!Array.isArray(parsed.prices)) return [];
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return parsed.prices.filter(p => !p.fetchedAt || Date.parse(p.fetchedAt) >= sevenDaysAgo);
  } catch {
    return [];
  }
}

async function main() {
  const serpKey = (process.env.SERPAPI_KEY || '').trim();
  const amaId = (process.env.AMADEUS_CLIENT_ID || '').trim();
  const amaSecret = (process.env.AMADEUS_CLIENT_SECRET || '').trim();
  const amaBase = process.env.AMADEUS_ENV === 'production'
    ? 'https://api.amadeus.com'
    : 'https://test.api.amadeus.com';

  const dates = getTargetDates();
  const nowHK = new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date());

  const existing = loadExistingCache();

  if (!serpKey && !(amaId && amaSecret)) {
    const out = {
      status: 'awaiting_api_key',
      updatedAt: new Date().toISOString(),
      updatedAtHK: nowHK,
      targetDates: dates,
      sources: [],
      prices: existing,
      errors: []
    };
    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log('No SERPAPI_KEY or AMADEUS credentials set yet; wrote awaiting_api_key status.');
    return;
  }

  // Rotate 3 hubs per day based on day-of-year so SerpApi stays within 100 free calls/month
  const dayIndex = Math.floor(Date.now() / (24 * 60 * 60 * 1000));
  const todaySerpHubs = [];
  for (let i = 0; i < MAX_SERPAPI_CALLS_PER_RUN; i++) {
    todaySerpHubs.push(TRACKED_HUBS[(dayIndex * MAX_SERPAPI_CALLS_PER_RUN + i) % TRACKED_HUBS.length]);
  }

  const fetched = [];
  const errors = [];
  const usedSources = new Set();
  const serpSucceededHubs = new Set();

  if (serpKey) {
    for (const dest of todaySerpHubs) {
      try {
        const rows = await fetchFromSerpApi(serpKey, dest, dates);
        fetched.push(...rows);
        serpSucceededHubs.add(dest);
        usedSources.add('Google Flights (SerpApi)');
      } catch (err) {
        errors.push(`SerpApi ${dest}: ${err.message}`);
      }
    }
  }

  if (amaId && amaSecret) {
    try {
      const token = await getAmadeusToken(amaId, amaSecret, amaBase);
      // Use Amadeus for hubs not covered by SerpApi today (or all 7 if SerpApi wasn't used/failed)
      const amaHubs = TRACKED_HUBS.filter(h => !serpSucceededHubs.has(h));
      for (const dest of amaHubs) {
        try {
          const rows = await fetchFromAmadeus(token, amaBase, dest, dates);
          fetched.push(...rows);
          usedSources.add('Amadeus API');
        } catch (err) {
          errors.push(`Amadeus ${dest}: ${err.message}`);
        }
      }
    } catch (err) {
      errors.push(`Amadeus Auth: ${err.message}`);
    }
  }

  // Merge newly fetched with cached (replace same airline+dest with fresher record)
  const mergedMap = new Map();
  for (const item of existing) {
    mergedMap.set(`${item.airline}_${item.dest}`, item);
  }
  for (const item of fetched) {
    mergedMap.set(`${item.airline}_${item.dest}`, item);
  }
  const merged = [...mergedMap.values()].sort((a, b) => a.totalPrice - b.totalPrice);

  const output = {
    status: merged.length ? 'live' : 'empty',
    updatedAt: new Date().toISOString(),
    updatedAtHK: nowHK,
    targetDates: dates,
    rotatedHubsToday: todaySerpHubs,
    sources: [...usedSources],
    prices: merged,
    errors
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUTPUT_PATH}: ${merged.length} real fares (${fetched.length} fresh today), ${errors.length} errors.`);
  if (errors.length) console.warn('Errors:', errors);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
