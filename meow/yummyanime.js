// YummyAnime module for Shirox.
//
// Catalogue: api.yani.tv (the API behind ru.yummyani.me). Video sources, best first:
//   AniLibria CDN  direct HLS up to 1080p, no rate limit
//   CVH            CDNVideoHub master playlists up to 1080p, about 20 requests a minute per IP
//   Kodik          iframe page + POST /ftor, links are ROT-shifted Base64, usually up to 720p
//   Alloha         needs a WebView (networkFetch), used only when nothing reached 1080p
// Aksor (DASH .mpd in a React player) and the VK player are skipped: AVPlayer and the HLS
// downloader cannot use them.
//
// Runtime: JavaScriptCore on iOS 15+. ES2020 syntax only and no Web APIs (no URL,
// URLSearchParams, TextDecoder, AbortController). fetchv2 responses expose a synchronous text().

const MODULE_VERSION = "3.0.0";

const API_BASE = "https://api.yani.tv";
const SITE_ORIGIN = "https://ru.yummyani.me";
const SITE_REFERER = SITE_ORIGIN + "/";
const LEGACY_SITE_ORIGIN = "https://old.yummyani.me";
// The token the current site ships with first, then the one from the old site's bundle. Both are
// scraped again from the site bundles when the API answers 401/403.
const DEFAULT_TOKENS = ["1-bju0-ww9s67ec2", "wawegr8j13it4rdw"];

const ANILIBRIA_RELEASE_APIS = [
  "https://aniliberty.top/api/v1/anime/releases/",
  "https://anilibria.top/api/v1/anime/releases/",
  "https://api.anilibria.app/api/v1/anime/releases/"
];

const CVH_API_BASE = "https://plapi.cdnvideohub.com/api/v1/player/sv";
const CVH_PUBLISHER_ID = "745";
const CVH_AGGREGATOR = "mali";

const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
// No zstd: URLSession leaves it compressed. JSEngine decodes it, but ModuleJSRunner (the module
// check, AniList and Simkl screens) would hand the compressed bytes to the module as text.
const ACCEPT_ENCODING = "gzip, deflate, br";
const ACCEPT_LANGUAGE = "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7";

const TIMEOUTS = {
  api: 15000,
  anime: 25000, // need_videos can be over 1 MB for long series
  page: 10000,
  libria: 9000,
  kodik: 15000,
  cvhInteractive: 12000,
  cvhMinorStudios: 4000,
  // A batch normally ends well before this; under 429s it keeps each episode's main studio.
  // Shirox gives the whole extractStreamUrl call 120 s.
  cvhBatch: 55000,
  alloha: 24000,
  allohaSniffSeconds: 12
};

// Shirox runs one extractStreamUrl per episode in parallel during a batch download. From this
// many calls in flight on, CVH resolves fewer studios per episode so that every episode still
// gets its main studios at 1080p within the rate limit.
const BATCH_CALLS_THRESHOLD = 3;

const KODIK_VOICE_CAP = 6;
const CVH_VOICE_CAP = 6;
const CVH_ECONOMY_CAP = 2;
const ALLOHA_TRIES = 2;

const SEASON_NAMES = { 1: "Зима", 2: "Весна", 3: "Лето", 4: "Осень" };

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function _log(message) {
  console.log("[YummyAnime " + MODULE_VERSION + "] " + message);
}

function _errMsg(err) {
  if (err == null) return "unknown error";
  if (typeof err === "string") return err;
  return err.message ? String(err.message) : String(err);
}

function _snippet(text, max) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  const limit = max || 160;
  return s.length > limit ? s.slice(0, limit) + "…" : s;
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

// Rejects when `promise` has not settled after `ms`. The timer is always cleared, so a source
// that answers in time leaves nothing behind in the JS context.
function _withTimeout(promise, ms, label) {
  let timer = null;
  const delay = Math.max(0, Number(ms) || 0);
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      timer = null;
      reject(new Error((label || "operation") + " timed out after " + delay + " ms"));
    }, delay);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  });
}

function _safeDecode(value) {
  const s = String(value == null ? "" : value);
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch (err) {
    return s;
  }
}

function _absUrl(url, base) {
  const s = String(url || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.indexOf("//") === 0) return "https:" + s;
  if (s.charAt(0) === "/" && base) return _originOf(base) + s;
  return s;
}

function _originOf(url) {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(String(url || ""));
  return m ? m[1] : "";
}

function _hostOf(url) {
  const m = /^(?:https?:)?\/\/([^/?#:]+)/i.exec(String(url || ""));
  return m ? m[1].toLowerCase() : "";
}

function _queryParam(url, name) {
  const re = new RegExp("[?&]" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=([^&#]*)", "i");
  const m = re.exec(String(url || ""));
  return m ? _safeDecode(m[1]) : null;
}

function _formEncode(fields) {
  return Object.keys(fields)
    .map((key) => encodeURIComponent(key) + "=" + encodeURIComponent(String(fields[key])))
    .join("&");
}

const HTML_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", laquo: "«", raquo: "»",
  mdash: "—", ndash: "–", hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", bull: "•"
};

function _decodeEntities(text) {
  return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code.charAt(0) === "#") {
      const n = code.charAt(1).toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    const named = HTML_ENTITIES[code.toLowerCase()];
    return named != null ? named : all;
  });
}

// Plain text from the site's HTML/BBCode descriptions.
function _cleanText(text) {
  return _decodeEntities(
    String(text || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\[\/?(?:b|i|u|s|spoiler|quote|url|center)[^\]]*\]/gi, "")
  )
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Caches and in-flight de-duplication
// ---------------------------------------------------------------------------

class MemoryCache {
  constructor(maxEntries, ttlMs) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.entries = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Map keeps insertion order: re-inserting makes this the most recently used entry.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.entries.delete(key);
    this.entries.set(key, { value: value, expiresAt: Date.now() + (ttlMs || this.ttlMs) });
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value);
    }
    return value;
  }
}

const _animeCache = new MemoryCache(16, 15 * 60 * 1000);
const _searchCache = new MemoryCache(60, 5 * 60 * 1000);
const _libriaCache = new MemoryCache(48, 30 * 60 * 1000);
const _cvhPlaylistCache = new MemoryCache(48, 30 * 60 * 1000);
// CVH links are bound to the client IP: keep them only long enough to share between calls that
// overlap, so a refetch after a network change gets a fresh link.
const _cvhVideoCache = new MemoryCache(200, 90 * 1000);
const _kodikCache = new MemoryCache(300, 10 * 60 * 1000);
// The player calls extractStreamUrl again when a stream expires, so this stays short.
const _streamsCache = new MemoryCache(64, 60 * 1000);

const _inflight = new Map();

function _dedupe(key, factory) {
  const running = _inflight.get(key);
  if (running) return running;
  const promise = Promise.resolve()
    .then(factory)
    .finally(() => {
      if (_inflight.get(key) === promise) _inflight.delete(key);
    });
  _inflight.set(key, promise);
  return promise;
}

async function _mapConcurrent(items, limit, worker) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await worker(items[index], index);
      } catch (err) {
        _log("worker " + index + " failed: " + _errMsg(err));
        results[index] = null;
      }
    }
  }
  const runners = [];
  const count = Math.max(1, Math.min(limit, items.length));
  for (let i = 0; i < count; i++) runners.push(run());
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function _http(url, options) {
  const opts = options || {};
  const method = opts.method || "GET";
  const headers = Object.assign(
    {
      "User-Agent": USER_AGENT,
      "Accept-Encoding": ACCEPT_ENCODING,
      "Accept-Language": ACCEPT_LANGUAGE
    },
    opts.headers || {}
  );
  if (typeof fetchv2 !== "function") throw new Error("fetchv2 is not available in this runtime");
  let response;
  try {
    response = await _withTimeout(
      fetchv2(url, headers, method, opts.body == null ? null : opts.body),
      opts.timeoutMs || TIMEOUTS.api,
      method + " " + _hostOf(url)
    );
  } catch (err) {
    throw new Error(method + " " + _snippet(url, 120) + ": " + _errMsg(err));
  }
  if (!response || typeof response.status !== "number") {
    throw new Error(method + " " + _snippet(url, 120) + ": empty response");
  }
  return response;
}

async function _readText(response) {
  const text = await response.text();
  return typeof text === "string" ? text : text == null ? "" : String(text);
}

function _parseJson(text, label) {
  if (!text) throw new Error(label + ": empty body");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(label + ": invalid JSON (" + _snippet(text, 80) + ")");
  }
}

// ---------------------------------------------------------------------------
// api.yani.tv with X-Application refresh
// ---------------------------------------------------------------------------

let _apiToken = DEFAULT_TOKENS[0];
let _tokenRefreshAt = 0;

function _apiHeaders(token) {
  return {
    Accept: "application/json",
    "X-Application": token,
    Lang: "ru",
    Referer: SITE_REFERER,
    Origin: SITE_ORIGIN
  };
}

// Returns `response` from the API envelope, or null for 404 / an empty envelope.
async function _api(path, timeoutMs) {
  const url = API_BASE + path;
  const timeout = timeoutMs || TIMEOUTS.api;
  const usedToken = _apiToken;
  let res = await _http(url, { headers: _apiHeaders(usedToken), timeoutMs: timeout });
  if (res.status === 401 || res.status === 403) {
    const fresh = await _refreshToken(usedToken);
    if (fresh) res = await _http(url, { headers: _apiHeaders(fresh), timeoutMs: timeout });
  }
  if (res.status === 429 || res.status >= 500) {
    _log("API " + res.status + " for " + path + ", retrying once");
    await _sleep(800);
    res = await _http(url, { headers: _apiHeaders(_apiToken), timeoutMs: timeout });
  }
  const body = await _readText(res);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw new Error("API " + res.status + " for " + path + ": " + _snippet(body, 120));
  }
  const json = _parseJson(body, "API " + path);
  if (json && json.error) throw new Error("API error for " + path + ": " + _snippet(JSON.stringify(json.error), 120));
  return json && json.response != null ? json.response : null;
}

async function _apiList(path) {
  const list = await _api(path);
  return Array.isArray(list) ? list : [];
}

function _refreshToken(failedToken) {
  return _dedupe("token-refresh", async () => {
    if (_apiToken !== failedToken) return _apiToken;
    if (Date.now() - _tokenRefreshAt < 60000) return null;
    _tokenRefreshAt = Date.now();
    const candidates = [];
    const scraped = await _scrapeTokens();
    scraped.concat(DEFAULT_TOKENS).forEach((token) => {
      if (token && token !== failedToken && candidates.indexOf(token) < 0) candidates.push(token);
    });
    for (let i = 0; i < candidates.length; i++) {
      try {
        const probe = await _http(API_BASE + "/anime?limit=1", {
          headers: _apiHeaders(candidates[i]),
          timeoutMs: 8000
        });
        if (probe.status >= 200 && probe.status < 300) {
          _apiToken = candidates[i];
          _log("X-Application token refreshed");
          return _apiToken;
        }
      } catch (err) {
        _log("token probe failed: " + _errMsg(err));
      }
    }
    _log("no working X-Application token found");
    return null;
  });
}

async function _scrapeTokens() {
  const found = [];
  const collect = (source) => {
    const re = /\[["']X-Application["']\]\s*=\s*["']([A-Za-z0-9_-]{6,64})["']/g;
    let m;
    while ((m = re.exec(source)) !== null) {
      if (found.indexOf(m[1]) < 0) found.push(m[1]);
    }
  };
  const pageHeaders = { Accept: "text/html,application/xhtml+xml,*/*;q=0.8", Referer: SITE_REFERER };
  try {
    const home = await _readText(await _http(SITE_REFERER, { headers: pageHeaders, timeoutMs: TIMEOUTS.page }));
    const assets = [];
    (home.match(/\/assets\/index(?:-legacy)?-[A-Za-z0-9_-]+\.js/g) || []).forEach((path) => {
      if (assets.indexOf(path) < 0) assets.push(path);
    });
    for (let i = 0; i < assets.length && !found.length; i++) {
      collect(await _readText(await _http(SITE_ORIGIN + assets[i], { headers: pageHeaders, timeoutMs: 20000 })));
    }
  } catch (err) {
    _log("token scrape on " + _hostOf(SITE_ORIGIN) + " failed: " + _errMsg(err));
  }
  if (!found.length) {
    try {
      const home = await _readText(await _http(LEGACY_SITE_ORIGIN + "/", { headers: pageHeaders, timeoutMs: TIMEOUTS.page }));
      const m = /\/js\/build\.min\.js[^"'\s>]*/.exec(home);
      if (m) collect(await _readText(await _http(LEGACY_SITE_ORIGIN + m[0], { headers: pageHeaders, timeoutMs: 20000 })));
    } catch (err) {
      _log("token scrape on " + _hostOf(LEGACY_SITE_ORIGIN) + " failed: " + _errMsg(err));
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Shortcut feeds, with or without a "!" or "#" prefix. Plain English words need the prefix so
// that they never shadow a title search.
const FEEDS = [
  { keys: ["эротика", "эротическое", "erotica", "erotic"], params: "genres=erotica" },
  { keys: ["18+", "r+", "r18", "r-18", "18 плюс"], params: "min_age=5" },
  { keys: ["этти", "ecchi", "etti"], params: "genres=etti" },
  { keys: ["гарем", "harem"], params: "genres=garem" },
  { keys: ["суккубы", "суккуб", "succubus", "succubi"], params: "genres=sukkuby" },
  { keys: ["темные эльфы", "dark elves", "dark elf"], params: "genres=temnye-el-fy" },
  { keys: ["эльфы", "elves", "elf"], params: "genres=el-fy" },
  { keys: ["демоны", "demons"], params: "genres=demony" },
  { keys: ["вампиры", "vampires"], params: "genres=vampiry" },
  { keys: ["юри", "седзе ай", "сёдзё ай", "yuri", "shoujo ai"], params: "genres=sedze-aj" },
  { keys: ["исекай", "исэкай", "попаданцы", "isekai"], params: "genres=isekai" },
  { keys: ["романтика", "romance"], params: "genres=romantika" },
  { keys: ["фэнтези", "фентези", "fantasy"], params: "genres=fentezi" },
  { keys: ["комедия", "comedy"], params: "genres=komediya" },
  { keys: ["экшен", "экшн", "action"], params: "genres=ekshen" },
  { keys: ["драма", "drama"], params: "genres=drama" },
  { keys: ["триллер", "thriller"], params: "genres=triller" },
  { keys: ["ужасы", "horror"], params: "genres=ugasy" },
  { keys: ["психология", "психологическое", "psychological"], params: "genres=psihologiya" },
  { keys: ["повседневность", "slice of life"], params: "genres=povsednevnost" },
  { keys: ["школа", "school"], params: "genres=shkola" },
  { keys: ["спорт", "sports", "sport"], params: "genres=sport" },
  { keys: ["меха", "mecha"], params: "genres=meha" },
  { keys: ["киберпанк", "cyberpunk"], params: "genres=kiberpank" },
  { keys: ["детектив", "mystery", "detective"], params: "genres=detektiv" },
  { keys: ["онгоинги", "онгоинг", "новинки", "ongoing", "ongoings"], params: "status=ongoing" },
  { keys: ["топ", "лучшее", "top", "best"], params: "" },
  { keys: ["расписание", "schedule"], schedule: true }
];

function _feedKey(text) {
  return String(text || "").toLowerCase().replace(/ё/g, "е").replace(/[\s_-]+/g, " ").trim();
}

function _matchFeed(query) {
  const raw = String(query || "").trim();
  const prefixed = /^[!#]/.test(raw);
  const key = _feedKey(raw.replace(/^[!#]+\s*/, ""));
  if (!key) return null;
  for (let i = 0; i < FEEDS.length; i++) {
    const feed = FEEDS[i];
    for (let j = 0; j < feed.keys.length; j++) {
      const candidate = _feedKey(feed.keys[j]);
      if (candidate !== key) continue;
      if (!prefixed && /^[a-z ]+$/.test(candidate)) continue;
      return feed;
    }
  }
  return null;
}

// Lowercase, ё→е, punctuation to spaces: the form titles are compared in.
function _norm(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-z0-9а-я]+/g, " ")
    .trim();
}

const ROMAN_NUMERALS = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
const ORDINAL_WORDS = {
  second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
  второй: 2, третий: 3, четвертый: 4, пятый: 5, шестой: 6
};

// Season, part or cour number a title asks for: "2nd Season", "Season 2", "Part 2", "Cour 2",
// "2 сезон", "III", or a trailing number after words ("Восемьдесят шесть 2").
function _seasonOf(text) {
  const s = _norm(text);
  if (!s) return null;
  let m =
    /(?:^| )(\d{1,2})(?:st|nd|rd|th)? (?:season|сезон|part|cour|часть)(?: |$)/.exec(s) ||
    /(?:^| )(?:season|сезон|part|cour|часть) (\d{1,2})(?: |$)/.exec(s);
  if (m) return Number(m[1]);
  m = /(?:^| )(second|third|fourth|fifth|sixth|второй|третий|четвертый|пятый|шестой) (?:season|сезон)/.exec(s);
  if (m) return ORDINAL_WORDS[m[1]];
  m = / (ii|iii|iv|v|vi|vii|viii|ix|x)$/.exec(s);
  if (m) return ROMAN_NUMERALS[m[1]];
  m = /[a-zа-я].* (\d{1,2})$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n >= 2 && n <= 30) return n;
  }
  return null;
}

function _stripSeason(text) {
  return String(text || "")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:season|part|cour)\b/gi, " ")
    .replace(/\b(?:season|part|cour)\s+\d{1,2}\b/gi, " ")
    .replace(/(?:^|\s)\d{1,2}\s+(?:сезон|часть)(?=\s|$)/gi, " ")
    .replace(/(?:^|\s)(?:сезон|часть)\s+\d{1,2}(?=\s|$)/gi, " ")
    .replace(/\s+(?:II|III|IV|V|VI)\s*$/, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function _stripArc(text) {
  return String(text || "").split(/\s*[:：]\s*|\s+[-–—]\s+/)[0].trim();
}

function _queryVariants(query) {
  const variants = [];
  const add = (value) => {
    const v = String(value || "").replace(/\s+/g, " ").trim();
    if (v && variants.indexOf(v) < 0) variants.push(v);
  };
  add(query);
  add(_stripArc(query));
  add(_stripSeason(query));
  add(_stripSeason(_stripArc(query)));
  add(String(query).replace(/ё/g, "е").replace(/Ё/g, "Е"));
  return variants;
}

// The API rejects one-character queries ("Search query is too short"); a trailing dot is
// ignored by its matcher but lifts the length check.
function _searchTerm(text) {
  const s = String(text || "").trim();
  return s.length === 1 ? s + "." : s;
}

function _isAnnouncement(item) {
  const status = item && item.anime_status;
  if (!status) return false;
  return status.alias === "announcement" || status.alias === "announce" || Number(status.value) === 2;
}

function _bestPoster(poster) {
  const p = poster || {};
  const order = [p.fullsize, p.mega, p.huge, p.big, p.medium, p.small];
  // AVIF needs iOS 16; skip those sizes when the API serves them.
  for (let i = 0; i < order.length; i++) {
    const url = _absUrl(order[i]);
    if (url && !/\.avif(?:[?#]|$)/i.test(url)) return url;
  }
  return "";
}

function _pageUrl(item) {
  const slug = String((item && item.anime_url) || "").trim();
  return slug ? SITE_ORIGIN + "/catalog/item/" + encodeURIComponent(slug) : SITE_REFERER;
}

function _toSearchResults(items, dropAnnouncements) {
  const seen = new Set();
  const hasPlayable = items.some((item) => item && !_isAnnouncement(item));
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.anime_id == null) continue;
    if (dropAnnouncements && hasPlayable && _isAnnouncement(item)) continue;
    const href = String(item.anime_id);
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({
      title: _cleanText(item.title) || "Без названия",
      image: _bestPoster(item.poster),
      href: href,
      pageUrl: _pageUrl(item)
    });
  }
  return out;
}

// Keeps the API's relevance order and moves exact title/alias matches and the requested season
// up. The list items carry only the Russian title, the AniLibria alias and the slug.
function _rankSearch(items, query) {
  const q = _norm(query);
  const wantedSeason = _seasonOf(query);
  return items
    .map((item, index) => {
      const remote = item.remote_ids || {};
      const title = _norm(item.title);
      const alias = _norm(String(remote.anilibria_alias || "").replace(/[-_]+/g, " "));
      let score = index;
      if (q && (title === q || alias === q)) score -= 40;
      else if (q.length >= 3 && (title.indexOf(q) === 0 || alias.indexOf(q) === 0)) score -= 6;
      const itemSeason = _seasonOf(item.title) || _seasonOf(alias);
      if (wantedSeason) {
        if ((itemSeason || 1) === wantedSeason) score -= 12;
        else score += 6;
      } else if (itemSeason && itemSeason > 1) {
        score += 2;
      }
      if (_isAnnouncement(item)) score += 50;
      return { item: item, score: score, index: index };
    })
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.item);
}

function _exactLookup(query) {
  const s = String(query || "").trim();
  let m = /^(?:mal|myanimelist)\s*[:#]\s*(\d{1,10})$/i.exec(s) || /myanimelist\.net\/anime\/(\d{1,10})/i.exec(s);
  if (m) return { path: "/anime?mal_ids=" + m[1] + "&limit=10" };
  m = /^(?:shiki|shikimori)\s*[:#]\s*[a-z]?(\d{1,10})$/i.exec(s) || /shikimori\.[a-z]{2,4}\/animes\/[a-z]?(\d{1,10})/i.exec(s);
  if (m) return { path: "/anime?shikimori_ids=" + m[1] + "&limit=10" };
  m = /yummyani\.me\/catalog\/item\/([^/?#\s]+)/i.exec(s) || /yani\.tv\/anime\/([^/?#\s]+)/i.exec(s);
  if (m) return { key: _safeDecode(m[1]) };
  m = /^(?:yummy|yani|id)\s*[:#]\s*(\d{1,10})$/i.exec(s);
  if (m) return { key: m[1] };
  return null;
}

async function _titleSearch(query) {
  const variants = _queryVariants(query);
  for (let i = 0; i < variants.length; i++) {
    const list = await _apiList("/anime?limit=40&q=" + encodeURIComponent(_searchTerm(variants[i])));
    if (list.length) {
      if (i > 0) _log('search "' + query + '" matched as "' + variants[i] + '"');
      return _toSearchResults(_rankSearch(list, query), true);
    }
  }
  return [];
}

async function _feedResults(feed) {
  if (feed.schedule) {
    const list = await _apiList("/anime/schedule");
    const now = Date.now() / 1000;
    const nextDate = (item) => Number((item.episodes && item.episodes.next_date) || 0);
    const upcoming = list.filter((item) => nextDate(item) >= now - 12 * 3600).sort((a, b) => nextDate(a) - nextDate(b));
    const rest = list.filter((item) => upcoming.indexOf(item) < 0);
    return _toSearchResults(upcoming.concat(rest).slice(0, 100), true);
  }
  const params = (feed.params ? feed.params + "&" : "") + "sort=top&limit=60";
  return _toSearchResults(await _apiList("/anime?" + params), true);
}

async function _exactResults(lookup) {
  if (lookup.key) {
    const item = await _api("/anime/" + encodeURIComponent(lookup.key));
    return item ? _toSearchResults([item], false) : [];
  }
  return _toSearchResults(await _apiList(lookup.path), false);
}

function _normalizeKeyword(keyword) {
  let s = String(keyword == null ? "" : keyword);
  if (/%[0-9a-f]{2}/i.test(s)) s = _safeDecode(s);
  return s.replace(/\s+/g, " ").trim();
}

async function searchResults(keyword) {
  const query = _normalizeKeyword(keyword);
  if (!query) return "[]";
  const cacheKey = query.toLowerCase();
  const cached = _searchCache.get(cacheKey);
  if (cached) return cached;
  return _dedupe("search:" + cacheKey, async () => {
    const feed = _matchFeed(query);
    const lookup = feed ? null : _exactLookup(query);
    let results;
    if (feed) results = await _feedResults(feed);
    else if (lookup) results = await _exactResults(lookup);
    else results = await _titleSearch(query);
    const json = JSON.stringify(results);
    if (results.length) _searchCache.set(cacheKey, json);
    return json;
  });
}

// ---------------------------------------------------------------------------
// Anime bundle: one /anime/{id}?need_videos=true serves details, episodes and streams
// ---------------------------------------------------------------------------

function _playerKind(video) {
  const player = String((video.data && video.data.player) || "").toLowerCase();
  const iframe = String(video.iframe_url || "").toLowerCase();
  if (player.indexOf("kodik") >= 0 || iframe.indexOf("kodik") >= 0) return "kodik";
  if (player.indexOf("cvh") >= 0 || iframe.indexOf("iframecvh") >= 0 || iframe.indexOf("cdnvideohub") >= 0) return "cvh";
  if (player.indexOf("alloha") >= 0 || iframe.indexOf("alloha") >= 0) return "alloha";
  if (player.indexOf("aksor") >= 0 || iframe.indexOf("aksor") >= 0) return "aksor";
  if (/(?:^|\W)vk(?:\W|$)/.test(player) || iframe.indexOf("iframevk") >= 0) return "vk";
  return "other";
}

function _episodeNumber(value) {
  const n = parseFloat(String(value == null ? "" : value).replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n < 100000 ? n : null;
}

function _numKey(n) {
  return String(Math.round(n * 1000) / 1000);
}

function _buildBundle(data) {
  const remote = data.remote_ids || {};
  const episodes = new Map();
  const unsupported = new Map();
  const videos = Array.isArray(data.videos) ? data.videos : [];
  for (let i = 0; i < videos.length; i++) {
    const video = videos[i];
    if (!video || !video.iframe_url) continue;
    const number = _episodeNumber(video.number);
    if (number == null) continue;
    const kind = _playerKind(video);
    const key = _numKey(number);
    if (kind !== "kodik" && kind !== "cvh" && kind !== "alloha") {
      unsupported.set(key, number);
      continue;
    }
    let entry = episodes.get(key);
    if (!entry) {
      entry = { number: number, kodik: [], cvh: [], alloha: [], seen: new Set() };
      episodes.set(key, entry);
    }
    const iframe = _absUrl(video.iframe_url);
    if (entry.seen.has(iframe)) continue;
    entry.seen.add(iframe);
    entry[kind].push({ iframe: iframe, dubbing: String((video.data && video.data.dubbing) || "") });
  }
  episodes.forEach((entry) => {
    delete entry.seen;
  });
  // Only unplayable players list this title; AniLibria may still have it by the same numbers.
  if (!episodes.size && remote.anilibria_alias) {
    unsupported.forEach((number, key) => {
      episodes.set(key, { number: number, kodik: [], cvh: [], alloha: [] });
    });
  }
  return {
    animeId: String(data.anime_id),
    slug: String(data.anime_url || ""),
    malId: Number(remote.myanimelist_id) > 0 ? String(remote.myanimelist_id) : "",
    libriaAlias: String(remote.anilibria_alias || "").trim(),
    episodes: episodes,
    // Only what extractDetails shows: the videos array alone can be over 1 MB.
    info: {
      title: data.title,
      description: data.description,
      rating: data.rating,
      minAge: data.min_age,
      type: data.type,
      status: data.anime_status,
      year: data.year,
      season: data.season,
      episodes: data.episodes,
      studios: data.studios,
      genres: data.genres,
      otherTitles: data.other_titles,
      original: data.original
    }
  };
}

function _animeKeyFromHref(href) {
  const s = String(href || "").trim();
  if (!s) return "";
  const episode = _unpackEpisodeHref(s);
  if (episode && episode.animeId) return episode.animeId;
  const m = /\/catalog\/item\/([^/?#\s]+)/i.exec(s) || /yani\.tv\/anime\/([^/?#\s]+)/i.exec(s);
  if (m) return _safeDecode(m[1]);
  if (/^\d+$/.test(s)) return s;
  if (/^[a-z0-9][a-z0-9_-]*$/i.test(s)) return s;
  return "";
}

async function _getAnime(href) {
  const key = _animeKeyFromHref(href);
  if (!key) throw new Error("Unrecognized YummyAnime reference: " + _snippet(href, 80));
  const cached = _animeCache.get(key);
  if (cached) return cached;
  return _dedupe("anime:" + key, async () => {
    const data = await _api("/anime/" + encodeURIComponent(key) + "?need_videos=true", TIMEOUTS.anime);
    if (!data || data.anime_id == null) throw new Error("Anime " + key + " was not found on YummyAnime");
    const bundle = _buildBundle(data);
    _animeCache.set(key, bundle);
    _animeCache.set(bundle.animeId, bundle);
    if (bundle.slug) _animeCache.set(bundle.slug, bundle);
    return bundle;
  });
}

// ---------------------------------------------------------------------------
// Details and episodes
// ---------------------------------------------------------------------------

function _capitalize(text) {
  const s = String(text || "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function _episodeSummary(info) {
  const eps = info.episodes || {};
  const count = Number(eps.count) || 0;
  const aired = Number(eps.aired) || 0;
  const status = info.status || {};
  if (status.alias === "ongoing" || Number(status.value) === 1) {
    if (count > 0 && aired > 0) return aired + " из " + count + " эп.";
    if (aired > 0) return aired + " эп.";
    return count > 0 ? count + " эп." : "";
  }
  // A finished title still reports the aired counter it had while airing; the total is right.
  if (count > 0) return count + " эп.";
  return aired > 0 ? aired + " эп." : "";
}

function _detailsPayload(bundle) {
  const info = bundle.info;
  const header = [];
  const rating = Number(info.rating && info.rating.average);
  if (rating > 0) header.push("★ " + rating.toFixed(2));
  if (info.minAge && info.minAge.title) header.push(String(info.minAge.title));
  if (info.type) header.push(String(info.type.shortname || info.type.name || ""));
  if (info.status && info.status.title) header.push(_capitalize(info.status.title));
  const episodes = _episodeSummary(info);
  if (episodes) header.push(episodes);
  const studios = (Array.isArray(info.studios) ? info.studios : [])
    .map((studio) => _cleanText(studio && studio.title))
    .filter(Boolean);
  if (studios.length) header.push(studios.join(", "));

  const lines = [header.filter(Boolean).join(" · ")];
  const genres = (Array.isArray(info.genres) ? info.genres : [])
    .map((genre) => _cleanText(genre && genre.title))
    .filter(Boolean);
  if (genres.length) lines.push("Жанры: " + genres.join(", "));
  if (info.original) lines.push("Первоисточник: " + _cleanText(info.original));
  const text = _cleanText(info.description);
  const description = lines.filter(Boolean).join("\n") + (text ? "\n\n" + text : "");

  const seasonName = SEASON_NAMES[Number(info.season)] || "";
  const year = Number(info.year) > 0 ? String(info.year) : "";
  const airdate = [seasonName, year].filter(Boolean).join(" ") || "Неизвестно";

  const aliases = [];
  const seen = new Set([_norm(info.title)]);
  (Array.isArray(info.otherTitles) ? info.otherTitles : []).forEach((title) => {
    const clean = _cleanText(title);
    const key = _norm(clean) || clean;
    if (clean && !seen.has(key)) {
      seen.add(key);
      aliases.push(clean);
    }
  });

  return [{ description: description, aliases: aliases.join(", "), airdate: airdate }];
}

async function extractDetails(href) {
  try {
    return JSON.stringify(_detailsPayload(await _getAnime(href)));
  } catch (err) {
    // An empty description lets Shirox show the AniList synopsis instead.
    _log("details failed for " + _snippet(href, 80) + ": " + _errMsg(err));
    return JSON.stringify([{ description: "", aliases: "", airdate: "" }]);
  }
}

function _packEpisodeHref(animeId, number) {
  return "yummy:" + animeId + ":" + _numKey(number);
}

// Accepts "yummy:<animeId>:<episode>", the older "yummy:%7B...%7D" JSON form, bare JSON and a
// bare player URL.
function _unpackEpisodeHref(href) {
  const s = String(href || "").trim();
  if (!s) return null;
  let body = null;
  if (s.indexOf("yummy:") === 0) {
    const rest = s.slice(6);
    if (/^(?:%7b|\{)/i.test(rest)) {
      body = rest.charAt(0) === "{" ? rest : _safeDecode(rest);
    } else {
      const m = /^([^:]+):([\d.,]+)$/.exec(rest);
      if (m) {
        const number = _episodeNumber(m[2]);
        if (number != null) return { animeId: m[1], number: number, legacyOptions: [] };
      }
      return null;
    }
  } else if (s.charAt(0) === "{") {
    body = s;
  }
  if (body !== null) {
    let legacy;
    try {
      legacy = JSON.parse(body);
    } catch (err) {
      _log("unreadable legacy episode href: " + _errMsg(err));
      return null;
    }
    const number = _episodeNumber(legacy.number);
    return {
      animeId: legacy.animeId != null && legacy.animeId !== "" ? String(legacy.animeId) : "",
      number: number == null ? 1 : number,
      legacyOptions: Array.isArray(legacy.options) ? legacy.options : []
    };
  }
  if (/^(?:https?:)?\/\//i.test(s)) {
    return { animeId: "", number: 1, legacyOptions: [{ iframe_url: s, dubbing: "" }] };
  }
  return null;
}

function _episodeList(bundle) {
  const numbers = [];
  bundle.episodes.forEach((entry) => numbers.push(entry.number));
  numbers.sort((a, b) => a - b);
  const single = numbers.length === 1;
  const out = [];
  let last = -Infinity;
  for (let i = 0; i < numbers.length; i++) {
    const source = numbers[i];
    // Episode 0 is a lone movie's only entry, or a prologue before episode 1. Shirox wants
    // numbers above zero, so the movie becomes 1 and the prologue 0.5. The href keeps 0.
    let shown = source;
    if (source === 0) shown = single ? 1 : 0.5;
    if (shown <= last) continue;
    last = shown;
    out.push({ number: shown, href: _packEpisodeHref(bundle.animeId, source) });
  }
  return out;
}

async function extractEpisodes(href) {
  const bundle = await _getAnime(href);
  return JSON.stringify(_episodeList(bundle));
}

// ---------------------------------------------------------------------------
// Studios, quality labels and stream titles
// ---------------------------------------------------------------------------

const STUDIO_ALIASES = [
  [/^(?:студийная\s*банда|studio\s*band)$/i, "Studio Band"],
  [/^anidub(?:\s*online)?$/i, "AniDub"],
  [/^(?:anilibria(?:\s*\.?\s*tv)?|анилибрия)$/i, "AniLibria"],
  [/^dream\s*cast$/i, "Dream Cast"],
  [/^shiza(?:\s*project)?$/i, "SHIZA Project"],
  [/^anistar(?:\s*многоголосый)?$/i, "AniStar"],
  [/^anime\s*vost$/i, "AnimeVost"],
  [/^amazing\s*dubbing$/i, "Amazing Dubbing"],
  [/^fronda(?:\s*studio)?$/i, "Fronda"],
  [/^jam(?:\s*club)?$/i, "JAM CLUB"],
  [/^kazoku\s*project$/i, "Kazoku Project"],
  [/^(?:дублированная|дубляж)$/i, "Дубляж"],
  [/^многоголосый(?:\s*закадровый)?$/i, "Многоголосая"]
];

// Most watched first. Unlisted studios rank after these, subtitles after all voices.
const STUDIO_PRIORITY = [
  "AniLibria", "Studio Band", "AniDub", "Dream Cast", "SHIZA Project", "AniStar",
  "Amazing Dubbing", "AnimeVost", "ТО Дубляжная", "Дубляж", "Kazoku Project", "AniLot",
  "DubClub", "OnWave", "AniBaza", "AniMedia", "Persona99", "JAM CLUB", "Многоголосая"
];

function _studioInfo(rawName, voiceType) {
  const raw = _cleanText(rawName).replace(/\s+/g, " ").trim();
  const isSub = /субтит|subtit/i.test(raw) || /субтит|subtit/i.test(String(voiceType || ""));
  let name = raw
    .replace(/^(?:озвучка|озвучивание|voice)\s*/i, "")
    .replace(/^(?:субтитры|subtitles)\s*/i, "")
    .replace(/[·|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < STUDIO_ALIASES.length; i++) {
    if (STUDIO_ALIASES[i][0].test(name)) {
      name = STUDIO_ALIASES[i][1];
      break;
    }
  }
  if (!name) name = isSub ? "Субтитры" : _cleanText(voiceType) || "Озвучка";
  else if (isSub) name += " (суб.)";
  const base = name.replace(/ \(суб\.\)$/, "");
  const index = STUDIO_PRIORITY.indexOf(base);
  return { name: name, isSub: isSub, rank: (isSub ? 100 : 0) + (index >= 0 ? index : 50) };
}

// Shirox sorts stream titles as strings. "1080p" < "1440p" < "2160p" < "720p" already holds;
// "HD" (unknown height) and "SD 480p" start with letters, so they land after 720p.
function _qualityLabel(quality) {
  if (!quality) return "HD";
  return quality >= 720 ? quality + "p" : "SD " + quality + "p";
}

function _qualityWeight(quality) {
  return quality || 700;
}

function _stream(source, quality, studio, url, headers) {
  const label = _qualityLabel(quality);
  return {
    sourceRank: source.rank,
    quality: quality,
    studio: studio,
    title: label + " · " + studio.name + " · " + source.label,
    details: (studio.isSub ? "Субтитры" : "Озвучка") + " · " + (quality ? quality + "p" : "HD") + " · " + source.label,
    streamUrl: url,
    headers: headers
  };
}

const SOURCE_LIBRIA = { label: "CDN", rank: 0 };
const SOURCE_CVH = { label: "CVH", rank: 1 };
const SOURCE_KODIK = { label: "Kodik", rank: 2 };
const SOURCE_ALLOHA = { label: "Alloha", rank: 3 };

function _isPlayableUrl(url) {
  return /^https?:\/\/[^/\s]+\/\S*$/i.test(url) && !/\.mpd(?:[?#]|$)/i.test(url);
}

// Best first: Shirox's stream picker for AniList titles and the batch downloader keep this
// order (the batch falls back to the first stream when a title is missing in an episode).
function _finalizeStreams(streams) {
  const sorted = streams
    .filter((s) => s && _isPlayableUrl(s.streamUrl))
    .sort(
      (a, b) =>
        _qualityWeight(b.quality) - _qualityWeight(a.quality) ||
        a.studio.rank - b.studio.rank ||
        a.sourceRank - b.sourceRank ||
        a.title.localeCompare(b.title)
    );
  const titles = new Set();
  const urls = new Set();
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (titles.has(s.title) || urls.has(s.streamUrl)) continue;
    titles.add(s.title);
    urls.add(s.streamUrl);
    out.push({ title: s.title, streamUrl: s.streamUrl, headers: s.headers, details: s.details });
  }
  return out;
}

function _bestQuality(streams) {
  return streams.reduce((best, s) => Math.max(best, (s && s.quality) || 0), 0);
}

// Distinct studios, best ranked first; `voiceCap` voices plus, if asked, the best subtitles.
function _pickStudios(options, voiceCap, keepSub) {
  const byName = new Map();
  options.forEach((option) => {
    if (!byName.has(option.studio.name)) byName.set(option.studio.name, option);
  });
  const ranked = Array.from(byName.values()).sort((a, b) => a.studio.rank - b.studio.rank);
  const picked = ranked.filter((o) => !o.studio.isSub).slice(0, voiceCap);
  if (keepSub) {
    const sub = ranked.find((o) => o.studio.isSub);
    if (sub) picked.push(sub);
  }
  return picked;
}

// ---------------------------------------------------------------------------
// Source A: AniLibria CDN
// ---------------------------------------------------------------------------

function _libriaUrl(url) {
  // The query only carries ad and country flags; the playlist is the same without it.
  return _absUrl(String(url || "").split("?")[0]);
}

function _libriaEpisodes(alias) {
  const key = alias.toLowerCase();
  const cached = _libriaCache.get(key);
  if (cached) return Promise.resolve(cached);
  return _dedupe("libria:" + key, async () => {
    let lastError = null;
    for (let i = 0; i < ANILIBRIA_RELEASE_APIS.length; i++) {
      const api = ANILIBRIA_RELEASE_APIS[i];
      const origin = _originOf(api);
      let res;
      try {
        res = await _http(api + encodeURIComponent(key), {
          headers: { Accept: "application/json", Referer: origin + "/", Origin: origin },
          timeoutMs: 7000
        });
      } catch (err) {
        _log("AniLibria mirror " + _hostOf(api) + ": " + _errMsg(err));
        lastError = err;
        continue;
      }
      if (res.status === 404) {
        // Same database behind every mirror: hidden or unknown release.
        const empty = new Map();
        _libriaCache.set(key, empty, 10 * 60 * 1000);
        return empty;
      }
      if (res.status < 200 || res.status >= 300) {
        lastError = new Error("HTTP " + res.status + " from " + _hostOf(api));
        _log("AniLibria mirror " + _hostOf(api) + ": HTTP " + res.status);
        continue;
      }
      const json = _parseJson(await _readText(res), "AniLibria " + key);
      const map = new Map();
      (Array.isArray(json.episodes) ? json.episodes : []).forEach((ep) => {
        const number = _episodeNumber(ep && (ep.ordinal != null ? ep.ordinal : ep.sort_order));
        if (number == null) return;
        const links = { 1080: _libriaUrl(ep.hls_1080), 720: _libriaUrl(ep.hls_720), 480: _libriaUrl(ep.hls_480) };
        if (links[1080] || links[720] || links[480]) map.set(_numKey(number), links);
      });
      _libriaCache.set(key, map);
      return map;
    }
    throw lastError || new Error("AniLibria unavailable");
  });
}

async function _sourceLibria(plan) {
  if (!plan.libriaAlias) return [];
  const map = await _libriaEpisodes(plan.libriaAlias);
  let links = map.get(_numKey(plan.number));
  if (!links && plan.number === 0) links = map.get("1");
  if (!links && plan.number === 1 && map.size === 1) links = map.get("0");
  if (!links) return [];
  const quality = links[1080] ? 1080 : links[720] ? 720 : 480;
  // The CDN answers 404 to segments whose Referer is the CDN's own origin, which is what a
  // download sends when the stream names none; AniLibria's own site is accepted.
  return [
    _stream(SOURCE_LIBRIA, quality, _studioInfo("AniLibria"), links[quality], {
      Referer: _originOf(ANILIBRIA_RELEASE_APIS[0]) + "/",
      "User-Agent": USER_AGENT
    })
  ];
}

// ---------------------------------------------------------------------------
// Source B: CVH with a shared priority token bucket
// ---------------------------------------------------------------------------
//
// Measured limit: about 20 requests in a burst, then roughly one every 3.3 s per IP. Every CVH
// request takes a token; waiting requests are served by priority (a studio's rank within its
// episode), so during a batch download every episode gets its best studio before any episode
// gets its second one. A 429 empties the bucket and slows the refill for a minute.

const CVH_BUCKET = {
  capacity: 16,
  refillMs: 3300,
  pressureRefillMs: 4500,
  spacingMs: 60,
  pressureMs: 60000,
  // Tries per request. Each waits for a token, so a retry after a 429 is already paced, and
  // the episode's deadline still bounds the whole wait.
  attempts: 4
};

const _cvh = {
  tokens: CVH_BUCKET.capacity,
  refilledAt: Date.now(),
  nextSlotAt: 0,
  pressureUntil: 0,
  queue: [],
  timer: null,
  seq: 0
};

function _cvhRefillStep(now) {
  return now < _cvh.pressureUntil ? CVH_BUCKET.pressureRefillMs : CVH_BUCKET.refillMs;
}

function _cvhRefill(now) {
  if (_cvh.tokens >= CVH_BUCKET.capacity) {
    _cvh.refilledAt = now;
    return;
  }
  const step = _cvhRefillStep(now);
  const gained = Math.floor((now - _cvh.refilledAt) / step);
  if (gained > 0) {
    _cvh.tokens = Math.min(CVH_BUCKET.capacity, _cvh.tokens + gained);
    _cvh.refilledAt += gained * step;
  }
}

function _cvhPump() {
  if (_cvh.timer !== null) {
    clearTimeout(_cvh.timer);
    _cvh.timer = null;
  }
  const now = Date.now();
  _cvhRefill(now);
  for (let i = _cvh.queue.length - 1; i >= 0; i--) {
    const waiting = _cvh.queue[i];
    if (waiting.deadline <= now) {
      _cvh.queue.splice(i, 1);
      waiting.reject(new Error("CVH request skipped: rate limit budget for this episode is used up"));
    }
  }
  _cvh.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  if (_cvh.queue.length && _cvh.tokens >= 1 && now >= _cvh.nextSlotAt) {
    const granted = _cvh.queue.shift();
    _cvh.tokens -= 1;
    _cvh.nextSlotAt = now + CVH_BUCKET.spacingMs;
    granted.resolve();
  }
  if (!_cvh.queue.length) return;
  let wait = Math.max(0, _cvh.nextSlotAt - now);
  if (_cvh.tokens < 1) wait = Math.max(wait, _cvh.refilledAt + _cvhRefillStep(now) - now);
  for (let i = 0; i < _cvh.queue.length; i++) wait = Math.min(wait, _cvh.queue[i].deadline - now);
  _cvh.timer = setTimeout(() => {
    _cvh.timer = null;
    _cvhPump();
  }, Math.max(1, wait));
}

function _cvhAcquire(priority, deadline) {
  return new Promise((resolve, reject) => {
    _cvh.queue.push({ priority: priority, seq: _cvh.seq++, deadline: deadline, resolve: resolve, reject: reject });
    _cvhPump();
  });
}

function _cvhUnderPressure() {
  return Date.now() < _cvh.pressureUntil;
}

async function _cvhGet(url, priority, deadline) {
  for (let attempt = 0; attempt < CVH_BUCKET.attempts; attempt++) {
    await _cvhAcquire(priority, deadline);
    const remaining = deadline - Date.now();
    if (remaining < 400) {
      // Too late to use it: hand the token back to the episodes still waiting.
      _cvh.tokens = Math.min(CVH_BUCKET.capacity, _cvh.tokens + 1);
      _cvhPump();
      throw new Error("CVH budget for this episode ran out");
    }
    const res = await _http(url, {
      headers: { Accept: "application/json", Referer: SITE_REFERER, Origin: SITE_ORIGIN },
      timeoutMs: Math.min(10000, remaining)
    });
    if (res.status !== 429) return res;
    const now = Date.now();
    _cvh.tokens = 0;
    _cvh.refilledAt = now;
    _cvh.pressureUntil = now + CVH_BUCKET.pressureMs;
    _log("CVH answered 429, economy mode for " + CVH_BUCKET.pressureMs / 1000 + " s");
  }
  throw new Error("CVH rate limit (429)");
}

function _cvhPlaylist(malId, deadline) {
  const cached = _cvhPlaylistCache.get(malId);
  if (cached) return Promise.resolve(cached);
  return _dedupe("cvh-playlist:" + malId, async () => {
    const url =
      CVH_API_BASE + "/playlist?pub=" + CVH_PUBLISHER_ID + "&aggr=" + CVH_AGGREGATOR +
      "&id=" + encodeURIComponent(malId) + "&inct=true";
    const res = await _cvhGet(url, -1, deadline);
    if (res.status === 204 || res.status === 404) {
      _cvhPlaylistCache.set(malId, []);
      return [];
    }
    if (res.status < 200 || res.status >= 300) throw new Error("CVH playlist HTTP " + res.status);
    const json = _parseJson(await _readText(res), "CVH playlist " + malId);
    const items = Array.isArray(json.items) ? json.items.filter((item) => item && item.vkId) : [];
    _cvhPlaylistCache.set(malId, items);
    return items;
  });
}

function _cvhQualityOf(sources) {
  if (sources.mpeg4kUrl) return 2160;
  if (sources.mpeg2kUrl || sources.mpegQhdUrl) return 1440;
  if (sources.mpegFullHdUrl) return 1080;
  if (sources.mpegHighUrl) return 720;
  if (sources.mpegMediumUrl) return 480;
  if (sources.mpegLowUrl || sources.mpegLowestUrl || sources.mpegTinyUrl) return 360;
  return 0;
}

function _cvhVideo(vkId, priority, deadline) {
  const cached = _cvhVideoCache.get(vkId);
  if (cached) return Promise.resolve(cached);
  return _dedupe("cvh-video:" + vkId, async () => {
    const res = await _cvhGet(CVH_API_BASE + "/video/" + encodeURIComponent(vkId), priority, deadline);
    if (res.status < 200 || res.status >= 300) throw new Error("CVH video HTTP " + res.status);
    const json = _parseJson(await _readText(res), "CVH video " + vkId);
    const sources = (json && json.sources) || {};
    const url = _absUrl(sources.hlsUrl);
    if (!url) return null;
    const video = { url: url, quality: _cvhQualityOf(sources) };
    _cvhVideoCache.set(vkId, video);
    return video;
  });
}

// budget: { deadline, softDeadline, economy }. In the stream picker the two best studios may
// wait for tokens until `deadline`; the rest only until `softDeadline`, so an empty bucket does
// not hold the picker for minor studios. A batch waits the full deadline for every studio it
// asked for, keeping the same dubbing across episodes.
async function _sourceCvh(plan, budget, libriaPromise) {
  if (!plan.cvh.length) return [];
  const malId = plan.cvhMalId || plan.malId;
  if (!malId) return [];
  const deadline = budget.deadline;
  const items = await _cvhPlaylist(malId, deadline);
  if (!items.length) return [];

  const wanted = plan.cvhEpisode != null ? plan.cvhEpisode : plan.number;
  let matched = items.filter((item) => item.episode != null && Number(item.episode) === wanted);
  if (!matched.length && plan.cvhEpisode != null && plan.number !== wanted) {
    matched = items.filter((item) => item.episode != null && Number(item.episode) === plan.number);
  }
  if (!matched.length && plan.single) {
    matched = items.filter((item) => item.episode == null || Number(item.episode) <= 1);
  }
  if (!matched.length) return [];
  const seasons = Array.from(new Set(matched.map((item) => Number(item.season) || 1)));
  if (seasons.length > 1) {
    const first = Math.min.apply(null, seasons);
    matched = matched.filter((item) => (Number(item.season) || 1) === first);
  }

  // The direct AniLibria CDN already gives this studio at 1080p: keep the CVH budget for others.
  const libria = await libriaPromise;
  const skipLibria = libria.some((s) => s.quality >= 1080);

  const options = [];
  const seenVk = new Set();
  matched.forEach((item) => {
    const vkId = String(item.vkId);
    if (seenVk.has(vkId)) return;
    seenVk.add(vkId);
    const studio = _studioInfo(item.voiceStudio, item.voiceType);
    if (skipLibria && studio.name === "AniLibria") return;
    options.push({ vkId: vkId, studio: studio });
  });
  const cap = budget.economy || _cvhUnderPressure() ? CVH_ECONOMY_CAP : CVH_VOICE_CAP;
  const picked = _pickStudios(options, cap, false);
  // The VK CDN (vkuser/okcdn) mints the link for the agent that asked (srcAg/SAFARI_IPHONE_*)
  // and answers 400 to a segment requested with the site's Referer or Origin, while the master
  // still loads. So the player gets the same iPhone agent and nothing else; a download adds
  // the CDN's own origin as Referer, which the CDN takes.
  const headers = { "User-Agent": USER_AGENT };
  const resolved = await Promise.all(
    picked.map((option, index) =>
      _cvhVideo(option.vkId, index, index < 2 || budget.economy ? deadline : budget.softDeadline).then(
        (video) => (video ? _stream(SOURCE_CVH, video.quality, option.studio, video.url, headers) : null),
        (err) => {
          _log("CVH " + option.studio.name + ": " + _errMsg(err));
          return null;
        }
      )
    )
  );
  return resolved.filter(Boolean);
}

// ---------------------------------------------------------------------------
// Source C: Kodik
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const KODIK_LINK_RE = /^(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\x21-\x7e]+$/i;

let _kodikEndpoint = "/ftor";
let _kodikShift = 18;

// ASCII-only Base64 (standard or URL-safe, padding optional). atob in Shirox returns "" for
// bytes that are not UTF-8, which hides which shift was wrong.
function _base64Ascii(input) {
  const s = String(input || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (s.length % 4 === 1) return "";
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const value = BASE64_ALPHABET.indexOf(s.charAt(i));
    if (value < 0) return "";
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

function _rotLetters(text, shift) {
  return String(text).replace(/[A-Za-z]/g, (c) => {
    const base = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + shift) % 26) + base);
  });
}

// Kodik's player shifts letters by 18 before Base64-decoding. The shift has changed before, so
// every shift is tried when the known one fails, and the one that works is kept.
function _decodeKodikLink(src) {
  const raw = String(src || "").trim();
  if (!raw) return "";
  if (/^(?:https?:)?\/\//i.test(raw)) return _absUrl(raw);
  const order = [_kodikShift];
  for (let n = 0; n < 26; n++) if (n !== _kodikShift) order.push(n);
  for (let i = 0; i < order.length; i++) {
    const decoded = _base64Ascii(_rotLetters(raw, order[i]));
    if (KODIK_LINK_RE.test(decoded)) {
      if (order[i] !== _kodikShift) {
        _log("Kodik link shift changed from " + _kodikShift + " to " + order[i]);
        _kodikShift = order[i];
      }
      return _absUrl(decoded);
    }
  }
  return "";
}

function _kodikPageParams(html) {
  const params = /var\s+urlParams\s*=\s*'([^']+)'/.exec(html);
  const type = /vInfo\.type\s*=\s*['"]([^'"]+)['"]/.exec(html);
  const hash = /vInfo\.hash\s*=\s*['"]([^'"]+)['"]/.exec(html);
  const id = /vInfo\.id\s*=\s*['"]([^'"]+)['"]/.exec(html);
  if (!params || !type || !hash || !id) return null;
  let up;
  try {
    up = JSON.parse(params[1]);
  } catch (err) {
    _log("Kodik urlParams unreadable: " + _errMsg(err));
    return null;
  }
  return { up: up, type: type[1], hash: hash[1], id: id[1] };
}

// The POST path sits Base64-encoded in the player script: `type:"POST",url:atob("L2Z0b3I=")`.
function _discoverKodikEndpoint(html, pageUrl) {
  return _dedupe("kodik-endpoint", async () => {
    const scripts = [];
    const re = /<script[^>]+src=["']([^"']*app\.player[^"']*\.js)["']/gi;
    let m;
    while ((m = re.exec(html)) !== null) scripts.push(_absUrl(m[1], pageUrl));
    for (let i = 0; i < scripts.length; i++) {
      const res = await _http(scripts[i], { headers: { Referer: pageUrl, Accept: "*/*" }, timeoutMs: TIMEOUTS.page });
      const js = await _readText(res);
      const found = [];
      const atobRe = /atob\(\s*["']([A-Za-z0-9+/=]{4,64})["']\s*\)/g;
      let a;
      while ((a = atobRe.exec(js)) !== null) {
        const path = _base64Ascii(a[1]);
        if (!/^\/[A-Za-z0-9_-]{2,32}$/.test(path)) continue;
        const near = js.slice(Math.max(0, a.index - 120), a.index);
        found.push({ path: path, post: /POST/.test(near) });
      }
      const pick = found.find((f) => f.post) || found[0];
      if (pick) {
        _log("Kodik endpoint discovered: " + pick.path);
        return pick.path;
      }
    }
    return null;
  });
}

async function _kodikPost(origin, endpoint, page, pageUrl) {
  const up = page.up;
  const body = _formEncode({
    d: up.d,
    d_sign: up.d_sign,
    pd: up.pd,
    pd_sign: up.pd_sign,
    // urlParams holds ref percent-encoded already; decode once so the form encodes it once.
    ref: _safeDecode(up.ref),
    ref_sign: up.ref_sign,
    bad_user: "false",
    cdn_is_working: "true",
    type: page.type,
    hash: page.hash,
    id: page.id,
    info: "{}"
  });
  const res = await _http(origin + endpoint, {
    method: "POST",
    body: body,
    timeoutMs: TIMEOUTS.page,
    headers: {
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: pageUrl,
      Origin: origin
    }
  });
  const text = await _readText(res);
  if (res.status < 200 || res.status >= 300) return { status: res.status, json: null, note: _snippet(text, 80) };
  try {
    return { status: res.status, json: JSON.parse(text), note: "" };
  } catch (err) {
    return { status: res.status, json: null, note: "not JSON: " + _snippet(text, 80) };
  }
}

function _kodikResolve(iframeUrl) {
  const cached = _kodikCache.get(iframeUrl);
  if (cached) return Promise.resolve(cached);
  return _dedupe("kodik:" + iframeUrl, async () => {
    const pageHeaders = { Referer: SITE_REFERER, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
    let pageRes = await _http(iframeUrl, { headers: pageHeaders, timeoutMs: TIMEOUTS.page });
    if (pageRes.status >= 500) {
      // Kodik's front answers an occasional 5xx under parallel load; one retry clears it.
      await _sleep(400);
      pageRes = await _http(iframeUrl, { headers: pageHeaders, timeoutMs: TIMEOUTS.page });
    }
    const html = await _readText(pageRes);
    if (pageRes.status !== 200) throw new Error("Kodik page HTTP " + pageRes.status);
    const page = _kodikPageParams(html);
    if (!page) throw new Error("Kodik page has no player parameters");
    const origin = "https://" + String(page.up.pd || _hostOf(iframeUrl));

    // Compared with the path this request used, not the shared one: voices resolve in parallel,
    // and the first to rediscover the path updates it while the others still hold the old one.
    let endpoint = _kodikEndpoint;
    let answer = await _kodikPost(origin, endpoint, page, iframeUrl);
    if (!answer.json || !answer.json.links) {
      const discovered = await _discoverKodikEndpoint(html, iframeUrl);
      if (discovered && discovered !== endpoint) {
        _kodikEndpoint = endpoint = discovered;
        answer = await _kodikPost(origin, endpoint, page, iframeUrl);
      }
    }
    if (!answer.json || !answer.json.links) {
      throw new Error("Kodik " + endpoint + " HTTP " + answer.status + (answer.note ? " " + answer.note : ""));
    }

    const links = answer.json.links;
    const qualities = Object.keys(links)
      .map(Number)
      .filter((q) => q > 0)
      .sort((a, b) => b - a);
    for (let i = 0; i < qualities.length; i++) {
      const variants = Array.isArray(links[qualities[i]]) ? links[qualities[i]] : [];
      for (let j = 0; j < variants.length; j++) {
        const url = _decodeKodikLink(variants[j] && variants[j].src);
        if (url) {
          const result = { url: url, quality: qualities[i], origin: origin };
          _kodikCache.set(iframeUrl, result);
          return result;
        }
      }
    }
    throw new Error("Kodik links could not be decoded");
  });
}

async function _sourceKodik(plan) {
  if (!plan.kodik.length) return [];
  const options = plan.kodik.map((option) => ({ iframe: option.iframe, studio: _studioInfo(option.dubbing) }));
  const picked = _pickStudios(options, KODIK_VOICE_CAP, true);
  const resolved = await _mapConcurrent(picked, 4, async (option) => {
    const link = await _kodikResolve(option.iframe);
    return _stream(SOURCE_KODIK, link.quality, option.studio, link.url, {
      Referer: link.origin + "/",
      "User-Agent": USER_AGENT
    });
  });
  return resolved.filter(Boolean);
}

// ---------------------------------------------------------------------------
// Source D: Alloha through networkFetch (WebView), only when nothing reached 1080p
// ---------------------------------------------------------------------------

let _webViewChain = Promise.resolve();

// One WebView sniff at a time: the page is heavy and starts playback on load.
function _serialWebView(task) {
  const run = _webViewChain.then(task, task);
  _webViewChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function _sniffAlloha(iframeUrl) {
  const result = await networkFetch(iframeUrl, {
    timeoutSeconds: TIMEOUTS.allohaSniffSeconds,
    // The page answers 404 without the site's Referer.
    headers: { Referer: SITE_REFERER },
    cutoff: ".m3u8",
    returnHTML: false,
    returnCookies: false,
    maxWaitTime: 6
  });
  let url = (result && result.cutoffUrl) || "";
  if (!url && result && Array.isArray(result.requests)) {
    for (let i = 0; i < result.requests.length && !url; i++) {
      const entry = result.requests[i];
      const candidate = typeof entry === "string" ? entry : (entry && entry.url) || "";
      if (/\.m3u8/i.test(candidate)) url = candidate;
    }
  }
  return /^https?:\/\//i.test(url) ? url : "";
}

// Height of the best variant, or 0 when the playlist does not say.
async function _hlsQuality(url, headers) {
  const res = await _http(url, { headers: Object.assign({ Accept: "*/*" }, headers), timeoutMs: 8000 });
  const text = await _readText(res);
  if (res.status !== 200 || text.indexOf("#EXTM3U") < 0) {
    throw new Error("playlist check HTTP " + res.status);
  }
  let best = 0;
  const re = /RESOLUTION=\d+x(\d+)/g;
  let m;
  while ((m = re.exec(text)) !== null) best = Math.max(best, Number(m[1]));
  return best;
}

async function _sourceAlloha(plan, deadline) {
  if (!plan.alloha.length) return [];
  if (typeof networkFetch !== "function") {
    _log("Alloha skipped: networkFetch is not available");
    return [];
  }
  const sniffMs = TIMEOUTS.allohaSniffSeconds * 1000;
  const options = plan.alloha.map((option) => ({ iframe: option.iframe, studio: _studioInfo(option.dubbing) }));
  const picked = _pickStudios(options, ALLOHA_TRIES, false);
  for (let i = 0; i < picked.length; i++) {
    if (deadline - Date.now() < sniffMs + 2000) break;
    const option = picked[i];
    let url = "";
    try {
      // Another episode's sniff may hold the WebView; skip if our budget ran out meanwhile.
      url = await _serialWebView(() => (deadline - Date.now() > sniffMs ? _sniffAlloha(option.iframe) : ""));
    } catch (err) {
      _log("Alloha " + option.studio.name + ": " + _errMsg(err));
      continue;
    }
    if (!url) {
      _log("Alloha " + option.studio.name + ": no playlist request seen");
      continue;
    }
    const origin = _originOf(option.iframe);
    const headers = { Referer: origin + "/", Origin: origin, "User-Agent": USER_AGENT };
    let quality = 0;
    try {
      quality = await _hlsQuality(url, headers);
    } catch (err) {
      _log("Alloha " + option.studio.name + ": " + _errMsg(err));
    }
    return [_stream(SOURCE_ALLOHA, quality, option.studio, url, headers)];
  }
  return [];
}

// ---------------------------------------------------------------------------
// extractStreamUrl
// ---------------------------------------------------------------------------

let _activeStreamCalls = 0;

function _episodePlan(bundle, number) {
  let entry = bundle.episodes.get(_numKey(number));
  if (!entry && number === 1) entry = bundle.episodes.get("0");
  if (!entry && number === 0) entry = bundle.episodes.get("1");
  if (!entry && !bundle.libriaAlias) return null;
  const options = entry || { number: number, kodik: [], cvh: [], alloha: [] };
  let cvhMalId = "";
  let cvhEpisode = null;
  options.cvh.forEach((option) => {
    if (!cvhMalId) cvhMalId = _queryParam(option.iframe, "anime_id") || "";
    if (cvhEpisode == null) cvhEpisode = _episodeNumber(_queryParam(option.iframe, "episode"));
  });
  return {
    number: options.number,
    single: bundle.episodes.size <= 1,
    libriaAlias: bundle.libriaAlias,
    malId: bundle.malId,
    cvhMalId: /^\d+$/.test(cvhMalId) ? cvhMalId : "",
    cvhEpisode: cvhEpisode,
    kodik: options.kodik,
    cvh: options.cvh,
    alloha: options.alloha
  };
}

function _legacyPlan(ref) {
  const kodik = [];
  ref.legacyOptions.forEach((option) => {
    const iframe = _absUrl(option && (option.iframe_url || option.iframe));
    if (iframe && /kodik/i.test(iframe)) kodik.push({ iframe: iframe, dubbing: String(option.dubbing || "") });
  });
  if (!kodik.length) return null;
  return {
    number: ref.number, single: true, libriaAlias: "", malId: "", cvhMalId: "", cvhEpisode: null,
    kodik: kodik, cvh: [], alloha: []
  };
}

async function _collect(label, task, timeoutMs) {
  const startedAt = Date.now();
  try {
    const list = await _withTimeout(Promise.resolve().then(task), timeoutMs, label);
    const streams = Array.isArray(list) ? list : [];
    _log(label + ": " + streams.length + " stream(s) in " + (Date.now() - startedAt) + " ms");
    return streams;
  } catch (err) {
    _log(label + " failed after " + (Date.now() - startedAt) + " ms: " + _errMsg(err));
    return [];
  }
}

async function _streamsFor(href) {
  const ref = _unpackEpisodeHref(href);
  if (!ref) throw new Error("Unrecognized episode reference: " + _snippet(href, 80));
  const plan = ref.animeId ? _episodePlan(await _getAnime(ref.animeId), ref.number) : _legacyPlan(ref);
  if (!plan) {
    _log("no players list episode " + ref.number + " of " + (ref.animeId || "a legacy link"));
    return [];
  }
  const startedAt = Date.now();
  const economy = _activeStreamCalls >= BATCH_CALLS_THRESHOLD;
  const cvhBudget = economy ? TIMEOUTS.cvhBatch : TIMEOUTS.cvhInteractive;
  const budget = {
    deadline: startedAt + cvhBudget,
    softDeadline: startedAt + TIMEOUTS.cvhMinorStudios,
    economy: economy
  };

  const libria = _collect("AniLibria", () => _sourceLibria(plan), TIMEOUTS.libria);
  const cvh = _collect("CVH", () => _sourceCvh(plan, budget, libria), cvhBudget + 2000);
  const kodik = _collect("Kodik", () => _sourceKodik(plan), TIMEOUTS.kodik);
  const groups = await Promise.all([libria, cvh, kodik]);
  let streams = [].concat(groups[0], groups[1], groups[2]);

  // The WebView is slow and serial: in a batch it only fills episodes nothing else could play.
  const needAlloha = economy ? streams.length === 0 : _bestQuality(streams) < 1080;
  if (needAlloha && plan.alloha.length) {
    const deadline = Date.now() + TIMEOUTS.alloha;
    streams = streams.concat(await _collect("Alloha", () => _sourceAlloha(plan, deadline), TIMEOUTS.alloha));
  }
  return _finalizeStreams(streams);
}

async function extractStreamUrl(href) {
  const key = String(href || "").trim();
  if (!key) return JSON.stringify({ streams: [] });
  const cached = _streamsCache.get(key);
  if (cached) return cached;
  return _dedupe("streams:" + key, async () => {
    _activeStreamCalls += 1;
    try {
      const streams = await _streamsFor(key);
      const json = JSON.stringify({ streams: streams });
      if (streams.length) _streamsCache.set(key, json);
      return json;
    } finally {
      _activeStreamCalls -= 1;
    }
  });
}
