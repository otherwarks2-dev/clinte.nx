"use strict";
// Send a playable music message for a catalogue track.
//
// Native XMA vinyl card needs the server-generated insertXmaAttachment
// task (not implemented in any open FCA; send_type 6 external-media
// with the fbcdn progressive URL renders as a grey link-preview box
// in the Messenger app, live 2026-12-25). Working route: download
// the progressive audio, remux to .m4a with cover art + title/artist
// metadata when available, and upload it as a real audio attachment
// (send_type 3) — Messenger renders a playable audio bubble.
// NO external-media fallback (grey link-preview card, user rejected
// 2026-12-26): if upload aborts, retry the audio upload until the
// bubble lands; only then give up with an error (command shows ❌).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter(Boolean).join(" ");
}
function safeName(s) {
  return String(s || "music").replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "music";
}

function freshAgent() {
  // Fresh agent per download attempt: a shared maxSockets=1 agent
  // made every retry fail identically (live 2026-12-26). This
  // repo keeps the request client at ../../utils/request/client.
  try { return require("../../utils/request/client").getFreshExternalHttpsAgent(); } catch {}
  try { return new (require("https").Agent)({ keepAlive: false, maxSockets: 8 }); } catch { return undefined; }
}
function downloadHeaders(ua, start, end) {
  const h = {
    Accept: "*/*", Referer: "https://www.facebook.com/",
    // identity: fbcdn audio is already compressed; claiming gzip/br
    // only adds a decode layer that can abort mid-stream.
    "Accept-Encoding": "identity"
  };
  // Never present "axios/x.y.z" to fbcdn (the old code did): use the
  // session identity UA like every other request in this package.
  if (ua) h["User-Agent"] = ua;
  if (start > 0 || end != null) h.Range = "bytes=" + start + "-" + (end == null ? "" : end);
  return h;
}

// Buffered download with resume. Live 2026-12-26 root causes, in
// order: (1) the pipeline tied the fbcdn download stream to the
// slower Mercury upload and aborted; (2) buffered retries all went
// through the SAME shared maxSockets=1 external agent; (3) "Bye
// Bye" (1,625,776 bytes) aborted EVERY connection at ~0.5-1.4 MB
// inside the bot process while the sticker (no download) worked,
// and the resume code threw away all progress every 2nd failure
// when it refreshed the signed URL — so 8 attempts never reached
// the end of a file only ~2x the abort point. Range probe of the
// same track: 512 KiB segments each landed cleanly (206,
// content-range total 1625776).
// Here: one fast full-download attempt; if it aborts, KEEP the
// partial bytes and fetch the rest in bounded 512 KiB Range
// segments (fresh agent per segment, partial segment bytes also
// kept). Progress is never discarded on abort or URL refresh —
// only if a refreshed URL reports a DIFFERENT total size (a
// different encode) do we restart, since offsets would corrupt.
const SEGMENT_BYTES = 512 * 1024;
async function downloadBuffer(startUrl, opts) {
  opts = opts || {};
  const axios = require("axios");
  let url = startUrl, chunks = [], received = 0, total = null, ctype = "", lastErr = null;
  let failures = 0, segmented = false, attempts = 0;
  // Adaptive segment size: an abort burst (round 4, 2026-12-26:
  // 3 songs in a row "download aborted" after ~18s each, then
  // recovery) means even 512 KiB connections are being cut.
  // Halve the segment on every abort (floor 128 KiB) so each
  // connection has less to lose; progress is kept either way.
  let segmentBytes = SEGMENT_BYTES;
  while (!total || received < total) {
    attempts++;
    const segStart = received;
    const segEnd = segmented
      ? (total ? Math.min(received + segmentBytes - 1, total - 1) : received + segmentBytes - 1)
      : null; // first attempt: whole file, fast path
    let segChunks = [], segBytes = 0, skip = 0, respTotal = null, status = null;
    try {
      const resp = await axios.get(url, {
        responseType: "stream", timeout: 60000,
        httpsAgent: freshAgent(), proxy: false,
        headers: downloadHeaders(opts.ua, segStart, segEnd)
      });
      status = resp.status;
      ctype = resp.headers["content-type"] || ctype;
      const cr = /bytes\s+(\d+)-(\d+)\/(\d+)/.exec(resp.headers["content-range"] || "");
      if (cr) {
        respTotal = Number(cr[3]);
        // Server started before our offset: skip the overlap.
        if (Number(cr[1]) < segStart) skip = segStart - Number(cr[1]);
        else if (Number(cr[1]) > segStart) throw new Error("range start " + cr[1] + " != " + segStart);
      } else if (resp.headers["content-length"]) {
        // 200 = Range ignored, body is the whole file from byte 0.
        respTotal = Number(resp.headers["content-length"]);
        if (status === 200 && segStart > 0) skip = segStart;
      }
      if (respTotal && total && respTotal !== total) {
        // Refreshed URL is a different encode: offsets no longer
        // line up, restart cleanly from this response's file.
        console.error("[fca-music] download size changed " + total + " -> " + respTotal + ", restarting");
        chunks = []; received = 0; total = respTotal; segmented = true;
        try { resp.data.destroy(); } catch {}
        continue;
      }
      if (respTotal) total = respTotal;
      await new Promise((resolve, reject) => {
        resp.data.on("data", c => {
          if (skip > 0) {
            if (c.length <= skip) { skip -= c.length; return; }
            c = c.subarray(skip); skip = 0;
          }
          // Never keep bytes past the known total (a 200 full-body
          // answer to a segment request, overlap, etc.).
          if (total && received + segBytes + c.length > total)
            c = c.subarray(0, total - received - segBytes);
          if (c.length) { segChunks.push(c); segBytes += c.length; }
        });
        resp.data.on("end", resolve);
        resp.data.on("error", reject);
        resp.data.on("aborted", () => reject(new Error("download aborted")));
      });
      if (segBytes) { chunks.push(...segChunks); received += segBytes; }
      if (!total) total = received; // no length anywhere: stream end = file end
      if (received < total && segBytes === 0) throw new Error("download made no progress at " + received + "/" + total);
      failures = 0;
      if (!segmented && received < total) segmented = true;
    } catch (e) {
      lastErr = e;
      // Partial bytes from the aborted connection are valid file
      // prefix — keep them, resume after them in segments.
      if (segBytes) { chunks.push(...segChunks); received += segBytes; }
      segmented = true;
      segmentBytes = Math.max(128 * 1024, Math.floor(segmentBytes / 2));
      // Only NO-PROGRESS failures count toward the cap. Round 4
      // (2026-12-26): every abort still delivered bytes, but the
      // old flat 8-failure cap killed the download anyway after
      // ~18s — retrying was working, the cap was the bug. Total
      // attempts are still bounded so a trickle cannot loop.
      failures = segBytes > 0 ? 0 : failures + 1;
      const code = e && e.response && e.response.status;
      console.error("[fca-music] download " + (segEnd == null ? "full" : "segment") +
        " failed at " + received + (total ? "/" + total : "") + " bytes (no-progress failures " + failures + "/8, attempts " + attempts + "/40, next segment " + segmentBytes + "):",
        e && (e.message || e));
      if (total && received >= total) break;
      if (failures >= 8 || attempts >= 40) break;
      // Signed URL expired/rejected: refresh it, but KEEP progress
      // (the size check above restarts only if the encode differs).
      if ((code === 403 || code === 410) && typeof opts.refreshUrl === "function") {
        try {
          const fresh = await opts.refreshUrl();
          if (fresh && fresh !== url) url = fresh;
        } catch {}
      }
      await new Promise(r => setTimeout(r, 400 * failures));
    }
  }
  if (total && received < total)
    throw lastErr || new Error("music download incomplete " + received + "/" + total);
  if (received < 1024) throw new Error("music download too small");
  return { buf: Buffer.concat(chunks), ctype };
}

async function download(url, dest, ua) {
  const { buf, ctype } = await downloadBuffer(url, { ua });
  fs.writeFileSync(dest, buf);
  return ctype;
}

function ffmpeg(args) {
  return new Promise((resolve) => {
    execFile("ffmpeg", args, { timeout: 60000 }, (err) => resolve(!err));
  });
}

module.exports = function (defaultFuncs, api, ctx) {
  // options.mode: "audio" (default) = playable audio bubble only;
  // "sticker" = sticker metadata message only; "both" = sticker first,
  // then audio (only when explicitly asked).
  return async function sendMusicSticker(track, threadID, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    options = options || {};
    const wantMode = options.mode || "audio";
    const tmpFiles = [];
    try {
      let t = track;
      if (typeof t === "string") {
        const tracks = await api.searchMusic(t, { limit: 1 });
        if (!tracks.length) throw new Error("sendMusicSticker: no track found for \"" + track + "\"");
        t = tracks[0];
      }
      // Sticker card only renders with the real Messenger song_id
      // (FB_NOTES raw_song_id). FB_CAMERA tracks carry only the
      // AudioAsset id; sending that renders as plain text (live
      // 2026-12-26, /ms -s sliente dance). Re-search FB_NOTES and
      // swap in the SAME song (exact title + artist overlap)
      // before deriving title/artist — the old code kept the old
      // title/artist with a swapped song_id, and fell back to
      // ANY raw_song_id track, sending the wrong song's card.
      if ((wantMode === "sticker" || wantMode === "both") && !t.raw_song_id) {
        const wantTitle = norm(t.title), wantArtist = new Set(norm(t.artist).split(" ").filter(Boolean));
        const pick = (notes) => (notes || [])
          .filter(n => n.raw_song_id && norm(n.title) === wantTitle)
          .map(n => ({ n, overlap: norm(n.artist).split(" ").filter(w => wantArtist.has(w)).length }))
          .filter(x => !wantArtist.size || x.overlap > 0)
          .sort((a, b) => b.overlap - a.overlap)[0]?.n || null;
        let match = null;
        for (const q of [t.title, ((t.title || "") + " " + (t.artist || "")).trim()]) {
          if (!q || match) continue;
          try { match = pick(await api.searchMusic(q, { limit: 20, product: "FB_NOTES" })); }
          catch (e) { console.error("[fca-music] FB_NOTES song_id lookup failed:", e && (e.message || e)); }
        }
        if (match) t = match;
      }
      if ((wantMode === "sticker" || wantMode === "both") && !t.raw_song_id)
        throw new Error("sendMusicSticker: no real Messenger song_id for \"" + (t.title || "") +
          "\" — sticker not sent (would render as text/wrong song)");
      let url = t && (t.audioUrl || t.progressive_download_url || t.url);
      // Sticker needs only the song_id — never block it on a
      // missing download URL (typeahead nodes for licensed tracks
      // often have none; "Chondo" live fail 2026-12-29). Audio
      // mode: re-search the SAME title for a copy carrying a URL
      // (FB_CAMERA copy usually has progressive_download) before
      // giving up; exact title only, never a different variant.
      if (!url && wantMode !== "sticker" && typeof api.searchMusic === "function") {
        try {
          const found = await api.searchMusic(
            ((t.title || "") + " " + (t.artist || "")).trim(), { limit: 20 });
          const m = (found || []).find(x => norm(x.title) === norm(t.title) &&
            (x.audioUrl || x.progressive_download_url || x.url));
          if (m) url = m.audioUrl || m.progressive_download_url || m.url;
        } catch (e) {
          console.error("[fca-music] audio URL lookup failed:", e && (e.message || e));
        }
      }
      if (!url && wantMode !== "sticker")
        throw new Error("sendMusicSticker: no playable audio URL for \"" + (t.title || "") +
          "\" — audio not sent (song exists, download unavailable, retry)");
      const title = t.title || "", artist = t.artist || "";
      const caption = artist ? title + " — " + artist : title;
      const songId = t.raw_song_id || t.songId || t.song_id || t.audio_cluster_id || t.id; // sticker/both: raw only (checked above)

      // 1) Sticker metadata message (text + music caption, as in the
      // native card's caption line). Failure here must not block audio.
      let stickerInfo = null;
      if (wantMode === "both" || wantMode === "sticker") {
        // Captured form (friend's working bot, fca-music-reaction):
        // caption body "artist - title" + musicSticker XMA dataclass.
        // Empty-body variants were rejected by the server live
        // 2026-12-28; do not change the body format.
        try {
          stickerInfo = await api.sendMessage({
            body: artist ? artist + " - " + title : title,
            musicSticker: {
              songId, title, artist,
              startTimeMs: t.startTimeMs != null ? t.startTimeMs : (t.start_time != null ? t.start_time : 0),
              explicit: Boolean(t.explicit != null ? t.explicit : t.is_explicit)
            }
          }, threadID);
          console.log("[fca-music] sticker sent (song_id=" + songId +
            ", messageID=" + (stickerInfo && stickerInfo.messageID) + ")");
        } catch (e) {
          console.error("[fca-music] native sticker send failed:", e && (e.message || e));
          throw e;
        }
        if (wantMode === "sticker") {
          const out = { messageID: stickerInfo && stickerInfo.messageID, stickerMessageID: stickerInfo && stickerInfo.messageID, threadID: String(threadID), songID: songId, title, artist, mode: "sticker" };
          if (callback) callback(null, out);
          return out;
        }
      }

      // 2) Playable audio bubble. Default: buffered download first
      // (resume + fresh agent + fresh URL, see downloadBuffer), then
      // upload retry from the same buffer. The old pipeline that
      // piped the download stream into the upload aborted whenever
      // the upload was slower than fbcdn/proxy tolerated, and its
      // retries all failed identically (live 2026-12-26).
      // options.cover === true keeps the cover-art remux path.
      let ua = null;
      try {
        const fp = require("../../utils/fingerprint");
        if (typeof fp.getIdentity === "function")
          ua = fp.getIdentity(ctx && ctx.globalOptions && ctx.globalOptions.userAgent).userAgent;
        else if (typeof fp.getDefaultUserAgent === "function") ua = fp.getDefaultUserAgent();
      } catch {}
      let info = null, mode = "audio-attachment";
      const t0 = Date.now();
      try {
        if (options.cover === true) {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fca-music-"));
          tmpFiles.push(dir);
          const rawPath = path.join(dir, "raw.bin");
          const coverUrl = t.image || t.cover || null;
          let coverPath = coverUrl ? path.join(dir, "cover.jpg") : null;
          const [ctype] = await Promise.all([
            download(url, rawPath, ua),
            coverPath ? download(coverUrl, coverPath, ua).catch(() => { coverPath = null; }) : Promise.resolve()
          ]);
          let audioPath;
          if (coverPath && fs.existsSync(coverPath) && fs.statSync(coverPath).size > 512) {
            audioPath = path.join(dir, safeName(title) + ".m4a");
            const ok = await ffmpeg(["-y", "-i", rawPath, "-i", coverPath,
              "-map", "0:a", "-map", "1:v", "-c:a", "copy", "-c:v", "mjpeg",
              "-disposition:v", "attached_pic",
              "-metadata", "title=" + title, "-metadata", "artist=" + artist,
              audioPath]);
            if (!ok || !fs.existsSync(audioPath) || fs.statSync(audioPath).size < 1024) coverPath = null;
          }
          if (!coverPath) {
            const ext = /mpeg|mp3/.test(ctype) ? ".mp3" : /ogg/.test(ctype) ? ".ogg" : ".m4a";
            audioPath = path.join(dir, safeName(title) + ext);
            fs.renameSync(rawPath, audioPath);
          }
          for (let attempt = 1; ; attempt++) {
            try {
              info = await api.sendMessage({ body: caption, attachment: fs.createReadStream(audioPath), instant: true, attachmentRequired: true }, threadID);
              if (!info || !info.messageID) throw new Error("audio upload returned no messageID");
              break;
            } catch (e) {
              if (attempt >= 6) throw e;
              console.error("[fca-music] cover audio upload attempt " + attempt + "/6 failed:", e && (e.message || e));
              await new Promise(r => setTimeout(r, 700 * attempt));
            }
          }
        } else {
          const axios = require("axios");
          const openStream = () => axios.get(url, {
            responseType: "stream", timeout: 60000,
            httpsAgent: freshAgent(), proxy: false,
            headers: downloadHeaders(ua, 0)
          });
          // Download ONCE (resumable), then retry the UPLOAD from
          // the same buffer until the audio bubble lands (fresh
          // stream per attempt; attachmentRequired means a failed
          // attempt sent nothing, so retry cannot duplicate).
          const sendRaw = async () => {
            const refreshUrl = async () => {
              if (typeof api.searchMusic !== "function") return null;
              const found = await api.searchMusic((title + " " + artist).trim(), { limit: 20 });
              const m = (found || []).find(x => norm(x.title) === norm(title) &&
                (x.audioUrl || x.progressive_download_url || x.url));
              return m ? (m.audioUrl || m.progressive_download_url || m.url) : null;
            };
            const dl0 = Date.now();
            const { buf, ctype } = await downloadBuffer(url, { ua, refreshUrl });
            console.log("[fca-music timing] download=" + (Date.now() - dl0) + "ms bytes=" + buf.length);
            const ext = /mpeg|mp3/.test(ctype) ? ".mp3" : /ogg/.test(ctype) ? ".ogg" : ".m4a";
            let lastErr = null;
            for (let attempt = 1; attempt <= 6; attempt++) {
              try {
                const { Readable } = require("stream");
                const stream = Readable.from(buf);
                stream.path = safeName(title) + ext;
                const sent = await api.sendMessage({ body: caption, attachment: stream, instant: true, attachmentRequired: true }, threadID);
                if (!sent || !sent.messageID) throw new Error("audio upload returned no messageID");
                if (attempt > 1) console.log("[fca-music] audio upload landed on retry " + attempt);
                return sent;
              } catch (e) {
                lastErr = e;
                console.error("[fca-music] audio upload attempt " + attempt + "/6 failed:", e && (e.message || e));
                if (attempt < 6) await new Promise(r => setTimeout(r, 700 * attempt));
              }
            }
            throw lastErr || new Error("music audio upload failed after retries");
          };
          // Quality first (user 2026-12-26): default sends the
          // ORIGINAL audio stream untouched — no transcode, no
          // quality loss, and no ffmpeg dependency (Render has
          // none; the old opus default sent caption-only there).
          // Buffered download, then upload (see above).
          // Transcode only when options.bitrate is explicitly
          // set, floored at 48k stereo so it never sounds bad.
          const wantTranscode = options.bitrate != null && options.fast !== false;
          let hasFfmpeg = false;
          if (wantTranscode) {
            if (module.exports._hasFfmpeg == null) {
              module.exports._hasFfmpeg = await new Promise((resolve) => {
                execFile("ffmpeg", ["-version"], { timeout: 5000 }, (err) => resolve(!err));
              });
            }
            hasFfmpeg = module.exports._hasFfmpeg;
          }
          if (!wantTranscode || !hasFfmpeg) {
            if (wantTranscode && !hasFfmpeg) console.log("[fca-music] ffmpeg missing, raw stream audio fallback");
            info = await sendRaw();
          } else {
            const resp = await openStream();
            const ctype = resp.headers["content-type"] || "";
            const len = Number(resp.headers["content-length"]);
            console.log("[fca-music timing] stream-open=" + (Date.now() - t0) + "ms size=" + (len || "?") + " ctype=" + ctype);
            // Opt-in transcode only, floored at 48k stereo 48kHz
            // so quality never sounds bad (12k/28k mono rejected
            // by user 2026-12-26). Download, transcode and upload
            // overlap; low probesize/flush so ffmpeg emits packets
            // immediately instead of buffering.
            const kbps = Math.max(48, parseInt(options.bitrate, 10) || 48);
            const { spawn } = require("child_process");
            const ff = spawn("ffmpeg", ["-v","error","-fflags","nobuffer","-probesize","32768","-analyzeduration","0","-i","pipe:0","-vn","-c:a","libopus","-b:a",kbps + "k","-ac","2","-ar","48000","-application","audio","-compression_level","0","-frame_duration","60","-flush_packets","1","-f","ogg","pipe:1"]);
            resp.data.on("error", () => { try { ff.stdin.destroy(); } catch {} });
            ff.stdin.on("error", () => {});
            resp.data.pipe(ff.stdin);
            let ffError = null, ffBytes = 0;
            ff.on("error", (e) => { ffError = e; });
            const { Transform } = require("stream");
            const stream = ff.stdout.pipe(new Transform({
              transform(chunk, enc, cb) { ffBytes += chunk.length; cb(null, chunk); }
            }));
            stream.path = safeName(title) + ".ogg";
            stream._fcaPipeline = true;
            try {
              info = await api.sendMessage({ body: caption, attachment: stream, instant: true, attachmentRequired: true }, threadID);
              if (ffError || ffBytes < 1024 || !info || !info.messageID)
                throw new Error("ffmpeg pipeline produced no audio" + (ffError ? ": " + ffError.message : ""));
            } catch (e) {
              console.error("[fca-music] ffmpeg pipeline failed, raw stream audio fallback:", e && (e.message || e));
              info = await sendRaw();
            }
          }
        }
        console.log("[fca-music timing] total=" + (Date.now() - t0) + "ms mode=" + (options.cover === true ? "cover" : "buffered"));
        if (!info || !info.messageID) throw new Error("audio attachment send returned no messageID");
      } catch (e) {
        // No external-media grey card, no caption-only text: the
        // audio upload already retried; surface the failure so the
        // command reacts ❌ instead of sending junk.
        console.error("[fca-music] audio attachment route failed after retries:", e && (e.message || e));
        throw e;
      }
      const out = { messageID: info && info.messageID, audioMessageID: info && info.messageID, stickerMessageID: stickerInfo && stickerInfo.messageID, threadID: String(threadID), songID: songId, title, artist, mode: wantMode === "both" ? "both+" + mode : mode };
      if (callback) callback(null, out);
      return out;
    } catch (e) {
      if (callback) { callback(e); return undefined; }
      throw e;
    } finally {
      for (const f of tmpFiles) { try { fs.rmSync(f, { recursive: true, force: true }); } catch {} }
    }
  };
};
