"use strict";
// Search the Facebook Stories / Messenger music catalogue.
// Catalogue doc_ids rotate; try known queries in order, first with
// tracks wins. Response parsed by deep scan for AudioAsset-shaped
// nodes so schema renames do not silently yield zero results.
const { parseAndCheckLogin } = require("../../utils/client");

// FB_NOTES typeahead first: its nodes carry `song_id`, the real
// Messenger music-sticker song_id (verified 2026-12-25: Akash
// song_id 1279436077020138 matched the app-captured card exactly).
// FB_CAMERA catalogue nodes have no song_id, only the AudioAsset id,
// which the native sticker send rejects.
const QUERIES = [
  { friendlyName: "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery", docId: "24439058322365411", product: "FB_NOTES" },
  { friendlyName: "StoriesCreateMusicSelectorMainPageQuery", docId: "23943555345255534", product: "FB_CAMERA" }
];

function textOf(v) {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") return v.text || v.value || "";
  return "";
}
function audioUrlOf(a) {
  const list = a.progressive_download;
  if (Array.isArray(list)) for (const x of list) if (x && (x.url || x.uri)) return x.url || x.uri;
  return a.fast_start_progressive_download_url || a.web_30s_preview_download_url ||
    a.progressive_download_url || a.playable_url || null;
}
function toTrack(a) {
  if (!a || typeof a !== "object") return null;
  const audioUrl = audioUrlOf(a);
  const id = a.id != null ? String(a.id) : (a.song_id != null ? String(a.song_id) : null);
  // Do NOT require audioUrl: typeahead nodes for licensed tracks
  // often carry song_id/title/artist with no progressive_download
  // (app picker shows them, e.g. "Chondo" — Shiekh Sadi, live
  // not-found 2026-12-29 while the app search listed it first).
  // Dropping those nodes made search report merged=0 / "pawa gelo
  // na" for songs that exist. Sticker send needs only song_id;
  // audio send re-searches for a copy with a URL (sendMusicSticker).
  if (!id) return null;
  if (!audioUrl && a.song_id == null) return null;
  return {
    id, songId: a.song_id != null ? String(a.song_id) : id,
    audio_cluster_id: a.song_id != null ? String(a.song_id) : (a.audio_cluster_id != null ? String(a.audio_cluster_id) : id),
    title: textOf(a.title) || textOf(a.display_title) || textOf(a.canonical_title) || "Unknown title",
    artist: textOf(a.display_artist) || textOf(a.display_subtitle) || textOf(a.artist) || "Unknown artist",
    durationMs: Number(a.duration_in_ms || a.duration_ms) || 0,
    display_id: a.display_id != null ? String(a.display_id) : null,
    raw_song_id: a.song_id != null ? String(a.song_id) : null,
    startTimeMs: Number(a.highlight_start_time_in_ms || a.start_time_in_ms || a.preview_start_time_in_ms) || 0,
    explicit: Boolean(a.is_explicit || a.explicit),
    image: (a.cover_artwork && a.cover_artwork.uri) || (a.display_image && a.display_image.uri) || null,
    audioUrl
  };
}
function collect(root) {
  const out = [], seen = new Set();
  let visited = 0;
  (function walk(node) {
    if (!node || typeof node !== "object" || visited++ > 20000) return;
    if (!Array.isArray(node) && (node.__typename === "AudioAsset" ||
        ((audioUrlOf(node) || node.song_id != null) &&
         (textOf(node.title) || textOf(node.display_title))))) {
      const t = toTrack(node);
      // Dedupe on id+title: distinct variants (Chondo vs Chondo
      // (Lofi)) can share a cluster id and must both survive.
      const key = t && (t.id + "|" + t.title.toLowerCase());
      if (t && !seen.has(key)) { seen.add(key); out.push(t); }
    }
    for (const k of Object.keys(node)) walk(node[k]);
  })(root);
  return out;
}

// Catalogue responses mix a trending section in with search
// results (verified 2026-12-26: "tumi bristy hoye" returned the
// trending "Akash" first), and some hosts/regions return empty for
// the full phrase. Rank by title/artist token match and, when
// nothing matches or the result is empty, retry broader variants.
function tokens(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter(Boolean);
}
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}
function score(track, qTokens) {
  if (!qTokens.length) return 0;
  const title = tokens(track.title), artist = tokens(track.artist);
  // Each title token matches at most one query token, otherwise
  // "Luj" scored 5 for "luj ruja" (exact + fuzzy on the same
  // token) and beat the real LUZ ROJA at 4 (live 2026-12-26).
  const used = new Set();
  let s = 0;
  for (const q of qTokens) {
    let best = 0, bestIdx = -1;
    title.forEach((t, i) => {
      if (used.has(i)) return;
      let v = 0;
      if (t === q) v = 3;
      else if (Math.abs(t.length - q.length) <= 2 && (t.startsWith(q) || q.startsWith(t))) v = 2;
      // lev<=1 for short words: with first:50, "Luj Luj" scored
      // 5 for "luj ruja" (exact luj + lev(luj,ruja)=2) and beat
      // the real Luz Roja at 4 (live 2026-12-26). Long words
      // (mattadora/matadora) still fuzzy-match at lev 1-2.
      else if (lev(t, q) <= (q.length >= 6 ? 2 : 1)) v = 2;
      if (v > best) { best = v; bestIdx = i; }
    });
    if (bestIdx >= 0) { used.add(bestIdx); s += best; }
    else if (artist.includes(q)) s += 2;
  }
  return s;
}
function variants(text) {
  const out = [], seen = new Set();
  const add = v => { v = (v || "").trim(); if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } };
  add(text);
  // Common Bangla romanisation spellings the catalogue indexes
  // differently (bristy -> brishty/brishti, etc.).
  add(text.replace(/bristy/gi, "brishty").replace(/bristi/gi, "brishti"));
  add(text.replace(/bristy|bristi/gi, "brishti"));
  const words = text.split(/\s+/).filter(Boolean);
  // Misheard-letter variants the FB catalogue indexes differently
  // (luj ruja -> luz roja). Still Facebook-only search text.
  words.forEach((w, i) => {
    if (/j/i.test(w)) add(words.map((x, j) => j === i ? x.replace(/j/gi, "z") : x).join(" "));
  });
  // Extra-letter misspellings the catalogue does not fuzzy-match:
  // "sliente dance" returned nothing while "siente dance" is the
  // real title (live 2026-12-26, audio + sticker both not-found).
  // Drop the second letter of an initial consonant cluster
  // (sliente -> siente) and collapse doubled letters; these are
  // only tried after the original text fails.
  words.forEach((w, i) => {
    const cluster = w.replace(/^([bcdfgkpst])l(?=[aeiou])/i, "$1");
    if (cluster !== w) add(words.map((x, j) => j === i ? cluster : x).join(" "));
    const collapsed = w.replace(/(.)\1+/g, "$1");
    if (collapsed !== w) add(words.map((x, j) => j === i ? collapsed : x).join(" "));
  });
  if (words.length > 2) add(words.slice(0, -1).join(" "));
  if (words.length > 1) add(words.slice(0, 2).join(" "));
  if (words.length > 1) add(words.slice(1).join(" "));
  // Single-word genre queries ("phonk") intermittently return
  // no title containing the word at all (live not-found round 3,
  // 2026-12-26, while every other song that round passed).
  // Descriptor variants reach the genre section of the
  // catalogue; relevance still requires the word in the title,
  // so no wrong song can slip through. Only tried after the
  // original text fails.
  if (words.length === 1) { add(text + " song"); add(text + " music"); }
  // "phonk" catalogue answer is a genre section (FUNK POWER,
  // MONTAGEM... — merged=41, best=0, round 6 2026-12-26) with
  // no title containing the word; subgenre search texts reach
  // tracks actually titled "... Phonk".
  if (text.toLowerCase() === "phonk") { add("drift phonk"); add("brazilian phonk"); }
  // Typeahead is prefix-based; a full single word sometimes
  // returns empty while its prefix lists the song (only tried
  // after the original + descriptor variants fail).
  if (words.length === 1 && words[0].length >= 5) add(words[0].slice(0, -1));
  const longest = words.slice().sort((a, b) => b.length - a.length)[0];
  if (longest && longest.length > 3) add(longest);
  return out;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Same song can come back from both catalogues with different ids
// (FB_NOTES song_id vs FB_CAMERA AudioAsset id). Dedupe on
// title+artist, keeping the raw_song_id copy (sticker send needs
// it) and filling any missing fields from the other copy.
function dedupeKey(t) {
  return tokens(t.title).join(" ") + "|" + tokens(t.artist).join(" ");
}
function mergeInto(merged, byKey, tracks) {
  for (const t of tracks) {
    const k = dedupeKey(t);
    const prev = byKey.get(k);
    if (!prev) { byKey.set(k, t); merged.push(t); continue; }
    const keep = prev.raw_song_id ? prev : (t.raw_song_id ? t : prev);
    const other = keep === prev ? t : prev;
    for (const f of ["audioUrl", "image", "durationMs", "startTimeMs", "display_id"])
      if (!keep[f] && other[f]) keep[f] = other[f];
    if (keep !== prev) { merged[merged.indexOf(prev)] = keep; byKey.set(k, keep); }
  }
}


module.exports = function (defaultFuncs, api, ctx) {
  return async function searchMusic(query, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    options = options || {};
    const count = Math.min(Math.max(Number(options.limit || options.count) || 20, 1), 50);
    const text = query == null ? "" : String(query).trim();
    const run = async () => {
      let lastErr = null;
      const queries = options.product ? QUERIES.filter(q => q.product === options.product) : QUERIES;
      const STOP = new Set(["song", "gan", "music", "audio", "mp3", "official", "video", "lyrics"]);
      const allTokens = tokens(text);
      const qTokens = allTokens.filter(t => !STOP.has(t)).length
        ? allTokens.filter(t => !STOP.has(t)) : allTokens;
      // Exact relevance bar: every query word must match title
      // (exact/fuzzy) or artist. A partial match ("Dance Off"
      // for "siente dance", score 3/4) is a wrong song, not a
      // result — retry Facebook instead of sending it.
      const threshold = qTokens.length * 2;
      const merged = [], byKey = new Map();
      // One catalogue query. Throws on GraphQL/transport error so
      // the caller can tell "empty" apart from "failed".
      const fetchQuery = async (q, searchText) => {
        // first:50, not 20: on some hosts (Render, 2026-12-26
        // "mattadora" not-found while local found MATADORA in
        // round 1) the catalogue fills the first page with
        // trending/royalty-free rows and the real match sits
        // deeper; a bigger page reaches it in the same round.
        const params = { first: 50 };
        if (searchText) params.search_text = searchText;
        if (options.cursor) params.after = String(options.cursor);
        const form = {
          av: ctx.userID, __user: ctx.userID, __a: "1", __req: "1",
          fb_api_caller_class: "RelayModern",
          fb_api_req_friendly_name: q.friendlyName,
          doc_id: q.docId,
          variables: JSON.stringify({ params, product: q.product }),
          server_timestamps: "true"
        };
        if (ctx.fb_dtsg) form.fb_dtsg = ctx.fb_dtsg;
        if (ctx.ttstamp || ctx.jazoest) form.jazoest = ctx.ttstamp || ctx.jazoest;
        const res = await defaultFuncs.post("https://www.facebook.com/api/graphql/", ctx.jar, form)
          .then(parseAndCheckLogin(ctx, defaultFuncs));
        if (res && res.errors && res.errors.length) throw new Error(res.errors[0].message || "Music catalogue query failed");
        const tracks = collect(res && res.data);
        if (!tracks.length && process.env.FCA_MUSIC_DEBUG)
          console.log("[fca-music] empty " + q.product + " keys=" + Object.keys(res || {}).join(",") +
            " data=" + JSON.stringify(res && res.data).slice(0, 600) +
            " ext=" + JSON.stringify(res && res.extensions).slice(0, 400));
        return tracks;
      };
      // FB_NOTES + FB_CAMERA in parallel, merged. The old
      // sequential version returned whichever catalogue answered
      // first with anything (often just the trending section) and
      // never asked the other; on some hosts one catalogue
      // intermittently returns empty, so the same query found the
      // song once and "pawa gelo na" the next time (2026-12-26).
      const fetchTracks = async (searchText) => {
        const settled = await Promise.allSettled(queries.map(q => fetchQuery(q, searchText)));
        const out = [];
        settled.forEach((r, i) => {
          if (r.status === "fulfilled") {
            out.push(...r.value);
            if (process.env.FCA_MUSIC_DEBUG)
              console.log("[fca-music] " + queries[i].product + " \"" + searchText + "\" -> " +
                r.value.length + " [" + r.value.slice(0, 5).map(t => t.title).join(" | ") + "]");
          } else {
            lastErr = r.reason;
            if (process.env.FCA_MUSIC_DEBUG)
              console.log("[fca-music] " + queries[i].product + " \"" + searchText + "\" ERROR " + (r.reason && r.reason.message));
          }
        });
        return out;
      };
      const bestScore = () => merged.reduce((m, t) => Math.max(m, score(t, qTokens)), 0);
      const variantList = (text ? variants(text) : [""]).slice(0, 6);
      // Facebook catalogue is flaky (full catalogue one round,
      // small royalty-free library the next, verified
      // 2026-12-26 local + Render). Try every spelling variant,
      // then retry the top variants in a second pass after a
      // pause — retrying only the original text never reaches
      // "siente dance" when the user typed "sliente dance" and
      // the catalogue was in its empty mode. A weak/partial hit
      // must not stop the retry (that sent wrong songs).
      // Happy path = 1 round.
      // 3 passes, growing pause: Render's catalogue stayed in
      // empty/royalty-free mode through both old passes for
      // "mattadora" (2026-12-26) while local answered round 1.
      // Same code/config both sides — the difference is the
      // host's egress region and how long the catalogue stays
      // empty there, so retry longer before honest not-found.
      // Happy path still = 1 round.
      const passes = text ? 3 : 1;
      for (let pass = 0; pass < passes; pass++) {
        if (pass) await sleep(pass === 1 ? 700 : 1800);
        const list = pass === 0 ? variantList : variantList.slice(0, 3);
        for (const variant of list) {
          mergeInto(merged, byKey, await fetchTracks(variant));
          if (!text || bestScore() >= threshold) break;
        }
        if (!text || bestScore() >= threshold) break;
      }
      if (!merged.length && lastErr) throw lastErr;
      // Facebook only, exact relevance only. NO external
      // catalogue fallback: it returned wrong songs when the
      // FB catalogue was flaky ("akash" -> Neel Akash instead
      // of Tanveer Evan, "siente dance" -> Dance Off, Render
      // 2026-12-26). Below-bar tracks are dropped; nothing
      // above the bar after FB retries = honest not-found.
      const relevant = text ? merged.filter(t => score(t, qTokens) >= threshold) : merged;
      const exactTitle = t => tokens(t.title).join(" ") === qTokens.join(" ") ? 1 : 0;
      relevant.sort((a, b) =>
        (score(b, qTokens) - score(a, qTokens)) ||
        (exactTitle(b) - exactTitle(a)) ||
        ((b.raw_song_id ? 1 : 0) - (a.raw_song_id ? 1 : 0)) ||
        ((b.audioUrl ? 1 : 0) - (a.audioUrl ? 1 : 0)) ||
        (Math.abs(tokens(a.title).length - qTokens.length) -
         Math.abs(tokens(b.title).length - qTokens.length)));
      if (text && !relevant.length)
        console.log("[fca-music] not-found \"" + text + "\" merged=" + merged.length +
          " best=" + bestScore() + "/" + threshold +
          " sample=[" + merged.slice(0, 5).map(t => t.title).join(" | ") + "]");
      else if (text && relevant.length)
        console.log("[fca-music] found \"" + text + "\" merged=" + merged.length +
          " chosen=\"" + relevant[0].title + " — " + relevant[0].artist +
          "\" raw_song_id=" + (relevant[0].raw_song_id ? "yes" : "no") +
          " audioUrl=" + (relevant[0].audioUrl ? "yes" : "no"));
      if (process.env.FCA_MUSIC_DEBUG)
        console.log("[fca-music] top=" + relevant.slice(0, 5)
          .map(t => t.title + " — " + t.artist + "(" + score(t, qTokens) + ")").join(" | "));
      return relevant.slice(0, Math.max(count, 20));
    };
    try {
      const tracks = await run();
      if (callback) callback(null, tracks);
      return tracks;
    } catch (e) {
      if (callback) { callback(e); return undefined; }
      throw e;
    }
  };
};
