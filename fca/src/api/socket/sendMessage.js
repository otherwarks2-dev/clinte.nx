// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

var utils = require("../../utils/nexca-utils");
var logger = require("../../utils/nexca-logger");
var { globalAntiSuspension } = require("../../utils/antiSuspension");
var avatarEffect = require("../../utils/avatarEffect");

var ALLOWED = {
    attachment: true, url: true, sticker: true, emoji: true,
    emojiSize: true, body: true, mentions: true, location: true,
    replyToMessage: true, forwardAttachmentIds: true,
    textEffect: true, power_up_style: true,
    musicSticker: true, metadataDataclass: true, musicCardUrl: true,
    // accepted for compatibility with callers that tune the upload path;
    // this sender always uploads first and never falls back to caption-only text
    instant: true, attachmentRequired: true
};

var EMOJI_SIZES = { small: 1, medium: 2, large: 3 };

// Effects travel as the single Lightspeed `power_up_style` task field, whose
// value is a `MessagePowerUp` enum id. Facebook's payload has no
// `text_effect_id` field — one by that name is silently ignored server-side,
// which is why effects used to arrive as plain text. Ids mirror the Messenger
// web bundle (LOVE=1, GIFT_WRAP=2, CELEBRATION=3, FIRE=4, HALLOWEEN=5,
// NOM_NOM_DASH=6, NEW_YEARS=7, VALENTINES_DAY=8, ANTI_VALENTINES=9,
// AVATAR_LOVE=1000 … AVATAR_CRY=1003).
var TEXT_EFFECTS = {
    hearts: "1", heart: "1", love: "1", like: "1",
    gift: "2", present: "2", box: "2", giftbox: "2",
    confetti: "3", party: "3", celebrate: "3", celebration: "3",
    fire: "4", flame: "4", hot: "4",
    halloween: "5",
    nomnom: "6", nom_nom: "6", nom_nom_dash: "6", nom: "6", chocolate: "6",
    newyear: "7", newyears: "7", new_year: "7", new_years: "7",
    valentine: "8", valentines: "8", valentines_day: "8",
    antivalentine: "9", antivalentines: "9", anti_valentine: "9", anti_valentines: "9",
    broken_heart: "9"
};

var AVATAR_EFFECTS = {
    avatar_love: "1000", avatar_heart: "1000",
    avatar_angry: "1001", avatar_anger: "1001", angry: "1001",
    avatar_laugh: "1002", laugh: "1002",
    avatar_cry: "1003", cry: "1003"
};

var EFFECT_KEYS = ["textEffect", "power_up_style"];

function pickEffect(msg) {
    if (!msg) return undefined;
    for (var i = 0; i < EFFECT_KEYS.length; i++) {
        var v = msg[EFFECT_KEYS[i]];
        if (v !== undefined && v !== null && v !== "") return v;
    }
    return undefined;
}

// `power_up_style` is an int64 enum: the web client serialises it as a JSON
// number and Messenger.TS assigns the numeric value. A quoted string ("1000")
// is ignored server-side, so always coerce to Number.
// Messenger retired the two Valentine styles: the server still accepts ids 8
// and 9 but renders "sent with <effect>" placeholder text instead of the
// animation, so they are remapped to the hearts style that still renders.
var RETIRED_EFFECTS = { 8: 1, 9: 1 };

function resolveEffect(effect) {
    if (effect === null || effect === undefined) return null;
    var str = typeof effect === "number" ? String(effect) : String(effect).trim();
    if (!str) return null;
    // Accept "New Year", "new-year" and "new_year" alike.
    var key = str.toLowerCase().replace(/[\s-]+/g, "_");
    var id;
    if (AVATAR_EFFECTS[key]) id = Number(AVATAR_EFFECTS[key]);
    else if (TEXT_EFFECTS[key]) id = Number(TEXT_EFFECTS[key]);
    else if (/^\d+$/.test(str)) id = Number(str);
    else return null;

    if (RETIRED_EFFECTS[id]) {
        logger.warn("sendMessage", "effect " + id + " is retired by Messenger, using hearts instead");
        return RETIRED_EFFECTS[id];
    }
    return id;
}

function toEmojiSize(size) {
    if (typeof size === "number" && !isNaN(size)) return Math.min(3, Math.max(1, size));
    if (typeof size === "string" && size in EMOJI_SIZES) return EMOJI_SIZES[size];
    return 1;
}

function hasLinks(text) {
    return /(https?:\/\/|www\.|t\.me\/|fb\.me\/|youtu\.be\/|facebook\.com\/|youtube\.com\/)/i.test(text);
}

function buildMentionData(msg, baseBody) {
    if (!Array.isArray(msg.mentions) || !msg.mentions.length) return null;
    var ids = [], offsets = [], lengths = [], types = [];
    for (var i = 0; i < msg.mentions.length; i++) {
        var mention = msg.mentions[i];
        // Ensure tag always has @ prefix — Facebook counts @ in both offset and length
        var tag = String(mention.tag || "");
        if (tag && !tag.startsWith("@")) tag = "@" + tag;
        var fromIndex = Number.isInteger(mention.fromIndex) ? mention.fromIndex : 0;
        var offset = baseBody.indexOf(tag, fromIndex);
        if (offset === -1) {
            // Fallback: search for bare name without @
            offset = baseBody.indexOf(tag.slice(1), fromIndex);
        }
        if (offset < 0) offset = 0;
        ids.push(String(mention.id || 0));
        offsets.push(offset);
        lengths.push(tag.length);   // includes @ — matches Facebook's expectation
        types.push("p");
    }
    return {
        mention_ids: ids.join(","),
        mention_offsets: offsets.join(","),
        mention_lengths: lengths.join(","),
        mention_types: types.join(",")
    };
}

function extractIdsFromPayload(payload) {
    var messageID = null, threadID = null, error = null;
    function walk(node) {
        if (typeof node === "string") {
            // XMA / music-sticker acks may carry the id only as a bare
            // "mid...." string, with no replaceOptimisticMessage step.
            if (!messageID && /^mid\./.test(node)) messageID = node;
            return;
        }
        if (!Array.isArray(node)) {
            if (node && typeof node === "object") {
                for (var k of Object.keys(node)) walk(node[k]);
            }
            return;
        }
        if (node[0] === 5 && (node[1] === "replaceOptimsiticMessage" || node[1] === "replaceOptimisticMessage")) {
            messageID = String(node[3]);
        }
        if (node[0] === 5 && node[1] === "markOptimisticMessageFailed" && !error) {
            // Server rejected the task (e.g. bad XMA dataclass). Without
            // this the ack resolved as success with a null messageID:
            // green tick in chat, no sticker.
            error = String(node[3] || "Message could not be sent");
        }
        if (node[0] === 5 && node[1] === "writeCTAIdToThreadsTable") {
            var candidate = node[2];
            if (Array.isArray(candidate) && candidate[0] === 19) threadID = String(candidate[1]);
        }
        for (var i = 0; i < node.length; i++) walk(node[i]);
    }
    try { walk(payload && payload.step); } catch (_) { }
    return { threadID, messageID, error };
}

function waitForMqttConnection(ctx, timeout) {
    timeout = timeout || 15000;
    // Re-read ctx.mqttClient while waiting: a reconnect REPLACES the
    // client object, so publishing on the instance captured at call
    // time can wait on a dead client forever.
    return new Promise((resolve, reject) => {
        var deadline = Date.now() + timeout;
        var poll = () => {
            var client = (ctx && ctx.mqttClient) || global.mqttClient;
            if (client && client.connected) return resolve(client);
            if (Date.now() >= deadline) {
                return reject(new Error("MQTT connection timed out after " + timeout + "ms"));
            }
            setTimeout(poll, 250);
        };
        poll();
    });
}

function publishLsRequestWithAck(mqttClient, content, requestId, timeout) {
    timeout = timeout || 15000;
    return new Promise((resolve, reject) => {
        var timer = setTimeout(() => {
            mqttClient.removeListener('message', onMessage);
            reject(new Error('MQTT sendMessage timed out after ' + timeout + 'ms'));
        }, timeout);

        function onMessage(topic, message) {
            if (topic !== '/ls_resp') return;
            try {
                var data = JSON.parse(message.toString());
                if (String(data.request_id) === String(requestId)) {
                    clearTimeout(timer);
                    mqttClient.removeListener('message', onMessage);
                    var payload = data.payload ? JSON.parse(data.payload) : {};
                    var extracted = extractIdsFromPayload(payload);
                    // An ack without a message id means Facebook rejected the
                    // task; reporting that as success showed a green tick and
                    // no message in chat.
                    if (!extracted.messageID && extracted.error) {
                        reject(new Error('sendMessage rejected: ' + extracted.error));
                        return;
                    }
                    if (!extracted.messageID && payload && payload.error) {
                        reject(new Error('sendMessage rejected: ' + JSON.stringify(payload.error).slice(0, 300)));
                        return;
                    }
                    resolve({ threadID: extracted.threadID, messageID: extracted.messageID });
                }
            } catch (_) { }
        }

        mqttClient.on('message', onMessage);
        mqttClient.publish('/ls_req', JSON.stringify(content), { qos: 1 }, err => {
            if (err) {
                clearTimeout(timer);
                mqttClient.removeListener('message', onMessage);
                reject(err);
            }
        });
    });
}

module.exports = function (defaultFuncs, api, ctx) {
    var uploadAttachmentFn = require('../messaging/uploadAttachment')(defaultFuncs, api, ctx);

    async function uploadAttachments(attachments) {
        if (!Array.isArray(attachments)) attachments = [attachments];
        return uploadAttachmentFn(attachments);
    }

    async function sendViaMqtt(msg, threadID, replyToMessage) {
        var mqttClient = await waitForMqttConnection(ctx, 15000);

        var baseBody = msg.body != null ? String(msg.body) : "";
        // Monotonic ids like the real client (and @eryxenxdev/fca-v2):
        // random request ids collided under burst, and a fixed
        // task_id 400/401 on every send lets the server dedupe or
        // reject later tasks in the same queue.
        ctx.wsReqNumber = (ctx.wsReqNumber || 0) + 1;
        var requestId = ctx.wsReqNumber;
        var epoch = (BigInt(Date.now()) << 22n).toString();

        var payload0 = {
            thread_id: String(threadID),
            otid: utils.generateOfflineThreadingID(),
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

        var mentionData = buildMentionData(msg, baseBody);
        if (mentionData) payload0.mention_data = mentionData;

        if (msg.sticker) { payload0.send_type = 2; payload0.sticker_id = msg.sticker; }
        if (msg.emoji) { payload0.send_type = 1; payload0.text = msg.emoji; payload0.hot_emoji_size = toEmojiSize(msg.emojiSize); }

        if (msg.location && msg.location.latitude != null && msg.location.longitude != null) {
            payload0.send_type = 1;
            payload0.location_data = {
                coordinates: { latitude: msg.location.latitude, longitude: msg.location.longitude },
                is_current_location: Boolean(msg.location.current),
                is_live_location: Boolean(msg.location.live)
            };
        }

        var effectiveReplyTo = replyToMessage || msg.replyToMessage;
        if (effectiveReplyTo) {
            payload0.reply_metadata = {
                reply_source_id: effectiveReplyTo,
                reply_source_type: 1,
                reply_type: 0
            };
        }

        // Effects ride on `power_up_style`. Avatar effects additionally need an
        // animated image on the same message, so build+upload the effect GIF
        // unless the caller supplied their own attachment. If that upload
        // fails we still send with power_up_style rather than drop the send.
        var resolvedEffect = resolveEffect(pickEffect(msg));
        if (resolvedEffect !== null) {
            payload0.power_up_style = resolvedEffect;
        }

        var effectVal = avatarEffect.pickEffect(msg);
        if (avatarEffect.isAvatarEffect(effectVal) && !msg.attachment) {
            try {
                var effectUpload = avatarEffect.buildAvatarEffectUpload(effectVal);
                if (effectUpload) {
                    var uploadedEffect = await uploadAttachments([effectUpload]);
                    if (uploadedEffect && uploadedEffect.length) {
                        var effectKey = Object.keys(uploadedEffect[0])[0];
                        payload0.send_type = 3;
                        if (payload0.text === "") payload0.text = null;
                        payload0.attachment_fbids = [String(uploadedEffect[0][effectKey])];
                    }
                }
            } catch (effectErr) {
                logger.warn("sendMessage", "avatar effect GIF attach failed: " + (effectErr && effectErr.message ? effectErr.message : effectErr));
            }
        }

        if (msg.attachment) {
            payload0.send_type = 3;
            if (payload0.text === "") payload0.text = null;
            payload0.attachment_fbids = [];
            var list = Array.isArray(msg.attachment) ? msg.attachment : [msg.attachment];
            var preuploaded = [], toUpload = [];
            for (var item of list) {
                if (Array.isArray(item) && item.length >= 2 && typeof item[0] === "string") {
                    preuploaded.push(String(item[1]));
                } else if (utils.isReadableStream(item)) {
                    toUpload.push(item);
                }
            }
            if (preuploaded.length) payload0.attachment_fbids = payload0.attachment_fbids.concat(preuploaded);
            if (msg.forwardAttachmentIds && msg.forwardAttachmentIds.length) {
                payload0.attachment_fbids = payload0.attachment_fbids.concat(msg.forwardAttachmentIds.map(String));
            }

            if (toUpload.length) {
                var uploaded = await uploadAttachments(toUpload);
                for (var u of uploaded) {
                    if (!u) continue;
                    var fbid = u.image_id || u.video_id || u.audio_id || u.file_id || u.sticker_id || u.gif_id;
                    if (!fbid) {
                        var firstKey = Object.keys(u).find(function(k) { return u[k] && /^\d+$/.test(String(u[k])); });
                        if (firstKey) fbid = u[firstKey];
                    }
                    if (fbid) payload0.attachment_fbids.push(String(fbid));
                }
            }
            if (!payload0.attachment_fbids.length) delete payload0.attachment_fbids;
        }

        // Messenger music sticker: native shape live-verified in
        // @eryxenxdev/fca-v2 (2026-12-25/26): send_type 2 (sticker),
        // text null, MusicPicker navigation_chain, dataclass_params
        // logging IS_NOT_DIALTONE. The previous shape here (send_type 1
        // + caption text + top-level logging_metadata, no
        // navigation_chain) rendered as plain "artist - title" text
        // with no card (live 2026-12-28, *ms -s akash). The caption
        // body the caller passes must NOT reach the payload.
        if (msg.musicSticker && typeof msg.musicSticker === 'object') {
            var ms = msg.musicSticker;
            payload0.source = 65537;
            payload0.initiating_source = 1;
            if (!ms.legacy) {
                payload0.send_type = 2;
                payload0.text = null;
                payload0.text_has_links = 0;
            }
            var startMs = ms.startTimeMs != null ? ms.startTimeMs : (ms.start_time != null ? ms.start_time : 0);
            var explicitVal = ms.explicit != null ? ms.explicit : ms.is_explicit;
            var xma = {
                song_id: String(ms.songId || ms.song_id || ''),
                start_time: ms.numeric ? Number(startMs) || 0 : String(startMs),
                song_title: String(ms.title || ms.song_title || ''),
                song_subtitle: String(ms.subtitle || ms.artist || ms.song_subtitle || ''),
                is_explicit: ms.numeric ? (explicitVal ? 1 : 0) : Boolean(explicitVal)
            };
            if (ms.contentType) xma.content_type = 3046;
            payload0.metadata_dataclass = JSON.stringify(ms.mergeAccessibility
                ? { media_accessibility_metadata: { alt_text: null }, xma_music_sticker_message_metadata: xma }
                : { xma_music_sticker_message_metadata: xma });
            if (ms.stickerType) {
                payload0.send_type = 2;
                payload0.sticker_id = String(ms.songId || ms.song_id || '');
            }
            if (!ms.legacy) {
                payload0.navigation_chain = 'MusicPickerBottomSheetFragment';
                payload0.dataclass_params = JSON.stringify({
                    logging_metadata: { feature_tags: ['IS_NOT_DIALTONE'] }
                });
                delete payload0.logging_metadata;
            } else if (!ms.noLogging) {
                payload0.logging_metadata = {
                    feature_tags: ['IS_NOT_DIALTONE'],
                    last_answered_call_ms: '0',
                    last_thread_activity_ms: String(Date.now())
                };
            }
        }

        // Playable music card fallback (fca-nx captured form): Lightspeed
        // label-46 task, send_type 6, audio URL in `url`, caption in
        // `text`. Used when the server rejects the XMA sticker task
        // with "Couldn't send" (seen live 2026-12-28).
        if (msg.musicCardUrl) {
            payload0.send_type = 6;
            payload0.source = 2097153;
            payload0.initiating_source = 0;
            payload0.url = String(msg.musicCardUrl);
            payload0.metadata_dataclass = JSON.stringify({ media_accessibility_metadata: { alt_text: null } });
            delete payload0.logging_metadata;
        }

        // Generic metadata dataclass (ported from @eryxenxdev/fca-v2):
        // ALLOWED already accepted msg.metadataDataclass, but the payload
        // builder dropped it, so only the music-sticker dataclass above
        // ever reached the server.
        if (msg.metadataDataclass && typeof msg.metadataDataclass === 'object' && !msg.musicSticker) {
            payload0.metadata_dataclass = JSON.stringify(Object.assign(
                { media_accessibility_metadata: { alt_text: null } },
                msg.metadataDataclass
            ));
        }

        if (msg.musicSticker) {
            console.log('[fca-music] payload0 ' + JSON.stringify(payload0));
        }
        var tasks = [
            {
                label: '46',
                payload: JSON.stringify(payload0),
                queue_name: String(threadID),
                task_id: (ctx.wsTaskNumber = (ctx.wsTaskNumber || 0) + 1),
                failure_count: null
            },
            {
                label: '21',
                payload: JSON.stringify({
                    thread_id: String(threadID),
                    last_read_watermark_ts: Date.now(),
                    sync_group: 1
                }),
                queue_name: String(threadID),
                task_id: (ctx.wsTaskNumber = (ctx.wsTaskNumber || 0) + 1),
                failure_count: null
            }
        ];

        var content = {
            app_id: '2220391788200892',
            payload: JSON.stringify({
                tasks: tasks,
                epoch_id: epoch,
                version_id: '24804310205905615',
                data_trace_id: '#' + Buffer.from(String(Math.random())).toString('base64').replace(/=+$/, '')
            }),
            request_id: requestId,
            type: 3
        };

        return publishLsRequestWithAck(mqttClient, content, requestId, 15000);
    }

    return async function sendMessage(msg, threadID, callback, replyToMessage, isSingleUser) {
        if (typeof msg === "string") msg = { body: msg };
        if (typeof callback !== "function") { callback = null; }

        var resolve, reject;
        var promise = new Promise((res, rej) => { resolve = res; reject = rej; });

        for (var key in msg) {
            if (!ALLOWED[key]) {
                var err = { error: "sendMessage: Unknown property '" + key + "'" };
                if (callback) callback(err);
                else reject(err);
                return promise;
            }
        }

        // Auto-detect isSingleUser from ctx.threadTypes if not explicitly provided.
        // parseDelta in listenMqtt.js populates ctx.threadTypes[senderID] = 'dm' | 'group'
        if (isSingleUser === undefined) {
            var _tid = String(threadID);
            if (ctx.threadTypes && ctx.threadTypes[_tid])
                isSingleUser = ctx.threadTypes[_tid] === 'dm';
            else if (_tid.includes('@') && !_tid.includes('g.us') && !_tid.includes('.g.'))
                // Uncached E2EE thread (e.g. first reply after a restart). A
                // non-group JID is a DM; without this the reply goes over MQTT
                // and Facebook drops it inside an encrypted thread.
                isSingleUser = true;
            else
                isSingleUser = false;
        }

        // Rate-limit / pace outbound sends so the bot never floods a thread
        // (protects against spam loops and send errors). Opt-out via
        // globalOptions.antiBan === false; on by default. This never throws
        // in normal operation (it only adds delay), the try/catch is
        // defensive so a bug in here can never block a real send.
        if (!ctx.globalOptions || ctx.globalOptions.antiBan !== false) {
            try {
                await globalAntiSuspension.prepareBeforeMessage(threadID, msg.body || "");
            } catch (err) {
                logger.warn("AntiSuspension", "prepareBeforeMessage error: " + (err && err.message ? err.message : err));
            }
        }

        // DM sends on E2EE threads — skip MQTT entirely, always.
        // Facebook does not deliver plaintext MQTT bodies into an E2EE (Signal Protocol)
        // thread — this applies to TEXT replies just as much as attachments. Previously
        // only attachment sends were routed through the E2EE bridge, so every plain-text
        // bot reply inside an E2EE DM silently vanished (sent over MQTT, never delivered).
        // Now: if the DM is E2EE-connected, ALL sends (text or attachment) go through the
        // Noise WebSocket / Signal Protocol bridge. Only non-E2EE DM attachments fall back
        // to OldMessage; everything else falls through to the normal MQTT path below.
        var e2eeConnected = !!(api.e2ee && typeof api.e2ee.isConnected === "function" && api.e2ee.isConnected());
        var knownE2EEThread = !!(api.e2ee && typeof api.e2ee.isKnownE2EEThread === "function" &&
            api.e2ee.isKnownE2EEThread(String(threadID)));
        var knownE2EEGroup = !!(api.e2ee && typeof api.e2ee.isKnownE2EEGroup === "function" &&
            api.e2ee.isKnownE2EEGroup(String(threadID)));
        // A thread we have actually received E2EE messages from is E2EE,
        // whatever isSingleUser detection guessed (uncached group threads
        // used to fall through to MQTT and vanish inside the encrypted
        // thread). Known-thread evidence beats the DM/group guess.
        var useE2EE = e2eeConnected && (isSingleUser || knownE2EEThread || knownE2EEGroup);
        if (knownE2EEThread || knownE2EEGroup) {
            logger.info("sendMessage", "[e2ee-route] thread=" + threadID + " single=" + !!isSingleUser +
                " knownThread=" + knownE2EEThread + " knownGroup=" + knownE2EEGroup +
                " connected=" + e2eeConnected + " via=" + (useE2EE ? "e2ee-bridge" : "mqtt-fallback"));
            if (!e2eeConnected && typeof api.connectE2EE === "function") {
                // Bridge down on a known E2EE thread: kick a reconnect now
                // instead of silently sending plaintext into an encrypted
                // thread. Fire-and-forget; the send below still falls back
                // so this reply is not held hostage to the handshake.
                logger.error("sendMessage", "[e2ee-route] E2EE bridge disconnected for known E2EE thread " +
                    threadID + " — triggering reconnect, this reply may not deliver");
                Promise.resolve(api.connectE2EE()).catch(function (e) {
                    logger.error("sendMessage", "[e2ee-route] reconnect failed: " + (e && e.message ? e.message : e));
                });
            }
        }

        // Music stickers / metadata dataclasses must NOT go through the
        // E2EE bridge: it only forwards body text + attachments, so a
        // { body: "", musicSticker } send arrived there as an empty text
        // message and the sticker silently vanished (audio worked
        // because attachments ARE forwarded). The XMA card only exists
        // on the Lightspeed MQTT task below, same as @eryxenxdev/fca-v2.
        if (useE2EE && (msg.musicSticker || msg.metadataDataclass || msg.musicCardUrl)) {
            logger.warn("sendMessage", "music sticker/metadata dataclass: bypassing E2EE bridge, sending via MQTT");
            useE2EE = false;
        }

        if (useE2EE) {
            try {
                var e2eeResult = await api.e2ee.sendMessage(String(threadID), msg, replyToMessage);
                var wrapped = e2eeResult && e2eeResult.messageId
                    ? { threadID: String(threadID), messageID: String(e2eeResult.messageId) }
                    : e2eeResult;
                if (callback) callback(null, wrapped);
                else resolve(wrapped);
            } catch (e2eeErr) {
                globalAntiSuspension.checkAccountHealth(e2eeErr);
                logger.error("sendMessage", "E2EE send failed, retrying over MQTT/OldMessage: " + (e2eeErr.message || e2eeErr));
                // A dead Noise socket used to swallow every reply, which looked
                // exactly like "commands do not work in inbox". Try the other
                // transports before giving up so the answer still gets out.
                try {
                    var mqttFallback = await sendViaMqtt(msg, threadID, replyToMessage);
                    if (callback) callback(null, mqttFallback);
                    else resolve(mqttFallback);
                } catch (mqttErr) {
                    logger.warn("sendMessage", "MQTT fallback failed: " + (mqttErr.message || mqttErr));
                    try {
                        var omFallback = await new Promise((res3, rej3) => {
                            api.OldMessage(msg, threadID, (err3, data3) => err3 ? rej3(err3) : res3(data3), replyToMessage, true);
                        });
                        if (callback) callback(null, omFallback);
                        else resolve(omFallback);
                    } catch (omErr) {
                        logger.error("sendMessage", "OldMessage fallback failed: " + (omErr.error || omErr.message || omErr));
                        if (callback) callback(e2eeErr);
                        else reject(e2eeErr);
                    }
                }
            }
            return promise;
        }

        if (isSingleUser && msg.attachment) {
            // Non-E2EE DM with attachment.
            // /messaging/send/ with other_user_fbid routing works for plain DMs.
            try {
                var omResult = await new Promise((res2, rej2) => {
                    api.OldMessage(msg, threadID, (err2, data2) => err2 ? rej2(err2) : res2(data2), replyToMessage, true);
                });
                if (callback) callback(null, omResult);
                else resolve(omResult);
            } catch (omErr) {
                globalAntiSuspension.checkAccountHealth(omErr);
                logger.error("sendMessage", "DM attachment via OldMessage failed: " + (omErr.error || omErr.message || omErr));
                if (callback) callback(omErr);
                else reject(omErr);
            }
            return promise;
        }

        try {
            var result = await sendViaMqtt(msg, threadID, replyToMessage);
            if (callback) callback(null, result);
            else resolve(result);
        } catch (mqttErr) {
            // /messaging/send/ has no field for an XMA dataclass: falling back
            // would post an empty bubble and hide the real failure.
            if (msg.musicSticker || msg.metadataDataclass || msg.musicCardUrl) {
                globalAntiSuspension.checkAccountHealth(mqttErr);
                if (callback) callback(mqttErr);
                else reject(mqttErr);
                return promise;
            }
            logger.warn("sendMessage", "MQTT failed, falling back to OldMessage: " + (mqttErr.message || mqttErr));
            try {
                var fbResult = await new Promise((res2, rej2) => {
                    api.OldMessage(msg, threadID, (err2, data2) => err2 ? rej2(err2) : res2(data2), replyToMessage, isSingleUser);
                });
                if (callback) callback(null, fbResult);
                else resolve(fbResult);
            } catch (fbErr) {
                globalAntiSuspension.checkAccountHealth(fbErr);
                logger.error("sendMessage", fbErr.error || fbErr.message || fbErr);
                if (callback) callback(fbErr);
                else reject(fbErr);
            }
        }

        return promise;
    };
};