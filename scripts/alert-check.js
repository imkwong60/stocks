/**
 * GitHub Actions 版本：檢查自選漲跌幅 ≥ 5% 並 Web Push
 * 需要環境變數：
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
 *   SUPABASE_URL, SUPABASE_ANON_KEY
 */
const webpush = require('web-push');
const OpenCC = require('opencc-js');
const toTraditional = OpenCC.Converter({ from: 'cn', to: 'tw' });

const QT_URL = 'https://qt.gtimg.cn/q=';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://wanknivxcsrasdkkxmfr.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const REGISTRY_ID = 'quote_push_registry_v1';
const ALERT_PCT = 5;
const HKEX_BASE = 'https://www1.hkexnews.hk';
const HKEX_LOOKBACK_DAYS = 3;
const MAJOR_ANNOUNCEMENT = /(業績|盈利預警|盈利警告|盈警|盈喜|盈利預告|利潤預警|利潤警告|內幕消息|須予披露交易|主要交易|非常重大收購|供股|股份回購|股份購回|停牌|復牌|profit\s+warning|profit\s+alert|profit\s+forecast|profit\s+guidance|inside\s+information|discloseable\s+transaction|major\s+transaction|very\s+substantial\s+acquisition|rights\s+issue|share\s+repurchase|trading\s+update|suspension\s+of\s+trading|resumption\s+of\s+trading|preliminary\s+results|annual\s+results|interim\s+results|quarterly\s+results|final\s+results|results\s+announcement)/i;

function toWire(item) {
  const sym = String(item.symbol || '').toUpperCase();
  if (item.market === 'hk') {
    if (sym === 'HSI') return 'hkHSI';
    return 'hk' + sym.replace(/\D/g, '').padStart(5, '0');
  }
  if (sym === 'INX' || sym === '.INX') return 'usINX';
  if (sym === 'DJI' || sym === '.DJI') return 'usDJI';
  if (sym === 'IXIC' || sym === '.IXIC') return 'usIXIC';
  return 'us' + sym.replace(/^\./, '');
}

function decodeGbk(buf) {
  try { return new TextDecoder('gbk').decode(buf); }
  catch (e) {
    try { return Buffer.from(buf).toString('gbk'); }
    catch (e2) { return Buffer.from(buf).toString('utf8'); }
  }
}

function parseQt(text) {
  const map = {};
  const re = /v_([^=]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) map[m[1]] = m[2].split('~');
  return map;
}

async function fetchQuotes(items) {
  if (!items.length) return {};
  const wires = items.map(toWire);
  const response = await fetch(QT_URL + wires.join(','), {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*' },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error('quote http ' + response.status);
  const text = decodeGbk(Buffer.from(await response.arrayBuffer()));
  const byWire = parseQt(text);
  const out = {};
  items.forEach((item, i) => {
    const fields = byWire[wires[i]] || byWire['r_' + wires[i]];
    if (!fields || fields.length < 5) return;
    const close = parseFloat(fields[3]);
    const prev = parseFloat(fields[4]);
    let pct = fields[32] != null && fields[32] !== '' ? parseFloat(fields[32]) : null;
    if ((pct == null || isNaN(pct)) && close && prev) pct = ((close - prev) / prev) * 100;
    if (isNaN(close)) return;
    const key = item.market + ':' + String(item.symbol).toUpperCase();
    out[key] = {
      name: fields[1] || item.symbol,
      close,
      pct: isNaN(pct) ? null : pct,
      symbol: item.symbol,
      market: item.market
    };
  });
  return out;
}

async function sbGet(id) {
  const url = SUPABASE_URL + '/rest/v1/notepad_data?id=eq.' + encodeURIComponent(id) + '&select=data';
  const res = await fetch(url, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      Accept: 'application/json'
    }
  });
  if (!res.ok) throw new Error('Supabase read HTTP ' + res.status);
  const rows = await res.json();
  return rows && rows[0] ? rows[0].data : null;
}

async function sbUpsert(id, data) {
  const res = await fetch(SUPABASE_URL + '/rest/v1/notepad_data?on_conflict=id', {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates'
    },
    body: JSON.stringify({ id, data, updated_at: new Date().toISOString() })
  });
  if (!res.ok) throw new Error('Supabase upsert HTTP ' + res.status);
  return true;
}

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function hkDate(daysAgo) {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000 - daysAgo * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function decodeHtml(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (match, code) => String.fromCodePoint(Number(code)));
}

async function fetchHkAnnouncements(item) {
  const pageUrl = HKEX_BASE + '/search/titlesearch.xhtml?lang=zh';
  const headers = {
    'User-Agent': 'Mozilla/5.0 (compatible; QuotePWA/1.0)',
    Accept: 'text/html,application/json'
  };
  const page = await fetch(pageUrl, { headers, signal: AbortSignal.timeout(10000) });
  if (!page.ok) throw new Error('HKEX search HTTP ' + page.status);
  let cookie = page.headers.get('set-cookie') || '';
  cookie = cookie.split(/,(?=\s*[^;,=\s]+=)/).map((value) => value.split(';')[0]).join('; ');

  const code = String(item.symbol).replace(/\D/g, '').padStart(5, '0');
  const lookupUrl = HKEX_BASE + '/search/partial.do?lang=ZH&type=A&name=' + encodeURIComponent(code) +
    '&market=SEHK&callback=callback';
  const lookup = await fetch(lookupUrl, {
    headers: { ...headers, Referer: pageUrl, ...(cookie ? { Cookie: cookie } : {}) },
    signal: AbortSignal.timeout(10000)
  });
  if (!lookup.ok) throw new Error('HKEX stock lookup HTTP ' + lookup.status);
  const lookupCookies = lookup.headers.get('set-cookie') || '';
  cookie = [cookie, lookupCookies.split(/,(?=\s*[^;,=\s]+=)/)
    .map((value) => value.split(';')[0]).join('; ')].filter(Boolean).join('; ');
  const jsonp = await lookup.text();
  const jsonMatch = jsonp.match(/callback\(([\s\S]*)\)\s*;?\s*$/);
  if (!jsonMatch) throw new Error('HKEX stock lookup returned invalid data');
  const stockInfo = JSON.parse(jsonMatch[1]).stockInfo || [];
  const stock = stockInfo.find((entry) => String(entry.code).replace(/^0+/, '') === code.replace(/^0+/, ''));
  if (!stock) throw new Error('HKEX stock not found: ' + code);

  const query = new URLSearchParams({
    sortDir: '0',
    sortByOptions: 'DateTime',
    category: '0',
    market: 'SEHK',
    stockId: String(stock.stockId),
    documentType: '',
    fromDate: hkDate(HKEX_LOOKBACK_DAYS).replace(/-/g, ''),
    toDate: hkDate(0).replace(/-/g, ''),
    title: '',
    searchType: '0',
    t1code: '',
    t2Gcode: '',
    t2code: '',
    rowRange: '100',
    lang: 'ZH'
  });
  const searchUrl = new URL('titleSearchServlet.do', pageUrl);
  searchUrl.search = query.toString();
  const results = await fetch(searchUrl, {
    headers: { ...headers, Referer: pageUrl, ...(cookie ? { Cookie: cookie } : {}) },
    signal: AbortSignal.timeout(15000)
  });
  if (!results.ok) throw new Error('HKEX announcement search HTTP ' + results.status);

  const data = await results.json();
  if (!data || typeof data.result !== 'string') throw new Error('HKEX announcement search returned invalid data');
  const rows = JSON.parse(data.result);
  if (!Array.isArray(rows)) throw new Error('HKEX announcement search returned invalid results');
  const announcements = [];
  for (const row of rows) {
    const text = row.LONG_TEXT || row.SHORT_TEXT || row.TITLE || '';
    if (!MAJOR_ANNOUNCEMENT.test(text)) continue;
    const dateMatch = String(row.DATE_TIME || '').match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
    const date = dateMatch ? dateMatch[3] + '-' + dateMatch[2] + '-' + dateMatch[1] : null;
    if (!row.FILE_LINK) continue;
    const url = new URL(row.FILE_LINK, HKEX_BASE).toString();
    const title = decodeHtml(text.replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ').trim();
    announcements.push({
      key: String(row.NEWS_ID || date + ':' + url),
      name: row.STOCK_NAME || item.symbol,
      title,
      date,
      url
    });
  }
  return announcements;
}

function configureVapid() {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:alert@quote-pwa.local',
    pub,
    priv
  );
  return true;
}

async function main() {
  if (!configureVapid()) {
    console.log(JSON.stringify({ ok: false, reason: 'VAPID keys not configured' }));
    process.exit(0);
  }

  if (!SUPABASE_KEY) {
    console.error('Missing SUPABASE_ANON_KEY');
    process.exit(1);
  }

  const registry = (await sbGet(REGISTRY_ID)) || { devices: [] };
  const devices = Array.isArray(registry.devices) ? registry.devices : [];
  if (!devices.length) {
    console.log(JSON.stringify({ ok: true, checked: 0, sent: 0 }));
    return;
  }

  const day = utcDay();
  let sent = 0;
  let checked = 0;
  const updatedDevices = [];
  const announcementCache = new Map();

  for (const device of devices) {
    if (!device || !device.endpoint || !device.keys || !Array.isArray(device.items) || !device.items.length) {
      updatedDevices.push(device);
      continue;
    }
    const items = device.items.slice(0, 40);
    let quotesMap = {};
    try {
      quotesMap = await fetchQuotes(items);
    } catch (e) {
      console.warn('fetchQuotes failed', e.message);
      updatedDevices.push(device);
      continue;
    }
    checked += items.length;
    const lastAlerts = device.lastAlerts && typeof device.lastAlerts === 'object' ? device.lastAlerts : {};
    const lastAnnouncements = device.lastAnnouncements && typeof device.lastAnnouncements === 'object'
      ? device.lastAnnouncements : {};
    const hits = [];

    items.forEach((item) => {
      const key = item.market + ':' + String(item.symbol).toUpperCase();
      const q = quotesMap[key];
      if (!q || q.pct == null) return;
      if (Math.abs(q.pct) < ALERT_PCT) return;
      const prev = lastAlerts[key];
      if (prev && prev.day === day && Math.abs(prev.pct) >= ALERT_PCT) return;
      hits.push({ key, name: q.name, pct: q.pct, close: q.close });
      lastAlerts[key] = { day, pct: q.pct };
    });

    if (hits.length) {
      const lines = hits.slice(0, 5).map((h) => {
        const sign = h.pct > 0 ? '+' : '';
        return toTraditional(h.name) + ' ' + sign + h.pct.toFixed(2) + '%';
      });
      const body = lines.join(' · ') + (hits.length > 5 ? ' 等' + hits.length + '檔' : '');
      try {
        await webpush.sendNotification(
          {
            endpoint: device.endpoint,
            keys: {
              p256dh: device.keys.p256dh,
              auth: device.keys.auth
            }
          },
          JSON.stringify({
            title: toTraditional('大幅波動 ≥' + ALERT_PCT + '%'),
            body: toTraditional(body),
            url: 'https://imkwong60.github.io/stocks/',
            tag: 'quote-move-' + day
          })
        );
        sent += 1;
      } catch (err) {
        // 訂閱已失效
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          continue; // 不加入 updatedDevices，等於刪除
        }
        console.warn('push failed', err.statusCode || err.message);
      }
    }

    const hkItems = items.filter((item) => item.market === 'hk' && /^\d{1,5}$/.test(String(item.symbol)));
    const uniqueHkItems = Array.from(new Map(hkItems.map((item) => [
      String(item.symbol).replace(/\D/g, '').padStart(5, '0'),
      item
    ])).values());
    const announcementHits = new Map();
    const batchAnnouncementKeys = new Set();
    for (const item of uniqueHkItems) {
      const symbol = String(item.symbol).replace(/\D/g, '').padStart(5, '0');
      try {
        if (!announcementCache.has(symbol)) {
          announcementCache.set(symbol, fetchHkAnnouncements(item));
        }
        const announcements = await announcementCache.get(symbol);
        const seen = Array.isArray(lastAnnouncements[symbol]) ? lastAnnouncements[symbol] : [];
        announcements.forEach((announcement) => {
          const eventKey = symbol + ':' + announcement.key;
          if (seen.indexOf(announcement.key) !== -1 || batchAnnouncementKeys.has(eventKey)) return;
          batchAnnouncementKeys.add(eventKey);
          const displayKey = symbol + ':' + announcement.title.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
          const existing = announcementHits.get(displayKey);
          if (existing) existing.keys.push(announcement.key);
          else announcementHits.set(displayKey, {
            symbol,
            name: announcement.name || item.symbol,
            announcement,
            keys: [announcement.key]
          });
        });
      } catch (e) {
        console.warn('HKEX announcement check failed for ' + symbol, e.message);
      }
    }

    const announcementList = Array.from(announcementHits.values());
    if (announcementList.length) {
      const body = announcementList.slice(0, 5).map((hit) =>
        toTraditional(hit.name) + '：' + toTraditional(hit.announcement.title)
      ).join(' · ') + (announcementList.length > 5 ? ' 等' + announcementList.length + '則' : '');
      try {
        await webpush.sendNotification(
          {
            endpoint: device.endpoint,
            keys: {
              p256dh: device.keys.p256dh,
              auth: device.keys.auth
            }
          },
          JSON.stringify({
            title: toTraditional('港交所重大公告'),
            body: toTraditional(body),
            url: announcementList[0].announcement.url,
            tag: 'hkex-announcement-' + utcDay()
          })
        );
        sent += 1;
        announcementList.forEach((hit) => {
          const seen = Array.isArray(lastAnnouncements[hit.symbol]) ? lastAnnouncements[hit.symbol] : [];
          seen.push(...hit.keys);
          lastAnnouncements[hit.symbol] = seen.slice(-50);
        });
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) continue;
        console.warn('HKEX announcement push failed', err.statusCode || err.message);
      }
    }

    updatedDevices.push(Object.assign({}, device, {
      lastAlerts,
      lastAnnouncements
    }));
  }

  await sbUpsert(REGISTRY_ID, { devices: updatedDevices });
  console.log(JSON.stringify({ ok: true, checked, sent, devices: updatedDevices.length }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
