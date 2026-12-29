// update on 06/11/2026
// portfolio : https://rx.agi.bd

/**
 * Create by Donix-VN (R S Rifat)
 * Modified by R S Rifat
 * Don't change credit
 * Send a message using MQTT.
 * @param {string} text - The text of the message to send.
 * @param {string} threadID - The ID of the thread to send the message to.
 * @param {string} [msgReplace] - Optional. The message ID of the message to replace.
 * @param {Array<Buffer|Stream>} [attachments] - Optional. The attachments to send with the message.
 * @param {function} [callback] - Optional. The callback function to call when the message is sent.
 * @returns {Promise<object>} A promise that resolves with the bodies of the sent message.
 */

"use strict";
const log = require("../../../func/logAdapter");
const { getType } = require("../../utils/format");
const { isReadableStream } = require("../../utils/constants");
const { generateOfflineThreadingID } = require("../../utils/format");
const avatarEffect = require("../../utils/avatarEffect");

// Effects ride on the single Lightspeed `power_up_style` field (a
// `MessagePowerUp` enum id). See socket/sendMessage.js for the id table.
const TEXT_EFFECTS = {
  hearts: "1", heart: "1", love: "1", like: "1",
  gift: "2", present: "2", box: "2", giftbox: "2",
  confetti: "3", party: "3", celebrate: "3", celebration: "3",
  fire: "4", flame: "4", hot: "4",
  halloween: "5",
  nomnom: "6", nom_nom: "6", nom_nom_dash: "6", nom: "6", chocolate: "6",
  newyear: "7", newyears: "7", new_years: "7",
  valentine: "8", valentines: "8", valentines_day: "8",
  antivalentine: "9", antivalentines: "9", anti_valentine: "9", anti_valentines: "9",
  broken_heart: "9"
};
const AVATAR_EFFECTS = {
  avatar_love: "1000", avatar_heart: "1000",
  avatar_angry: "1001", avatar_anger: "1001", angry: "1001",
  avatar_laugh: "1002", laugh: "1002",
  avatar_cry: "1003", cry: "1003"
};

// Messenger retired the two Valentine styles: ids 8 and 9 are accepted by the
// server but render as "sent with <effect>" placeholder text, not an animation.
const RETIRED_EFFECTS = { 8: 1, 9: 1 };

function resolveEffect(effect) {
  if (effect === null || effect === undefined) return null;
  const str = typeof effect === "number" ? String(effect) : String(effect).trim();
  if (!str) return null;
  const key = str.toLowerCase().replace(/[\s-]+/g, "_");
  let id = null;
  if (AVATAR_EFFECTS[key]) id = Number(AVATAR_EFFECTS[key]);
  else if (TEXT_EFFECTS[key]) id = Number(TEXT_EFFECTS[key]);
  else if (/^\d+$/.test(str)) id = Number(str);
  if (id === null) return null;
  return RETIRED_EFFECTS[id] || id;
}

module.exports = function (defaultFuncs, api, ctx) {
  const uploadAttachment = require("./uploadAttachment")(defaultFuncs, api, ctx);
  const hasLinks = s => typeof s === "string" && /(https?:\/\/|www\.|t\.me\/|fb\.me\/|youtu\.be\/|facebook\.com\/|youtube\.com\/)/i.test(s);
  const emojiSizes = { small: 1, medium: 2, large: 3 };

  function extractIdsFromPayload(payload) {
    let messageID = null;
    let threadID = null;
    function walk(n) {
      if (Array.isArray(n)) {
        if (n[0] === 5 && (n[1] === "replaceOptimsiticMessage" || n[1] === "replaceOptimisticMessage")) {
          messageID = String(n[3]);
        }
        if (n[0] === 5 && n[1] === "writeCTAIdToThreadsTable") {
          const a = n[2];
          if (Array.isArray(a) && a[0] === 19) threadID = String(a[1]);
        }
        for (const x of n) walk(x);
      }
    }
    walk(payload?.step);
    return { threadID, messageID };
  }

  function publishWithAck(content, text, reqID, callback) {
    return new Promise((resolve, reject) => {
      if (!ctx.mqttClient || typeof ctx.mqttClient.on !== "function" || typeof ctx.mqttClient.publish !== "function") {
        const err = new Error("MQTT client is not initialized");
        log.error("sendMessageMqtt", err);
        callback && callback(err);
        return reject(err);
      }

      if (typeof ctx.mqttClient.setMaxListeners === "function") {
        ctx.mqttClient.setMaxListeners(0);
      }

      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        ctx.mqttClient.removeListener("message", handleRes);
      };
      const handleRes = (topic, message) => {
        if (topic !== "/ls_resp") return;
        let jsonMsg;
        try {
          jsonMsg = JSON.parse(message.toString());
          jsonMsg.payload = JSON.parse(jsonMsg.payload);
        } catch {
          return;
        }
        if (jsonMsg.request_id !== reqID) return;
        const { threadID, messageID } = extractIdsFromPayload(jsonMsg.payload);
        const bodies = { body: text || null, messageID, threadID };
        cleanup();
        callback && callback(undefined, bodies);
        resolve(bodies);
      };
      ctx.mqttClient.on("message", handleRes);
      ctx.mqttClient.publish("/ls_req", JSON.stringify(content), { qos: 0, retain: false }, err => {
        if (err) {
          cleanup();
          callback && callback(err);
          reject(err);
        }
      });
      setTimeout(() => {
        if (done) return;
        cleanup();
        const err = { error: "Timeout waiting for ACK" };
        callback && callback(err);
        reject(err);
      }, 15000);
    });
  }

  function buildMentionData(msg, baseBody) {
    if (!msg.mentions || !Array.isArray(msg.mentions) || !msg.mentions.length) return null;
    const base = typeof baseBody === "string" ? baseBody : "";
    const ids = [];
    const offsets = [];
    const lengths = [];
    const types = [];
    let cursor = 0;
    for (const m of msg.mentions) {
      const raw = String(m.tag || "");
      const name = raw.replace(/^@+/, "");
      const start = Number.isInteger(m.fromIndex) ? m.fromIndex : cursor;
      let idx = base.indexOf(raw, start);
      let adj = 0;
      if (idx === -1) {
        idx = base.indexOf(name, start);
        adj = 0;
      } else {
        adj = raw.length - name.length;
      }
      if (idx < 0) {
        idx = 0;
        adj = 0;
      }
      const off = idx + adj;
      ids.push(String(m.id || 0));
      offsets.push(off);
      lengths.push(name.length);
      types.push("p");
      cursor = off + name.length;
    }
    return {
      mention_ids: ids.join(","),
      mention_offsets: offsets.join(","),
      mention_lengths: lengths.join(","),
      mention_types: types.join(",")
    };
  }

  function coerceMsg(x) {
    if (x == null) return { body: "" };
    if (typeof x === "string") return { body: x };
    if (typeof x === "object") return x;
    return { body: String(x) };
  }

  return async function sendMessageMqtt(msg, threadID, callback, replyToMessage) {
    if (typeof threadID === "function") return threadID({ error: "Pass a threadID as a second argument." });
    if (typeof callback === "string" && !replyToMessage) {
      replyToMessage = callback;
      callback = () => { };
    }
    if (typeof callback !== "function") callback = () => { };
    if (!threadID) {
      const err = { error: "threadID is required" };
      callback(err);
      throw err;
    }

    const m = coerceMsg(msg);
    const baseBody = m.body != null ? String(m.body) : "";
    ctx.wsReqNumber = (ctx.wsReqNumber || 0) + 1;
    const reqID = ctx.wsReqNumber;
    const epoch = (BigInt(Date.now()) << 22n).toString();

    const payload0 = {
      thread_id: String(threadID),
      otid: generateOfflineThreadingID(),
      source: 2097153,
      send_type: 1,
      sync_group: 1,
      mark_thread_read: 1,
      text: baseBody === "" ? null : baseBody,
      initiating_source: 0,
      skip_url_preview_gen: 1,
      text_has_links: hasLinks(baseBody) ? 1 : 0,
      multitab_env: 0,
      metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
    };

    const mentionData = buildMentionData(m, baseBody);
    if (mentionData) payload0.mention_data = mentionData;

    if (m.sticker) {
      payload0.send_type = 2;
      payload0.sticker_id = m.sticker;
    }

    if (m.emoji) {
      const size = !isNaN(m.emojiSize) ? Number(m.emojiSize) : emojiSizes[m.emojiSize || "small"] || 1;
      payload0.send_type = 1;
      payload0.text = m.emoji;
      payload0.hot_emoji_size = Math.min(3, Math.max(1, size));
    }

    if (m.location && m.location.latitude != null && m.location.longitude != null) {
      payload0.send_type = 1;
      payload0.location_data = {
        coordinates: { latitude: m.location.latitude, longitude: m.location.longitude },
        is_current_location: !!m.location.current,
        is_live_location: !!m.location.live
      };
    }

    if (replyToMessage) {
      payload0.reply_metadata = { reply_source_id: replyToMessage, reply_source_type: 1, reply_type: 0 };
    }

    const effectValue = resolveEffect(m.textEffect != null ? m.textEffect : m.power_up_style);
    if (effectValue !== null) {
      payload0.power_up_style = effectValue;
    }

    const effectPick = avatarEffect.pickEffect(m);
    if (avatarEffect.isAvatarEffect(effectPick) && !m.attachment) {
      try {
        const effectUpload = avatarEffect.buildAvatarEffectUpload(effectPick);
        if (effectUpload) {
          const uploaded = await uploadAttachment([effectUpload]);
          if (uploaded && uploaded.length) {
            const key = Object.keys(uploaded[0])[0];
            payload0.send_type = 3;
            if (payload0.text === "") payload0.text = null;
            payload0.attachment_fbids = [String(uploaded[0][key])];
          }
        }
      } catch (effectErr) {
        log.error("avatarEffect", effectErr);
      }
    }

    if (m.attachment) {
      payload0.send_type = 3;
      if (payload0.text === "") payload0.text = null;
      payload0.attachment_fbids = [];
      let list = m.attachment;
      if (getType(list) !== "Array") list = [list];
      const idsFromPairs = [];
      const streams = [];
      for (const it of list) {
        if (Array.isArray(it) && typeof it[0] === "string") {
          idsFromPairs.push(String(it[1]));
        } else if (isReadableStream(it)) {
          streams.push(it);
        }
      }
      if (idsFromPairs.length) payload0.attachment_fbids.push(...idsFromPairs);
      if (streams.length) {
        try {
          const files = await uploadAttachment(streams);
          for (const file of files) {
            const id = file.video_id || file.image_id || file.audio_id || file.file_id || file.gif_id || file.fbid || file.id || file.upload_id;
            if (id) payload0.attachment_fbids.push(String(id));
          }
        } catch (err) {
          log.error("uploadAttachment", err);
          callback(err);
          throw err;
        }
      }
    }

    // Messenger music sticker (same native shape as
    // socket/sendMessage.js and @eryxenxdev/fca-v2, live-verified
    // 2026-12-25/26): send_type 2, text null, MusicPicker
    // navigation_chain, dataclass_params IS_NOT_DIALTONE. Send_type 1
    // + caption text rendered as plain text, no card (live
    // 2026-12-28). This sender is normally shadowed by the socket
    // override, but if that override ever fails to load, the sticker
    // must not silently drop here either.
    if (m.musicSticker && typeof m.musicSticker === "object") {
      const ms = m.musicSticker;
      payload0.source = 65537;
      payload0.initiating_source = 1;
      if (!ms.legacy) {
        payload0.send_type = 2;
        payload0.text = null;
        payload0.text_has_links = 0;
      }
      payload0.metadata_dataclass = JSON.stringify({
        xma_music_sticker_message_metadata: {
          song_id: String(ms.songId || ms.song_id || ""),
          start_time: String(ms.startTimeMs != null ? ms.startTimeMs : (ms.start_time != null ? ms.start_time : 0)),
          song_title: String(ms.title || ms.song_title || ""),
          song_subtitle: String(ms.subtitle || ms.artist || ms.song_subtitle || ""),
          is_explicit: Boolean(ms.explicit != null ? ms.explicit : ms.is_explicit)
        }
      });
      if (!ms.legacy) {
        payload0.navigation_chain = "MusicPickerBottomSheetFragment";
        payload0.dataclass_params = JSON.stringify({
          logging_metadata: { feature_tags: ["IS_NOT_DIALTONE"] }
        });
        delete payload0.logging_metadata;
      } else {
        payload0.logging_metadata = {
          feature_tags: ["IS_NOT_DIALTONE"],
          last_answered_call_ms: "0",
          last_thread_activity_ms: String(Date.now())
        };
      }
    }
    if (m.metadataDataclass && typeof m.metadataDataclass === "object" && !m.musicSticker) {
      payload0.metadata_dataclass = JSON.stringify(Object.assign(
        { media_accessibility_metadata: { alt_text: null } },
        m.metadataDataclass
      ));
    }

    if (m.musicCardUrl) {
      payload0.send_type = 6;
      payload0.source = 2097153;
      payload0.initiating_source = 0;
      payload0.url = String(m.musicCardUrl);
      payload0.metadata_dataclass = JSON.stringify({ media_accessibility_metadata: { alt_text: null } });
      delete payload0.logging_metadata;
    }

    if (m.musicSticker) {
      console.log("[fca-music] payload0 (messaging) " + JSON.stringify(payload0));
    }
    const content = {
      app_id: "2220391788200892",
      payload: {
        tasks: [
          {
            label: "46",
            payload: payload0,
            queue_name: String(threadID),
            task_id: (ctx.wsTaskNumber = (ctx.wsTaskNumber || 0) + 1),
            failure_count: null
          },
          {
            label: "21",
            payload: {
              thread_id: String(threadID),
              last_read_watermark_ts: Date.now(),
              sync_group: 1
            },
            queue_name: String(threadID),
            task_id: (ctx.wsTaskNumber = (ctx.wsTaskNumber || 0) + 1),
            failure_count: null
          }
        ],
        epoch_id: epoch,
        version_id: "24804310205905615",
        data_trace_id: "#" + Buffer.from(String(Math.random())).toString("base64").replace(/=+$/g, "")
      },
      request_id: reqID,
      type: 3
    };
    content.payload.tasks.forEach(t => (t.payload = JSON.stringify(t.payload)));
    content.payload = JSON.stringify(content.payload);
    return publishWithAck(content, baseBody, reqID, callback);
  };
};
