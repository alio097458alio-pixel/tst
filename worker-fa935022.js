/**
 * KORA LIVE — Cloudflare Worker
 * ---------------------------------------------------------------------------
 * One Worker does four jobs for the site:
 *
 *   GET /api/matches   All matches, all pages, football only, merged from
 *                      RapidAPI + matchora, cached at the edge so every
 *                      visitor shares one upstream fetch.
 *   GET /api/probe     Health-check one stream URL (and report whether the
 *                      CDN sends CORS, which decides if the browser can play
 *                      it directly).
 *   GET /api/stream    Proxy one stream URL, for the CDNs that refuse the
 *                      browser (Referer / User-Agent / no CORS). Rewrites
 *                      m3u8 playlists so segments come back through here too.
 *   GET /api/health    Liveness + config check.
 *
 * The RapidAPI key lives only in an environment variable. It is never sent to
 * a browser.
 *
 * Environment variables (see wrangler.toml / the dashboard):
 *   RAPIDAPI_KEY      secret. Required.
 *   ALLOWED_ORIGINS   comma separated, e.g. "https://korapluslive.online,https://www.korapluslive.online"
 *   STREAM_HOSTS      comma separated host allowlist for /api/stream and /api/probe.
 *                     "*" prefix wildcards allowed: "*.niur.live"
 *   HOT_TTL           seconds page 1 (live + next kickoffs) is cached. Default 180.
 *   FULL_TTL          seconds the full page sweep is cached. Default 21600 (6 h).
 *   MAX_PAGES         hard cap on upstream pages. Default 25.
 *   MAX_SERVERS       max stream servers kept per match. Default 24.
 *   MATCHORA_EMBED    embed host for matchora channels. Default https://matchora.st
 *   INCLUDE_UNKNOWN   "1" to keep leagues the filter does not recognise. Default "1".
 */

const RAPID_HOST = 'football-live-streaming-api.p.rapidapi.com';
const RAPID_BASE = 'https://' + RAPID_HOST;
const MATCHORA_BASE = 'https://matchora.st';

const DEFAULT_STREAM_HOSTS = [
  'live.cds78y11d.org',
  'pull.fmp.live',
  'play.lacrima2000.com',
  'pull.niur.live',
  'pull.niues.live',
  'matchora.st',
  'matchora.pro',
];

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extra,
    },
  });

const now = () => Math.floor(Date.now() / 1000);

function csv(v, fallback) {
  const s = String(v || '').trim();
  if (!s) return fallback;
  return s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/** host allowlist match, supports "*.example.com" */
function hostAllowed(host, list) {
  host = String(host || '').toLowerCase();
  if (!host) return false;
  for (const rule of list) {
    if (rule === host) return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1); // ".example.com"
      if (host.endsWith(suffix)) return true;
    }
  }
  return false;
}

/** run fn over items with a concurrency cap */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (e) {
        out[idx] = { ok: false, error: String(e && e.message ? e.message : e) };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** fetch with a hard timeout; Workers supports AbortSignal.timeout */
async function fetchT(url, init = {}, ms = 12000) {
  const opts = { ...init };
  try {
    opts.signal = AbortSignal.timeout(ms);
  } catch (_) {
    /* older runtime: no timeout */
  }
  return fetch(url, opts);
}

/* ------------------------------------------------------------------ */
/* football filter                                                     */
/* ------------------------------------------------------------------ */

/* Sports that are definitely not football. Word-boundary-ish on purpose:
   "nba" must not match inside another word. */
const OTHER_SPORTS = [
  'nba', 'wnba', 'nba g league', 'nbl', 'wnbl', 'kbl', 'wkbl', 'wkleague', 'k league basketball',
  'nfl', 'ncaa american football', 'american football', 'college football',
  'mlb', 'baseball', 'kbo', 'npb',
  'nhl', 'ice hockey', 'hockey',
  'basketball', 'euroleague', 'eurobasket', 'acb',
  'tennis', 'atp', 'wta', 'grand slam',
  'volleyball', 'handball', 'futsal', 'beach soccer',
  'cricket', 'rugby', 'rugby union', 'rugby league', 'six nations', 'super rugby',
  'mma', 'ufc', 'boxing', 'wrestling', 'darts', 'pdc', 'snooker', 'pool', 'bowls',
  'golf', 'pga', 'formula 1', 'f1', 'motogp', 'nascar', 'indycar',
  'badminton', 'table tennis', 'squash', 'water polo', 'netball', 'pesapallo',
  'esports', 'csgo', 'league of legends', 'valorant', 'dota',
  'athletics', 'swimming', 'cycling', 'horse racing', 'greyhound',
];

/* Football competitions. Deliberately broad: "cup", "league", "liga", "serie",
   "division", "dawri" and the Arabic equivalents cover almost everything. */
const FOOTBALL_RE = new RegExp(
  [
    'premier', 'primera', 'primeira', 'liga', 'ligue', 'serie', 'bundesliga',
    'champions', 'championship', 'europa', 'conference', 'copa', 'coupe', 'copa',
    'cup', 'copa', 'taça', 'taca', 'pokal', 'kupa',
    'division', 'divisie', 'eredivisie', 'ekstraklasa', 'allsvenskan', 'eliteserien',
    'superliga', 'super liga', 'super lig', 'supersport', 'süper lig', 'super league',
    'pro league', 'professional league', 'stars league', 'national league',
    'leagues cup', 'concacaf', 'conmebol', 'caf', 'afc', 'uefa', 'fifa', 'ofc',
    'world cup', 'club world', 'nations league', 'afcon', 'africa cup', 'arab cup',
    'gulf cup', 'asian cup', 'copa america', 'euro 20', 'euro u',
    'botola', 'algéri', 'algerie', 'tunisian', 'egypt', 'misr', 'saudi', 'roshn',
    'iraq', 'jordan', 'lebanese', 'syrian', 'oman', 'bahraini', 'yemeni',
    'libyan', 'sudanese', 'kuwait', 'qatar', 'emirates', 'uae', 'gulf',
    'mls', 'usl', 'liga mx', 'brasileir', 'argentine', 'primera nacional',
    'j1', 'j2', 'j3', 'k league', 'kleague', 'chinese super', 'a-league', 'a league',
    'w-league', 'w league', 'npl', 'usl', 'ethiopia', 'uganda', 'tanzania', 'kenya',
    'dawri', 'douri', 'كأس', 'الدوري', 'دوري', 'بطولة', 'كاس',
  ]
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'i'
);

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

function isOtherSport(league) {
  const l = norm(league);
  if (!l) return false;
  for (const kw of OTHER_SPORTS) {
    if (kw.length <= 4) {
      // short tokens need a boundary so "nba" does not hit inside a word
      const re = new RegExp('(^|[^a-z])' + kw + '([^a-z]|$)', 'i');
      if (re.test(l)) return true;
    } else if (l.includes(kw)) {
      return true;
    }
  }
  return false;
}

function classifyLeague(league) {
  const l = norm(league);
  if (!l) return 'unknown';
  if (isOtherSport(l)) return 'other';
  if (FOOTBALL_RE.test(l)) return 'football';
  return 'unknown';
}

/* ------------------------------------------------------------------ */
/* normalisation                                                       */
/* ------------------------------------------------------------------ */

function teamKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '');
}

function matchKey(m) {
  if (m.id) return String(m.id);
  const h = String(m.home_team_name || m.home || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  const a = String(m.away_team_name || m.away || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  const t = Math.floor(Number(m.match_time || m.kickoff || 0) / 3600) * 3600;
  return `${h}-${a}-${t}`;
}

function normStatus(s) {
  const st = String(s || '').toLowerCase().trim();
  if (!st) return 'vs';
  if (/^(live|inprogress|in_play|1h|2h|ht|bt|q[1-4]|l|playing)$/.test(st)) return 'live';
  if (/^(ended|finished|ft|fulltime|full_time|f|done|aet|pen|after)/.test(st)) return 'ended';
  if (/^(vs|upcoming|notstarted|not_started|ns|soon|scheduled|tbd|postp)/.test(st)) return 'vs';
  return 'vs';
}

function kindOf(url, type) {
  const u = String(url || '').toLowerCase();
  const t = String(type || '').toLowerCase();
  if (t === 'embed' || t === 'iframe') return 'embed';
  if (u.includes('.m3u8')) return 'hls';
  if (u.includes('.mpd')) return 'dash';
  if (u.includes('/embed/') || u.includes('embed_url')) return 'embed';
  if (/\.(mp4|webm|mkv)(\?|$)/.test(u)) return 'file';
  return 'hls';
}

/* ------------------------------------------------------------------ */
/* RapidAPI                                                            */
/* ------------------------------------------------------------------ */

async function rapidPage(headers, page) {
  const url = `${RAPID_BASE}/matches?page=${page}`;
  const res = await fetchT(url, { headers }, 12000);
  if (!res.ok) {
    return { ok: false, status: res.status, error: `upstream ${res.status}` };
  }
  const data = await res.json();
  const list = Array.isArray(data.matches) ? data.matches : [];
  return {
    ok: true,
    status: res.status,
    matches: list,
    pagination: data.pagination || {},
    rateLimit: {
      limit: res.headers.get('x-ratelimit-requests-limit'),
      remaining: res.headers.get('x-ratelimit-requests-remaining'),
    },
  };
}

async function fetchRapid(env) {
  const key = env.RAPIDAPI_KEY;
  if (!key) return { ok: false, error: 'RAPIDAPI_KEY is not set', matches: [] };

  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const maxPages = Math.max(1, Math.min(50, Number(env.MAX_PAGES || 25)));

  const first = await rapidPage(headers, 1);
  if (!first.ok) return { ok: false, error: first.error, matches: [], status: first.status };

  const totalPages = Math.min(Number(first.pagination.totalPages || 1) || 1, maxPages);
  const rest = [];
  for (let p = 2; p <= totalPages; p++) rest.push(p);

  const more = rest.length ? await mapLimit(rest, 5, (p) => rapidPage(headers, p)) : [];

  let matches = [...first.matches];
  let pagesOk = 1;
  let pagesFailed = 0;
  for (const r of more) {
    if (r && r.ok) {
      matches = matches.concat(r.matches);
      pagesOk++;
    } else {
      pagesFailed++;
    }
  }

  return {
    ok: true,
    matches,
    pagesOk,
    pagesFailed,
    totalPages,
    total: first.pagination.total || matches.length,
    rateLimit: first.rateLimit,
  };
}

/* ------------------------------------------------------------------ */
/* matchora                                                            */
/* ------------------------------------------------------------------ */

async function fetchMatchora(env) {
  const out = { ok: false, soccer: [], error: null };
  try {
    const res = await fetchT(`${MATCHORA_BASE}/api/v1/live`, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_UA },
    }, 10000);
    if (!res.ok) {
      out.error = `matchora ${res.status}`;
      return out;
    }
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    out.ok = true;
    out.total = events.length;
    out.soccer = events.filter((e) => String(e.sport || '').toLowerCase() === 'soccer');
  } catch (e) {
    out.error = String(e && e.message ? e.message : e);
  }
  return out;
}

function matchoraServers(event, env) {
  const embedBase = (env.MATCHORA_EMBED || MATCHORA_BASE).replace(/\/+$/, '');
  const channels = Array.isArray(event.channels) ? event.channels : [];
  return channels
    .filter((ch) => ch && ch.id && ch.dead !== true)
    .map((ch, i) => ({
      sid: 'mo_' + ch.id,
      name: [ch.name || `خادم ${i + 1}`, ch.lang].filter(Boolean).join(' · '),
      url: `${embedBase}/embed/channel/${ch.id}`,
      kind: 'embed',
      embed: true,
      quality: ch.quality || '',
      country: ch.country || '',
      watching: Number(ch.watching) || 0,
      order: i + 1,
      source: 'matchora',
    }))
    .sort((a, b) => b.watching - a.watching);
}

/* ------------------------------------------------------------------ */
/* build the unified list                                              */
/* ------------------------------------------------------------------ */

/* A direct HLS server plays in the native player with quality control; a
   matchora channel is a third-party iframe. Both are useful, so alternate
   them instead of letting 65 iframe channels push the direct ones out. */
function mixServers(all, max) {
  const rapid = all.filter((s) => s.source === 'rapid');
  const mo = all.filter((s) => s.source === 'matchora').sort((a, b) => (b.watching || 0) - (a.watching || 0));
  const out = [];
  let i = 0;
  let j = 0;
  while (out.length < max && (i < rapid.length || j < mo.length)) {
    if (i < rapid.length) out.push(rapid[i++]);
    if (out.length < max && j < mo.length) out.push(mo[j++]);
  }
  return out;
}

function buildMatches(rapid, matchora, env) {
  const maxServers = Math.max(1, Math.min(100, Number(env.MAX_SERVERS || 24)));
  const includeUnknown = String(env.INCLUDE_UNKNOWN || '1') !== '0';
  const byKey = new Map();
  const unknownLeagues = new Set();
  const droppedLeagues = new Set();

  /* --- RapidAPI --- */
  for (const m of rapid.matches || []) {
    const home = String(m.home_team_name || '').trim();
    const away = String(m.away_team_name || '').trim();
    if (!home || !away) continue;

    const cls = classifyLeague(m.league_name);
    if (cls === 'other') {
      droppedLeagues.add(String(m.league_name || ''));
      continue;
    }
    if (cls === 'unknown') {
      unknownLeagues.add(String(m.league_name || ''));
      if (!includeUnknown) continue;
    }

    const key = matchKey(m);
    if (byKey.has(key)) continue;

    const servers = (Array.isArray(m.servers) ? m.servers : [])
      .filter((s) => s && s.url)
      .map((s, i) => {
        const header = s.header && typeof s.header === 'object' ? s.header : {};
        return {
          sid: 'api_' + i,
          name: s.name || `خادم ${i + 1}`,
          url: s.url,
          kind: kindOf(s.url, s.type),
          embed: kindOf(s.url, s.type) === 'embed',
          quality: s.quality || '',
          // a hint only: the real answer comes from /api/probe
          needsProxyHint: Boolean(header.referer || header.Referer || header['user-agent']),
          referer: header.referer || header.Referer || '',
          ua: header['user-agent'] || header['User-Agent'] || '',
          order: i + 1,
          source: 'rapid',
        };
      });

    byKey.set(key, {
      id: key,
      home_team_name: home,
      away_team_name: away,
      home_team_logo: m.home_team_logo || '',
      away_team_logo: m.away_team_logo || '',
      league_name: m.league_name || '',
      league_logo: m.league_logo || '',
      match_time: Number(m.match_time) || 0,
      match_status: normStatus(m.match_status),
      raw_status: m.match_status || '',
      homeTeamScore: m.homeTeamScore ?? '',
      awayTeamScore: m.awayTeamScore ?? '',
      servers,
      sources: ['rapid'],
    });
  }

  /* --- matchora, merged onto rapid matches or added on its own --- */
  const index = new Map();
  for (const [key, m] of byKey) {
    index.set(teamKey(m.home_team_name) + '__' + teamKey(m.away_team_name), key);
    index.set(teamKey(m.away_team_name) + '__' + teamKey(m.home_team_name), key);
  }

  for (const ev of matchora.soccer || []) {
    const home = String(ev.home || '').trim();
    const away = String(ev.away || '').trim();
    if (!home || !away) continue;

    const direct = index.get(teamKey(home) + '__' + teamKey(away));
    const kickoff = Number(ev.kickoff) || 0;

    let target = direct ? byKey.get(direct) : null;

    /* if the name index missed, allow a time-proximity match (2h) so a
       renamed team still lands on the right fixture */
    if (!target && kickoff) {
      for (const m of byKey.values()) {
        if (Math.abs((m.match_time || 0) - kickoff) > 7200) continue;
        const a = teamKey(m.home_team_name);
        const b = teamKey(m.away_team_name);
        if ((a.includes(teamKey(home)) || teamKey(home).includes(a)) &&
            (b.includes(teamKey(away)) || teamKey(away).includes(b))) {
          target = m;
          break;
        }
      }
    }

    const servers = matchoraServers(ev, env).slice(0, maxServers);
    const moLive = ev.live === true || ev.finished === true || ev.status;

    if (target) {
      const seen = new Set(target.servers.map((s) => s.url));
      for (const s of servers) if (!seen.has(s.url)) target.servers.push(s);
      if (!target.sources.includes('matchora')) target.sources.push('matchora');
      target.matchora = {
        id: ev.id,
        live: ev.live === true,
        finished: ev.finished === true,
        status: ev.status || '',
        minute: ev.minute || '',
        score: ev.score || '',
        watching: ev.watching || 0,
      };
      // matchora's own live flag is the best signal we have
      if (ev.finished === true) target.match_status = 'ended';
      else if (ev.live === true) target.match_status = 'live';
      if (ev.score && String(ev.score).includes('-')) {
        const [hs, as] = String(ev.score).split('-');
        if (target.homeTeamScore === '' || target.homeTeamScore == null) target.homeTeamScore = hs.trim();
        if (target.awayTeamScore === '' || target.awayTeamScore == null) target.awayTeamScore = as.trim();
      }
      continue;
    }

    /* matchora-only fixture */
    const key = `${String(home).toLowerCase().replace(/\s+/g, '-')}-${String(away)
      .toLowerCase()
      .replace(/\s+/g, '-')}-${Math.floor(kickoff / 3600) * 3600}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      id: key,
      home_team_name: home,
      away_team_name: away,
      home_team_logo: ev.home_badge || '',
      away_team_logo: ev.away_badge || '',
      league_name: ev.league || '',
      league_logo: ev.league_badge || '',
      match_time: kickoff,
      match_status: ev.finished ? 'ended' : ev.live ? 'live' : 'vs',
      raw_status: ev.status || '',
      homeTeamScore: String(ev.score || '').includes('-') ? String(ev.score).split('-')[0].trim() : '',
      awayTeamScore: String(ev.score || '').includes('-') ? String(ev.score).split('-')[1].trim() : '',
      servers,
      sources: ['matchora'],
      matchora: {
        id: ev.id,
        live: ev.live === true,
        finished: ev.finished === true,
        status: ev.status || '',
        minute: ev.minute || '',
        score: ev.score || '',
        watching: ev.watching || 0,
      },
    });
  }

  const matches = [...byKey.values()].map((m) => {
    m.servers = mixServers(m.servers, maxServers);
    return m;
  });

  matches.sort((a, b) => (a.match_time || 0) - (b.match_time || 0));

  return {
    matches,
    meta: {
      total: matches.length,
      live: matches.filter((m) => m.match_status === 'live').length,
      droppedLeagues: [...droppedLeagues].slice(0, 40),
      unknownLeagues: [...unknownLeagues].slice(0, 40),
    },
  };
}

/* ------------------------------------------------------------------ */
/* cached aggregate                                                    */
/* ------------------------------------------------------------------ */
/*
 * Quota arithmetic, because this is the thing that kills the site.
 *
 * A RapidAPI key on the 20,000-requests-a-month plan can afford roughly
 * 666 requests a day, about 28 an hour. One page sweep is 22 requests.
 * So the two tiers below are sized to fit that budget:
 *
 *   hot tier   page 1 only  -> HOT_TTL  (180 s) = 20 req/hour  = 480/day
 *   full tier  all 22 pages -> FULL_TTL (6 h)   = 22 req x 4   =  88/day
 *                                                        total ~= 568/day
 *                                                        ~= 17,000/month
 *
 * Live scores do not depend on that budget: matchora's /api/v1/live is free
 * and has no quota, so it is refreshed every 45 s regardless.
 */

async function cacheGet(key) {
  const hit = await caches.default.match(new Request(key));
  return hit ? hit.json() : null;
}
async function cachePut(key, value, ttl) {
  const res = new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${ttl}` },
  });
  await caches.default.put(new Request(key), res);
}

async function rapidHot(env) {
  const key = env.RAPIDAPI_KEY;
  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const hotTtl = Math.max(60, Math.min(900, Number(env.HOT_TTL || 180)));
  const cacheKey = 'https://kora-cache.internal/rapid/hot/v1';

  const cached = await cacheGet(cacheKey);
  if (cached) return { ...cached, fromCache: true };

  const r = await rapidPage(headers, 1);
  if (!r.ok) return { ok: false, error: r.error, matches: [], fromCache: false };
  const out = {
    ok: true,
    matches: r.matches,
    totalPages: Number(r.pagination.totalPages || 1) || 1,
    total: Number(r.pagination.total || r.matches.length) || r.matches.length,
    rateLimit: r.rateLimit,
    at: now(),
  };
  await cachePut(cacheKey, out, hotTtl);
  return { ...out, fromCache: false };
}

async function rapidFull(env) {
  const key = env.RAPIDAPI_KEY;
  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const fullTtl = Math.max(600, Math.min(86400, Number(env.FULL_TTL || 21600)));
  const maxPages = Math.max(1, Math.min(50, Number(env.MAX_PAGES || 25)));
  const cacheKey = 'https://kora-cache.internal/rapid/full/v1';

  const cached = await cacheGet(cacheKey);
  if (cached) return { ...cached, fromCache: true };

  const first = await rapidPage(headers, 1);
  if (!first.ok) return { ok: false, error: first.error, matches: [], fromCache: false };

  const totalPages = Math.min(Number(first.pagination.totalPages || 1) || 1, maxPages);
  const rest = [];
  for (let p = 2; p <= totalPages; p++) rest.push(p);
  const more = rest.length ? await mapLimit(rest, 5, (p) => rapidPage(headers, p)) : [];

  let matches = [...first.matches];
  let pagesFailed = 0;
  for (const r of more) {
    if (r && r.ok) matches = matches.concat(r.matches);
    else pagesFailed++;
  }

  const out = {
    ok: true,
    matches,
    pagesOk: 1 + more.filter((r) => r && r.ok).length,
    pagesFailed,
    totalPages,
    total: Number(first.pagination.total || matches.length) || matches.length,
    rateLimit: first.rateLimit,
    at: now(),
  };
  /* only cache a sweep that actually got most pages, otherwise retry sooner */
  const ttl = pagesFailed > totalPages / 2 ? 600 : fullTtl;
  await cachePut(cacheKey, out, ttl);
  return { ...out, fromCache: false };
}

function mergeRapid(hot, full) {
  const byId = new Map();
  for (const m of full.matches || []) byId.set(matchKey(m), m);
  /* page 1 is fresher: it wins on duplicates */
  for (const m of hot.matches || []) byId.set(matchKey(m), m);
  return {
    ok: hot.ok || full.ok,
    matches: [...byId.values()],
    error: !hot.ok && !full.ok ? hot.error || full.error : null,
    pagesOk: full.pagesOk || 0,
    pagesFailed: full.pagesFailed || 0,
    totalPages: full.totalPages || hot.totalPages || 0,
    total: full.total || hot.total || 0,
    rateLimit: hot.rateLimit || full.rateLimit,
  };
}

async function getMatches(env, ctx) {
  const listTtl = Math.max(15, Math.min(300, Number(env.CACHE_TTL || 45)));
  const freshKey = 'https://kora-cache.internal/list/v2';
  const staleKey = 'https://kora-cache.internal/list/stale/v2';

  const cached = await cacheGet(freshKey);
  if (cached) return json(cached, 200, { 'x-kora-cache': 'hit' });

  if (!env.RAPIDAPI_KEY) {
    return json({ ok: false, error: 'RAPIDAPI_KEY is not set', matches: [] }, 500);
  }

  const [hot, full, matchora] = await Promise.all([rapidHot(env), rapidFull(env), fetchMatchora(env)]);
  const rapid = mergeRapid(hot, full);

  if (!rapid.ok && !matchora.ok) {
    const stale = await cacheGet(staleKey);
    if (stale) {
      stale.stale = true;
      stale.error = rapid.error || matchora.error || 'upstream unavailable';
      return json(stale, 200, { 'x-kora-cache': 'stale' });
    }
    return json({ ok: false, error: rapid.error || matchora.error || 'upstream unavailable', matches: [] }, 503);
  }

  const built = buildMatches(rapid, matchora, env);
  const body = {
    ok: true,
    updated: now(),
    stale: false,
    matches: built.matches,
    meta: {
      ...built.meta,
      rapid: {
        ok: rapid.ok,
        pagesOk: rapid.pagesOk,
        pagesFailed: rapid.pagesFailed,
        totalPages: rapid.totalPages,
        total: rapid.total,
        rateLimit: rapid.rateLimit,
        hotFromCache: hot.fromCache,
        fullFromCache: full.fromCache,
        error: rapid.error || null,
      },
      matchora: {
        ok: matchora.ok,
        soccer: (matchora.soccer || []).length,
        total: matchora.total || 0,
        error: matchora.error || null,
      },
    },
  };

  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(Promise.all([cachePut(freshKey, body, listTtl), cachePut(staleKey, body, 86400)]));
  } else {
    await Promise.all([cachePut(freshKey, body, listTtl), cachePut(staleKey, body, 86400)]);
  }

  return json(body, 200, { 'x-kora-cache': 'miss' });
}

/* ------------------------------------------------------------------ */
/* probe + proxy                                                       */
/* ------------------------------------------------------------------ */

function siteOriginHost(env) {
  const o = csv(env && env.ALLOWED_ORIGINS, ['https://korapluslive.online'])[0] || '';
  return o.replace(/^https?:\/\//, '');
}

function upstreamHeaders(url, req, env) {
  const u = new URL(req.url);
  const referer = u.searchParams.get('r') || '';
  const ua = u.searchParams.get('ua') || '';
  const siteOrigin = csv(env && env.ALLOWED_ORIGINS, ['https://korapluslive.online'])[0];
  const h = {
    'user-agent': ua || DEFAULT_UA,
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    /* send the site's Origin upstream: if the CDN reflects it we know the
       browser can talk to it directly, which is the whole point of /api/probe */
    origin: siteOrigin,
  };
  if (referer) h.referer = referer;
  else {
    /* a couple of CDNs want a plausible origin referer */
    try {
      const host = new URL(url).hostname;
      if (host.endsWith('fmp.live')) h.referer = 'https://fmp.live/';
      if (host.endsWith('lacrima2000.com')) h.referer = 'https://www.goaldaddyth.com/';
    } catch (_) {}
  }
  return h;
}

async function probe(env, req) {
  const u = new URL(req.url);
  const target = u.searchParams.get('u');
  if (!target) return json({ ok: false, error: 'missing u' }, 400);

  let parsed;
  try {
    parsed = new URL(target);
  } catch (_) {
    return json({ ok: false, error: 'bad url' }, 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return json({ ok: false, error: 'bad scheme' }, 400);
  }

  const hosts = csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS);
  if (!hostAllowed(parsed.hostname, hosts)) {
    return json({ ok: false, error: 'host not allowed', host: parsed.hostname }, 403);
  }

  const cacheKey = new Request('https://kora-cache.internal/probe/' + encodeURIComponent(target));
  const cached = await caches.default.match(cacheKey);
  if (cached) return json(await cached.json(), 200, { 'x-kora-cache': 'hit' });

  const started = Date.now();
  let result;
  try {
    const res = await fetchT(target, { headers: upstreamHeaders(target, req, env), redirect: 'follow' }, 9000);
    const ct = res.headers.get('content-type') || '';
    const acao = res.headers.get('access-control-allow-origin') || '';
    let firstLine = '';
    if (res.body) {
      try {
        const reader = res.body.getReader();
        const { value } = await reader.read();
        if (value) firstLine = new TextDecoder().decode(value.slice(0, 64));
        reader.cancel().catch(() => {});
      } catch (_) {}
    }
    result = {
      ok: res.ok && (firstLine.includes('#EXTM3U') || ct.includes('mpegurl') || ct.includes('dash') || res.ok),
      status: res.status,
      contentType: ct,
      cors: acao === '*' || acao.includes(siteOriginHost(env)),
      kind: firstLine.includes('#EXTM3U') ? 'hls' : ct.includes('dash') ? 'dash' : 'unknown',
      ms: Date.now() - started,
    };
    /* a 403/404 is a real answer, keep it a moment; a success can cache longer */
    const ttl = result.ok ? 45 : 90;
    const body = new Response(JSON.stringify(result), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` },
    });
    await caches.default.put(cacheKey, body);
  } catch (e) {
    result = { ok: false, status: 0, error: String(e && e.message ? e.message : e), ms: Date.now() - started };
  }
  return json(result);
}

function rewritePlaylist(text, baseUrl, selfBase) {
  const abs = (ref) => {
    try {
      return new URL(ref, baseUrl).href;
    } catch (_) {
      return ref;
    }
  };
  const wrap = (ref) => `${selfBase}/api/stream?u=${encodeURIComponent(abs(ref))}`;

  const lines = text.split(/\r?\n/);
  const out = lines.map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      /* rewrite URI="..." inside tags: EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA,
         EXT-X-I-FRAME-STREAM-INF, EXT-X-PART */
      return line.replace(/URI="([^"]+)"/g, (m, ref) => `URI="${wrap(ref)}"`);
    }
    return wrap(t);
  });
  return out.join('\n');
}

async function proxy(env, req, ctx) {
  const u = new URL(req.url);
  const target = u.searchParams.get('u');
  if (!target) return new Response('missing u', { status: 400 });

  let parsed;
  try {
    parsed = new URL(target);
  } catch (_) {
    return new Response('bad url', { status: 400 });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return new Response('bad scheme', { status: 400 });
  }

  const hosts = csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS);
  if (!hostAllowed(parsed.hostname, hosts)) {
    return new Response('host not allowed', { status: 403 });
  }

  const headers = upstreamHeaders(target, req, env);
  const range = req.headers.get('range');
  if (range) headers.range = range;

  let res;
  try {
    res = await fetchT(target, { headers, redirect: 'follow' }, 20000);
  } catch (e) {
    return new Response('upstream error: ' + (e && e.message ? e.message : e), { status: 502 });
  }

  if (!res.ok) {
    return new Response(await res.text().catch(() => ''), {
      status: res.status,
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
    });
  }

  const ct = res.headers.get('content-type') || '';
  const isPlaylist =
    ct.includes('mpegurl') ||
    /\.m3u8(\?|$)/i.test(target) ||
    ct.includes('dash+xml') ||
    /\.mpd(\?|$)/i.test(target);

  if (isPlaylist) {
    const text = await res.text();
    const selfBase = u.origin;
    const body = ct.includes('dash+xml') || /\.mpd(\?|$)/i.test(target)
      ? text.replace(/(media|initialization|sourceURL)="([^"]+)"/g, (m, attr, ref) => {
          const abs = new URL(ref, target).href;
          return `${attr}="${selfBase}/api/stream?u=${encodeURIComponent(abs)}"`;
        })
      : rewritePlaylist(text, target, selfBase);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': ct || 'application/vnd.apple.mpegurl',
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=2',
      },
    });
  }

  /* media segments: stream straight through */
  const outHeaders = new Headers(res.headers);
  outHeaders.set('access-control-allow-origin', '*');
  outHeaders.delete('set-cookie');
  outHeaders.delete('content-security-policy');
  outHeaders.delete('x-frame-options');
  return new Response(res.body, { status: res.status, headers: outHeaders });
}

/* ------------------------------------------------------------------ */
/* router                                                              */
/* ------------------------------------------------------------------ */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin') || '';
    const allowed = csv(env.ALLOWED_ORIGINS, []);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    /* --- CORS --- */
    let allowOrigin = '';
    if (allowed.length === 0) {
      allowOrigin = origin || '*';
    } else if (!origin) {
      allowOrigin = allowed[0]; // curl / same-origin server-side
    } else if (allowed.includes(origin.toLowerCase())) {
      allowOrigin = origin;
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'origin not allowed', origin }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    }

    const cors = {
      'access-control-allow-origin': allowOrigin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      vary: 'Origin',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }

    try {
      if (path === '/api/health') {
        return json(
          {
            ok: true,
            key: Boolean(env.RAPIDAPI_KEY),
            origins: allowed,
            streamHosts: csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS),
            ttl: Number(env.CACHE_TTL || 60),
            time: now(),
          },
          200,
          cors
        );
      }

      if (path === '/api/matches') {
        const res = await getMatches(env, ctx);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/api/probe') {
        const res = await probe(env, request);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/api/stream') {
        const res = await proxy(env, request, ctx);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/' || path === '') {
        return json(
          {
            ok: true,
            name: 'kora-live-worker',
            routes: ['/api/matches', '/api/probe?u=', '/api/stream?u=', '/api/health'],
          },
          200,
          cors
        );
      }

      return new Response('not found', { status: 404, headers: cors });
    } catch (e) {
      return json({ ok: false, error: String(e && e.message ? e.message : e) }, 500, cors);
    }
  },
};
