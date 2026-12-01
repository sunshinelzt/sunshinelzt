/**
 * YummyAnime module v2.2.0 for Shirox (iOS / iPadOS / macOS / tvOS)
 * Author: sunshinelzt (https://github.com/sunshinelzt)
 * Repository: https://github.com/sunshinelzt/sunshinelzt/tree/main/meow
 * Sources:
 *   - Catalog & Metadata: YummyAnime API v1 (https://api.yani.tv) — full catalog, genre/ID search, schedule, 18+
 *   - Streams (1080p FHD): AniLibria CDN, CVH / CDNVideoHub (Adaptive HLS), Kodik (HLS), Alloha (1080p WebView fallback)
 */

const DEFAULT_TOKENS = [
  "wawegr8j13it4rdw",
  "kkzbstclw4nk-j8i"
];
let _activeToken = DEFAULT_TOKENS[0];
let _tokenRefreshPromise = null;

const API_BASE = "https://api.yani.tv";
const SITE_BASE = "https://site.yummyani.me";
const IMAGE_REFERER = "https://site.yummyani.me/";
const CVH_REFERER = "https://ru.yummyani.me/";
const CVH_ORIGIN = "https://ru.yummyani.me";
const CVH_API_BASE = "https://plapi.cdnvideohub.com/api/v1";
const CVH_PUBLISHER_ID = "745";
const KODIK_REFERER = "https://kodikplayer.com/";
const ANILIBRIA_APIS = [
  "https://anilibria.top/api/v1/anime/releases/",
  "https://aniliberty.top/api/v1/anime/releases/"
];

const SEASON_NAMES = {
  1: "Зима",
  2: "Весна",
  3: "Лето",
  4: "Осень"
};

const SINGLE_CHAR_TITLES = {
  k: "Проект Кей",
  x: "Икс",
  v: "Виви"
};

const GENRE_QUERY_MAP = {
  "эротика": "erotica",
  "erotica": "erotica",
  "18+": "erotica",
  "r+": "erotica",
  "этти": "etti",
  "ecchi": "etti",
  "гарем": "garem",
  "harem": "garem",
  "суккубы": "sukkuby",
  "succubus": "sukkuby",
  "эльфы": "el-fy",
  "темные эльфы": "temnye-el-fy",
  "тёмные эльфы": "temnye-el-fy",
  "демоны": "demony",
  "вампиры": "vampiry",
  "исэкай": "isekai",
  "исекай": "isekai",
  "isekai": "isekai",
  "романтика": "romantika",
  "фэнтези": "fentezi",
  "комедия": "komediya",
  "экшен": "ekshen",
  "драма": "drama",
  "триллер": "triller",
  "ужасы": "ugasy",
  "психология": "psihologiya",
  "повседневность": "povsednevnost",
  "школа": "shkola",
  "спорт": "sport",
  "меха": "meha",
  "киберпанк": "kiberpank",
  "музыка": "muzyka",
  "детектив": "detektiv",
  "юри": "sedze-aj",
  "сёдзё-ай": "sedze-aj",
  "седзе-ай": "sedze-aj"
};

const PROVIDER_TIMEOUT_MS = 7500;
const CVH_MIN_INTERVAL_MS = 80;
const CVH_MAX_STUDIOS_PER_EP = 8;
const CVH_PRESSURED_STUDIOS_PER_EP = 3;
const KODIK_MAX_STUDIOS_PER_EP = 20;

function _ua() {
  return "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
}

function _absUrl(u) {
  if (!u) return "";
  const s = String(u).trim();
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  if (s.startsWith("//")) return "https:" + s;
  if (s.startsWith("/")) return SITE_BASE + s;
  return s;
}

function _safeJsonParse(s, fallback) {
  if (!s || typeof s !== "string") return fallback;
  try {
    return JSON.parse(s);
  } catch (_) {
    return fallback;
  }
}

function _sleep(ms) {
  if (typeof setTimeout === "function") {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  return Promise.resolve();
}

/**
 * Bounds a provider promise so one hung external CDN never stalls the other engines.
 * Always clears its timer on completion to avoid dangling callbacks in JSContext.
 */
function _withTimeout(promise, ms, fallbackValue) {
  if (typeof setTimeout !== "function") return promise;
  let timerId = null;
  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(fallbackValue), ms);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallbackValue),
    timeoutPromise
  ]).finally(() => {
    if (timerId !== null && typeof clearTimeout === "function") {
      clearTimeout(timerId);
    }
  });
}

function _cleanText(s) {
  if (!s) return "";
  return String(s)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[^>]+(>|$)/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&#8230;|&hellip;/g, "…")
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Canonicalizes Russian/English voiceover studio names so streams from CVH, AniLibria,
 * and Kodik align consistently for Shirox's autoPickLastStream and UI display.
 */
function _cleanDubbingName(name, isSubHint) {
  let s = String(name || "").trim();
  s = s.replace(/^(?:озвучка|плеер|перевод)\s+/i, "").replace(/^#+/, "").trim();
  if (/^(?:неизвестно|неизвестный|unknown|undefined|null)$/i.test(s)) {
    s = "";
  }

  if (!s) return isSubHint ? "Субтитры" : "Оригинал / Неизвестно";

  const low = s.toLowerCase();
  const isSub = isSubHint || low.includes("субтит") || /\bsub(?:s|titles)?\b/i.test(low);

  if (!isSub) {
    if (/^(?:анилибрия|anilibria(?:\.tv|tv)?)$/i.test(s)) return "AniLibria";
    if (/^(?:студийная\s*банда|studio\s*band)$/i.test(s)) return "Studio Band";
    if (/^(?:дрим\s*каст|dream\s*cast)$/i.test(s)) return "Dream Cast";
    if (/^(?:шиза(?:\s*проджект)?|shiza(?:\s*project)?)$/i.test(s)) return "SHIZA Project";
    if (/^(?:анидаб(?:\s*online)?|anidub(?:\s*online)?)$/i.test(s)) return "AniDub";
    if (/^(?:кранчиролл|crunchyroll)$/i.test(s)) return "Crunchyroll";
    if (/^(?:анивост|animevost)$/i.test(s)) return "AnimeVost";
    if (/^(?:анистар|anistar)$/i.test(s)) return "AniStar";
    if (/^(?:дип|deep)$/i.test(s)) return "DEEP";
    if (/^(?:джем|jam(?:\s*club)?)$/i.test(s)) return "JAM";
    if (/^(?:кансай|kansai(?:\s*studio)?)$/i.test(s)) return "Kansai";
    if (/^(?:онвейв|onwave)$/i.test(s)) return "OnWave";
  } else if (!low.includes("субтит") && !/\bsub/i.test(low)) {
    return "Субтитры " + s;
  }

  return s;
}

function _dubbingRank(name) {
  const s = String(name || "").toLowerCase();
  const order = [
    "anilibria",
    "анилибрия",
    "studio band",
    "studioband",
    "студийная банда",
    "dream cast",
    "dreamcast",
    "дримкаст",
    "deep",
    "дип",
    "jam",
    "джем",
    "shiza",
    "шиза",
    "anidub",
    "анидаб",
    "crunchyroll",
    "кранчиролл",
    "flarrow",
    "реанимедиа",
    "reanimedia",
    "дубляж",
    "дублированный",
    "полное дублирование",
    "субтитры",
    "субтит",
    "subtitles",
    "shiroi kitsune",
    "kitsune",
    "freedub",
    "onwave",
    "онвейв",
    "kansai",
    "кансай",
    "anistar",
    "анистар",
    "animevost",
    "анивост",
    "многоголосый",
    "двухголосый"
  ];
  for (let i = 0; i < order.length; i++) {
    if (s.includes(order[i])) return i;
  }
  return 999;
}

function _dubbingType(name, voiceTypeHint) {
  const hint = String(voiceTypeHint || "").trim();
  const s = String(name || "").toLowerCase().replace(/[\s\-_]+/g, "");
  if (s.includes("субтитр") || s.includes("sub") || hint === "Субтитры") return "Субтитры";
  if (
    s.includes("дубляж") ||
    s.includes("дублирован") ||
    s.includes("studioband") ||
    s.includes("студийнаябанда") ||
    s.includes("deep") ||
    s.includes("flarrow") ||
    s.includes("тодубляжная") ||
    s.includes("реанимедиа") ||
    s.includes("reanimedia") ||
    s.includes("crunchyroll") ||
    hint === "Дубляж"
  ) {
    return "Дубляж";
  }
  if (s.includes("двухголосый") || s.includes("2голосый") || hint === "Двухголосый") return "2-голосый";
  if (s.includes("многоголосый") || hint === "Многоголосый") return "Многоголосый";
  if (s.includes("одноголосый") || hint === "Одноголосый") return "Одноголосый";
  return "Озвучка";
}

/**
 * Formats stream title starting with resolution ("1080p · Studio Band · CVH").
 * Because '1' (1080p/1440p) and '2' (2160p) precede '7' (720p) in ASCII, DetailViewModel's
 * lexicographical sort (`$0.title < $1.title`) keeps all Full HD streams above 720p streams,
 * while ModuleStreamPickerView preserves our studio ranking order directly.
 */
function _formatStreamTitle(quality, dubbing, sourceTag) {
  if (!sourceTag) return `${quality}p · ${dubbing}`;
  return `${quality}p · ${dubbing} · ${sourceTag}`;
}

/**
 * HTTP wrapper safe for both JSEngine.shared and ModuleJSRunner.
 * Explicitly sets Accept-Encoding without zstd so ModuleJSRunner (which uses plain
 * URLSession.data without ZstdDecoder) never receives compressed zstd bytes as empty text.
 */
async function _rawRequest(url, headers = {}, method = "GET", body = null) {
  const safeHeaders = {
    "Accept-Encoding": "gzip, deflate, br",
    "User-Agent": _ua(),
    ...headers
  };
  if (typeof fetchv2 === "function") {
    return fetchv2(url, safeHeaders, method, body);
  }
  if (typeof fetch === "function") {
    const opts = { method, headers: safeHeaders };
    if (body !== null && body !== undefined) opts.body = body;
    return fetch(url, opts);
  }
  throw new Error("No HTTP fetch client available in runtime");
}

async function _request(url, headers = {}, method = "GET", body = null, retries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await _rawRequest(url, headers, method, body);
      const status = typeof res?.status === "number" ? res.status : 200;
      if ((status === 429 || status === 502 || status === 503 || status === 504) && attempt < retries) {
        await _sleep(350 * (attempt + 1));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await _sleep(350 * (attempt + 1));
        continue;
      }
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

async function _readText(res) {
  if (!res) return "";
  if (typeof res.text === "function") {
    try {
      const txt = await res.text();
      return typeof txt === "string" ? txt : String(txt ?? "");
    } catch (_) {}
  }
  return typeof res.body === "string" ? res.body : "";
}

async function _readJson(res) {
  if (!res) return null;
  const status = typeof res.status === "number" ? res.status : 200;
  if (status >= 400) return null;
  if (typeof res.json === "function") {
    try {
      const val = await res.json();
      if (val !== undefined && val !== null) return val;
    } catch (_) {}
  }
  const txt = await _readText(res);
  return _safeJsonParse(txt, null);
}

function _apiHeaders(tokenOverride) {
  return {
    "Accept": "application/json",
    "Referer": IMAGE_REFERER,
    "Origin": SITE_BASE,
    "X-Application": tokenOverride || _activeToken
  };
}

/**
 * Self-heals `X-Application` token by scraping site.yummyani.me's production JS bundle
 * if api.yani.tv ever rotates its frontend client token and returns 401/403.
 */
async function _refreshApiToken() {
  if (_tokenRefreshPromise) return _tokenRefreshPromise;
  _tokenRefreshPromise = (async () => {
    for (let i = 0; i < DEFAULT_TOKENS.length; i++) {
      if (DEFAULT_TOKENS[i] !== _activeToken) {
        const probe = await _request(`${API_BASE}/anime?limit=1`, _apiHeaders(DEFAULT_TOKENS[i]), "GET", null, 0);
        if (probe && probe.status === 200) {
          _activeToken = DEFAULT_TOKENS[i];
          return _activeToken;
        }
      }
    }
    try {
      const htmlRes = await _request(`${SITE_BASE}/`, {}, "GET", null, 0);
      const html = await _readText(htmlRes);
      const scriptMatch = /<script[^>]+src=["'](\/js\/build[^"']+\.js[^"']*)["']/i.exec(html);
      if (scriptMatch) {
        const jsRes = await _request(`${SITE_BASE}${scriptMatch[1]}`, { Referer: IMAGE_REFERER }, "GET", null, 0);
        const jsText = await _readText(jsRes);
        const tokMatch =
          /headers(?:\[["']X-Application["']\]|\.X-Application)\s*=\s*["']([A-Za-z0-9_-]{8,36})["']/i.exec(jsText) ||
          /["']X-Application["']\s*:\s*["']([A-Za-z0-9_-]{8,36})["']/i.exec(jsText);
        if (tokMatch && tokMatch[1]) {
          _activeToken = tokMatch[1];
          return _activeToken;
        }
      }
    } catch (_) {}
    return _activeToken;
  })().finally(() => {
    _tokenRefreshPromise = null;
  });
  return _tokenRefreshPromise;
}

async function _apiGet(pathAndQuery) {
  const url = `${API_BASE}${pathAndQuery}`;
  let res = await _request(url, _apiHeaders());
  if (res && (res.status === 401 || res.status === 403)) {
    await _refreshApiToken();
    res = await _request(url, _apiHeaders());
  }
  return res;
}

/**
 * Bounded LRU cache with TTL for JSC contexts.
 */
class MemoryCache {
  constructor(maxSize = 40, ttlMs = 10 * 60 * 1000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.store = new Map();
  }

  get(key) {
    if (!key) return null;
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() - entry.time > this.ttlMs) {
      this.store.delete(key);
      return null;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (!key) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { time: Date.now(), value });
  }
}

const _searchCache = new MemoryCache(35, 5 * 60 * 1000);
const _bundleCache = new MemoryCache(35, 10 * 60 * 1000);
const _anilibriaCache = new MemoryCache(30, 15 * 60 * 1000);
const _cvhPlaylistCache = new MemoryCache(30, 10 * 60 * 1000);
const _cvhVideoCache = new MemoryCache(80, 4 * 60 * 1000);
const _kodikIframeCache = new MemoryCache(80, 5 * 60 * 1000);
const _streamsCache = new MemoryCache(50, 4 * 60 * 1000);

const _inflight = new Map();

function _dedupe(key, fn) {
  if (_inflight.has(key)) return _inflight.get(key);
  const p = Promise.resolve()
    .then(fn)
    .finally(() => {
      _inflight.delete(key);
    });
  _inflight.set(key, p);
  return p;
}

async function _mapConcurrent(items, limit, fn) {
  if (!Array.isArray(items) || !items.length) return [];
  const results = new Array(items.length);
  let index = 0;
  const count = Math.min(limit || 8, items.length);
  const workers = [];
  for (let w = 0; w < count; w++) {
    workers.push(
      (async () => {
        while (index < items.length) {
          const i = index++;
          try {
            results[i] = await fn(items[i], i);
          } catch (_) {
            results[i] = null;
          }
        }
      })()
    );
  }
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Episode href encoding (compact 15-byte IDs + legacy JSON compatibility)
// ---------------------------------------------------------------------------

function _packEpisodeHref(animeId, epNum) {
  return `yummy:${animeId}:${epNum}`;
}

function _unpackEpisodeHref(href) {
  const s = String(href || "").trim();
  if (!s) return null;

  if (s.startsWith("yummy:")) {
    const rest = s.slice("yummy:".length);
    if (rest.startsWith("%7B") || rest.startsWith("%7b") || rest.startsWith("{")) {
      const decoded = rest.startsWith("{") ? rest : decodeURIComponent(rest);
      const legacy = _safeJsonParse(decoded, null);
      if (legacy) {
        return {
          animeId: legacy.animeId != null ? String(legacy.animeId) : null,
          number: Number(legacy.number),
          legacyOptions: Array.isArray(legacy.options) ? legacy.options : []
        };
      }
    }
    const sep = rest.indexOf(":");
    if (sep > 0) {
      const animeId = rest.slice(0, sep);
      const num = parseFloat(rest.slice(sep + 1));
      if (animeId && !Number.isNaN(num)) {
        return { animeId, number: num, legacyOptions: null };
      }
    }
  }

  if (s.startsWith("{")) {
    const parsed = _safeJsonParse(s, null);
    if (parsed) {
      return {
        animeId: parsed.animeId != null ? String(parsed.animeId) : null,
        number: Number(parsed.number),
        legacyOptions: Array.isArray(parsed.options) ? parsed.options : []
      };
    }
  }

  if (s.startsWith("http://") || s.startsWith("https://") || s.startsWith("//")) {
    return {
      animeId: null,
      number: 1,
      legacyOptions: [{ dubbing: "Kodik", player: "Kodik", iframe_url: _absUrl(s) }]
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Search helpers & season-aware ranking
// ---------------------------------------------------------------------------

function _extractSeasonNumber(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return null;

  const m =
    /(?:season|сезон|part|часть|cour)\s*(\d{1,2})\b/i.exec(s) ||
    /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:season|сезон|part|часть|cour)\b/i.exec(s) ||
    /\bs(\d{1,2})\b/i.exec(s);
  if (m) return parseInt(m[1], 10);

  const roman = /\s+(ii|iii|iv|v|vi)\s*$/i.exec(s);
  if (roman) {
    const map = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
    return map[roman[1].toLowerCase()] || null;
  }

  const trail = /[a-zа-яё]{2,}[\s:\-]+(\d{1,2})\s*$/i.exec(s);
  if (trail) {
    const n = parseInt(trail[1], 10);
    if (n >= 2 && n <= 15) return n;
  }
  return null;
}

function _stripEnglishSeasonSuffix(q) {
  return String(q || "")
    .replace(
      /\s*(?::|-|—)?\s*(?:(?:\d+(?:st|nd|rd|th)\s+(?:season|part|cour))|(?:(?:season|part|cour)\s*\d+)|(?:final\s+season)).*$/i,
      ""
    )
    .trim();
}

function _stripArcSubtitle(q) {
  const s = String(q || "").trim();
  const colonIdx = s.indexOf(":");
  if (colonIdx >= 3) {
    return s.slice(0, colonIdx).trim();
  }
  const dashMatch = /^(.{3,}?)\s+(?:-|–|—)\s+.+$/.exec(s);
  if (dashMatch) {
    return dashMatch[1].trim();
  }
  return "";
}

function _scoreSearchItem(item, query, index) {
  const q = String(query || "").toLowerCase().trim();
  const qNorm = q.replace(/[-_:'"«»!?.,()]+/g, " ").replace(/\s+/g, " ").trim();

  const title = String(item?.title || "").toLowerCase().trim();
  const titleNorm = title.replace(/[-_:'"«»!?.,()]+/g, " ").replace(/\s+/g, " ").trim();
  const slug = String(item?.anime_url || "").toLowerCase().replace(/[-_]+/g, " ").trim();
  const alias = String(item?.remote_ids?.anilibria_alias || "").toLowerCase().replace(/[-_]+/g, " ").trim();

  let score = 0;

  // Unaired announcements have 0 playable episodes — always push to the bottom
  const statusAlias = String(item?.anime_status?.alias || "").toLowerCase();
  const statusVal = item?.anime_status?.value;
  if (statusAlias === "announcement" || statusVal === 2) {
    score += 1000;
  }

  // Demote recaps unless explicitly searched
  const wantsRecap = qNorm.includes("recap") || qNorm.includes("рекап");
  if (!wantsRecap && (titleNorm.includes("рекап") || slug.includes("recap") || slug.includes("rekap"))) {
    score += 250;
  }

  // Text match quality
  if (titleNorm === qNorm || slug === qNorm || (alias && alias === qNorm)) {
    score -= 120;
  } else if (
    titleNorm.startsWith(qNorm) ||
    slug.startsWith(qNorm) ||
    (alias && alias.startsWith(qNorm))
  ) {
    score -= 60;
  } else if (
    titleNorm.includes(qNorm) ||
    slug.includes(qNorm) ||
    (alias && alias.includes(qNorm))
  ) {
    score -= 30;
  }

  // Season alignment
  const wantedSeason = _extractSeasonNumber(q);
  const itemSeason =
    _extractSeasonNumber(title) ||
    _extractSeasonNumber(slug) ||
    _extractSeasonNumber(alias);

  if (wantedSeason != null) {
    if (itemSeason === wantedSeason) {
      score -= 90;
    } else {
      score += 40;
    }
  } else if (itemSeason != null && itemSeason >= 2) {
    score += 20;
  }

  const typeShort = String(item?.type?.shortname || item?.type?.alias || "").toLowerCase();
  if (typeShort === "тв" || typeShort === "tv") {
    score -= 5;
  }

  score += index * 2;
  return score;
}

// ---------------------------------------------------------------------------
// 1. searchResults(keyword) — supports titles, genres, schedule, and MAL/Shikimori IDs
// ---------------------------------------------------------------------------

function _isAnnouncement(item) {
  const statusAlias = String(item?.anime_status?.alias || "").toLowerCase();
  return statusAlias === "announcement" || item?.anime_status?.value === 2;
}

async function _fetchSpecialQuery(rawQuery) {
  const q = String(rawQuery || "").trim();
  if (!q) return null;

  // 1. Direct MAL / Shikimori / YummyAnime ID or link lookup
  const malMatch = /^(?:mal\s*:\s*(\d+)|.*myanimelist\.net\/anime\/(\d+))/i.exec(q);
  if (malMatch) {
    const malId = malMatch[1] || malMatch[2];
    const res = await _apiGet(`/anime?limit=10&mal_ids=${encodeURIComponent(malId)}`);
    const json = await _readJson(res);
    const items = Array.isArray(json?.response) ? json.response : [];
    return { items, preserveOrder: true };
  }

  const shikiMatch = /^(?:shiki(?:mori)?\s*:\s*(\d+)|.*shikimori\.[a-z]+\/animes\/[a-z]*(\d+))/i.exec(q);
  if (shikiMatch) {
    const shikiId = shikiMatch[1] || shikiMatch[2];
    const res = await _apiGet(`/anime?limit=10&shikimori_ids=${encodeURIComponent(shikiId)}`);
    const json = await _readJson(res);
    const items = Array.isArray(json?.response) ? json.response : [];
    return { items, preserveOrder: true };
  }

  const yummyMatch = /\/catalog\/item\/([^/?#]+)/i.exec(q) || /^yummy\s*:\s*([A-Za-z0-9_-]+)$/i.exec(q);
  if (yummyMatch) {
    const slugOrId = decodeURIComponent(yummyMatch[1]);
    const res = await _apiGet(`/anime/${encodeURIComponent(slugOrId)}`);
    const json = await _readJson(res);
    const item = json?.response && typeof json.response === "object" ? [json.response] : [];
    return { items: item, preserveOrder: true };
  }

  // 2. Catalog, Schedule & Genre shortcut feeds (supports optional leading `!` or `#`)
  const hasPrefix = q.startsWith("!") || q.startsWith("#");
  const cleanKey = (hasPrefix ? q.slice(1) : q).trim().toLowerCase().replace(/\s+/g, " ");

  if (cleanKey === "расписание" || cleanKey === "schedule" || cleanKey === "календарь") {
    const res = await _apiGet("/anime/schedule");
    const json = await _readJson(res);
    const items = Array.isArray(json?.response) ? json.response.slice(0, 60) : [];
    return { items, preserveOrder: true };
  }

  if (cleanKey === "онгоинги" || cleanKey === "онгоинг" || cleanKey === "ongoing" || cleanKey === "новинки") {
    const res = await _apiGet("/anime?limit=40&status=ongoing&sort=top");
    const json = await _readJson(res);
    const items = Array.isArray(json?.response) ? json.response : [];
    return { items, preserveOrder: true };
  }

  if (cleanKey === "топ" || cleanKey === "top" || cleanKey === "лучшее" || cleanKey === "популярное") {
    const res = await _apiGet("/anime?limit=40&sort=top");
    const json = await _readJson(res);
    const items = Array.isArray(json?.response) ? json.response : [];
    return { items, preserveOrder: true };
  }

  const genreAlias = GENRE_QUERY_MAP[cleanKey];
  if (genreAlias) {
    const requests = [_apiGet(`/anime?limit=35&genres=${encodeURIComponent(genreAlias)}&sort=top`)];
    if (!hasPrefix && cleanKey.length >= 3) {
      requests.push(_apiGet(`/anime?limit=10&offset=0&q=${encodeURIComponent(cleanKey)}`));
    }
    const responses = await Promise.all(requests);
    const genreJson = await _readJson(responses[0]);
    const genreItems = Array.isArray(genreJson?.response) ? genreJson.response : [];
    const titleJson = responses[1] ? await _readJson(responses[1]) : null;
    const titleItems = Array.isArray(titleJson?.response) ? titleJson.response : [];

    // Keep top genre feed first, followed by any literal title matches
    return { items: [...genreItems, ...titleItems], preserveOrder: true };
  }

  return null;
}

async function _fetchAnimeSearchList(q) {
  if (q.length >= 2) {
    const res = await _apiGet(`/anime?limit=30&offset=0&q=${encodeURIComponent(q)}`);
    const json = await _readJson(res);
    if (Array.isArray(json?.response)) return json.response;

    if (q.length >= 3) {
      const legacyRes = await _apiGet(`/search?limit=30&offset=0&q=${encodeURIComponent(q)}`);
      const legacyJson = await _readJson(legacyRes);
      if (Array.isArray(legacyJson?.response)) return legacyJson.response;
    }
    return [];
  }

  // 1-character queries (e.g. anime "K" or ModuleCheck's fallback query "a")
  const low = q.toLowerCase();
  const knownTitle = SINGLE_CHAR_TITLES[low];
  const requests = [_apiGet("/anime?limit=40&offset=0")];
  if (knownTitle) {
    requests.unshift(_apiGet(`/anime?limit=15&offset=0&q=${encodeURIComponent(knownTitle)}`));
  }

  const responses = await Promise.all(requests);
  const combined = [];
  for (let i = 0; i < responses.length; i++) {
    const j = await _readJson(responses[i]);
    if (Array.isArray(j?.response)) {
      for (let k = 0; k < j.response.length; k++) combined.push(j.response[k]);
    }
  }

  const matched = combined.filter((item, idx) => {
    if (knownTitle && idx < 15) return true;
    const t = String(item?.title || "").toLowerCase();
    const u = String(item?.anime_url || "").toLowerCase();
    const a = String(item?.remote_ids?.anilibria_alias || "").toLowerCase();
    return t.startsWith(low) || u.startsWith(low) || a.startsWith(low) || t.includes(low);
  });
  return matched.length ? matched : combined.slice(0, 15);
}

async function searchResults(keyword) {
  const q = String(keyword || "").trim();
  if (!q) return "[]";

  const cacheKey = q.toLowerCase();
  const cached = _searchCache.get(cacheKey);
  if (cached) return cached;

  try {
    let arr = [];
    let preserveOrder = false;

    const special = await _fetchSpecialQuery(q);
    if (special && special.items.length > 0) {
      arr = special.items;
      preserveOrder = special.preserveOrder;
    } else {
      arr = await _fetchAnimeSearchList(q);

      // Fallback 1: strip English "2nd Season / Part 2 / Cour 2" suffix
      if (!arr.length && q.length > 4) {
        const strippedSeason = _stripEnglishSeasonSuffix(q);
        if (strippedSeason && strippedSeason.length >= 2 && strippedSeason.toLowerCase() !== q.toLowerCase()) {
          arr = await _fetchAnimeSearchList(strippedSeason);
        }
      }

      // Fallback 2: strip arc subtitle after ':' or ' - ' (e.g. "Kimetsu no Yaiba: Hashira Training Arc")
      if (!arr.length && q.length > 5) {
        const strippedArc = _stripArcSubtitle(q);
        if (strippedArc && strippedArc.length >= 2 && strippedArc.toLowerCase() !== q.toLowerCase()) {
          arr = await _fetchAnimeSearchList(strippedArc);
        }
      }
    }

    // Filter out unaired 0-episode announcements whenever playable releases exist
    const hasPlayable = arr.some((item) => item && !_isAnnouncement(item));
    if (hasPlayable) {
      arr = arr.filter((item) => item && !_isAnnouncement(item));
    }

    const seenIds = new Set();
    const scored = [];

    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (!item) continue;

      const href =
        item.anime_id != null
          ? String(item.anime_id)
          : String(item.anime_url || "").trim();
      if (!href || seenIds.has(href)) continue;
      seenIds.add(href);

      const title = String(item.title || "").trim() || "Unknown";
      const poster = _absUrl(
        item.poster?.fullsize ||
          item.poster?.mega ||
          item.poster?.huge ||
          item.poster?.big ||
          item.poster?.medium ||
          item.poster?.small ||
          ""
      );

      const slug = String(item.anime_url || "").trim();
      const entry = {
        title,
        image: poster,
        href,
        _score: preserveOrder ? i : _scoreSearchItem(item, q, i)
      };
      if (slug) {
        entry.pageUrl = `${SITE_BASE}/catalog/item/${encodeURIComponent(slug)}`;
      }
      scored.push(entry);
    }

    scored.sort((a, b) => a._score - b._score);
    const cleanList = scored.map(({ _score, ...rest }) => rest);
    const resultJson = JSON.stringify(cleanList);
    if (cleanList.length > 0) {
      _searchCache.set(cacheKey, resultJson);
    }
    return resultJson;
  } catch (err) {
    if (typeof console !== "undefined" && console.log) {
      console.log("[YummyAnime searchResults error] " + (err?.message || err));
    }
    return "[]";
  }
}

// ---------------------------------------------------------------------------
// Shared Anime + Videos Bundle Loader (1 HTTP call for Details + Episodes!)
// ---------------------------------------------------------------------------

function _parseQueryParams(urlStr) {
  const out = {};
  const qIdx = String(urlStr || "").indexOf("?");
  if (qIdx === -1) return out;
  const qs = String(urlStr).slice(qIdx + 1).split("#")[0];
  const parts = qs.split("&");
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i];
    if (!kv) continue;
    const eq = kv.indexOf("=");
    const k = eq === -1 ? kv : kv.slice(0, eq);
    const v = eq === -1 ? "" : kv.slice(eq + 1);
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function _isKodikVideo(v) {
  const iframe = String(v?.iframe_url || "").toLowerCase();
  const player = String(v?.data?.player || "").toLowerCase();
  return (
    iframe.includes("kodik") ||
    iframe.includes("aniqit") ||
    iframe.includes("anivod") ||
    player.includes("kodik")
  );
}

function _isCvhVideo(v) {
  const iframe = String(v?.iframe_url || "").toLowerCase();
  const player = String(v?.data?.player || "").toLowerCase();
  return iframe.includes("iframecvh") || iframe.includes("cdnvideohub") || player.includes("cvh");
}

function _isAllohaVideo(v) {
  const iframe = String(v?.iframe_url || "").toLowerCase();
  const player = String(v?.data?.player || "").toLowerCase();
  return iframe.includes("alloha.") || player.includes("alloha");
}

async function _getAnimeBundle(animeIdOrUrl) {
  const raw = String(animeIdOrUrl || "").trim();
  if (!raw) return null;

  let target = raw;
  const catalogMatch = /\/catalog\/item\/([^/?#]+)/i.exec(raw);
  if (catalogMatch) target = decodeURIComponent(catalogMatch[1]);

  const cached = _bundleCache.get(target);
  if (cached) return cached;

  return _dedupe(`bundle:${target}`, async () => {
    const res = await _apiGet(`/anime/${encodeURIComponent(target)}?need_videos=true`);
    const json = await _readJson(res);
    const data = json?.response;
    if (!data || typeof data !== "object") return null;

    const animeId = data.anime_id != null ? String(data.anime_id) : target;
    let vids = Array.isArray(data.videos) ? data.videos : null;

    if (!vids && /^\d+$/.test(animeId)) {
      const vRes = await _apiGet(`/anime/${encodeURIComponent(animeId)}/videos`);
      const vJson = await _readJson(vRes);
      vids = Array.isArray(vJson?.response) ? vJson.response : [];
    }
    vids = vids || [];

    const remoteIds = data.remote_ids || {};
    const anilibriaAlias = String(remoteIds.anilibria_alias || "").trim();
    let cvhAnimeId =
      remoteIds.myanimelist_id > 0
        ? String(remoteIds.myanimelist_id)
        : remoteIds.shikimori_id > 0
          ? String(remoteIds.shikimori_id)
          : null;

    const byEp = new Map();

    for (let i = 0; i < vids.length; i++) {
      const v = vids[i];
      const num = parseFloat(v?.number);
      if (Number.isNaN(num) || num < 0) continue;

      const iframeUrl = _absUrl(v?.iframe_url || "");
      if (!iframeUrl) continue;

      const isKodik = _isKodikVideo(v);
      const isCvh = !isKodik && _isCvhVideo(v);
      const isAlloha = !isKodik && !isCvh && _isAllohaVideo(v);
      if (!isKodik && !isCvh && !isAlloha) continue;

      if (!byEp.has(num)) {
        byEp.set(num, {
          num,
          kodikOptions: [],
          allohaOptions: [],
          hasCvh: false,
          cvhAnimeId: null,
          cvhSeason: null,
          cvhEpisode: null
        });
      }

      const epEntry = byEp.get(num);
      if (isKodik) {
        const dubbing = _cleanDubbingName(v?.data?.dubbing, false);
        if (!epEntry.kodikOptions.some((o) => o.iframe_url === iframeUrl)) {
          epEntry.kodikOptions.push({
            dubbing,
            iframe_url: iframeUrl
          });
        }
      } else if (isCvh) {
        epEntry.hasCvh = true;
        const qp = _parseQueryParams(iframeUrl);
        if (qp.anime_id) {
          const aid = String(qp.anime_id);
          if (!epEntry.cvhAnimeId) epEntry.cvhAnimeId = aid;
          if (!cvhAnimeId) cvhAnimeId = aid;
        }
        if (qp.season && epEntry.cvhSeason == null) {
          const sNum = parseInt(qp.season, 10);
          if (!Number.isNaN(sNum) && sNum > 0) epEntry.cvhSeason = sNum;
        }
        if (qp.episode && epEntry.cvhEpisode == null) {
          const eNum = parseFloat(qp.episode);
          if (!Number.isNaN(eNum) && eNum >= 0) epEntry.cvhEpisode = eNum;
        }
      } else if (isAlloha) {
        const dubbing = _cleanDubbingName(v?.data?.dubbing, false);
        if (!epEntry.allohaOptions.some((o) => o.iframe_url === iframeUrl)) {
          epEntry.allohaOptions.push({
            dubbing,
            iframe_url: iframeUrl
          });
        }
      }
    }

    // Fallback: if no player entries exist in YummyAnime's videos list, check AniLibria directly
    if (byEp.size === 0 && anilibriaAlias) {
      const alMap = await _getAnilibriaEpisodes(anilibriaAlias);
      if (alMap && alMap.size > 0) {
        for (const epNum of alMap.keys()) {
          byEp.set(epNum, {
            num: epNum,
            kodikOptions: [],
            allohaOptions: [],
            hasCvh: false,
            cvhSeason: null
          });
        }
      }
    }

    for (const epEntry of byEp.values()) {
      epEntry.kodikOptions.sort((a, b) => _dubbingRank(a.dubbing) - _dubbingRank(b.dubbing));
      epEntry.allohaOptions.sort((a, b) => _dubbingRank(a.dubbing) - _dubbingRank(b.dubbing));
    }

    const sortedEpisodes = Array.from(byEp.values()).sort((a, b) => a.num - b.num);

    const bundle = {
      animeId,
      slug: String(data.anime_url || "").trim(),
      data,
      anilibriaAlias,
      cvhAnimeId,
      byEp,
      sortedEpisodes
    };

    _bundleCache.set(target, bundle);
    _bundleCache.set(animeId, bundle);
    if (bundle.slug) _bundleCache.set(bundle.slug, bundle);
    return bundle;
  });
}

// ---------------------------------------------------------------------------
// 2. extractDetails(animeIdOrUrl)
// ---------------------------------------------------------------------------

async function extractDetails(animeIdOrUrl) {
  const target = String(animeIdOrUrl || "").trim();
  if (!target) {
    return JSON.stringify([{ description: "Описание отсутствует", airdate: "Unknown", aliases: "" }]);
  }

  try {
    const bundle = await _getAnimeBundle(target);
    const data = bundle?.data || {};

    const rawTitles = Array.isArray(data.other_titles) ? data.other_titles.slice() : [];
    if (bundle?.anilibriaAlias) {
      rawTitles.push(bundle.anilibriaAlias.replace(/[-_]+/g, " "));
    }
    const cleanedTitles = [];
    const seenTitles = new Set();
    for (let i = 0; i < rawTitles.length; i++) {
      const s = String(rawTitles[i] || "").trim();
      if (s && !seenTitles.has(s.toLowerCase())) {
        seenTitles.add(s.toLowerCase());
        cleanedTitles.push(s);
      }
    }

    const metaParts = [];
    const avg = Number(data.rating?.average || 0);
    if (avg > 0) metaParts.push(`★ ${avg.toFixed(2)}`);
    if (data.min_age?.title) metaParts.push(String(data.min_age.title));
    if (data.type?.name) metaParts.push(String(data.type.name));
    if (data.anime_status?.title) metaParts.push(String(data.anime_status.title));

    const statusAlias = String(data.anime_status?.alias || "").toLowerCase();
    const actualCount = bundle?.sortedEpisodes?.length || 0;
    const airedEps = data.episodes?.aired;
    const totalEps = data.episodes?.count || actualCount;
    if (statusAlias !== "released" && airedEps && totalEps && airedEps < totalEps && actualCount < totalEps) {
      metaParts.push(`${airedEps} из ${totalEps} эп.`);
    } else if (totalEps > 0) {
      metaParts.push(`${totalEps} эп.`);
    }
    if (Array.isArray(data.studios) && data.studios.length > 0 && data.studios[0]?.title) {
      metaParts.push(String(data.studios[0].title));
    }

    const genreNames = Array.isArray(data.genres)
      ? data.genres.map((g) => String(g?.title || "").trim()).filter(Boolean)
      : [];

    const headerLines = [];
    if (metaParts.length) headerLines.push(metaParts.join(" • "));
    if (genreNames.length) headerLines.push(`Жанры: ${genreNames.slice(0, 8).join(", ")}`);

    const bodyText = _cleanText(data.description) || "Описание отсутствует";
    const description = headerLines.length ? `${headerLines.join("\n")}\n\n${bodyText}` : bodyText;

    let airdate = "Unknown";
    if (data.year != null && data.year > 0) {
      const seasonLabel = SEASON_NAMES[data.season] || "";
      airdate = seasonLabel ? `${seasonLabel} ${data.year}` : String(data.year);
    }

    return JSON.stringify([
      {
        description,
        airdate,
        aliases: cleanedTitles.join(", ")
      }
    ]);
  } catch (err) {
    if (typeof console !== "undefined" && console.log) {
      console.log("[YummyAnime extractDetails error] " + (err?.message || err));
    }
    return JSON.stringify([{ description: "Описание отсутствует", airdate: "Unknown", aliases: "" }]);
  }
}

// ---------------------------------------------------------------------------
// 3. extractEpisodes(animeIdOrUrl)
// ---------------------------------------------------------------------------

async function extractEpisodes(animeIdOrUrl) {
  const raw = String(animeIdOrUrl || "").trim();
  if (!raw) return "[]";

  try {
    const bundle = await _getAnimeBundle(raw);
    if (!bundle || !bundle.sortedEpisodes.length) return "[]";

    // Normalize standalone movies numbered `0` to `1` so Shirox's AniList picker
    // (`targetEpisodeNumber = 1`), ModuleCheck (`> 0`), and offline snapshot guards match cleanly.
    const isSingleZeroMovie =
      bundle.sortedEpisodes.length === 1 && bundle.sortedEpisodes[0].num === 0;

    const episodes = bundle.sortedEpisodes.map((ep) => ({
      number: isSingleZeroMovie ? 1 : ep.num === 0 ? 0.1 : ep.num,
      href: _packEpisodeHref(bundle.animeId, ep.num)
    }));

    return JSON.stringify(episodes);
  } catch (err) {
    if (typeof console !== "undefined" && console.log) {
      console.log("[YummyAnime extractEpisodes error] " + (err?.message || err));
    }
    return "[]";
  }
}

// ---------------------------------------------------------------------------
// Stream Engine A: AniLibria Direct Full HD 1080p CDN
// ---------------------------------------------------------------------------

function _cleanAnilibriaUrl(u) {
  if (!u) return "";
  const full = _absUrl(u);
  const qIdx = full.indexOf("?");
  return qIdx === -1 ? full : full.slice(0, qIdx);
}

async function _getAnilibriaEpisodes(alias) {
  const key = String(alias || "").trim().toLowerCase();
  if (!key) return null;

  const cached = _anilibriaCache.get(key);
  if (cached) return cached;

  return _dedupe(`anilibria:${key}`, async () => {
    for (let i = 0; i < ANILIBRIA_APIS.length; i++) {
      try {
        const res = await _request(
          ANILIBRIA_APIS[i] + encodeURIComponent(key),
          { Accept: "application/json" },
          "GET",
          null,
          0
        );
        const json = await _readJson(res);
        const eps = Array.isArray(json?.episodes) ? json.episodes : null;
        if (!eps || !eps.length) continue;

        const map = new Map();
        for (let j = 0; j < eps.length; j++) {
          const ep = eps[j];
          const num = ep?.ordinal != null ? Number(ep.ordinal) : Number(ep?.sort_order);
          if (Number.isNaN(num)) continue;
          const hls1080 = _cleanAnilibriaUrl(ep.hls_1080);
          const hls720 = _cleanAnilibriaUrl(ep.hls_720);
          const hls480 = _cleanAnilibriaUrl(ep.hls_480);
          if (hls1080 || hls720 || hls480) {
            map.set(num, { hls1080, hls720, hls480 });
          }
        }
        _anilibriaCache.set(key, map);
        return map;
      } catch (_) {}
    }
    return null;
  });
}

async function _resolveAnilibriaStreams(alias, epNum) {
  if (!alias) return [];
  const map = await _getAnilibriaEpisodes(alias);
  if (!map) return [];
  const ep = map.get(epNum) || (epNum === 0 && map.size === 1 ? map.get(1) : null);
  if (!ep) return [];

  const out = [];
  const candidates = [
    { q: 1080, url: ep.hls1080 },
    { q: 720, url: ep.hls720 },
    { q: 480, url: ep.hls480 }
  ];
  for (let i = 0; i < candidates.length; i++) {
    const { q, url } = candidates[i];
    if (!url) continue;
    out.push({
      dubbing: "AniLibria",
      quality: q,
      sourceRank: 0,
      title: _formatStreamTitle(q, "AniLibria", "CDN"),
      details: `${q}p${q >= 1080 ? " Full HD" : ""} • Озвучка • AniLibria CDN`,
      streamUrl: url,
      headers: {
        "User-Agent": _ua()
      }
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stream Engine B: CVH / CDNVideoHub (Adaptive Master HLS up to 1080p/2K/4K)
// ---------------------------------------------------------------------------

let _nextCvhSlotAt = 0;
let _cvhRatePressuredUntil = 0;

async function _waitCvhSlot() {
  const now = Date.now();
  const scheduled = Math.max(now, _nextCvhSlotAt);
  _nextCvhSlotAt = scheduled + CVH_MIN_INTERVAL_MS;
  const waitMs = scheduled - now;
  if (waitMs > 0) {
    await _sleep(waitMs);
  }
}

async function _cvhRequest(url) {
  const headers = {
    Accept: "application/json",
    Origin: CVH_ORIGIN,
    Referer: CVH_REFERER
  };
  for (let attempt = 0; attempt <= 2; attempt++) {
    await _waitCvhSlot();
    const res = await _rawRequest(url, headers, "GET", null);
    const status = typeof res?.status === "number" ? res.status : 200;
    if (status === 429) {
      _cvhRatePressuredUntil = Date.now() + 25000;
    }
    if ((status === 429 || status === 502 || status === 503 || status === 504) && attempt < 2) {
      _nextCvhSlotAt = Math.max(_nextCvhSlotAt, Date.now() + 1050 * (attempt + 1));
      continue;
    }
    return res;
  }
  return null;
}

async function _getCvhPlaylist(cvhAnimeId) {
  const id = String(cvhAnimeId || "").trim();
  if (!id) return [];

  const cached = _cvhPlaylistCache.get(id);
  if (cached) return cached;

  return _dedupe(`cvh_pl:${id}`, async () => {
    try {
      const url =
        `${CVH_API_BASE}/player/sv/playlist` +
        `?pub=${CVH_PUBLISHER_ID}&aggr=mali&id=${encodeURIComponent(id)}&inct=true`;
      const res = await _cvhRequest(url);
      if (res && res.status === 204) {
        _cvhPlaylistCache.set(id, []);
        return [];
      }
      const json = await _readJson(res);
      if (!json || !Array.isArray(json.items)) return [];
      _cvhPlaylistCache.set(id, json.items);
      return json.items;
    } catch (_) {
      return [];
    }
  });
}

async function _getCvhVideo(vkId) {
  const id = String(vkId || "").trim();
  if (!id) return null;

  const cached = _cvhVideoCache.get(id);
  if (cached) return cached;

  return _dedupe(`cvh_vid:${id}`, async () => {
    try {
      const url = `${CVH_API_BASE}/player/sv/video/${encodeURIComponent(id)}`;
      const res = await _cvhRequest(url);
      const json = await _readJson(res);
      const sources = json?.sources;
      if (!sources || !sources.hlsUrl) return null;

      let maxQ = 720;
      if (sources.mpeg4kUrl) maxQ = 2160;
      else if (sources.mpeg2kUrl || sources.mpegQhdUrl) maxQ = 1440;
      else if (sources.mpegFullHdUrl) maxQ = 1080;
      else if (sources.mpegHighUrl) maxQ = 720;
      else if (sources.mpegMediumUrl) maxQ = 480;
      else maxQ = 360;

      const info = {
        hlsUrl: _absUrl(sources.hlsUrl),
        quality: maxQ
      };
      _cvhVideoCache.set(id, info);
      return info;
    } catch (_) {
      return null;
    }
  });
}

async function _resolveCvhStreams(cvhAnimeId, epNum, cvhSeasonHint, cvhEpisodeHint) {
  if (!cvhAnimeId) return [];
  const items = await _getCvhPlaylist(cvhAnimeId);
  if (!items.length) return [];

  const targetEp = cvhEpisodeHint != null ? cvhEpisodeHint : epNum;
  let matched = items.filter((x) => x && x.vkId && Number(x.episode) === targetEp);
  if (!matched.length && targetEp !== epNum) {
    matched = items.filter((x) => x && x.vkId && Number(x.episode) === epNum);
  }
  if (!matched.length && epNum === 0) {
    matched = items.filter((x) => x && x.vkId && Number(x.episode) === 1);
  }
  if (!matched.length) return [];

  const distinctSeasons = new Set(matched.map((x) => x.season ?? 1));
  if (distinctSeasons.size > 1) {
    const targetSeason =
      cvhSeasonHint != null ? cvhSeasonHint : Math.min.apply(null, Array.from(distinctSeasons));
    const seasonFiltered = matched.filter((x) => (x.season ?? 1) === targetSeason);
    if (seasonFiltered.length) matched = seasonFiltered;
  }

  const seenVk = new Set();
  const tasks = [];
  for (let i = 0; i < matched.length; i++) {
    const item = matched[i];
    const vkId = String(item.vkId);
    if (seenVk.has(vkId)) continue;
    seenVk.add(vkId);

    const isSub = String(item.voiceType || "").toLowerCase().includes("субтит");
    const dubbing = _cleanDubbingName(item.voiceStudio, isSub);
    tasks.push({
      vkId,
      dubbing,
      isSub,
      voiceType: item.voiceType || ""
    });
  }

  tasks.sort((a, b) => _dubbingRank(a.dubbing) - _dubbingRank(b.dubbing));

  const maxStudios =
    Date.now() < _cvhRatePressuredUntil ? CVH_PRESSURED_STUDIOS_PER_EP : CVH_MAX_STUDIOS_PER_EP;
  let selectedTasks = tasks;
  if (tasks.length > maxStudios) {
    selectedTasks = tasks.slice(0, maxStudios);
    if (!selectedTasks.some((t) => t.isSub)) {
      const subTask = tasks.find((t) => t.isSub);
      if (subTask) selectedTasks[selectedTasks.length - 1] = subTask;
    }
  }

  const resolved = await _mapConcurrent(selectedTasks, 3, async (t) => {
    const vid = await _getCvhVideo(t.vkId);
    if (!vid || !vid.hlsUrl) return null;
    return {
      dubbing: t.dubbing,
      quality: vid.quality,
      sourceRank: 1,
      title: _formatStreamTitle(vid.quality, t.dubbing, "CVH"),
      details: `${vid.quality}p Adaptive HLS • ${_dubbingType(t.dubbing, t.voiceType)} • Плеер CVH`,
      streamUrl: vid.hlsUrl,
      headers: {
        "Referer": CVH_REFERER,
        "Origin": CVH_ORIGIN,
        "User-Agent": _ua()
      }
    };
  });

  return resolved.filter(Boolean);
}

// ---------------------------------------------------------------------------
// Stream Engine C: Kodik (Self-healing ROT-N + Base64 HLS Resolver)
// ---------------------------------------------------------------------------

const _B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function _base64DecodeAscii(b64) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < b64.length; i++) {
    const ch = b64[i];
    if (ch === "=") break;
    const val = _B64_ALPHABET.indexOf(ch);
    if (val === -1) continue;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

function _rotAlpha(str, shift) {
  if (!shift) return str;
  const out = new Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      out[i] = String.fromCharCode(((code - 65 + shift) % 26) + 65);
    } else if (code >= 97 && code <= 122) {
      out[i] = String.fromCharCode(((code - 97 + shift) % 26) + 97);
    } else {
      out[i] = str[i];
    }
  }
  return out.join("");
}

let _cachedKodikShift = 18;
let _cachedKodikEndpoint = "/ftor";

function _decodeKodikSrc(encoded) {
  const raw = String(encoded || "").trim();
  if (!raw) return "";
  if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
  if (raw.startsWith("//")) return "https:" + raw;

  const isPlausibleUrl = (u) =>
    (u.startsWith("//") || u.startsWith("http://") || u.startsWith("https://")) &&
    u.includes(".") &&
    !/[\x00-\x1f]/.test(u);

  const fast = _base64DecodeAscii(_rotAlpha(raw, _cachedKodikShift));
  if (isPlausibleUrl(fast)) {
    return fast.startsWith("//") ? "https:" + fast : fast;
  }

  for (let shift = 0; shift < 26; shift++) {
    if (shift === _cachedKodikShift) continue;
    const candidate = _base64DecodeAscii(_rotAlpha(raw, shift));
    if (isPlausibleUrl(candidate)) {
      _cachedKodikShift = shift;
      return candidate.startsWith("//") ? "https:" + candidate : candidate;
    }
  }

  return "";
}

async function _discoverKodikEndpoint(htmlText, domain, refererUrl) {
  const scriptMatch = /<script[^>]+src=["'](\/assets\/js\/app\.player_single\.[^"']+\.js)["']/i.exec(htmlText);
  if (!scriptMatch) return null;
  try {
    const jsRes = await _request(`https://${domain}${scriptMatch[1]}`, { Referer: refererUrl }, "GET", null, 0);
    const jsText = await _readText(jsRes);
    const ajaxMatch = /type\s*:\s*["']POST["']\s*,\s*url\s*:\s*atob\(["']([A-Za-z0-9+/=]+)["']\)/.exec(jsText);
    if (ajaxMatch) {
      const decodedPath = _base64DecodeAscii(ajaxMatch[1]);
      if (decodedPath && decodedPath.startsWith("/")) {
        _cachedKodikEndpoint = decodedPath;
        return decodedPath;
      }
    }
  } catch (_) {}
  return null;
}

async function _kodikParser(url) {
  if (!url) return {};
  const cached = _kodikIframeCache.get(url);
  if (cached) return cached;

  return _dedupe(`kodik:${url}`, async () => {
    try {
      const response = await _request(url, { Referer: IMAGE_REFERER });
      const htmlText = await _readText(response);
      if (!htmlText) return {};

      let urlParams = {};
      const urlParamsMatch =
        /var\s+urlParams\s*=\s*(['"])([\s\S]+?)\1\s*;/.exec(htmlText) ||
        /var\s+urlParams\s*=\s*(\{[\s\S]+?\})\s*;/.exec(htmlText);
      if (urlParamsMatch) {
        urlParams = _safeJsonParse(urlParamsMatch[2] || urlParamsMatch[1], {});
      }

      const vType =
        (/vInfo\.type\s*=\s*['"]([^'"]+)['"]/i.exec(htmlText) ||
          /type\s*:\s*['"]([^'"]+)['"]/i.exec(htmlText))?.[1] || "";
      const vHash =
        (/vInfo\.hash\s*=\s*['"]([^'"]+)['"]/i.exec(htmlText) ||
          /hash\s*:\s*['"]([^'"]+)['"]/i.exec(htmlText))?.[1] || "";
      const vId =
        (/vInfo\.id\s*=\s*['"]([^'"]+)['"]/i.exec(htmlText) ||
          /id\s*:\s*['"]([^'"]+)['"]/i.exec(htmlText))?.[1] || "";

      let videoType = vType;
      let videoHash = vHash;
      let videoId = vId;

      if (!videoHash || !videoId || !videoType) {
        const pathMatch = /\/([a-z]+)\/(\d+)\/([a-f0-9]+)/i.exec(url);
        if (pathMatch) {
          if (!videoType) videoType = pathMatch[1];
          if (!videoId) videoId = pathMatch[2];
          if (!videoHash) videoHash = pathMatch[3];
        }
      }

      if (!videoHash || !videoId) return {};

      const domain = urlParams.pd || "kodikplayer.com";
      const postBody =
        `d=${urlParams.d || ""}` +
        `&d_sign=${urlParams.d_sign || ""}` +
        `&pd=${urlParams.pd || ""}` +
        `&pd_sign=${urlParams.pd_sign || ""}` +
        `&ref=${urlParams.ref || ""}` +
        `&ref_sign=${urlParams.ref_sign || ""}` +
        `&bad_user=false&cdn_is_working=true` +
        `&type=${encodeURIComponent(videoType)}` +
        `&hash=${encodeURIComponent(videoHash)}` +
        `&id=${encodeURIComponent(videoId)}` +
        `&info=%7B%7D`;

      const postHeaders = {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Referer": url,
        "Origin": `https://${domain}`,
        "X-Requested-With": "XMLHttpRequest"
      };

      let apiRes = await _request(`https://${domain}${_cachedKodikEndpoint}`, postHeaders, "POST", postBody, 0);
      let apiJson = await _readJson(apiRes);

      if (!apiJson?.links && !apiJson?.link) {
        const newEndpoint = await _discoverKodikEndpoint(htmlText, domain, url);
        if (newEndpoint) {
          apiRes = await _request(`https://${domain}${newEndpoint}`, postHeaders, "POST", postBody, 0);
          apiJson = await _readJson(apiRes);
        }
      }

      const qualities = {};
      if (apiJson?.links && typeof apiJson.links === "object") {
        for (const qKey of Object.keys(apiJson.links)) {
          const arr = apiJson.links[qKey];
          const first = Array.isArray(arr) ? arr[0] : arr;
          const srcRaw = first?.src || (typeof first === "string" ? first : "");
          const decodedSrc = _decodeKodikSrc(srcRaw);
          if (!decodedSrc) continue;
          const numQ = parseInt(String(qKey).replace(/[^\d]/g, ""), 10) || 720;
          qualities[String(numQ)] = decodedSrc;
        }
      } else if (typeof apiJson?.link === "string" && apiJson.link) {
        const decodedSrc = _decodeKodikSrc(apiJson.link);
        if (decodedSrc) qualities["720"] = decodedSrc;
      }

      if (Object.keys(qualities).length > 0) {
        _kodikIframeCache.set(url, qualities);
      }
      return qualities;
    } catch (_) {
      return {};
    }
  });
}

async function _resolveKodikStreams(kodikOptions) {
  if (!Array.isArray(kodikOptions) || !kodikOptions.length) return [];

  const sortedOpts = kodikOptions
    .slice()
    .sort((a, b) => _dubbingRank(a.dubbing) - _dubbingRank(b.dubbing));

  let selectedOpts = sortedOpts;
  if (sortedOpts.length > KODIK_MAX_STUDIOS_PER_EP) {
    selectedOpts = sortedOpts.slice(0, KODIK_MAX_STUDIOS_PER_EP);
    const hasSub = selectedOpts.some((o) => /субтит|\bsub/i.test(o.dubbing));
    if (!hasSub) {
      const subOpt = sortedOpts.find((o) => /субтит|\bsub/i.test(o.dubbing));
      if (subOpt) selectedOpts[selectedOpts.length - 1] = subOpt;
    }
  }

  const resolved = await _mapConcurrent(selectedOpts, 8, async (opt) => {
    const qualities = await _kodikParser(opt.iframe_url);
    if (!qualities || typeof qualities !== "object") return null;

    const dub = _cleanDubbingName(opt.dubbing, false);
    const items = [];
    const qNums = Object.keys(qualities)
      .map((k) => parseInt(k, 10) || 0)
      .filter((n) => n > 0)
      .sort((a, b) => b - a);

    for (let i = 0; i < qNums.length; i++) {
      const q = qNums[i];
      const src = qualities[String(q)];
      if (!src) continue;
      items.push({
        dubbing: dub,
        quality: q,
        sourceRank: 2,
        title: _formatStreamTitle(q, dub, "Kodik"),
        details: `${q}p HLS • ${_dubbingType(dub)} • Kodik`,
        streamUrl: src,
        headers: {
          "Referer": KODIK_REFERER,
          "Origin": "https://kodikplayer.com",
          "User-Agent": _ua()
        }
      });
    }
    return items;
  });

  const flat = [];
  for (let i = 0; i < resolved.length; i++) {
    if (Array.isArray(resolved[i])) {
      for (let j = 0; j < resolved[i].length; j++) flat.push(resolved[i][j]);
    }
  }
  return flat;
}

// ---------------------------------------------------------------------------
// Stream Engine D: Alloha WebView Sniffer Fallback (for DMCA-locked releases)
// ---------------------------------------------------------------------------

async function _resolveAllohaFallback(allohaOptions) {
  if (typeof networkFetch !== "function" || !Array.isArray(allohaOptions) || !allohaOptions.length) {
    return [];
  }

  const topOpts = allohaOptions.slice(0, 2);
  const out = [];

  for (let i = 0; i < topOpts.length; i++) {
    const opt = topOpts[i];
    try {
      const safeIframe = String(opt.iframe_url || "").replace(/"/g, "&quot;");
      const frameHtml =
        `<!doctype html><html><head><meta name="referrer" content="origin"></head>` +
        `<body><iframe src="${safeIframe}" width="640" height="360" allow="autoplay; fullscreen"></iframe></body></html>`;

      const sniffed = await _withTimeout(
        networkFetch(IMAGE_REFERER, {
          timeoutSeconds: 8,
          maxWaitTime: 5,
          cutoff: ".m3u8",
          returnHTML: false,
          returnCookies: false,
          htmlContent: frameHtml
        }),
        8500,
        null
      );

      let m3u8Url = sniffed?.cutoffUrl || "";
      if (!m3u8Url && Array.isArray(sniffed?.requests)) {
        const hit = sniffed.requests.find((r) => {
          const u = typeof r === "string" ? r : r?.url || "";
          return u.includes(".m3u8");
        });
        m3u8Url = typeof hit === "string" ? hit : hit?.url || "";
      }

      if (m3u8Url && m3u8Url.startsWith("http")) {
        let originHost = IMAGE_REFERER;
        const hostMatch = /^(https?:\/\/[^/]+)/i.exec(opt.iframe_url);
        if (hostMatch) originHost = hostMatch[1];

        const dub = _cleanDubbingName(opt.dubbing, false);
        out.push({
          dubbing: dub,
          quality: 1080,
          sourceRank: 3,
          title: _formatStreamTitle(1080, dub, "Alloha"),
          details: `1080p Adaptive HLS • ${_dubbingType(dub)} • Alloha`,
          streamUrl: m3u8Url,
          headers: {
            "Referer": originHost + "/",
            "Origin": originHost,
            "User-Agent": _ua()
          }
        });
      }
    } catch (_) {}
  }

  return out;
}

// ---------------------------------------------------------------------------
// 4. extractStreamUrl(href)
// ---------------------------------------------------------------------------

async function extractStreamUrl(href) {
  const raw = String(href || "").trim();
  if (!raw) return JSON.stringify({ streams: [] });

  const cached = _streamsCache.get(raw);
  if (cached) return cached;

  try {
    const unpacked = _unpackEpisodeHref(raw);
    if (!unpacked) return JSON.stringify({ streams: [] });

    let kodikOptions = [];
    let allohaOptions = [];
    let anilibriaAlias = "";
    let cvhAnimeId = null;
    let cvhSeason = null;
    let cvhEpisode = null;
    const epNum = unpacked.number;

    if (unpacked.animeId) {
      const bundle = await _getAnimeBundle(unpacked.animeId);
      if (bundle) {
        anilibriaAlias = bundle.anilibriaAlias;
        cvhAnimeId = bundle.cvhAnimeId;
        const epEntry =
          bundle.byEp.get(epNum) ||
          (epNum === 1 && bundle.byEp.size === 1 ? bundle.byEp.get(0) : null);
        if (epEntry) {
          kodikOptions = epEntry.kodikOptions;
          allohaOptions = epEntry.allohaOptions || [];
          if (epEntry.cvhAnimeId) cvhAnimeId = epEntry.cvhAnimeId;
          cvhSeason = epEntry.cvhSeason;
          cvhEpisode = epEntry.cvhEpisode;
        }
      }
    }

    if (!kodikOptions.length && Array.isArray(unpacked.legacyOptions)) {
      kodikOptions = unpacked.legacyOptions;
    }

    // Resolve all three direct engines concurrently, each isolated with its own timeout
    const [alStreams, cvhStreams, kodikStreams] = await Promise.all([
      _withTimeout(_resolveAnilibriaStreams(anilibriaAlias, epNum), PROVIDER_TIMEOUT_MS, []),
      _withTimeout(_resolveCvhStreams(cvhAnimeId, epNum, cvhSeason, cvhEpisode), PROVIDER_TIMEOUT_MS, []),
      _withTimeout(_resolveKodikStreams(kodikOptions), PROVIDER_TIMEOUT_MS, [])
    ]);

    let allCandidates = [...alStreams, ...cvhStreams, ...kodikStreams];

    // Whenever 1080p is missing (e.g., RKN/VK-censored 18+ erotica where only 720p Kodik survived),
    // engage Alloha WebView sniffer to pull 1080p streams on top without slowing normal releases.
    const hasFullHd = allCandidates.some((s) => s.quality >= 1080);
    if (!hasFullHd && allohaOptions.length > 0) {
      const allohaStreams = await _resolveAllohaFallback(allohaOptions);
      if (allohaStreams.length > 0) {
        allCandidates = [...allohaStreams, ...allCandidates];
      }
    }

    if (!allCandidates.length) {
      return JSON.stringify({ streams: [] });
    }

    // Prefer HD (>= 720p); fall back to highest SD per dub only if no HD streams exist at all
    const hdCandidates = allCandidates.filter((s) => s.quality >= 720);
    let chosen;

    if (hdCandidates.length > 0) {
      chosen = hdCandidates;
    } else {
      const bestByDub = new Map();
      for (let i = 0; i < allCandidates.length; i++) {
        const s = allCandidates[i];
        const prev = bestByDub.get(s.dubbing);
        if (!prev || s.quality > prev.quality) {
          bestByDub.set(s.dubbing, s);
        }
      }
      chosen = Array.from(bestByDub.values());
    }

    // Order: resolution descending (1080p+ first) -> studio popularity -> CDN priority
    chosen.sort((a, b) => {
      if (b.quality !== a.quality) return b.quality - a.quality;
      const rankDiff = _dubbingRank(a.dubbing) - _dubbingRank(b.dubbing);
      if (rankDiff !== 0) return rankDiff;
      return a.sourceRank - b.sourceRank;
    });

    const seenUrls = new Set();
    const seenTitles = new Set();
    const streams = [];

    for (let i = 0; i < chosen.length; i++) {
      const s = chosen[i];
      if (!s.streamUrl || seenUrls.has(s.streamUrl)) continue;
      seenUrls.add(s.streamUrl);

      let finalTitle = s.title;
      if (seenTitles.has(finalTitle)) {
        let idx = 2;
        while (seenTitles.has(`${s.title} #${idx}`)) idx++;
        finalTitle = `${s.title} #${idx}`;
      }
      seenTitles.add(finalTitle);

      streams.push({
        title: finalTitle,
        details: s.details,
        streamUrl: s.streamUrl,
        headers: s.headers
      });
    }

    const resultJson = JSON.stringify({ streams });
    if (streams.length > 0) {
      _streamsCache.set(raw, resultJson);
    }
    return resultJson;
  } catch (err) {
    if (typeof console !== "undefined" && console.log) {
      console.log("[YummyAnime extractStreamUrl error] " + (err?.message || err));
    }
    return JSON.stringify({ streams: [] });
  }
}

// ---------------------------------------------------------------------------
// Exports & Global Hookup
// ---------------------------------------------------------------------------

const _exports = {
  searchResults,
  extractDetails,
  extractEpisodes,
  extractStreamUrl
};

try {
  if (typeof globalThis !== "undefined") {
    globalThis.searchResults = searchResults;
    globalThis.extractDetails = extractDetails;
    globalThis.extractEpisodes = extractEpisodes;
    globalThis.extractStreamUrl = extractStreamUrl;
    globalThis.default = _exports;
  }
} catch (_) {}

try {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = _exports;
    module.exports.default = _exports;
  }
} catch (_) {}
