(function () {
  'use strict';

  var STORAGE_KEY = 'quote_watchlist_v2';
  var STORAGE_KEY_V1 = 'quote_watchlist_v1';
  var INIT_KEY = 'quote_initialized_v2';
  var INTERVAL_KEY = 'quote_interval_v1';
  var SESSION_TOAST_KEY = 'quote_session_toasts_v1';
  var QUOTE_ROTATION_KEY = 'quote_rotation_offset_v1';
  var ALERT_PCT_THRESHOLD = 5;
  var LIVE_HOLD_MS = 120000; // 閃電即時報價保留 2 分鐘，避免被騰訊批量覆蓋
  var ALERT_ENABLED_KEY = 'quote_alert_enabled_v1';
  var ALERT_LOG_KEY = 'quote_alert_log_v1';
  var PUSH_REG_ID = 'quote_push_registry_v1';
  // 與 Vercel VAPID_PUBLIC_KEY 一致（私鑰只放伺服器）
  var VAPID_PUBLIC_KEY = 'BNtUxRU1oQ_pfnfos06sCxB-wXRAXzd0NuNIm26mv7NQWpAbE8KwBTsBmRQowb1lE-aPVUQ6GiYzVb_F__u30Do';

  var MAX_BATCH_SIZE = 20; // 騰訊批量上限（一次刷新）

  function lsGet(k, fallback) {
    try { var v = localStorage.getItem(k); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }
  function lsDel(k) {
    try { localStorage.removeItem(k); } catch (e) {}
  }

  var SUPABASE_URL = 'https://wanknivxcsrasdkkxmfr.supabase.co';
  var SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndhbmtuaXZ4Y3NyYXNka2t4bWZyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODczMzE4NjcsImV4cCI6MjEwMjkwNzg2N30.tqsFimERtYCxoh8J-8FlqxByWtX2gNnyaGo08jditrs';

  var sb = null;
  try {
    if (window.supabase) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON);
  } catch (e) { console.warn('supabase init failed', e); }

  var SC2TC = {
    '腾讯控股': '騰訊控股', '阿里巴巴': '阿里巴巴', '美团': '美團', '小米集团': '小米集團',
    '京东集团': '京東集團', '中国平安': '中國平安', '友邦保险': '友邦保險',
    '香港交易所': '香港交易所', '苹果': '蘋果', '英伟达': '輝達', '特斯拉': '特斯拉',
    '微软': '微軟', '亚马逊': '亞馬遜', '谷歌': '谷歌', '台积电': '台積電',
    '比亚迪': '比亞迪', '建设银行': '建設銀行', '工商银行': '工商銀行',
    '中国移动': '中國移動', '汇丰控股': '滙豐控股', '快手': '快手', '网易': '網易',
    '恒生指数': '恆生指數', '道琼斯': '道瓊斯', '纳斯达克': '納斯達克', '标普500': '標普500'
  };

  var PRESETS = {
    hk: [
      { symbol: 'HSI', name: '恆生指數', index: true },
      { symbol: '00700', name: '騰訊控股' },
      { symbol: '09988', name: '阿里巴巴-SW' },
      { symbol: '03690', name: '美團-W' },
      { symbol: '01810', name: '小米集團-W' },
      { symbol: '09618', name: '京東集團-SW' },
      { symbol: '02318', name: '中國平安' },
      { symbol: '01299', name: '友邦保險' },
      { symbol: '00388', name: '香港交易所' },
      { symbol: '00005', name: '滙豐控股' },
      { symbol: '00941', name: '中國移動' }
    ],
    us: [
      { symbol: 'DJI', name: '道瓊斯', index: true },
      { symbol: 'IXIC', name: '納斯達克', index: true },
      { symbol: 'INX', name: '標普500', index: true },
      { symbol: 'AAPL', name: '蘋果' },
      { symbol: 'NVDA', name: '輝達' },
      { symbol: 'TSLA', name: '特斯拉' },
      { symbol: 'MSFT', name: '微軟' },
      { symbol: 'AMZN', name: '亞馬遜' },
      { symbol: 'GOOGL', name: 'Alphabet' },
      { symbol: 'META', name: 'Meta' }, // 搜尋用 US_NEWS_EXTRA
      { symbol: 'AMD', name: '超微半導體' },
      { symbol: 'BRK.B', name: '波克夏B' },
      { symbol: 'TSM', name: '台積電' }
    ]
  };

  var MARKET_INDICES = [
    { market: 'hk', symbol: 'HSI', name: '恆生指數', index: true },
    { market: 'us', symbol: 'DJI', name: '道瓊斯', index: true },
    { market: 'us', symbol: 'INX', name: '標普500', index: true }
  ];

  var NAME_MAP = {};
  PRESETS.hk.forEach(function (p) { NAME_MAP['hk:' + p.symbol] = p.name; });
  PRESETS.us.forEach(function (p) { NAME_MAP['us:' + p.symbol] = p.name; });

  var watchlist = [];
  var watchlistDrag = null;
  var quotes = {};
  var corporateEvents = {}; // key -> events payload
  var fundamentalsCache = {};

  var currentPage = 'watchlist';
  var pageVersion = 0;
  var ALLOWED_INTERVALS = [0, 60000, 300000];
  var pollInterval = parseInt(lsGet(INTERVAL_KEY, '0'), 10);
  if (pollInterval === 30000) pollInterval = 60000;
  if (ALLOWED_INTERVALS.indexOf(pollInterval) < 0) pollInterval = 0;
  lsSet(INTERVAL_KEY, String(pollInterval));
  var pollTimer = null;
  var selectedKey = null;
  var inFlight = false;
  var quoteRequestQueue = Promise.resolve();
  var consecutiveFails = 0;
  var updatedAtTimer = null;
  var isOnline = navigator.onLine;
  var hasFetchedOnce = false;
  var syncTimer = null;
  var searchTimer = null;
  var searchSeq = 0;
  var searching = false;
  var sessionToastState = {};
  try { sessionToastState = JSON.parse(lsGet(SESSION_TOAST_KEY, '{}') || '{}'); } catch (e) { sessionToastState = {}; }

  var fmtHK = null, fmtUS = null;
  try {
    fmtHK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Hong_Kong', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
    fmtUS = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
  } catch (e) {}

  function makeKey(market, symbol) { return market + ':' + symbol; }
  function escapeHtml(str) {
    if (str == null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function showToast(msg, duration, cls) {
    duration = duration || 2400;
    var container = document.getElementById('toasts');
    if (!container) return;
    while (container.children.length >= 3) {
      container.removeChild(container.firstChild);
    }
    var type = 'info';
    var title = msg;
    var sub = '';
    if (cls === 'session') type = 'session';
    else if (cls === 'success' || cls === 'error' || cls === 'warn') type = cls;
    // 常見訊息自動分類（勿用單獨「已」，會誤判「額度已用完」）
    if (type === 'info') {
      if (/失敗|無法|錯誤|請檢查|用完|最多|限制|重試/.test(msg)) type = 'error';
      else if (/離線|不穩|更新中|正在更新|請稍|約 \d+ 秒/.test(msg)) type = 'warn';
      else if (/成功|完成|已載入|已儲存|已加入|已移除|已設為|已關閉|已清空|已恢復|已設為|載入雲端|儲存到雲端/.test(msg)) type = 'success';
    }
    var icons = { info: 'i', success: '✓', error: '!', warn: '!', session: '◎' };
    // 拆標題／副文：若含括號或「·」
    var m = msg.match(/^(.*?)（(.*)）$/);
    if (m) { title = m[1]; sub = m[2]; }
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML =
      '<div class="toast-icon" aria-hidden="true">' + icons[type] + '</div>' +
      '<div class="toast-body">' +
        '<div class="toast-title"></div>' +
        (sub ? '<div class="toast-sub"></div>' : '') +
      '</div>';
    el.querySelector('.toast-title').textContent = title;
    if (sub) el.querySelector('.toast-sub').textContent = sub;
    container.appendChild(el);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.remove(); }, 280);
    }, duration);
  }
  var networkStatus = null;
  var sessionStatusText = '';
  var sessionStatusTone = 'closed'; // open | closed | session

  function setStatus(kind, text) {
    networkStatus = kind ? { kind: kind, text: text } : null;
    paintStatusBar();
  }
  function paintStatusBar() {
    var bar = document.getElementById('status-bar');
    bar.classList.remove('offline', 'warn', 'session', 'open', 'closed');
    if (networkStatus) {
      bar.classList.add('show');
      if (networkStatus.kind === 'offline') bar.classList.add('offline');
      else if (networkStatus.kind === 'warn') bar.classList.add('warn');
      bar.textContent = networkStatus.text;
      return;
    }
    if (sessionStatusText) {
      bar.classList.add('show', 'session');
      if (sessionStatusTone === 'open') bar.classList.add('open');
      if (sessionStatusTone === 'closed') bar.classList.add('closed');
      bar.textContent = sessionStatusText;
      return;
    }
    bar.classList.remove('show');
    bar.textContent = '';
  }
  function num(v) { var n = parseFloat(v); return isNaN(n) ? null : n; }
  function isIndexSymbol(market, symbol) {
    if (market === 'hk') return symbol === 'HSI';
    return symbol === 'DJI' || symbol === 'IXIC' || symbol === 'INX' || symbol === '.DJI' || symbol === '.IXIC' || symbol === '.INX';
  }
  function formatPrice(n, market, symbol) {
    if (n == null || isNaN(n)) return '—';
    if (market === 'hk') {
      if (isIndexSymbol(market, symbol)) return n.toFixed(2);
      // 港股按價位動態精度：低價股 3 位，其餘 2 位（避免 700.000）
      var abs = Math.abs(n);
      if (abs < 10) return n.toFixed(3);
      return n.toFixed(2);
    }
    return n.toFixed(2);
  }
  function formatChange(change, pct, market) {
    if (change == null || isNaN(change)) return { text: '—', cls: 'flat' };
    var sign = change > 0 ? '+' : '';
    var cls = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
    var dec = (market === 'hk' && Math.abs(change) < 10) ? 3 : 2;
    if (pct == null || isNaN(pct)) return { text: sign + change.toFixed(dec), cls: cls };
    return { text: sign + change.toFixed(dec) + ' (' + sign + pct.toFixed(2) + '%)', cls: cls };
  }
  function formatVol(v) {
    if (v == null || isNaN(v) || !v) return '—';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '億';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '萬';
    return Math.round(v).toLocaleString('zh-Hant');
  }
  function formatTurnover(v, currency) {
    if (v == null || isNaN(v) || !v) return '—';
    var prefix = currency === 'HKD' ? 'HK$' : currency === 'USD' ? 'US$' : (currency ? currency + ' ' : '');
    return prefix + formatVol(v);
  }
  // OpenCC 簡轉繁（CDN）；失敗時用詞表兜底
  var s2tConverter = null;
  try {
    if (window.OpenCC && OpenCC.Converter) {
      s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' });
    }
  } catch (e) { console.warn('OpenCC init failed', e); }

  function toTraditional(name) {
    if (!name) return name;
    if (SC2TC[name]) return SC2TC[name];
    var out = name;
    Object.keys(SC2TC).forEach(function (sc) {
      if (out.indexOf(sc) !== -1) out = out.split(sc).join(SC2TC[sc]);
    });
    if (s2tConverter) {
      try { out = s2tConverter(out); } catch (e) {}
    }
    return out;
  }

  // 新聞搜尋用：東方財富對簡體關鍵字命中率更高
  function toSimplifiedForSearch(name) {
    if (!name) return name;
    var out = String(name);
    Object.keys(SC2TC).forEach(function (sc) {
      var tc = SC2TC[sc];
      if (tc && out.indexOf(tc) !== -1) out = out.split(tc).join(sc);
    });
    // 常見美股繁體名兜底
    out = out
      .replace(/蘋果/g, '苹果')
      .replace(/輝達/g, '英伟达')
      .replace(/微軟/g, '微软')
      .replace(/亞馬遜/g, '亚马逊')
      .replace(/波克夏/g, '伯克希尔')
      .replace(/台積電/g, '台积电')
      .replace(/超微半導體/g, 'AMD');
    return out;
  }

  var US_NEWS_EXTRA_KEYWORDS = {
    AAPL: ['苹果', '苹果公司'],
    NVDA: ['英伟达'],
    TSLA: ['特斯拉'],
    MSFT: ['微软'],
    AMZN: ['亚马逊'],
    GOOGL: ['谷歌', 'Alphabet'],
    GOOG: ['谷歌', 'Alphabet'],
    META: ['Meta', '元宇宙'],
    AMD: ['AMD'],
    'BRK.B': ['伯克希尔'],
    BRK_B: ['伯克希尔'],
    TSM: ['台积电'],
    INTC: ['英特尔'],
    NFLX: ['奈飞'],
    BABA: ['阿里巴巴'],
    PDD: ['拼多多'],
    BIDU: ['百度'],
    NIO: ['蔚来'],
    XPEV: ['小鹏'],
    LI: ['理想汽车'],
    SPCX: ['SpaceX'],
    SPACE: ['SpaceX'],
    PLTR: ['Palantir'],
    AVGO: ['博通'],
    ORCL: ['甲骨文'],
    CRM: ['Salesforce'],
    COIN: ['Coinbase'],
    HOOD: ['Robinhood'],
    QCOM: ['高通'],
    MU: ['美光'],
    ARM: ['Arm'],
    SMCI: ['超微电脑'],
    ASML: ['ASML']
  };

  function lookupName(market, symbol, rawName) {
    var key = makeKey(market, symbol);
    if (NAME_MAP[key]) return NAME_MAP[key];
    if (rawName) {
      var tc = toTraditional(rawName);
      if (/[\u4e00-\u9fff]/.test(tc)) {
        NAME_MAP[key] = tc; // 快取繁中名，加入自選後仍顯示繁體
        return tc;
      }
      if (/^[\x20-\x7E]+$/.test(rawName) && /[A-Za-z]/.test(rawName)) {
        NAME_MAP[key] = rawName;
        return rawName;
      }
    }
    return symbol;
  }

  function normalizeWatchlist(items) {
    if (!Array.isArray(items)) return [];
    var seen = {};
    var out = [];
    items.forEach(function (x) {
      if (!x || !x.symbol || (x.market !== 'hk' && x.market !== 'us')) return;
      var symbol = String(x.symbol);
      if (x.market === 'hk' && /^\d+$/.test(symbol)) {
        symbol = symbol.replace(/^0+/, '') || '0';
        if (symbol.length > 5) return;
        symbol = symbol.padStart(5, '0');
      }
      var key = makeKey(x.market, symbol);
      if (seen[key]) return;
      seen[key] = true;
      out.push({ key: key, symbol: symbol, market: x.market });
    });
    return out;
  }

  function isOnlyDefaultWatchlist(items) {
    var defaults = ['hk:HSI', 'hk:00700', 'us:DJI', 'us:AAPL', 'us:NVDA'];
    return items.length === defaults.length &&
      items.every(function (item) { return defaults.indexOf(item.key) !== -1; });
  }

  function loadWatchlist() {
    var raw = lsGet(STORAGE_KEY, null);
    // 有 v2 資料（含空陣列）= 已初始化，不可再播種
    if (raw !== null) {
      try { watchlist = normalizeWatchlist(JSON.parse(raw) || []); } catch (e) { watchlist = []; }
      if (!lsGet(INIT_KEY, null) && isOnlyDefaultWatchlist(watchlist)) watchlist = [];
      lsSet(INIT_KEY, '1');
      lsSet(STORAGE_KEY, JSON.stringify(watchlist));
    } else {
      var old = lsGet(STORAGE_KEY_V1, null);
      if (old) {
        try {
          var arr = JSON.parse(old);
          if (Array.isArray(arr)) {
            // 先補 market，再經 normalize 把港股補成 5 位，避免 0700 / 00700 雙 key
            watchlist = normalizeWatchlist(arr.map(function (w) {
              var market = w.market || (/^\d+$/.test(String(w.symbol || '')) ? 'hk' : 'us');
              return { market: market, symbol: w.symbol };
            }));
            if (isOnlyDefaultWatchlist(watchlist)) watchlist = [];
            lsSet(STORAGE_KEY, JSON.stringify(watchlist));
            lsSet(INIT_KEY, '1');
            return;
          }
        } catch (e) {}
      }
      if (!lsGet(INIT_KEY, null)) {
        watchlist = [];
        lsSet(STORAGE_KEY, JSON.stringify(watchlist));
        lsSet(INIT_KEY, '1');
      }
    }
    if (watchlist.length && watchlist[0] && !watchlist[0].key) {
      watchlist = watchlist.map(function (w) {
        return { key: makeKey(w.market, w.symbol), symbol: w.symbol, market: w.market };
      });
      lsSet(STORAGE_KEY, JSON.stringify(watchlist));
    }
  }

  function syncPushItemsIfEnabled() {
    if (!isAlertEnabled()) return;
    if (!navigator.serviceWorker) return;
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      if (sub) return upsertPushRegistry(sub);
    }).catch(function () {});
  }

  function saveWatchlist() {
    lsSet(STORAGE_KEY, JSON.stringify(watchlist));
    lsSet(INIT_KEY, '1');
    scheduleSyncUp();
    try { syncPushItemsIfEnabled(); } catch (e) {}
  }

  var EMAIL_KEY = 'quote_cloud_email_v1';
  var boundEmail = lsGet(EMAIL_KEY, '') || '';
  var emailDraft = boundEmail;

  function scheduleSyncUp() {
    if (!sb || !boundEmail) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncWatchlistUp(); }, 800);
  }

  // 與其他 app 相同：id = quote_watchlist_{email}（email 接在資料鍵後面）
  function cloudRowId(email) {
    var e = (email != null ? email : boundEmail) || '';
    e = String(e).trim().toLowerCase();
    if (!e || e.indexOf('@') < 1) return null;
    return 'quote_watchlist_' + e;
  }

  async function syncWatchlistUp() {
    if (!sb) return false;
    var id = cloudRowId();
    if (!id) return false;
    try {
      var res = await sb.from('notepad_data').upsert({
        id: id,
        data: { items: watchlist },
        updated_at: new Date().toISOString()
      }, { onConflict: 'id' });
      if (res.error) throw res.error;
      return true;
    } catch (e) {
      console.warn('sync up', e);
      return false;
    }
  }

  function mergeWatchlists(localItems, remoteItems) {
    // 保留本機順序；雲端有、本機沒有的附加在後，避免靜默下載蓋掉未上傳的本地新增
    var local = normalizeWatchlist(localItems || []);
    var remote = normalizeWatchlist(remoteItems || []);
    var seen = {};
    var merged = [];
    local.forEach(function (item) {
      if (!seen[item.key]) {
        seen[item.key] = true;
        merged.push(item);
      }
    });
    remote.forEach(function (item) {
      if (!seen[item.key]) {
        seen[item.key] = true;
        merged.push(item);
      }
    });
    return merged;
  }

  async function syncWatchlistDown(opts) {
    opts = opts || {};
    if (!sb) return;
    var id = cloudRowId();
    if (!id) return;
    try {
      var res = await sb.from('notepad_data').select('data,updated_at').eq('id', id).maybeSingle();
      if (res.error) throw res.error;
      var items = null;
      if (res.data && res.data.data) {
        if (Array.isArray(res.data.data.items)) items = res.data.data.items;
        else if (Array.isArray(res.data.data)) items = res.data.data;
      }
      if (items) {
        var before = watchlist.map(function (w) { return w.key; }).join(',');
        // 手動「載入」可選 replace；啟動靜默同步一律 merge
        if (opts.replace) {
          watchlist = normalizeWatchlist(items);
        } else {
          watchlist = mergeWatchlists(watchlist, items);
        }
        lsSet(STORAGE_KEY, JSON.stringify(watchlist));
        lsSet(INIT_KEY, '1');
        renderWatchlist(true);
        renderPresets();
        var after = watchlist.map(function (w) { return w.key; }).join(',');
        if (opts.toast !== false) {
          showToast(before === after ? '已與雲端同步' : '已合併雲端自選');
        }
        // 合併後若本機多了項目，排程上傳，避免雲端一直是舊資料
        if (before !== after) scheduleSyncUp();
      } else if (opts.uploadIfEmpty) {
        var ok = await syncWatchlistUp();
        if (opts.toast !== false) showToast(ok ? '雲端尚無資料，已上傳本機自選' : '上傳失敗（請檢查 RLS 權限）');
      } else if (opts.toast !== false) {
        showToast('雲端尚無此 Email 的自選');
      }
    } catch (e) {
      console.warn('sync down', e);
      showToast('讀取失敗：' + (e.message || '請檢查權限'));
    }
  }

  function renderAuthPanel() {
    var el = document.getElementById('auth-panel');
    if (!sb) {
      el.innerHTML = '<div style="font-size:13px;color:var(--text-tertiary)">同步功能不可用</div>';
      return;
    }
    el.innerHTML =
      '<div class="auth-form">' +
        '<input type="email" id="auth-email" placeholder="your@email.com" autocomplete="email" value="' + escapeHtml(emailDraft || boundEmail) + '" />' +
        '<div class="auth-row">' +
          '<button class="pill primary" id="btn-load">載入</button>' +
          '<button class="pill" id="btn-save">儲存</button>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--text-tertiary);line-height:1.4;margin-top:6px">' +
          '與其他資料相同：id = quote_watchlist_你的email。不寄信、不登入。' +
        '</div>' +
      '</div>';
    var emailInput = document.getElementById('auth-email');
    emailInput.addEventListener('input', function () { emailDraft = emailInput.value; });
    function bindEmailFromInput() {
      var email = emailInput.value.trim().toLowerCase();
      if (!email || email.indexOf('@') < 1) { showToast('請輸入有效 Email'); return null; }
      boundEmail = email;
      emailDraft = email;
      lsSet(EMAIL_KEY, boundEmail);
      return email;
    }
    document.getElementById('btn-load').onclick = async function () {
      if (!bindEmailFromInput()) return;
      // 使用者主動按「載入」時以雲端為準覆寫；啟動靜默同步則 merge
      await syncWatchlistDown({ toast: true, replace: true });
    };
    document.getElementById('btn-save').onclick = async function () {
      if (!bindEmailFromInput()) return;
      var ok = await syncWatchlistUp();
      showToast(ok ? '已儲存到雲端' : '儲存失敗（請檢查網路或 RLS 權限）');
    };
  }

  function fetchQuotes(items) {
    if (!items.length) return Promise.resolve({});
    function doFetch() {
      return requestQuotes(items).then(function (payload) {
        return payload.quotesMap || {};
      });
    }
    if (navigator.locks && navigator.locks.request) {
      return navigator.locks.request('quote-pwa-quotes', doFetch);
    }
    var queuedRequest = quoteRequestQueue.then(doFetch, doFetch);
    quoteRequestQueue = queuedRequest.then(function () {}, function () {});
    return queuedRequest;
  }

  function quoteErrorMessage(error, fallback) {
    var msg = error && error.message ? String(error.message) : '';
    if (/Failed to fetch|NetworkError|Load failed|網路/i.test(msg)) {
      return '無法連線行情伺服器，請檢查網路後重試';
    }
    if (msg) return msg;
    return fallback;
  }

  function quoteErrorToast(error, fallback) {
    showToast(quoteErrorMessage(error, fallback), 3200, 'error');
  }

  // 騰訊財經公開行情（瀏覽器直連，無需 API key / 無需 /api/market）
  var QT_URL = 'https://qt.gtimg.cn/q=';
  var SMARTBOX_URL = 'https://smartbox.gtimg.cn/s3/';
  var CLIENT_QUOTE_CACHE_TTL_MS = 15000;
  var clientQuoteCache = new Map();

  function toQtWire(item) {
    var sym = String(item.symbol || '').toUpperCase();
    if (item.market === 'hk') {
      if (sym === 'HSI') return 'hkHSI';
      var digits = sym.replace(/\D/g, '');
      return 'hk' + digits.padStart(5, '0');
    }
    if (sym === 'INX' || sym === '.INX') return 'usINX';
    if (sym === 'DJI' || sym === '.DJI') return 'usDJI';
    if (sym === 'IXIC' || sym === '.IXIC') return 'usIXIC';
    return 'us' + sym.replace(/^\./, '');
  }

  function decodeGbk(buf) {
    try {
      if (typeof TextDecoder !== 'undefined') {
        return new TextDecoder('gbk').decode(buf);
      }
    } catch (e) {}
    try {
      // 部分環境無 gbk：用 latin1 保數字欄位可解析（中文名可能亂碼）
      var u8 = new Uint8Array(buf);
      var s = '';
      for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return s;
    } catch (e2) {
      return '';
    }
  }

  function parseQtText(text) {
    var results = [];
    var re = /v_([^=]+)="([^"]*)"/g;
    var m;
    while ((m = re.exec(text)) !== null) {
      results.push({ wire: m[1], fields: m[2].split('~') });
    }
    return results;
  }

  function fieldsToQuote(fields, item) {
    if (!fields || fields.length < 5) return null;
    var close = num(fields[3]);
    if (close == null) return null;
    var prev = num(fields[4]);
    var open = num(fields[5]);
    var volume = num(fields[6]);
    var turnover = num(fields[37]);
    var change = num(fields[31]);
    var percent = num(fields[32]);
    var high = num(fields[33]);
    var low = num(fields[34]);
    var datetime = fields[30] || '';
    var currency = item.market === 'hk' ? 'HKD' : 'USD';
    if (item.market === 'us' && fields[35] && /^[A-Z]{3}$/.test(fields[35])) currency = fields[35];
    else if (item.market === 'hk' && fields[75] && /^[A-Z]{3}$/.test(fields[75])) currency = fields[75];
    var rawName = fields[1] || item.symbol;
    return {
      key: makeKey(item.market, item.symbol),
      market: item.market,
      symbol: item.symbol,
      name: lookupName(item.market, item.symbol, rawName),
      price: close,
      prevClose: prev,
      open: open,
      high: high,
      low: low,
      volume: volume || 0,
      turnover: turnover,
      change: change != null ? change : (prev != null ? close - prev : null),
      changePct: percent,
      currency: currency,
      time: datetime,
      source: 'tencent',
      fetchedAt: Date.now()
    };
  }

  function requestQuotes(items) {
    var normalized = items.map(function (item) {
      return { market: item.market, symbol: String(item.symbol).toUpperCase() };
    });
    var wires = normalized.map(toQtWire);
    var cacheKey = wires.slice().sort().join(',');
    var now = Date.now();
    var cached = clientQuoteCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.promise.then(function (map) {
        return { quotesMap: map, cached: true };
      });
    }
    if (cached) clientQuoteCache.delete(cacheKey);
    clientQuoteCache.forEach(function (entry, k) {
      if (entry.expiresAt <= now) clientQuoteCache.delete(k);
    });
    if (clientQuoteCache.size > 80) clientQuoteCache.delete(clientQuoteCache.keys().next().value);

    var entry = { expiresAt: Infinity, promise: null };
    entry.promise = fetch(QT_URL + wires.join(','), {
      cache: 'no-store',
      headers: { Accept: '*/*' }
    }).then(function (res) {
      if (!res.ok) throw new Error('行情 HTTP ' + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      var text = decodeGbk(buf);
      var parsed = parseQtText(text);
      var byWire = {};
      parsed.forEach(function (p) { byWire[p.wire] = p.fields; });
      var result = {};
      normalized.forEach(function (item, idx) {
        var wire = wires[idx];
        var fields = byWire[wire] || byWire['r_' + wire];
        var q = fieldsToQuote(fields, item);
        if (q) result[q.key] = q;
      });
      if (!Object.keys(result).length) throw new Error('無法解析行情資料');
      entry.expiresAt = Date.now() + CLIENT_QUOTE_CACHE_TTL_MS;
      return result;
    }).catch(function (err) {
      if (clientQuoteCache.get(cacheKey) === entry) clientQuoteCache.delete(cacheKey);
      throw err;
    });
    clientQuoteCache.set(cacheKey, entry);
    return entry.promise.then(function (map) {
      return { quotesMap: map, cached: false };
    });
  }


  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function loadAlertLog() {
    try {
      var o = JSON.parse(lsGet(ALERT_LOG_KEY, '{}') || '{}');
      return o && typeof o === 'object' ? o : {};
    } catch (e) { return {}; }
  }

  function saveAlertLog(log) {
    lsSet(ALERT_LOG_KEY, JSON.stringify(log));
  }

  function isAlertEnabled() {
    return lsGet(ALERT_ENABLED_KEY, '0') === '1';
  }

  function setAlertEnabled(on) {
    lsSet(ALERT_ENABLED_KEY, on ? '1' : '0');
  }

  async function showLocalAlert(title, body, tag) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      var reg = null;
      if (navigator.serviceWorker) {
        try { reg = await navigator.serviceWorker.ready; } catch (e) {}
      }
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body: body,
          icon: './icons/icon-192.png',
          tag: tag || 'quote-local',
          renotify: true,
          data: { url: './' }
        });
      } else {
        new Notification(title, { body: body, tag: tag || 'quote-local' });
      }
    } catch (e) {}
  }

  /** 報價更新後檢查 ≥5%（本機通知，App 開著或剛更新時） */
  function checkPriceAlerts(quotesMap) {
    if (!isAlertEnabled()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var day = new Date().toISOString().slice(0, 10);
    var log = loadAlertLog();
    var hits = [];
    Object.keys(quotesMap || {}).forEach(function (key) {
      var q = quotesMap[key];
      if (!q || q.changePct == null) return;
      if (Math.abs(q.changePct) < ALERT_PCT_THRESHOLD) return;
      var prev = log[key];
      if (prev && prev.day === day) return;
      log[key] = { day: day, pct: q.changePct };
      hits.push(q);
    });
    if (!hits.length) return;
    saveAlertLog(log);
    hits.slice(0, 5).forEach(function (q) {
      var sign = q.changePct > 0 ? '+' : '';
      showLocalAlert(
        q.name || q.symbol,
        '今日 ' + sign + Number(q.changePct).toFixed(2) + '%（門檻 ' + ALERT_PCT_THRESHOLD + '%）',
        'move-' + q.key
      );
    });
  }

  async function upsertPushRegistry(subscription) {
    if (!sb || !subscription) return false;
    var sub = subscription.toJSON ? subscription.toJSON() : subscription;
    var device = {
      endpoint: sub.endpoint,
      keys: sub.keys,
      email: (boundEmail || '').toLowerCase() || 'anonymous',
      items: watchlist.map(function (w) {
        return { market: w.market, symbol: w.symbol };
      }).filter(function (x) {
        return x.symbol && x.symbol !== 'HSI' && x.symbol !== 'DJI' && x.symbol !== 'IXIC' && x.symbol !== 'INX';
      }),
      updatedAt: new Date().toISOString(),
      lastAlerts: {}
    };
    // 指數也納入監控
    MARKET_INDICES.forEach(function (p) {
      if (!device.items.some(function (i) { return i.market === p.market && i.symbol === p.symbol; })) {
        device.items.push({ market: p.market, symbol: p.symbol });
      }
    });
    watchlist.forEach(function (w) {
      if (!device.items.some(function (i) { return i.market === w.market && i.symbol === w.symbol; })) {
        device.items.push({ market: w.market, symbol: w.symbol });
      }
    });

    var existing = null;
    try {
      var res = await sb.from('notepad_data').select('data').eq('id', PUSH_REG_ID).maybeSingle();
      existing = res && res.data && res.data.data;
    } catch (e) {}
    var devices = (existing && Array.isArray(existing.devices)) ? existing.devices.slice() : [];
    devices = devices.filter(function (d) { return d && d.endpoint && d.endpoint !== device.endpoint; });
    devices.push(device);
    // 最多保留 30 個裝置
    if (devices.length > 30) devices = devices.slice(-30);
    try {
      var up = await sb.from('notepad_data').upsert({
        id: PUSH_REG_ID,
        data: { devices: devices },
        updated_at: new Date().toISOString()
      });
      return !up.error;
    } catch (e) {
      return false;
    }
  }

  async function removePushRegistry(endpoint) {
    if (!sb || !endpoint) return;
    try {
      var res = await sb.from('notepad_data').select('data').eq('id', PUSH_REG_ID).maybeSingle();
      var existing = res && res.data && res.data.data;
      var devices = (existing && Array.isArray(existing.devices)) ? existing.devices : [];
      devices = devices.filter(function (d) { return d && d.endpoint !== endpoint; });
      await sb.from('notepad_data').upsert({
        id: PUSH_REG_ID,
        data: { devices: devices },
        updated_at: new Date().toISOString()
      });
    } catch (e) {}
  }

  async function enablePriceAlerts() {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      showToast('此瀏覽器不支援通知／推送', 2800, 'warn');
      return false;
    }
    var perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('未授權通知權限', 2800, 'warn');
      return false;
    }
    var reg = await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    var ok = await upsertPushRegistry(sub);
    setAlertEnabled(true);
    renderAlertSettings();
    showToast(ok ? '已開啟大幅波動通知（≥5%）' : '已開本機通知（雲端訂閱可能失敗）', 2800, 'success');
    return true;
  }

  async function disablePriceAlerts() {
    setAlertEnabled(false);
    try {
      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.getSubscription();
      if (sub) {
        await removePushRegistry(sub.endpoint);
        try { await sub.unsubscribe(); } catch (e) {}
      }
    } catch (e) {}
    renderAlertSettings();
    showToast('已關閉波動通知', 2200, 'success');
  }

  function renderAlertSettings() {
    var el = document.getElementById('alert-panel');
    if (!el) return;
    var on = isAlertEnabled();
    var perm = ('Notification' in window) ? Notification.permission : 'denied';
    el.innerHTML =
      '<div style="font-size:14px;color:var(--text-secondary);line-height:1.5;margin-bottom:12px">' +
        '自選／指數單日漲跌幅達到 <b>±' + ALERT_PCT_THRESHOLD + '%</b> 時通知你。<br />' +
        'App 開啟時會即時檢查；背景約每 10 分鐘由伺服器檢查（需 Web Push）。' +
      '</div>' +
      '<div class="user-badge">通知權限：' + perm + ' · 狀態：' + (on ? '已開啟' : '關閉') + '</div>' +
      '<div class="auth-row">' +
        (on
          ? '<button class="pill" type="button" id="btn-alert-off">關閉通知</button>'
          : '<button class="pill primary" type="button" id="btn-alert-on">開啟 ≥5% 通知</button>') +
      '</div>';
    var onBtn = document.getElementById('btn-alert-on');
    var offBtn = document.getElementById('btn-alert-off');
    if (onBtn) onBtn.onclick = function () { enablePriceAlerts(); };
    if (offBtn) offBtn.onclick = function () { disablePriceAlerts(); };
  }

  function stockRowHtml(q, opts) {
    opts = opts || {};
    var market = (q && q.market) || opts.market || '';
    var symbol = (q && q.symbol) || opts.symbol || '';
    var key = (q && q.key) || opts.key || makeKey(market, symbol);
    var dragHandle = opts.reorder ?
      '<button type="button" class="drag-handle" aria-label="拖放排序" title="拖放排序">⠿</button>' : '';
    var liveBtn =
      '<button type="button" class="live-quote-btn" data-act="live" data-market="' + escapeHtml(market) +
      '" data-symbol="' + escapeHtml(symbol) + '" aria-label="更新即時報價" title="更新即時報價">⚡</button>';
    if (opts.loading) {
      return '<div class="card stock-row" data-key="' + escapeHtml(key) + '" data-market="' + escapeHtml(market) +
        '" data-symbol="' + escapeHtml(symbol) + '" tabindex="0" role="button">' +
        '<div class="stock-info"><div class="stock-name skeleton" style="width:100px;height:18px"></div>' +
        '<div class="stock-code">' + escapeHtml(symbol) + '</div></div>' +
        '<div class="stock-price-block"><div class="skeleton" style="width:70px;height:20px;margin-left:auto"></div></div>' +
        dragHandle + '</div>';
    }
    if (opts.failed || !q) {
      return '<div class="card stock-row" data-key="' + escapeHtml(key) + '" data-market="' + escapeHtml(market) +
        '" data-symbol="' + escapeHtml(symbol) + '" tabindex="0" role="button">' +
        '<div class="stock-info"><div class="stock-name" data-field="name">' + escapeHtml(opts.name || symbol || '—') + '</div>' +
        '<div class="stock-code">' + escapeHtml(symbol) + ' · ' + String(market).toUpperCase() + '</div></div>' +
        '<div class="stock-price-block" style="display:flex;align-items:center;gap:8px;justify-content:flex-end">' +
          '<div style="text-align:right"><div class="stock-price fail-text" data-field="price">—</div>' +
          '<div class="stock-change flat" data-field="change">無法取得</div></div>' +
          liveBtn +
        '</div>' + dragHandle + '</div>';
    }
    var ch = formatChange(q.change, q.changePct, q.market);
    var isLive = q.source === 'live' && q.fetchedAt && (Date.now() - q.fetchedAt) < LIVE_HOLD_MS;
    var liveMark = isLive ? '<span class="live-badge" data-field="live">即時</span>' : '';
    return '<div class="card stock-row" data-key="' + escapeHtml(q.key) + '" data-market="' + escapeHtml(q.market) +
      '" data-symbol="' + escapeHtml(q.symbol) + '" tabindex="0" role="button">' +
      '<div class="stock-info"><div class="stock-name" data-field="name">' + escapeHtml(q.name) + '</div>' +
      '<div class="stock-code">' + escapeHtml(q.symbol) + ' · ' + q.market.toUpperCase() + liveMark + '</div></div>' +
      '<div class="stock-price-block" style="display:flex;align-items:center;gap:8px;justify-content:flex-end">' +
        '<div style="text-align:right"><div class="stock-price" data-field="price">' + formatPrice(q.price, q.market, q.symbol) + '</div>' +
        '<div class="stock-change ' + ch.cls + '" data-field="change">' + ch.text + '</div></div>' +
        liveBtn +
      '</div>' + dragHandle + '</div>';
  }

  function updateRowPrices(container) {
    if (!container) return true;
    var rows = container.querySelectorAll('.stock-row[data-key]');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var q = quotes[row.dataset.key];
      var priceEl = row.querySelector('[data-field="price"]');
      var changeEl = row.querySelector('[data-field="change"]');
      var nameEl = row.querySelector('[data-field="name"]');
      if (!priceEl || !changeEl) continue;
      if (!q) {
        if (!priceEl.classList.contains('fail-text')) {
          priceEl.textContent = '—'; priceEl.classList.add('fail-text');
          changeEl.textContent = '無法取得'; changeEl.className = 'stock-change flat';
        }
        continue;
      }
      priceEl.classList.remove('fail-text');
      priceEl.textContent = formatPrice(q.price, q.market, q.symbol);
      var ch = formatChange(q.change, q.changePct, q.market);
      changeEl.textContent = ch.text;
      changeEl.className = 'stock-change ' + ch.cls;
      if (nameEl && nameEl.textContent !== q.name) nameEl.textContent = q.name;
      var codeEl = row.querySelector('.stock-code');
      if (codeEl) {
        var isLive = q.source === 'live' && q.fetchedAt && (Date.now() - q.fetchedAt) < LIVE_HOLD_MS;
        var badge = codeEl.querySelector('[data-field="live"]');
        if (isLive && !badge) {
          var span = document.createElement('span');
          span.className = 'live-badge';
          span.setAttribute('data-field', 'live');
          span.textContent = '即時';
          codeEl.appendChild(span);
        } else if (!isLive && badge) {
          badge.remove();
        }
      }
    }
    return true;
  }

  function renderWatchlist(forceFull) {
    var el = document.getElementById('watchlist-content');
    if (!watchlist.length) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">☆</div><p>尚未加入任何股票</p>' +
        '<p style="font-size:13px;margin-top:6px;color:var(--text-tertiary)">到「搜尋」加入港股或美股</p></div>';
      return;
    }
    if (!forceFull) {
      var existing = el.querySelectorAll('.stock-row[data-key]');
      var same = existing.length === watchlist.length &&
        Array.prototype.every.call(existing, function (row, i) {
          return row.dataset.key === watchlist[i].key && row.querySelector('[data-field="price"]');
        });
      if (same && updateRowPrices(el)) return;
    }
    el.innerHTML = watchlist.map(function (item) {
      var q = quotes[item.key];
      if (!q) {
        if (hasFetchedOnce || consecutiveFails > 0) {
          return stockRowHtml(null, { key: item.key, symbol: item.symbol, market: item.market, name: NAME_MAP[item.key] || item.symbol, failed: true, reorder: true });
        }
        return stockRowHtml(null, { key: item.key, symbol: item.symbol, market: item.market, loading: true, reorder: true });
      }
      return stockRowHtml(q, { reorder: true });
    }).join('');
  }

  function renderMarkets(forceFull) {
    var list = MARKET_INDICES;
    var el = document.getElementById('markets-content');
    var keys = list.map(function (p) { return makeKey(p.market, p.symbol); });
    if (!forceFull) {
      var existing = el.querySelectorAll('.stock-row[data-key]');
      var same = existing.length === keys.length &&
        Array.prototype.every.call(existing, function (row, i) {
          return row.dataset.key === keys[i] && row.querySelector('[data-field="price"]');
        });
      if (same && updateRowPrices(el)) return;
    }
    el.innerHTML = list.map(function (item) {
      var key = makeKey(item.market, item.symbol);
      var q = quotes[key];
      if (!q) {
        if (hasFetchedOnce || consecutiveFails > 0) {
          return stockRowHtml(null, { key: key, symbol: item.symbol, market: item.market, name: item.name, failed: true });
        }
        return stockRowHtml(null, { key: key, symbol: item.symbol, market: item.market, name: item.name, loading: true });
      }
      return stockRowHtml(q);
    }).join('');
  }

  function renderPresets() {
    var el = document.getElementById('presets');
    var all = PRESETS.hk.map(function (p) { return Object.assign({}, p, { market: 'hk' }); })
      .concat(PRESETS.us.map(function (p) { return Object.assign({}, p, { market: 'us' }); }));
    el.innerHTML = all.map(function (p) {
      var key = makeKey(p.market, p.symbol);
      var inList = watchlist.some(function (w) { return w.key === key; });
      return '<button class="pill preset ' + (inList ? 'primary' : '') + '" data-key="' + escapeHtml(key) +
        '" data-symbol="' + escapeHtml(p.symbol) + '" data-market="' + p.market + '">' + escapeHtml(p.name) + '</button>';
    }).join('');
  }

  function updateModalPrices() {
    if (!selectedKey || !quotes[selectedKey]) return false;
    var q = quotes[selectedKey];
    var root = document.getElementById('modal-content');
    if (!root || !root.querySelector('[data-field="price"]')) return false;
    var titleEl = root.querySelector('#modal-title');
    var metaEl = root.querySelector('[data-field="meta"]');
    if (titleEl) titleEl.textContent = q.name;
    if (metaEl) metaEl.textContent = q.symbol + ' · ' + q.market.toUpperCase() + ' · ' + (q.currency || '');
    var ch = formatChange(q.change, q.changePct, q.market);
    var priceColor = ch.cls === 'up' ? 'var(--up)' : ch.cls === 'down' ? 'var(--down)' : 'var(--text)';
    var priceEl = root.querySelector('[data-field="price"]');
    var changeEl = root.querySelector('[data-field="change"]');
    priceEl.textContent = formatPrice(q.price, q.market, q.symbol);
    priceEl.style.color = priceColor;
    changeEl.textContent = ch.text;
    changeEl.className = 'stock-change ' + ch.cls;
    var map = { turnover: formatTurnover(q.turnover, q.currency) };
    Object.keys(map).forEach(function (k) {
      var el = root.querySelector('[data-field="' + k + '"]');
      if (el) el.textContent = map[k];
    });
    var srcNote = root.querySelector('[data-field="src-note"]');
    if (srcNote) {
      srcNote.textContent = q.source === 'live'
        ? ('即時報價 · ' + '富途官方 REST' + '（約 2 分鐘內不會被列表覆蓋）')
        : '列表：騰訊財經 · 可按「更新即時報價」';
    }
    var toggle = document.getElementById('modal-toggle');
    if (toggle) {
      var inWatch = watchlist.some(function (w) { return w.key === selectedKey; });
      toggle.textContent = inWatch ? '移出自選' : '加入自選';
      toggle.className = 'pill ' + (inWatch ? '' : 'primary');
    }
    return true;
  }

  var modalPreviousFocus = null;

  function getModalFocusables() {
    var modal = document.getElementById('modal');
    if (!modal) return [];
    return Array.prototype.slice.call(modal.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function trapModalFocus(e) {
    if (e.key !== 'Tab') return;
    var modal = document.getElementById('modal');
    var focusables = getModalFocusables();
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !modal || !modal.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }


  function formatEventDate(iso) {
    if (!iso) return '—';
    var p = String(iso).split('-');
    if (p.length !== 3) return iso;
    return p[0] + '年' + Number(p[1]) + '月' + Number(p[2]) + '日';
  }

  function renderFundamentalsHtml(data, market, symbol) {
    function metric(value, suffix, decimals) {
      var n = Number(value);
      return value == null || !Number.isFinite(n) ? '—' : n.toFixed(decimals) + suffix;
    }
    if (!data || data.error) {
      return '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);color:var(--text-tertiary);font-size:13px">' +
        '公司基本資料暫不可用</div>';
    }
    var items = [
      { title: '市盈率（TTM）', value: metric(data.peRatio, ' 倍', 2) },
      { title: '息率', value: metric(data.dividendYield == null ? null : data.dividendYield * 100, '%', 2) },
      { title: '52週最高', value: formatPrice(data.yearHigh, market, symbol) },
      { title: '52週最低', value: formatPrice(data.yearLow, market, symbol) }
    ];
    var cards = items.map(function (item) {
      return '<div class="detail-item"><label>' + item.title + '</label><span>' +
        escapeHtml(item.value) + '</span></div>';
    }).join('');
    return '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">' +
      '<div style="font-weight:600;font-size:14px;margin-bottom:8px">估值與歷史區間</div>' +
      '<div class="detail-grid">' + cards + '</div>' +
      '<div style="margin-top:8px;font-size:11px;color:var(--text-tertiary)">市盈率按最新股價及過去十二個月每股盈利估算；息率按近12個月派息／最新股價估算。資料來源：Yahoo Finance</div></div>';
  }

  async function loadFundamentals(market, symbol) {
    var key = makeKey(market, symbol);
    if (fundamentalsCache[key] && Date.now() - fundamentalsCache[key]._ts < 6 * 3600 * 1000) {
      return fundamentalsCache[key];
    }
    var res = await fetch(marketApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ action: 'fundamentals', item: { market: market, symbol: symbol } })
    });
    var payload = await res.json();
    if (!res.ok) throw new Error(payload.error || 'fundamentals failed');
    payload._ts = Date.now();
    fundamentalsCache[key] = payload;
    return payload;
  }

  function renderReportHtml(report, error) {
    if (report && report.url) {
      var reportInstructions = report.source === 'SEC EDGAR'
        ? '在 SEC 結果選最新的 10-K／10-Q／20-F／6-K 文件，再開啟或下載'
        : '開啟官方 PDF 報告後可下載或另存';
      return '<div style="margin-top:12px"><a class="pill primary" href="' + escapeHtml(report.url) +
        '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;text-decoration:none">' +
        '查看／下載最新業績報告</a><div style="margin-top:6px;font-size:12px;color:var(--text-secondary)">' +
        escapeHtml(report.title || '業績報告') + (report.date ? ' · ' + escapeHtml(report.date) : '') +
        '</div><div style="margin-top:4px;font-size:11px;color:var(--text-tertiary)">來源：' +
        escapeHtml(report.source || '官方公告') + ' · ' + reportInstructions + '</div></div>';
    }
    return '<div style="margin-top:12px;font-size:12px;color:var(--text-tertiary)">' +
      (error ? '暫時無法取得官方業績報告，請稍後再試。' : '正在查找最新業績報告…') + '</div>';
  }

  async function loadLatestReport(market, symbol) {
    var res = await fetch(marketApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ action: 'latest_report', item: { market: market, symbol: symbol } })
    });
    var payload = await res.json();
    if (!res.ok) throw new Error(payload.error || 'latest report unavailable');
    return payload;
  }

  function renderEventsHtml(ev) {
    if (!ev || ev.error) {
      return '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);color:var(--text-tertiary);font-size:13px">企業日程暫不可用</div>';
    }
    var rows = [];
    if (ev.nextEarnings && ev.nextEarnings.date) {
      rows.push({ title: '下一次業績', value: formatEventDate(ev.nextEarnings.date), tag: '業績' });
    }
    if (ev.nextDividend && ev.nextDividend.date) {
      var amt = ev.nextDividend.amount != null ? (' · 每股 ' + ev.nextDividend.amount) : '';
      rows.push({ title: '即將除淨／派息', value: formatEventDate(ev.nextDividend.date) + amt, tag: '除淨' });
    }
    if (ev.lastDividend && ev.lastDividend.date) {
      var amt2 = ev.lastDividend.amount != null ? (' · 每股 ' + ev.lastDividend.amount) : '';
      rows.push({ title: '最近一次除淨', value: formatEventDate(ev.lastDividend.date) + amt2, tag: '除淨' });
    }
    if (ev.splits && ev.splits[0] && ev.splits[0].date) {
      var s = ev.splits[0];
      var ratio = (s.numerator && s.denominator) ? (s.numerator + ':' + s.denominator) : '';
      rows.push({ title: '最近拆股', value: formatEventDate(s.date) + (ratio ? (' · ' + ratio) : ''), tag: '拆股' });
    }
    // history list
    var hist = (ev.dividends || []).slice(0, 5);
    var histHtml = '';
    if (hist.length) {
      histHtml = '<div style="margin-top:10px;font-size:12px;color:var(--text-secondary)">近期派息紀錄</div><div style="margin-top:6px">' +
        hist.map(function (d) {
          return '<div style="display:flex;justify-content:space-between;font-size:13px;padding:4px 0;border-bottom:1px solid var(--border)">' +
            '<span>' + formatEventDate(d.date) + '</span>' +
            '<span>' + (d.amount != null ? d.amount : '—') + '</span></div>';
        }).join('') + '</div>';
    }
    if (!rows.length && !histHtml) {
      return '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);color:var(--text-tertiary);font-size:13px">暫無除淨／業績資料</div>';
    }
    var cards = rows.map(function (r) {
      return '<div class="detail-item" style="grid-column:1/-1"><label>' + r.title +
        ' <span style="font-size:11px;opacity:.7">' + r.tag + '</span></label><span>' + escapeHtml(r.value) + '</span></div>';
    }).join('');
    return '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">' +
      '<div style="font-weight:600;font-size:14px;margin-bottom:8px">企業日程</div>' +
      '<div class="detail-grid">' + cards + '</div>' + histHtml +
      '<div style="margin-top:8px;font-size:11px;color:var(--text-tertiary)">資料來源：Yahoo Finance · 日期可能為除淨日</div></div>';
  }

  async function loadCorporateEvents(market, symbol) {
    var key = makeKey(market, symbol);
    if (corporateEvents[key] && corporateEvents[key]._ts && Date.now() - corporateEvents[key]._ts < 6 * 3600 * 1000) {
      return corporateEvents[key];
    }
    try {
      var res = await fetch(marketApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ action: 'events', items: [{ market: market, symbol: symbol }] })
      });
      var payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'events failed');
      var ev = (payload.events && payload.events[0]) || null;
      if (ev) {
        ev._ts = Date.now();
        corporateEvents[key] = ev;
      }
      return ev;
    } catch (e) {
      return { error: e.message || 'failed' };
    }
  }

  var newsCache = { ts: 0, items: [], keys: '' };
  var newsLoading = false;
  var YAHOO_NEWS_PROXY = 'https://proxy.cors.dev/';

  function formatNewsTime(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso).slice(0, 16);
      var now = Date.now();
      var diff = (now - d.getTime()) / 1000;
      if (diff < 60) return '剛剛';
      if (diff < 3600) return Math.floor(diff / 60) + ' 分鐘前';
      if (diff < 86400) return Math.floor(diff / 3600) + ' 小時前';
      if (diff < 86400 * 2) return '昨天';
      return d.toLocaleDateString('zh-Hant', { month: 'numeric', day: 'numeric' }) +
        ' ' + d.toLocaleTimeString('zh-Hant', { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (e) {
      return '';
    }
  }

  var newsItemsById = {};
  var newsReaderOpen = false;

  function renderNews(items) {
    var el = document.getElementById('news-content');
    if (!el) return;
    newsItemsById = {};
    if (!items || !items.length) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">📰</div><p>暫無相關新聞</p>' +
        '<p style="font-size:13px;margin-top:6px;color:var(--text-tertiary)">請先在自選加入股票，或稍後再試</p></div>';
      return;
    }
    var cards = items.map(function (n, idx) {
      var id = 'n' + idx;
      newsItemsById[id] = n;
      var tag = n.symbol || '';
      var name = n.name || tag;
      var label = name && tag && name !== tag ? (name + ' · ' + tag) : (name || tag);
      var time = formatNewsTime(n.publishedAt || n.time || n.datetime);
      var source = n.source || n.publisher || '新聞';
      var summary = n.summary || n.description || n.content || '';
      return '<article class="news-item" data-news-id="' + id + '" tabindex="0" role="button">' +
        '<div class="news-item-inner">' +
          '<div class="news-top">' +
            (label ? '<span class="news-tag">' + escapeHtml(label) + '</span>' : '<span></span>') +
            (time ? '<span class="news-time">' + escapeHtml(time) + '</span>' : '') +
          '</div>' +
          '<div class="news-title">' + escapeHtml(n.title || '（無標題）') + '</div>' +
          (summary ? '<div class="news-summary">' + escapeHtml(summary) + '</div>' : '') +
          '<div class="news-footer">' +
            '<span class="news-source">' + escapeHtml(source) + '</span>' +
            '<span class="news-more">閱讀</span>' +
          '</div>' +
        '</div>' +
      '</article>';
    }).join('');
    el.innerHTML =
      '<div class="news-count-hint">共 ' + items.length + ' 則 · 近 3 天 · 僅中文 · 已轉繁體</div>' +
      '<div class="news-list">' + cards + '</div>';
    el.querySelectorAll('.news-item[data-news-id]').forEach(function (card) {
      card.addEventListener('click', function () {
        openNewsReader(card.getAttribute('data-news-id'));
      });
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openNewsReader(card.getAttribute('data-news-id'));
        }
      });
    });
  }

  function extractArticleText(html) {
    if (!html) return '';
    var text = '';
    try {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var meta = doc.querySelector('meta[name="description"]');
      if (meta && meta.getAttribute('content')) text = meta.getAttribute('content');
      var selectors = [
        '#ContentBody', '#contentBody', '#NewsContentBody', '#articleContent',
        '.article-body', '.news-content', '.txtinfos', '.content-body',
        'article', '[class*="article"]', '[class*="content"]'
      ];
      var best = '';
      selectors.forEach(function (sel) {
        doc.querySelectorAll(sel).forEach(function (node) {
          var t = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (t.length > best.length) best = t;
        });
      });
      if (best.length > text.length) text = best;
    } catch (e) {}
    text = stripHtmlTags(text).replace(/\s+/g, ' ').trim();
    // 去掉常見頁尾雜訊
    text = text.replace(/東方財富網[^。]{0,40}$/g, '').trim();
    return text;
  }

  async function fetchFullNewsBody(item) {
    var url = item.url || item.link || '';
    if (!url) return item.summary || item.content || '';
    // 已有較長正文就不重複抓
    var local = item.content || item.summary || '';
    if (local && local.length > 280) return local;
    var candidates = [url];
    // 東財可試 wap
    if (/eastmoney\.com\/a\//i.test(url)) {
      candidates.unshift(url.replace('finance.eastmoney.com', 'wap.eastmoney.com')
        .replace('http://', 'https://'));
    }
    for (var i = 0; i < candidates.length; i++) {
      try {
        var target = candidates[i];
        var res = await fetch(YAHOO_NEWS_PROXY + target, {
          cache: 'no-store',
          headers: { Accept: 'text/html,application/xhtml+xml' }
        });
        if (!res.ok) continue;
        var html = await res.text();
        var body = extractArticleText(html);
        if (body && body.length > 60) return toTraditional(body);
      } catch (e) {}
    }
    return toTraditional(local);
  }

  async function openNewsReader(id) {
    var item = newsItemsById[id];
    if (!item) {
      showToast('無法開啟此則新聞', 2000, 'warn');
      return;
    }
    var overlay = document.getElementById('news-reader-overlay');
    var sheet = document.getElementById('news-reader');
    var body = document.getElementById('news-reader-body');
    if (!overlay || !sheet || !body) {
      // DOM 缺失時退回原文
      if (item.url || item.link) {
        window.open(item.url || item.link, '_blank', 'noopener,noreferrer');
      } else {
        showToast('閱讀面板未就緒', 2000, 'error');
      }
      return;
    }

    var tag = item.symbol || '';
    var name = item.name || tag;
    var label = name && tag && name !== tag ? (name + ' · ' + tag) : (name || tag);
    var time = formatNewsTime(item.publishedAt || item.time || item.datetime);
    var source = item.source || item.publisher || '新聞';
    var href = item.url || item.link || '';

    body.innerHTML =
      '<div class="news-reader-meta">' +
        (label ? '<span class="news-tag">' + escapeHtml(label) + '</span>' : '') +
        (time ? '<span class="news-time">' + escapeHtml(time) + '</span>' : '') +
      '</div>' +
      '<h2 class="news-reader-title">' + escapeHtml(item.title || '') + '</h2>' +
      '<div class="news-reader-source">' + escapeHtml(source) + '</div>' +
      '<div class="news-reader-content"><div class="news-reader-loading">載入全文…</div></div>' +
      '<div class="news-reader-actions">' +
        (href ? '<a class="pill" href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">開啟原文</a>' : '') +
        '<button type="button" class="pill primary" id="news-reader-close-btn">關閉</button>' +
      '</div>';

    overlay.classList.add('show');
    sheet.classList.add('show');
    newsReaderOpen = true;
    document.body.classList.add('modal-open');

    var closeBtn = document.getElementById('news-reader-close-btn');
    if (closeBtn) closeBtn.onclick = closeNewsReader;

    var contentEl = body.querySelector('.news-reader-content');
    try {
      var full = await fetchFullNewsBody(item);
      if (!newsReaderOpen) return;
      if (full) {
        // 分段顯示
        var paras = full.split(/(?:\n{2,}|\s{2,}|。\s*)/).filter(function (p) { return p && p.trim(); });
        // 若切太碎，改用整段
        if (paras.length <= 1) {
          contentEl.innerHTML = '<p>' + escapeHtml(full) + '</p>';
        } else {
          // 重新用句號組回較自然段落
          var chunks = full.replace(/([。！？])\s*/g, '$1\n').split('\n').filter(Boolean);
          contentEl.innerHTML = chunks.map(function (c) {
            return '<p>' + escapeHtml(c.trim()) + '</p>';
          }).join('');
        }
      } else {
        contentEl.innerHTML = '<p class="news-reader-empty">暫時無法取得全文，請開啟原文閱讀。</p>';
      }
    } catch (e) {
      if (!newsReaderOpen) return;
      var fallback = item.summary || item.content || '';
      contentEl.innerHTML = fallback
        ? '<p>' + escapeHtml(toTraditional(fallback)) + '</p><p class="news-reader-empty">全文擷取失敗，以上為摘要。</p>'
        : '<p class="news-reader-empty">暫時無法取得全文，請開啟原文閱讀。</p>';
    }
  }

  function closeNewsReader() {
    var overlay = document.getElementById('news-reader-overlay');
    var sheet = document.getElementById('news-reader');
    if (overlay) overlay.classList.remove('show');
    if (sheet) sheet.classList.remove('show');
    newsReaderOpen = false;
    // 若股票詳情 modal 沒開著，才解除 body lock
    if (!document.getElementById('modal') || !document.getElementById('modal').classList.contains('show')) {
      document.body.classList.remove('modal-open');
    }
  }

  function toYahooSymbol(market, symbol) {
    var sym = String(symbol || '').toUpperCase();
    if (market === 'hk') {
      var digits = sym.replace(/\D/g, '');
      if (!digits) return null;
      return digits.replace(/^0+/, '') + '.HK';
    }
    if (sym === 'BRK.B') return 'BRK-B';
    return sym.replace(/^\./, '');
  }

  function stripHtmlTags(s) {
    return String(s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
  }

  function hasChinese(s) {
    return /[\u4e00-\u9fff]/.test(String(s || ''));
  }

  function newsToTraditional(n) {
    if (!n) return n;
    if (n.title) n.title = toTraditional(stripHtmlTags(n.title));
    if (n.summary) n.summary = toTraditional(stripHtmlTags(n.summary));
    if (n.source) n.source = toTraditional(String(n.source));
    if (n.name) n.name = toTraditional(String(n.name));
    return n;
  }

  async function fetchYahooNewsForQuery(query, stock) {
    // Yahoo 多為英文；只保留標題含中文的結果
    var url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' +
      encodeURIComponent(query) + '&quotesCount=0&newsCount=8&listsCount=0&enableFuzzyQuery=false';
    var res = await fetch(YAHOO_NEWS_PROXY + url, {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error('Yahoo HTTP ' + res.status);
    var data = await res.json();
    var news = (data && data.news) || [];
    return news.map(function (n) {
      var ts = n.providerPublishTime ? n.providerPublishTime * 1000 : null;
      return newsToTraditional({
        title: n.title || '',
        url: n.link || '',
        source: n.publisher || 'Yahoo Finance',
        publishedAt: ts ? new Date(ts).toISOString() : null,
        summary: '',
        market: stock.market,
        symbol: stock.symbol,
        name: lookupName(stock.market, stock.symbol)
      });
    }).filter(function (n) {
      return n.title && n.url && hasChinese(n.title);
    });
  }

  async function fetchEastMoneyNews(stock, keyword) {
    var kw = keyword || String(stock.symbol).replace(/\D/g, '') || stock.symbol;
    if (!kw) return [];
    var param = {
      uid: '',
      keyword: String(kw),
      type: ['cmsArticleWebOld'],
      client: 'web',
      clientType: 'web',
      clientVersion: 'curr',
      param: {
        cmsArticleWebOld: {
          searchScope: 'default',
          sort: 'default',
          pageIndex: 1,
          pageSize: 12,
          preTag: '',
          postTag: ''
        }
      }
    };
    var url = 'https://search-api-web.eastmoney.com/search/jsonp?cb=jQuery&param=' +
      encodeURIComponent(JSON.stringify(param)) + '&_=' + Date.now();
    var res = await fetch(url, { cache: 'no-store', headers: { Accept: '*/*' } });
    if (!res.ok) throw new Error('EastMoney HTTP ' + res.status);
    var text = await res.text();
    var m = text.match(/jQuery\((.*)\)\s*$/);
    if (!m) return [];
    var data = JSON.parse(m[1]);
    var rows = (((data || {}).result || {}).cmsArticleWebOld) || [];
    return rows.map(function (r) {
      var link = r.url || '';
      if (link && link.indexOf('http') !== 0) link = 'https://finance.eastmoney.com/a/' + (r.code || '') + '.html';
      return newsToTraditional({
        title: stripHtmlTags(r.title),
        url: link,
        source: r.mediaName || '東方財富',
        publishedAt: (function () {
          if (!r.date) return null;
          var raw = String(r.date).trim();
          // 2026-11-17 08:34:00
          var m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
          if (m) {
            var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
            if (!isNaN(d.getTime())) return d.toISOString();
          }
          var d2 = new Date(raw.replace(/-/g, '/'));
          return isNaN(d2.getTime()) ? null : d2.toISOString();
        })(),
        summary: stripHtmlTags(r.content || '').slice(0, 140),
        content: stripHtmlTags(r.content || ''),
        market: stock.market,
        symbol: stock.symbol,
        name: lookupName(stock.market, stock.symbol)
      });
    }).filter(function (n) {
      return n.title && hasChinese(n.title);
    });
  }

  async function fetchNewsForStock(stock) {
    var collected = [];
    var seen = {};
    function pushAll(arr) {
      (arr || []).forEach(function (n) {
        if (!n || !hasChinese(n.title)) return;
        var k = (n.url || n.title || '').toLowerCase();
        if (!k || seen[k]) return;
        seen[k] = true;
        collected.push(newsToTraditional(n));
      });
    }
    var name = lookupName(stock.market, stock.symbol);
    var tasks = [];
    var keywords = [];

    function addKw(k) {
      k = String(k || '').trim();
      if (!k || k.length < 2) return;
      if (keywords.indexOf(k) >= 0) return;
      keywords.push(k);
    }

    if (stock.market === 'hk') {
      var code = String(stock.symbol).replace(/\D/g, '').padStart(5, '0');
      addKw(code);
      if (name) {
        addKw(toSimplifiedForSearch(name));
        addKw(name);
      }
    } else {
      // 美股：中文／品牌名優先，英文代碼最後（代碼結果常偏舊）
      var sym = String(stock.symbol || '').toUpperCase();
      var extras = US_NEWS_EXTRA_KEYWORDS[sym] ||
        US_NEWS_EXTRA_KEYWORDS[sym.replace('.', '_')] ||
        US_NEWS_EXTRA_KEYWORDS[sym.replace('-', '.')] || [];
      extras.forEach(addKw);
      if (name && name !== stock.symbol) {
        var sc = toSimplifiedForSearch(name);
        if (hasChinese(sc)) addKw(sc);
        if (hasChinese(name)) addKw(name);
        // Meta / SpaceX 等英文品牌名也可搜到中文報導
        if (/^[A-Za-z][A-Za-z0-9.& -]{1,20}$/.test(name)) addKw(name);
      }
      // 代碼放最後；SpaceX 類用品牌比代碼好
      if (sym && sym.length <= 5 && !/^SPCX$/i.test(sym)) addKw(sym);
    }

    // 最多 3 個關鍵字，已按優先序
    keywords.slice(0, 3).forEach(function (kw) {
      tasks.push(fetchEastMoneyNews(stock, kw).catch(function () { return []; }));
    });

    var parts = await Promise.all(tasks);
    parts.forEach(pushAll);
    return collected.slice(0, 12);
  }

  async function loadNews(force) {
    var el = document.getElementById('news-content');
    if (!el) return;
    var stocks = watchlist.filter(function (w) {
      return w.symbol && !isIndexSymbol(w.market, w.symbol);
    });
    if (!stocks.length) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">📰</div><p>尚未加入股票</p>' +
        '<p style="font-size:13px;margin-top:6px;color:var(--text-tertiary)">到「自選」搜尋並加入後，這裡會顯示相關新聞</p></div>';
      return;
    }
    var keys = stocks.map(function (s) { return s.key; }).sort().join(',');
    var now = Date.now();
    if (!force && newsCache.keys === keys && newsCache.items.length && (now - newsCache.ts) < 15 * 60 * 1000) {
      renderNews(newsCache.items);
      return;
    }
    if (newsLoading) return;
    newsLoading = true;
    el.innerHTML = '<div class="empty"><div class="empty-icon">📰</div><p>載入新聞中…</p></div>';
    try {
      // 先試後端（若有），失敗則改客戶端抓 Yahoo／東方財富
      var list = [];
      try {
        var res = await fetch('/api/market', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            action: 'news',
            items: stocks.slice(0, 12).map(function (s) {
              return { market: s.market, symbol: s.symbol };
            })
          })
        });
        if (res.ok) {
          var payload = await res.json().catch(function () { return {}; });
          if (Array.isArray(payload.news)) list = payload.news;
          else if (Array.isArray(payload.items)) list = payload.items;
          else if (payload.data && Array.isArray(payload.data)) list = payload.data;
        }
      } catch (apiErr) {
        /* 後端不可用時走客戶端 */
      }

      if (!list.length) {
        var batch = stocks.slice(0, 15);
        var results = await Promise.all(batch.map(function (s) {
          return fetchNewsForStock(s).catch(function () { return []; });
        }));
        var seen = {};
        results.forEach(function (arr) {
          arr.forEach(function (n) {
            var k = (n.url || n.title || '').toLowerCase();
            if (!k || seen[k]) return;
            seen[k] = true;
            list.push(n);
          });
        });
      }

      var cutoff = Date.now() - 3 * 24 * 3600 * 1000; // 只顯示 3 天內
      list = list.map(function (n) {
        if (n.symbol && n.market) {
          n.name = n.name || lookupName(n.market, n.symbol, n.name);
        }
        return newsToTraditional(n);
      }).filter(function (n) {
        if (!n || !n.title || !hasChinese(n.title)) return false;
        var ts = new Date(n.publishedAt || n.time || n.datetime || 0).getTime();
        if (!ts || isNaN(ts)) return false; // 無日期的不顯示，避免混入過舊內容
        return ts >= cutoff;
      });
      list.sort(function (a, b) {
        var ta = new Date(a.publishedAt || a.time || a.datetime || 0).getTime();
        var tb = new Date(b.publishedAt || b.time || b.datetime || 0).getTime();
        return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta);
      });
      list = list.slice(0, 40);
      newsCache = { ts: now, items: list, keys: keys };
      renderNews(list);
      if (list.length) markUpdatedAt();
      if (!list.length) {
        el.innerHTML = '<div class="empty"><div class="empty-icon">📰</div><p>近 3 天暫無相關新聞</p>' +
          '<p style="font-size:13px;margin-top:6px;color:var(--text-tertiary)">可稍後再試，或換一批自選股票</p>' +
          '<button class="pill" type="button" id="btn-news-retry" style="margin-top:12px">重試</button></div>';
        var retryEmpty = document.getElementById('btn-news-retry');
        if (retryEmpty) retryEmpty.onclick = function () { loadNews(true); };
      }
    } catch (e) {
      console.warn('loadNews', e);
      el.innerHTML = '<div class="empty"><div class="empty-icon">📰</div><p>無法載入新聞</p>' +
        '<p style="font-size:13px;margin-top:6px;color:var(--text-tertiary)">' +
        escapeHtml(e.message || '請檢查網路連線') +
        '</p>' +
        '<button class="pill" type="button" id="btn-news-retry" style="margin-top:12px">重試</button></div>';
      var retry = document.getElementById('btn-news-retry');
      if (retry) retry.onclick = function () { loadNews(true); };
    } finally {
      newsLoading = false;
    }
  }

  // 富途官方 OpenAPI REST（HK 即時報價）
  // OAuth 2.1 + PKCE：設定頁「連接富途」後自動取得／刷新 Access Token。
  // Token 只保存在本機，不寫入 Supabase；前端不保存 client secret。
  var FUTU_API_BASE = 'https://webapi.futunn.com';
  // 已完成富途官方 Public OAuth Client 註冊；PWA 不再於瀏覽器呼叫 /oauth2/register。
  var FUTU_CLIENT_ID = '3255246d-831b-4add-93b6-39aefd8ec3f1';
  var FUTU_REDIRECT_URI = 'https://imkwong60.github.io/stocks/';
  // ★ 部署後請把 YOUR-PROJECT 改成你的 Vercel 網域（只需改這一行），並同步在 index.html 的 CSP connect-src 加入同一網域。
  var VERCEL_BASE = 'https://stocks-tau-roan.vercel.app';
  // 富途 token／報價接口不支援瀏覽器 CORS，改經自己的 Vercel 代轉（api/futu-proxy.js）。
  var FUTU_PROXY = VERCEL_BASE + '/api/futu-proxy';
  function futuProxyUrl(kind) {
    if (/YOUR-PROJECT/.test(VERCEL_BASE)) {
      throw new Error('尚未設定富途代轉網址：請在 app js 把 VERCEL_BASE 改成你的 Vercel 網域');
    }
    return FUTU_PROXY + '?p=' + kind;
  }
  // 美股即時報價、企業日程走 Vercel 的 api/market（GitHub Pages 沒有這個路徑）
  function marketApiUrl() {
    if (/YOUR-PROJECT/.test(VERCEL_BASE)) {
      throw new Error('尚未設定 Vercel 網域：請在 app js 把 VERCEL_BASE 改成你的 Vercel 網域');
    }
    return VERCEL_BASE + '/api/market';
  }
  var FUTU_OAUTH_SCOPE = 'quote:read';
  var FUTU_TOKEN_KEY = 'futu_oauth_token_v3';
  var FUTU_OAUTH_STATE_KEY = 'futu_oauth_state_v4';
  var FUTU_OAUTH_VERIFIER_KEY = 'futu_oauth_verifier_v4';
  var FUTU_OAUTH_REDIRECT_KEY = 'futu_oauth_redirect_v4';

  function getFutuTokenRecord() {
    try { return JSON.parse(lsGet(FUTU_TOKEN_KEY, '{}') || '{}'); } catch (e) { return {}; }
  }

  function setFutuTokenRecord(record) {
    if (record && record.access_token) lsSet(FUTU_TOKEN_KEY, JSON.stringify(record));
    else lsDel(FUTU_TOKEN_KEY);
  }

  function getFutuAccessToken() {
    return String(getFutuTokenRecord().access_token || '').trim();
  }

  function getFutuClientId() {
    return FUTU_CLIENT_ID;
  }

  function futuRedirectUri() {
    return FUTU_REDIRECT_URI;
  }

  function randomBase64Url(bytes) {
    var arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    var bin = '';
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  async function makePkcePair() {
    var verifier = randomBase64Url(48);
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    var bin = '';
    var bytes = new Uint8Array(digest);
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    var challenge = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    return { verifier: verifier, challenge: challenge };
  }

  function clearFutuOAuthSession() {
    try {
      localStorage.removeItem(FUTU_OAUTH_STATE_KEY);
      localStorage.removeItem(FUTU_OAUTH_VERIFIER_KEY);
      localStorage.removeItem(FUTU_OAUTH_REDIRECT_KEY);
    } catch (e) {}
    try {
      sessionStorage.removeItem(FUTU_OAUTH_STATE_KEY);
      sessionStorage.removeItem(FUTU_OAUTH_VERIFIER_KEY);
      sessionStorage.removeItem(FUTU_OAUTH_REDIRECT_KEY);
    } catch (e2) {}
  }

  function futuQuoteError(payload, status) {
    var msg = payload && (payload.ret_msg || payload.message || payload.error || payload.error_description);
    if (msg) return String(msg);
    if (status === 401) return '富途登入已失效，請在設定重新連接富途';
    if (status === 403) return '富途帳戶沒有可用的港股行情權限';
    if (status === 429) return '富途 API 請求過於頻繁，請稍後再試';
    return '富途即時行情查詢失敗（HTTP ' + status + '）';
  }

  async function startFutuOAuth() {
    if (!window.crypto || !crypto.subtle || !window.TextEncoder) {
      throw new Error('此瀏覽器不支援 OAuth PKCE，請更新瀏覽器');
    }
    var clientId = getFutuClientId();
    var redirectOrigin = new URL(futuRedirectUri()).origin;
    if (window.location.origin !== redirectOrigin) {
      throw new Error('請用 ' + futuRedirectUri() + ' 開啟本頁再連接富途（目前網域：' + window.location.origin + '，授權完會跳去另一個網域，讀唔到登入狀態）');
    }
    // Remove transactions from older builds so a stale callback can never
    // be mistaken for the current authorization attempt.
    try {
      localStorage.removeItem('futu_oauth_state_v3');
      localStorage.removeItem('futu_oauth_verifier_v3');
      localStorage.removeItem('futu_oauth_redirect_v3');
      sessionStorage.removeItem('futu_oauth_state_v3');
      sessionStorage.removeItem('futu_oauth_verifier_v3');
      sessionStorage.removeItem('futu_oauth_redirect_v3');
    } catch (e0) {}
    var pkce = await makePkcePair();
    var state = randomBase64Url(32);
    var redirectUri = futuRedirectUri();
    // GitHub Pages / mobile browsers can restore the callback in a new
    // browsing context. Keep the short-lived PKCE session in localStorage
    // so the callback can reliably recover it.
    localStorage.setItem(FUTU_OAUTH_STATE_KEY, state);
    localStorage.setItem(FUTU_OAUTH_VERIFIER_KEY, pkce.verifier);
    localStorage.setItem(FUTU_OAUTH_REDIRECT_KEY, redirectUri);

    var params = new URLSearchParams({
      client_id: clientId,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: FUTU_OAUTH_SCOPE,
      state: state
    });
    window.location.assign(FUTU_API_BASE + '/oauth2/authorize/confirm?' + params.toString());
  }

  async function futuTokenRequest(body) {
    try {
      return await fetch(futuProxyUrl('token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
    } catch (netErr) {
      if (/尚未設定/.test(String(netErr && netErr.message))) throw netErr;
      // 區分：連得到富途但被 CORS 擋住，還是根本連唔到
      var reachable = false;
      try {
        await fetch(futuProxyUrl('token'), {
          method: 'POST', mode: 'no-cors',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'grant_type=probe'
        });
        reachable = true;
      } catch (e2) {}
      console.warn('[futu oauth] token request failed', netErr, { reachable: reachable });
      throw new Error(reachable
        ? '代轉伺服器已連線，但回應被瀏覽器擋住；請檢查 api/futu-proxy.js 的 ALLOWED_ORIGIN，授權碼可能已用過，需重新連接'
        : '連唔到富途代轉伺服器：請檢查 VERCEL_BASE 網址、Vercel 是否已部署，以及 index.html CSP 的 connect-src 有冇加入該網域');
    }
  }

  async function exchangeFutuAuthorizationCode(code, state) {
    var savedState = localStorage.getItem(FUTU_OAUTH_STATE_KEY) || sessionStorage.getItem(FUTU_OAUTH_STATE_KEY) || '';
    var verifier = localStorage.getItem(FUTU_OAUTH_VERIFIER_KEY) || sessionStorage.getItem(FUTU_OAUTH_VERIFIER_KEY) || '';
    var redirectUri = localStorage.getItem(FUTU_OAUTH_REDIRECT_KEY) || sessionStorage.getItem(FUTU_OAUTH_REDIRECT_KEY) || futuRedirectUri();
    if (!savedState) {
      console.warn('[futu oauth] no saved state', { origin: location.origin, href: location.href.replace(/code=[^&]+/, 'code=…') });
      throw new Error('找不到今次富途授權狀態（目前網域：' + location.origin + '）；請在同一個分頁按「連接富途」，完成後不要重新整理');
    }
    if (!state) throw new Error('富途沒有把授權狀態帶回來；請重新按「連接富途」再做一次');
    if (state !== savedState) throw new Error('富途授權狀態與本次登入不一致；請重新按「連接富途」再做一次');
    if (!verifier) throw new Error('找不到 OAuth PKCE verifier，請重新連接');

    var body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: code,
      client_id: getFutuClientId(),
      redirect_uri: redirectUri,
      code_verifier: verifier
    });
    var res = await futuTokenRequest(body);
    var payload = null;
    try { payload = await res.json(); } catch (e) {}
    if (!res.ok || !payload || !payload.access_token) {
      throw new Error((payload && (payload.error_description || payload.error || payload.message)) || ('富途授權失敗（HTTP ' + res.status + '）'));
    }
    setFutuTokenRecord({
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || '',
      expires_at: Date.now() + Number(payload.expires_in || 7200) * 1000,
      scope: payload.scope || ''
    });
    clearFutuOAuthSession();
    history.replaceState(null, '', redirectUri);
    return payload;
  }

  async function refreshFutuAccessToken() {
    var record = getFutuTokenRecord();
    if (!record.refresh_token || !getFutuClientId()) throw new Error('富途登入已失效，請重新連接富途');
    var body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: record.refresh_token,
      client_id: getFutuClientId()
    });
    var res = await futuTokenRequest(body);
    var payload = null;
    try { payload = await res.json(); } catch (e) {}
    if (!res.ok || !payload || !payload.access_token) {
      setFutuTokenRecord({});
      throw new Error((payload && (payload.error_description || payload.error || payload.message)) || '富途登入已失效，請重新連接');
    }
    setFutuTokenRecord({
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || record.refresh_token,
      expires_at: Date.now() + Number(payload.expires_in || 7200) * 1000,
      scope: payload.scope || record.scope || ''
    });
    return payload.access_token;
  }

  async function getValidFutuAccessToken() {
    var record = getFutuTokenRecord();
    if (!record.access_token) throw new Error('尚未連接富途；請到「設定」→「富途官方行情」按「連接富途」');
    if (!record.expires_at || Number(record.expires_at) - Date.now() < 120000) {
      return refreshFutuAccessToken();
    }
    return record.access_token;
  }

  // 回傳該標的在富途的候選代碼（指數代碼有不確定時多給幾個，富途會略過無效代碼）
  function futuCodeCandidates(item) {
    var s = String(item.symbol || '').toUpperCase().replace(/^\./, '');
    if (item.market === 'hk') {
      if (s === 'HSI') return ['HK.800000'];
      var d = s.replace(/\D/g, '');
      return d ? ['HK.' + d.padStart(5, '0')] : [];
    }
    if (s === 'DJI') return ['US..DJI'];
    if (s === 'IXIC') return ['US..IXIC'];
    if (s === 'INX' || s === 'SPX') return ['US..SPX', 'US..INX'];
    return s ? ['US.' + s] : [];
  }

  async function fetchFutuQuotes(items) {
    var token = await getValidFutuAccessToken();
    var codeToItem = {};
    var codes = [];
    items.forEach(function (item) {
      futuCodeCandidates(item).forEach(function (c) {
        if (!codeToItem[c]) { codeToItem[c] = item; codes.push(c); }
      });
    });
    if (!codes.length) throw new Error('沒有有效的股票代碼');

    async function request(accessToken) {
      var res = await fetch(futuProxyUrl('quote'), {
        method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + accessToken },
        body: JSON.stringify({ code_list: codes })
      });
      var payload = null;
      try { payload = await res.json(); } catch (e) {}
      return { res: res, payload: payload };
    }

    var response = await request(token);
    if (response.res.status === 401) {
      token = await refreshFutuAccessToken();
      response = await request(token);
    }
    var res = response.res, payload = response.payload;
    if (!res.ok) throw new Error(futuQuoteError(payload, res.status));
    if (!payload || payload.ret_code !== 0) throw new Error(futuQuoteError(payload, res.status || 200));

    var list = payload.data && Array.isArray(payload.data.quote_list) ? payload.data.quote_list : [];
    var result = {};
    list.forEach(function (raw) {
      var code = String(raw.code || '').toUpperCase();
      var item = codeToItem[code];
      if (!item) return;
      var market = item.market, symbol = item.symbol;
      var prev = num(raw.prev_close_price), price = num(raw.last_price);
      if (price == null || price === 0) return;
      var change = price != null && prev != null ? price - prev : null;
      var pct = change != null && prev ? change / prev * 100 : null;
      var dataTime = num(raw.data_time);
      var tz = market === 'hk' ? 'Asia/Hong_Kong' : 'America/New_York';
      var timeText = dataTime ? new Date(dataTime).toLocaleString('zh-HK', { timeZone: tz, hour12: false }) + (market === 'us' ? '（美東）' : '') : '';
      var key = makeKey(market, symbol);
      result[key] = {
        key: key, market: market, symbol: symbol,
        name: lookupName(market, symbol, raw.tc_name || raw.name || raw.sc_name || symbol),
        price: price, prevClose: prev, open: num(raw.open_price), high: num(raw.high_price), low: num(raw.low_price),
        volume: num(raw.volume) || 0, turnover: num(raw.turnover), change: change, changePct: pct, currency: market === 'hk' ? 'HKD' : 'USD',
        time: timeText || raw.data_date || '',
        source: 'live', liveSource: 'futu', fetchedAt: Date.now()
      };
    });
    if (!Object.keys(result).length) throw new Error('富途沒有返回有效行情（請檢查代碼及該市場的行情權限）');
    return result;
  }

  async function applyLiveQuote(market, symbol, btn) {
    var key = makeKey(market, symbol);
    if (btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('busy');
    }
    try {
      var result = await fetchFutuQuotes([{ market: market, symbol: symbol }]);

      if (!result[key]) throw new Error('無報價資料');

      quotes[key] = result[key];
      if (quotes[key].change == null && quotes[key].price != null && quotes[key].prevClose != null) {
        quotes[key].change = quotes[key].price - quotes[key].prevClose;
      }
      if (quotes[key].changePct == null && quotes[key].change != null && quotes[key].prevClose) {
        quotes[key].changePct = quotes[key].change / quotes[key].prevClose * 100;
      }
      if (currentPage === 'watchlist') renderWatchlist(false);
      if (currentPage === 'markets') renderMarkets(false);
      if (selectedKey === key) updateModalPrices();
      markUpdatedAt();

      var srcLabel = '富途官方 REST';
      showToast('已更新即時報價（' + srcLabel + '）', 1800, 'success');
      return quotes[key];
    } catch (err) {
      quoteErrorToast(err, '即時報價更新失敗');
      throw err;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('busy');
      }
    }
  }

  var liveAllInFlight = false;
  var FUTU_LIVE_BATCH = 25; // 代轉 code_list 上限 50；預留候選碼擴展空間

  /** 自選全部走富途即時快照（按需，非推送） */
  async function refreshAllLiveQuotes() {
    if (liveAllInFlight) {
      showToast('即時更新進行中…', 1800, 'warn');
      return;
    }
    var items = watchlist.slice();
    if (currentPage === 'markets') {
      MARKET_INDICES.forEach(function (p) {
        var key = makeKey(p.market, p.symbol);
        if (!items.some(function (w) { return w.key === key; })) {
          items.push({ key: key, market: p.market, symbol: p.symbol });
        }
      });
    }
    if (!items.length) {
      showToast('自選清單是空的', 2200, 'warn');
      return;
    }
    if (!getFutuAccessToken()) {
      showToast('尚未連接富途；請到「設定」→「富途官方行情」連接', 3200, 'error');
      return;
    }
    liveAllInFlight = true;
    var btn = document.getElementById('btn-live-all');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('busy');
    }
    var dot = document.getElementById('refresh-dot');
    if (dot) {
      dot.classList.add('pulse');
      setTimeout(function () { dot.classList.remove('pulse'); }, 800);
    }
    showToast('正在以富途更新全部自選（' + items.length + '）…', 2200, 'warn');
    var merged = {};
    var errors = [];
    try {
      for (var i = 0; i < items.length; i += FUTU_LIVE_BATCH) {
        var batch = items.slice(i, i + FUTU_LIVE_BATCH);
        try {
          var part = await fetchFutuQuotes(batch);
          Object.keys(part).forEach(function (k) { merged[k] = part[k]; });
        } catch (batchErr) {
          errors.push(batchErr && batchErr.message ? batchErr.message : '批次失敗');
        }
      }
      var count = 0;
      Object.keys(merged).forEach(function (k) {
        var q = merged[k];
        if (!q) return;
        if (q.change == null && q.price != null && q.prevClose != null) {
          q.change = q.price - q.prevClose;
        }
        if (q.changePct == null && q.change != null && q.prevClose) {
          q.changePct = q.change / q.prevClose * 100;
        }
        quotes[k] = q;
        count += 1;
      });
      if (count) {
        checkPriceAlerts(merged);
        markUpdatedAt();
        if (currentPage === 'watchlist') renderWatchlist(false);
        if (currentPage === 'markets') renderMarkets(false);
        if (selectedKey && quotes[selectedKey]) updateModalPrices();
      }
      if (count && !errors.length) {
        showToast('已用富途即時更新 ' + count + ' 檔（約 2 分鐘內不被騰訊覆蓋）', 2800, 'success');
      } else if (count && errors.length) {
        showToast('已更新 ' + count + ' 檔；部分失敗：' + errors[0], 3600, 'warn');
      } else {
        showToast(errors[0] || '富途沒有返回有效行情', 3200, 'error');
      }
    } catch (err) {
      quoteErrorToast(err, '全部即時更新失敗');
    } finally {
      liveAllInFlight = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('busy');
      }
    }
  }

  function updateLiveAllButtonVisibility() {
    var btn = document.getElementById('btn-live-all');
    if (!btn) return;
    var show = currentPage === 'watchlist' || currentPage === 'markets';
    btn.style.display = show ? '' : 'none';
  }

  async function handleFutuOAuthCallback() {
    var url = new URL(window.location.href);
    var code = url.searchParams.get('code');
    var state = url.searchParams.get('state');
    var error = url.searchParams.get('error');
    if (!code && !error) return false;
    if (code) {
      var lastCode = '';
      try { lastCode = sessionStorage.getItem('futu_oauth_last_code') || ''; } catch (e0) {}
      if (lastCode === code) { history.replaceState(null, '', futuRedirectUri()); return true; }
      try { sessionStorage.setItem('futu_oauth_last_code', code); } catch (e1) {}
    }
    if (error) {
      clearFutuOAuthSession();
      history.replaceState(null, '', futuRedirectUri());
      showToast('富途授權取消或失敗：' + (url.searchParams.get('error_description') || error), 3200, 'error');
      return true;
    }
    try {
      await exchangeFutuAuthorizationCode(code, state || '');
      history.replaceState(null, '', futuRedirectUri());
      showToast('富途連接成功', 2200, 'success');
    } catch (e) {
      clearFutuOAuthSession();
      history.replaceState(null, '', futuRedirectUri());
      showToast(e.message || '富途授權失敗', 3500, 'error');
    }
    return true;
  }

  function renderFutuSettings() {
    var el = document.getElementById('futu-panel');
    if (!el) return;
    var record = getFutuTokenRecord();
    var connected = !!record.access_token;
    var scope = record.scope || '';
    el.innerHTML =
      '<div class="auth-form">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px">' +
          '<div style="font-size:14px;font-weight:600">' + (connected ? '● 已連接富途' : '○ 尚未連接富途') + '</div>' +
          '<div style="font-size:12px;color:var(--text-tertiary)">' + (connected ? 'OAuth 2.1 + PKCE' : '首次連接會開啟富途授權') + '</div>' +
        '</div>' +
        '<div class="auth-row">' +
          '<button class="pill primary" id="btn-futu-connect">' + (connected ? '重新授權' : '連接富途') + '</button>' +
          (connected ? '<button class="pill ghost" id="btn-futu-disconnect">解除連接</button>' : '') +
          '<button class="pill" id="btn-futu-test">測試行情</button>' +
        '</div>' +
        '<div id="futu-status" style="font-size:12px;color:var(--text-tertiary);line-height:1.5;margin-top:8px">' +
          (connected ? ('已授權行情讀取。' + (scope ? ' 權限：' + escapeHtml(scope) : '') + ' Token 會在到期前自動刷新。') : '已使用預先註冊的 Public Client；只要求 quote:read 行情權限。') +
        '</div>' +
      '</div>';

    var connectBtn = document.getElementById('btn-futu-connect');
    var status = document.getElementById('futu-status');
    connectBtn.onclick = async function () {
      connectBtn.disabled = true; connectBtn.classList.add('busy'); status.textContent = '正在準備富途授權…';
      try { await startFutuOAuth(); } catch (e) {
        status.textContent = e.message || '無法開始富途授權';
        showToast(e.message || '無法開始富途授權', 3200, 'error');
        connectBtn.disabled = false; connectBtn.classList.remove('busy');
      }
    };

    var disconnectBtn = document.getElementById('btn-futu-disconnect');
    if (disconnectBtn) disconnectBtn.onclick = function () {
      setFutuTokenRecord({});
      showToast('已解除富途連接', 1800, 'success');
      renderFutuSettings();
    };

    document.getElementById('btn-futu-test').onclick = async function () {
      var btn = this; btn.disabled = true; btn.classList.add('busy'); status.textContent = '正在測試富途港股行情…';
      try {
        var test = await fetchFutuQuotes([{ market: 'hk', symbol: '00700' }]);
        var q = test[makeKey('hk', '00700')];
        status.textContent = q ? ('連線成功 · 騰訊控股 ' + formatPrice(q.price, 'hk', '00700') + ' · ' + (q.time || '')) : '連線成功，但未返回測試股票';
        showToast('富途官方 REST 行情測試成功', 1800, 'success');
      } catch (e) {
        status.textContent = e.message || '測試失敗'; showToast(e.message || '富途行情測試失敗', 3200, 'error');
      } finally { btn.disabled = false; btn.classList.remove('busy'); }
    };
  }

  function openDetail(key, forceRebuild) {
    var q = quotes[key];
    if (!q) return;
    var modal = document.getElementById('modal');
    // 同 key 才可局部更新；換股票強制重建
    if (!forceRebuild && selectedKey === key && updateModalPrices()) {
      document.getElementById('modal-overlay').classList.add('show');
      modal.classList.add('show');
      document.body.classList.add('modal-open');
      return;
    }
    selectedKey = key;
    if (!document.body.classList.contains('modal-open')) {
      modalPreviousFocus = document.activeElement;
    }
    var ch = formatChange(q.change, q.changePct, q.market);
    var inWatch = watchlist.some(function (w) { return w.key === key; });
    var priceColor = ch.cls === 'up' ? 'var(--up)' : ch.cls === 'down' ? 'var(--down)' : 'var(--text)';
    document.getElementById('modal-content').innerHTML =
      '<div><div id="modal-title" style="font-size:20px;font-weight:700">' + escapeHtml(q.name) + '</div>' +
      '<div data-field="meta" style="font-size:13px;color:var(--text-secondary);margin-top:2px">' +
        escapeHtml(q.symbol) + ' · ' + q.market.toUpperCase() + ' · ' + escapeHtml(q.currency || '—') +
      '</div></div>' +
      '<div style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">' +
        '<div class="detail-price" data-field="price" style="color:' + priceColor + '">' + formatPrice(q.price, q.market, q.symbol) + '</div>' +
        '<button class="pill primary" id="modal-live-refresh" type="button" style="flex-shrink:0;height:36px;font-size:13px">更新即時報價</button>' +
      '</div>' +
      '<div class="stock-change ' + ch.cls + '" data-field="change" style="margin-top:6px;display:inline-flex">' + ch.text + '</div>' +
      '<div style="margin-top:4px;font-size:11px;color:var(--text-tertiary)" data-field="src-note">' +
        (q.source === 'live'
          ? ('即時報價 · ' + '富途官方 REST' + '（約 2 分鐘內不會被列表覆蓋）')
          : (q.market === 'hk' ? '列表：騰訊財經 · 可按「更新即時報價」' : '列表：騰訊財經 · 可按「更新即時報價」')) +
      '</div>' +
      '<div class="detail-grid">' +
      '<div class="detail-item"><label>成交額</label><span data-field="turnover">' + formatTurnover(q.turnover, q.currency) + '</span></div>' +
      '</div>' +
      '<div id="modal-report">' + (isIndexSymbol(q.market, q.symbol) ? '' : renderReportHtml(null, false)) + '</div>' +
      '<div id="modal-fundamentals"><div style="margin-top:16px;color:var(--text-tertiary);font-size:13px">載入公司基本資料…</div></div>' +
      '<div id="modal-events"><div style="margin-top:16px;color:var(--text-tertiary);font-size:13px">載入企業日程…</div></div>' +
      '<div class="modal-actions">' +
      '<button class="pill ' + (inWatch ? '' : 'primary') + '" id="modal-toggle">' + (inWatch ? '移出自選' : '加入自選') + '</button>' +
      '<button class="pill ghost" id="modal-close">關閉</button></div>';
    document.getElementById('modal-overlay').classList.add('show');
    modal.classList.add('show');
    document.body.classList.add('modal-open');
    loadCorporateEvents(q.market, q.symbol).then(function (ev) {
      if (selectedKey !== key) return; // 防競態：已切到其他股票／已關閉
      var box = document.getElementById('modal-events');
      if (box) box.innerHTML = renderEventsHtml(ev);
    });
    loadFundamentals(q.market, q.symbol).then(function (data) {
      if (selectedKey !== key) return;
      var box = document.getElementById('modal-fundamentals');
      if (box) box.innerHTML = renderFundamentalsHtml(data, q.market, q.symbol);
    }).catch(function () {
      if (selectedKey !== key) return;
      var box = document.getElementById('modal-fundamentals');
      if (box) box.innerHTML = renderFundamentalsHtml(null, q.market, q.symbol);
    });
    if (!isIndexSymbol(q.market, q.symbol)) {
      loadLatestReport(q.market, q.symbol).then(function (report) {
        if (selectedKey !== key) return;
        var box = document.getElementById('modal-report');
        if (box) box.innerHTML = renderReportHtml(report, false);
      }).catch(function () {
        if (selectedKey !== key) return;
        var box = document.getElementById('modal-report');
        if (box) box.innerHTML = renderReportHtml(null, true);
      });
    }
    var liveBtn = document.getElementById('modal-live-refresh');
    if (liveBtn) {
      liveBtn.onclick = function () {
        applyLiveQuote(q.market, q.symbol, liveBtn).then(function () {
          updateModalPrices();
        }).catch(function () {});
      };
    }
    document.getElementById('modal-toggle').onclick = function () {
      toggleWatch(q.market, q.symbol);
      updateModalPrices(); // 不重建，保留滾動
      if (currentPage === 'watchlist') renderWatchlist(true);
      renderPresets();
    };
    document.getElementById('modal-close').onclick = closeModal;
    // 開場把焦點放進 modal，避免焦點落在背景
    setTimeout(function () {
      var closeBtn = document.getElementById('modal-close');
      if (closeBtn) closeBtn.focus();
    }, 0);
  }

  function closeModal() {
    document.getElementById('modal-overlay').classList.remove('show');
    document.getElementById('modal').classList.remove('show');
    document.body.classList.remove('modal-open');
    document.getElementById('modal-content').innerHTML = '';
    selectedKey = null;
    var prev = modalPreviousFocus;
    modalPreviousFocus = null;
    if (prev && typeof prev.focus === 'function') {
      try { prev.focus(); } catch (e) {}
    }
  }

  function toggleWatch(market, symbol) {
    var key = makeKey(market, symbol);
    var idx = watchlist.findIndex(function (w) { return w.key === key; });
    if (idx >= 0) {
      watchlist.splice(idx, 1);
      showToast('已移除 ' + symbol);
      saveWatchlist();
      if (currentPage === 'watchlist') renderWatchlist(true);
      if (currentPage === 'news') loadNews(true);
      return;
    }
    watchlist.push({ key: key, symbol: symbol, market: market });
    showToast('已加入 ' + symbol);
    // 先落地狀態，避免 await 期間關頁丟資料、或 toast 與列表不同步
    saveWatchlist();
    if (currentPage === 'watchlist') renderWatchlist(true);
    if (currentPage === 'news') loadNews(true);
    // 行情非同步補；失敗不回滾加入
    if (!quotes[key]) {
      fetchQuotes([{ market: market, symbol: symbol }]).then(function (data) {
        if (data[key]) {
          quotes[key] = data[key];
          if (currentPage === 'watchlist') renderWatchlist(false);
          renderPresets();
          if (selectedKey === key) updateModalPrices();
        }
      }).catch(function (err) {
        quoteErrorToast(err, '無法取得行情');
      });
    }
  }

  function switchPage(page) {
    if (page === currentPage) return;
    var old = document.getElementById('page-' + currentPage);
    var next = document.getElementById('page-' + page);
    old.classList.remove('active'); old.classList.add('exit-left');
    setTimeout(function () { old.classList.remove('exit-left'); }, 320);
    next.classList.add('active');
    currentPage = page;
    pageVersion += 1;
    document.getElementById('page-title').textContent = next.dataset.title;
    document.querySelectorAll('.nav-item').forEach(function (n) {
      n.classList.toggle('active', n.dataset.page === page);
    });
    if (page === 'watchlist') {
      renderWatchlist(true);
      updateSearchVisibility();
    }
    if (page === 'markets') { renderMarkets(true); refresh(); }
    if (page === 'news') loadNews();
    if (page === 'settings') { renderAuthPanel(); renderFutuSettings(); renderAlertSettings(); }
    var refreshBtn = document.getElementById('btn-refresh');
    if (refreshBtn) {
      refreshBtn.setAttribute('aria-label', page === 'news' ? '更新新聞' : '重新整理');
      refreshBtn.title = page === 'news' ? '更新新聞' : '重新整理';
    }
    updateLiveAllButtonVisibility();
  }

  function collectNeeded() {
    var map = {};
    watchlist.forEach(function (w) { map[w.key] = { symbol: w.symbol, market: w.market }; });
    if (currentPage === 'markets') {
      MARKET_INDICES.forEach(function (p) {
        var key = makeKey(p.market, p.symbol);
        if (!map[key]) map[key] = { symbol: p.symbol, market: p.market };
      });
    }
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function markUpdatedAt() {
    var el = document.getElementById('updated-at');
    if (!el) return;
    el.textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
    el.classList.add('fresh');
    if (updatedAtTimer) clearTimeout(updatedAtTimer);
    updatedAtTimer = setTimeout(function () {
      el.classList.remove('fresh');
      updatedAtTimer = null;
    }, 3000);
  }

  async function refresh() {
    if (inFlight || document.visibilityState === 'hidden') { scheduleRefresh(); return; }
    if (!isOnline) { scheduleRefresh(); return; }
    inFlight = true;
    var ver = pageVersion;
    var pageAtStart = currentPage;
    var dot = document.getElementById('refresh-dot');
    if (dot) {
      dot.classList.add('pulse');
      setTimeout(function () { dot.classList.remove('pulse'); }, 800);
    }
    var needed = collectNeeded();
    if (!needed.length) { inFlight = false; hasFetchedOnce = true; scheduleRefresh(); return; }
    var offset = parseInt(lsGet(QUOTE_ROTATION_KEY, '0'), 10);
    if (!isFinite(offset) || offset < 0) offset = 0;
    offset = needed.length ? offset % needed.length : 0;
    var batch = [];
    for (var itemIndex = 0; itemIndex < Math.min(MAX_BATCH_SIZE, needed.length); itemIndex += 1) {
      batch.push(needed[(offset + itemIndex) % needed.length]);
    }
    lsSet(QUOTE_ROTATION_KEY, String((offset + batch.length) % needed.length));
    var hasMore = needed.length > batch.length;
    try {
      var data = await fetchQuotes(batch);
      Object.keys(data).forEach(function (k) {
        var existing = quotes[k];
        var incoming = data[k];
        // 保留剛用閃電取得的即時報價，避免被騰訊延遲價蓋掉
        if (existing && existing.source === 'live' && existing.fetchedAt &&
            (Date.now() - existing.fetchedAt) < LIVE_HOLD_MS) {
          // 仍可補名稱／成交額等非價格欄位
          if (incoming) {
            if (incoming.name && (!existing.name || existing.name === existing.symbol)) {
              existing.name = incoming.name;
            }
            if (incoming.volume && !existing.volume) existing.volume = incoming.volume;
            if (incoming.turnover && !existing.turnover) existing.turnover = incoming.turnover;
          }
          return;
        }
        quotes[k] = incoming;
      });
      checkPriceAlerts(data);
      consecutiveFails = 0;
      hasFetchedOnce = true;
      markUpdatedAt();
      if (isOnline) setStatus(null); else setStatus('offline', '目前離線 · 顯示快取行情');
      if (ver === pageVersion) {
        if (pageAtStart === 'watchlist' && currentPage === 'watchlist') renderWatchlist(false);
        if (pageAtStart === 'markets' && currentPage === 'markets') renderMarkets(false);
      }
      if (selectedKey) updateModalPrices();
      checkMarketSessionToasts();
    } catch (e) {
      consecutiveFails += 1;
      hasFetchedOnce = true;
      if (!navigator.onLine) setStatus('offline', '目前離線 · 顯示快取行情');
      else setStatus('warn', (e && e.message) ? String(e.message).slice(0, 60) : '行情連線不穩 · 重試中');
      if (ver === pageVersion) {
        if (currentPage === 'watchlist') renderWatchlist(true);
        if (currentPage === 'markets') renderMarkets(true);
      }
    } finally {
      inFlight = false;
      // 仍有未刷標的時立刻接下一輪，否則依設定間隔
      scheduleRefresh(hasMore ? 400 : 0, hasMore);
    }
  }

  function scheduleRefresh(minDelay, force) {
    if (pollTimer) clearTimeout(pollTimer);
    if ((!pollInterval && !force) || document.visibilityState === 'hidden' || !isOnline) return;
    var delay = pollInterval ? (consecutiveFails ?
      Math.min(pollInterval * Math.pow(2, consecutiveFails), 300000) : pollInterval) : 0;
    delay = Math.max(delay, minDelay || 0);
    if (!delay && !force) return;
    if (!delay && force) delay = 50;
    pollTimer = setTimeout(refresh, delay);
  }
  function startPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    refresh();
  }

  var watchlistEl = document.getElementById('watchlist-content');
  watchlistEl.addEventListener('pointerdown', function (e) {
    var handle = e.target.closest('.drag-handle');
    var row = handle && handle.closest('.stock-row[data-key]');
    if (!row || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    watchlistDrag = {
      handle: handle,
      row: row,
      pointerId: e.pointerId,
      originalKeys: watchlist.map(function (item) { return item.key; }),
      lastTarget: null
    };
    row.classList.add('dragging');
    try { if (navigator.vibrate) navigator.vibrate(8); } catch (err) {}
    if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId);
  });
  watchlistEl.addEventListener('pointermove', function (e) {
    if (!watchlistDrag || e.pointerId !== watchlistDrag.pointerId) return;
    e.preventDefault();
    var target = document.elementFromPoint(e.clientX, e.clientY);
    target = target && target.closest('.stock-row[data-key]');
    if (!target || target === watchlistDrag.row || target.parentNode !== watchlistEl) return;
    var rect = target.getBoundingClientRect();
    var before = e.clientY < rect.top + rect.height / 2;
    watchlistEl.insertBefore(watchlistDrag.row, before ? target : target.nextSibling);
    if (watchlistDrag.lastTarget !== target) {
      watchlistDrag.lastTarget = target;
      target.classList.remove('drag-shift');
      // restart animation
      void target.offsetWidth;
      target.classList.add('drag-shift');
      setTimeout(function () { target.classList.remove('drag-shift'); }, 280);
      try { if (navigator.vibrate) navigator.vibrate(4); } catch (err) {}
    }
  });
  function finishWatchlistDrag(commit) {
    if (!watchlistDrag) return;
    var drag = watchlistDrag;
    watchlistDrag = null;
    drag.row.classList.remove('dragging');
    drag.row.classList.add('drag-drop');
    setTimeout(function () { drag.row.classList.remove('drag-drop'); }, 320);
    if (!commit) {
      renderWatchlist(true);
      return;
    }
    var ordered = [];
    watchlistEl.querySelectorAll('.stock-row[data-key]').forEach(function (row) {
      var item = watchlist.find(function (entry) { return entry.key === row.dataset.key; });
      if (item) ordered.push(item);
    });
    if (ordered.length === watchlist.length &&
        ordered.some(function (item, index) { return item.key !== drag.originalKeys[index]; })) {
      watchlist = ordered;
      saveWatchlist();
      try { if (navigator.vibrate) navigator.vibrate([6, 20, 6]); } catch (err) {}
    }
  }
  watchlistEl.addEventListener('pointerup', function (e) {
    if (!watchlistDrag || e.pointerId !== watchlistDrag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    finishWatchlistDrag(true);
  });
  watchlistEl.addEventListener('pointercancel', function () { finishWatchlistDrag(false); });
  watchlistEl.addEventListener('click', function (e) {
    if (e.target.closest('.drag-handle')) e.stopPropagation();
  });
  watchlistEl.addEventListener('keydown', function (e) {
    var handle = e.target.closest('.drag-handle');
    if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    e.stopPropagation();
    var row = handle.closest('.stock-row[data-key]');
    var from = watchlist.findIndex(function (item) { return item.key === row.dataset.key; });
    var to = from + (e.key === 'ArrowUp' ? -1 : 1);
    if (from < 0 || to < 0 || to >= watchlist.length) return;
    var moved = watchlist.splice(from, 1)[0];
    watchlist.splice(to, 0, moved);
    saveWatchlist();
    renderWatchlist(true);
    var nextHandle = null;
    watchlistEl.querySelectorAll('.stock-row[data-key]').forEach(function (itemRow) {
      if (itemRow.dataset.key === moved.key) nextHandle = itemRow.querySelector('.drag-handle');
    });
    if (nextHandle) nextHandle.focus();
  });

  var SEARCH_CACHE_TTL_MS = 30000;
  var searchCache = new Map(); // query -> { expiresAt, results }

  /** 用騰訊報價取名稱（作搜尋預覽） */
  async function fetchSymbolMeta(market, symbol) {
    var item = { market: market, symbol: String(symbol).toUpperCase() };
    var wire = toQtWire(item);
    try {
      var res = await fetch(QT_URL + wire, { cache: 'no-store', headers: { Accept: '*/*' } });
      if (!res.ok) return null;
      var text = decodeGbk(await res.arrayBuffer());
      var parsed = parseQtText(text);
      if (!parsed.length || !parsed[0].fields) return null;
      var fields = parsed[0].fields;
      var rawName = fields[1] || '';
      var close = num(fields[3]);
      var prev = num(fields[4]);
      var change = num(fields[31]);
      var percent = num(fields[32]);
      if (!rawName && close == null) return null;
      var name = lookupName(market, item.symbol, rawName);
      if (name && name !== item.symbol) {
        NAME_MAP[makeKey(market, item.symbol)] = name;
      }
      return {
        market: market,
        symbol: item.symbol,
        name: name || item.symbol,
        key: makeKey(market, item.symbol),
        price: close,
        change: change,
        changePct: percent,
        prevClose: prev
      };
    } catch (e) {
      return null;
    }
  }

  async function searchSuggest(q) {
    var key = String(q || '').trim().toLowerCase();
    if (!key) return [];
    var now = Date.now();
    var hit = searchCache.get(key);
    if (hit && hit.expiresAt > now) return hit.results.slice();
    searchCache.forEach(function (entry, k) {
      if (entry.expiresAt <= now) searchCache.delete(k);
    });
    if (searchCache.size > 40) searchCache.delete(searchCache.keys().next().value);

    var raw = String(q || '').trim();

    // 數字 → 港股：拉騰訊拿名稱
    if (/^\d{1,5}$/.test(raw)) {
      var symbol = raw.replace(/^0+/, '').padStart(5, '0');
      var meta = await fetchSymbolMeta('hk', symbol);
      var results = meta
        ? [meta]
        : [{ market: 'hk', symbol: symbol, name: NAME_MAP['hk:' + symbol] || symbol, key: 'hk:' + symbol }];
      searchCache.set(key, { expiresAt: now + SEARCH_CACHE_TTL_MS, results: results });
      return results.slice();
    }

    // 短英文字 → 美股：拉騰訊拿名稱
    if (/^[A-Za-z][A-Za-z0-9.]{0,9}$/.test(raw) && raw.length <= 6) {
      var us = raw.toUpperCase();
      var metaUs = await fetchSymbolMeta('us', us);
      var results2 = metaUs
        ? [metaUs]
        : [{ market: 'us', symbol: us, name: NAME_MAP['us:' + us] || us, key: 'us:' + us }];
      searchCache.set(key, { expiresAt: now + SEARCH_CACHE_TTL_MS, results: results2 });
      return results2.slice();
    }

    // 關鍵字：smartbox + 必要時補報價名稱
    try {
      var res = await fetch(SMARTBOX_URL + '?v=2&q=' + encodeURIComponent(raw) + '&t=all', {
        cache: 'no-store',
        headers: { Accept: '*/*' }
      });
      if (!res.ok) throw new Error('search http');
      var text = decodeGbk(await res.arrayBuffer());
      var results3 = [];
      var m = text.match(/"([^"]+)"/);
      if (m) {
        m[1].split('^').forEach(function (part) {
          var segs = part.split('~');
          if (segs.length < 2) return;
          var joined = segs.join('|').toLowerCase();
          var market = null;
          if (joined.indexOf('hk') !== -1) market = 'hk';
          else if (joined.indexOf('us') !== -1) market = 'us';
          if (!market) return;
          var symbol = null;
          var name = null;
          segs.forEach(function (s) {
            if (market === 'hk' && /^\d{1,5}$/.test(s)) symbol = s.padStart(5, '0');
            else if (market === 'us' && /^[A-Za-z][A-Za-z0-9.]{0,9}$/.test(s) && s.toLowerCase() !== 'us') {
              symbol = s.toUpperCase().replace(/\..*$/, '');
            }
            if (/[\u4e00-\u9fffA-Za-z]/.test(s) && !/^(hk|us|sh|sz)$/i.test(s) && !/^\d+$/.test(s)) {
              if (!name || /[\u4e00-\u9fff]/.test(s)) name = s;
            }
          });
          if (symbol) {
            var display = toTraditional(name || NAME_MAP[market + ':' + symbol] || symbol);
            if (display && display !== symbol) NAME_MAP[market + ':' + symbol] = display;
            results3.push({
              market: market,
              symbol: symbol,
              name: display,
              key: market + ':' + symbol
            });
          }
        });
      }
      var seen = {};
      results3 = results3.filter(function (r) {
        if (seen[r.key]) return false;
        seen[r.key] = true;
        return true;
      }).slice(0, 12);

      // 仍無名稱的補一次報價
      var needMeta = results3.filter(function (r) { return !r.name || r.name === r.symbol; }).slice(0, 5);
      if (needMeta.length) {
        await Promise.all(needMeta.map(async function (r) {
          var meta = await fetchSymbolMeta(r.market, r.symbol);
          if (meta && meta.name) {
            r.name = meta.name;
            r.price = meta.price;
            r.changePct = meta.changePct;
          }
        }));
      }

      searchCache.set(key, { expiresAt: now + SEARCH_CACHE_TTL_MS, results: results3 });
      return results3.slice();
    } catch (e) {
      return [];
    }
  }

  function updateSearchVisibility() {
    var input = document.getElementById('search-input');
    var hasQuery = input && input.value.trim().length > 0;
    var resultEl = document.getElementById('search-result');
    var presetsEl = document.getElementById('presets');
    var presetsTitle = document.getElementById('presets-title');
    if (resultEl) resultEl.style.display = hasQuery ? '' : 'none';
    if (presetsEl) presetsEl.style.display = hasQuery ? '' : 'none';
    if (presetsTitle) presetsTitle.style.display = hasQuery ? '' : 'none';
  }

  function renderSearchSuggestions(list) {
    var el = document.getElementById('search-result');
    updateSearchVisibility();
    if (!list || !list.length) {
      el.innerHTML = '<div style="color:var(--text-tertiary);font-size:13px;padding:8px 4px">沒有相符結果</div>';
      return;
    }
    el.innerHTML = list.slice(0, 12).map(function (item) {
      var inList = watchlist.some(function (w) { return w.key === item.key; });
      var displayName = item.name || NAME_MAP[item.key] || item.symbol;
      var priceHtml = '';
      if (item.price != null) {
        var pct = item.changePct;
        var cls = pct > 0 ? 'up' : (pct < 0 ? 'down' : '');
        var pctText = pct != null ? ((pct > 0 ? '+' : '') + Number(pct).toFixed(2) + '%') : '';
        priceHtml =
          '<div style="text-align:right">' +
            '<div class="stock-price ' + cls + '" style="font-size:15px">' + formatPrice(item.price, item.market) + '</div>' +
            (pctText ? '<div class="stock-change ' + cls + '" style="font-size:12px">' + pctText + '</div>' : '') +
          '</div>';
      }
      return '<div class="card stock-row" data-market="' + item.market + '" data-symbol="' + escapeHtml(item.symbol) +
        '" data-name="' + escapeHtml(displayName) + '" tabindex="0" role="button">' +
        '<div class="stock-info">' +
          '<div class="stock-name">' + escapeHtml(displayName) + '</div>' +
          '<div class="stock-code">' + escapeHtml(item.symbol) + ' · ' + item.market.toUpperCase() + '</div>' +
        '</div>' +
        '<div class="stock-price-block" style="display:flex;align-items:center;gap:10px">' +
          priceHtml +
          '<button class="pill ' + (inList ? '' : 'primary') + '" style="height:36px;font-size:13px" data-act="toggle">' +
            (inList ? '移出' : '加入') +
          '</button></div></div>';
    }).join('');
    el.querySelectorAll('.stock-row').forEach(function (row) {
      row.addEventListener('click', async function (e) {
        var market = row.dataset.market;
        var symbol = row.dataset.symbol;
        var key = makeKey(market, symbol);
        var act = e.target.closest('[data-act="toggle"]');
        if (act) {
          e.stopPropagation();
          toggleWatch(market, symbol);
          renderPresets();
          renderSearchSuggestions(list);
          return;
        }
        try {
          var data2 = await fetchQuotes([{ market: market, symbol: symbol }]);
          if (data2[key]) { quotes[key] = data2[key]; openDetail(key, true); }
          else showToast('無法取得行情', 2400, 'error');
        } catch (err) { quoteErrorToast(err, '查詢失敗'); }
      });
    });
  }

  function resolveSearch(raw) {
    raw = raw.trim();
    if (!raw) return null;
    var q = toTraditional(raw).toLowerCase();
    var all = PRESETS.hk.map(function (p) { return Object.assign({}, p, { market: 'hk' }); })
      .concat(PRESETS.us.map(function (p) { return Object.assign({}, p, { market: 'us' }); }));
    var hit = all.find(function (p) {
      return p.symbol.toLowerCase() === q || p.name.toLowerCase().indexOf(q) !== -1;
    });
    if (hit) return { market: hit.market, symbol: hit.symbol };
    if (/^\d+$/.test(raw)) {
      if (raw.length > 5) return null;
      return { market: 'hk', symbol: raw.padStart(5, '0') };
    }
    if (/^[A-Za-z][A-Za-z0-9.]*$/.test(raw)) return { market: 'us', symbol: raw.toUpperCase() };
    return null;
  }

  function sessionToastOnce(id, msg) {
    var day = new Date().toISOString().slice(0, 10);
    var key = day + ':' + id;
    var cutoff = Date.now() - 7 * 864e5;
    Object.keys(sessionToastState).forEach(function (k) {
      var d = k.split(':')[0];
      if (d && new Date(d).getTime() < cutoff) delete sessionToastState[k];
    });
    if (sessionToastState[key]) return;
    sessionToastState[key] = 1;
    lsSet(SESSION_TOAST_KEY, JSON.stringify(sessionToastState));
    showToast(msg, 4000, 'session');
  }
  function tzParts(fmt) {
    if (!fmt) return { weekday: 'Mon', mins: 0 };
    var map = {};
    fmt.formatToParts(new Date()).forEach(function (p) { map[p.type] = p.value; });
    return { weekday: map.weekday, mins: parseInt(map.hour, 10) * 60 + parseInt(map.minute, 10) };
  }
  function isWeekday(wd) { return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].indexOf(wd) !== -1; }
  function describeHkSession(hk) {
    if (!isWeekday(hk.weekday)) return { text: '休市', open: false };
    // 08:30–09:00 開市前競價（輸入買賣盤）
    if (hk.mins >= 510 && hk.mins < 540) return { text: '開市前', open: false };
    if (hk.mins >= 540 && hk.mins < 570) return { text: '競價', open: true };
    if (hk.mins >= 570 && hk.mins < 720) return { text: '早市', open: true };
    if (hk.mins >= 720 && hk.mins < 780) return { text: '午休', open: false };
    if (hk.mins >= 780 && hk.mins < 960) return { text: '午市', open: true };
    if (hk.mins >= 960) return { text: '收市', open: false };
    return { text: '未開', open: false };
  }
  function describeUsSession(us) {
    if (!isWeekday(us.weekday)) return { text: '休市', open: false };
    if (us.mins >= 240 && us.mins < 570) return { text: '盤前', open: false };
    if (us.mins >= 570 && us.mins < 960) return { text: '交易中', open: true };
    if (us.mins >= 960 && us.mins < 1200) return { text: '收市', open: false };
    return { text: '夜盤外', open: false };
  }
  function checkMarketSessionToasts() {
    if (document.visibilityState === 'hidden') return;
    var hk = tzParts(fmtHK);
    var us = tzParts(fmtUS);
    var hkS = describeHkSession(hk);
    var usS = describeUsSession(us);
    // 頂部常駐提醒（方便對照當下是否交易時段）
    sessionStatusText = '港 ' + hkS.text + ' · 美 ' + usS.text;
    sessionStatusTone = (hkS.open || usS.open) ? 'open' : 'closed';
    paintStatusBar();
    // 關鍵節點仍彈一次 toast
    if (isWeekday(hk.weekday)) {
      if (hk.mins >= 540 && hk.mins < 570) sessionToastOnce('hk-auction', '港股開市競價時段（09:00–09:30）');
      else if (hk.mins >= 720 && hk.mins < 780) sessionToastOnce('hk-lunch', '港股午間休市（12:00–13:00）');
      else if (hk.mins >= 960 && hk.mins < 970) sessionToastOnce('hk-close', '港股已收市（16:00）');
    }
    if (isWeekday(us.weekday)) {
      if (us.mins >= 570 && us.mins < 580) sessionToastOnce('us-open', '美股已開市（美東時間）');
      else if (us.mins >= 960 && us.mins < 970) sessionToastOnce('us-close', '美股已收市（美東 16:00）');
    }
  }

  document.querySelectorAll('.nav-item').forEach(function (item) {
    item.addEventListener('click', function () { switchPage(item.dataset.page); });
  });
  document.getElementById('btn-refresh').addEventListener('click', function () {
    if (currentPage === 'news') {
      if (newsLoading) { showToast('更新中…', 1800, 'warn'); return; }
      loadNews(true);
      showToast('正在更新新聞', 1800, 'warn');
      return;
    }
    if (inFlight) { showToast('更新中…', 1800, 'warn'); return; }
    consecutiveFails = 0;
    startPolling();
    showToast('正在更新行情', 1800, 'warn');
  });
  var liveAllBtn = document.getElementById('btn-live-all');
  if (liveAllBtn) {
    liveAllBtn.addEventListener('click', function () {
      refreshAllLiveQuotes();
    });
  }
  document.getElementById('btn-search').addEventListener('click', async function () {
    var raw = document.getElementById('search-input').value.trim();
    if (!raw) { showToast('請輸入關鍵字'); return; }
    if (searching) return;
    searching = true;
    var btn = document.getElementById('btn-search');
    btn.disabled = true; btn.textContent = '…';
    try {
      var list = await searchSuggest(raw);
      var exact = resolveSearch(raw);
      if (exact) {
        var ek = makeKey(exact.market, exact.symbol);
        if (!list.some(function (x) { return x.key === ek; })) {
          list.unshift({ market: exact.market, symbol: exact.symbol, name: NAME_MAP[ek] || exact.symbol, key: ek });
        }
      }
      renderSearchSuggestions(list);
      if (!list.length) showToast('沒有相符結果');
    } catch (e) { showToast('搜尋失敗'); }
    finally { searching = false; btn.disabled = false; btn.textContent = '查詢'; }
  });
  document.getElementById('search-input').addEventListener('input', function () {
    var raw = this.value.trim();
    if (searchTimer) clearTimeout(searchTimer);
    if (raw.length < 1) {
      searchSeq += 1; // 作廢在途結果
      document.getElementById('search-result').innerHTML = '';
      updateSearchVisibility();
      return;
    }
    searchTimer = setTimeout(async function () {
      var mySeq = ++searchSeq;
      try {
        var list = await searchSuggest(raw);
        if (mySeq !== searchSeq) return; // 過期結果丟棄
        // 合併 exact（指數等）
        var exact = resolveSearch(raw);
        if (exact) {
          var ek = makeKey(exact.market, exact.symbol);
          if (!list.some(function (x) { return x.key === ek; })) {
            list.unshift({
              market: exact.market,
              symbol: exact.symbol,
              name: NAME_MAP[ek] || exact.symbol,
              key: ek
            });
          }
        }
        renderSearchSuggestions(list);
      } catch (e) {
        if (mySeq === searchSeq) showToast('搜尋失敗');
      }
    }, 350);
  });
  document.getElementById('search-input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') document.getElementById('btn-search').click();
  });
  document.getElementById('presets').addEventListener('click', function (e) {
    var btn = e.target.closest('.preset');
    if (!btn) return;
    toggleWatch(btn.dataset.market, btn.dataset.symbol);
    renderPresets();
  });
  function bindList(id) {
    document.getElementById(id).addEventListener('click', function (e) {
      if (e.target.closest('.drag-handle')) return;
      var live = e.target.closest('[data-act="live"]');
      if (live) {
        e.preventDefault();
        e.stopPropagation();
        var market = live.dataset.market;
        var symbol = live.dataset.symbol;
        if (market && symbol) applyLiveQuote(market, symbol, live);
        return;
      }
      var row = e.target.closest('.stock-row[data-key]');
      if (row) openDetail(row.dataset.key, true);
    });
  }
  bindList('watchlist-content');
  bindList('markets-content');
  document.querySelectorAll('.interval-btn').forEach(function (btn) {
    btn.classList.toggle('active', parseInt(btn.dataset.ms, 10) === pollInterval);
    btn.addEventListener('click', function () {
      var ms = parseInt(btn.dataset.ms, 10);
      if (ALLOWED_INTERVALS.indexOf(ms) < 0) return;
      document.querySelectorAll('.interval-btn').forEach(function (b) {
        b.classList.remove('active', 'pop');
      });
      btn.classList.add('active', 'pop');
      setTimeout(function () { btn.classList.remove('pop'); }, 360);
      var changed = pollInterval !== ms;
      pollInterval = ms;
      lsSet(INTERVAL_KEY, String(pollInterval));
      if (pollInterval) startPolling();
      else if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
      var intervalLabel = pollInterval === 0 ? '永不' : pollInterval < 60000 ?
        (pollInterval / 1000) + ' 秒' : (pollInterval / 60000) + ' 分鐘';
      showToast(
        changed ? (pollInterval ? '已設為每 ' + intervalLabel + ' 更新' : '已關閉自動更新') :
          (pollInterval ? '目前已是每 ' + intervalLabel : '目前自動更新為永不'),
        2200,
        'success'
      );
    });
  });
  document.getElementById('btn-clear').addEventListener('click', function () {
    if (!window.confirm('確定清空全部自選？此操作無法復原。')) return;
    watchlist = [];
    saveWatchlist();
    renderWatchlist(true);
    renderPresets();
    newsCache = { ts: 0, items: [], keys: '' };
    if (currentPage === 'news') loadNews(true);
    showToast('已清空自選');
  });
  document.getElementById('modal-overlay').addEventListener('click', closeModal);
  // 新聞卡片事件委派（避免重繪後點擊失效）
  var newsContentEl = document.getElementById('news-content');
  if (newsContentEl) {
    newsContentEl.addEventListener('click', function (e) {
      var card = e.target.closest('.news-item[data-news-id]');
      if (!card) return;
      e.preventDefault();
      openNewsReader(card.getAttribute('data-news-id'));
    });
  }
  var newsOv = document.getElementById('news-reader-overlay');
  if (newsOv) newsOv.addEventListener('click', closeNewsReader);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && newsReaderOpen) {
      e.preventDefault();
      closeNewsReader();
      return;
    }
    if (!document.body.classList.contains('modal-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key === 'Tab') trapModalFocus(e);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      consecutiveFails = 0;
      if (pollInterval) startPolling();
      checkMarketSessionToasts();
    } else if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  });
  window.addEventListener('online', function () {
    isOnline = true; consecutiveFails = 0; setStatus(null);
    if (pollInterval) startPolling();
    showToast('已恢復連線');
  });
  window.addEventListener('offline', function () {
    isOnline = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    setStatus('offline', '目前離線 · 顯示快取行情');
  });

  handleFutuOAuthCallback();
  loadWatchlist();
  renderPresets();
  renderWatchlist(true);
  updateSearchVisibility();
  updateLiveAllButtonVisibility();
  renderAuthPanel();

  // 若本機已綁定 Email，啟動時靜默嘗試載入雲端（不寄信）
  if (sb && boundEmail) {
    syncWatchlistDown({ toast: false });
  }

  if (!navigator.onLine) { isOnline = false; setStatus('offline', '目前離線 · 顯示快取行情'); }
  startPolling();
  checkMarketSessionToasts();
  setInterval(checkMarketSessionToasts, 30000);

  // 關閉前補一次上傳，避免 debounce 未觸發就離頁
  window.addEventListener('pagehide', function () {
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    if (!sb || !boundEmail) return;
    var id = cloudRowId();
    if (!id) return;
    try {
      var payload = JSON.stringify({
        id: id,
        data: { items: watchlist },
        updated_at: new Date().toISOString()
      });
      // keepalive 讓瀏覽器在卸載後仍盡力送出
      fetch(SUPABASE_URL + '/rest/v1/notepad_data?on_conflict=id', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_ANON,
          'Authorization': 'Bearer ' + SUPABASE_ANON,
          'Prefer': 'resolution=merge-duplicates'
        },
        body: payload,
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  });

  if ('serviceWorker' in navigator) {
    renderAlertSettings();
  navigator.serviceWorker.register('sw.js?v=46').then(function (reg) {
      try { reg.update(); } catch (e) {}
    }).catch(function () {});
  }
})();
