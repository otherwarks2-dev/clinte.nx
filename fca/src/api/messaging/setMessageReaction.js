"use strict";

const logger = require("../../../func/logger");
const { generateOfflineThreadingID, getCurrentTimestamp } = require("../../utils/format");

// Messenger "Facebook reactions" row (the big animated set). Captured from the
// app: they travel with reaction_style 2, and "care" is the same heart as "love"
// with reaction_style 3. A named reaction is always sent with its style — never
// followed by a plain re-send, since that is what downgraded it to the old one.
const FACEBOOK_REACTIONS = {
  like: { value: "👍", style: 2 },
  love: { value: "❤", style: 2 },
  care: { value: "❤", style: 3 },
  haha: { value: "😆", style: 2 },
  wow: { value: "😮", style: 2 },
  sad: { value: "😢", style: 2 },
  angry: { value: "😡", style: 2 }
};

function normalizeReaction(reaction) {
  if (typeof reaction !== "string") return { value: reaction, style: null };
  const key = reaction.trim().toLowerCase().replace(/^:|:$/g, "");
  if (Object.prototype.hasOwnProperty.call(FACEBOOK_REACTIONS, key)) {
    const fb = FACEBOOK_REACTIONS[key];
    return { value: fb.value, style: fb.style, name: key };
  }
  return { value: reaction, style: null };
}

module.exports = function (defaultFuncs, api, ctx) {
  function publish(finalThreadID, messageID, reactionValue, reactionStyle) {
    return new Promise((resolve, reject) => {
      if (!ctx.mqttClient) {
        return reject(new Error("MQTT client not connected"));
      }
      if (reactionValue === undefined || reactionValue === null || !messageID) {
        return reject(new Error("Missing required parameters (reaction, messageID)"));
      }
      if (typeof ctx.wsReqNumber !== "number") ctx.wsReqNumber = 0;
      if (typeof ctx.wsTaskNumber !== "number") ctx.wsTaskNumber = 0;
      const reqID = ++ctx.wsReqNumber;
      const taskID = ++ctx.wsTaskNumber;
      const taskPayload = {
        thread_key: finalThreadID,
        timestamp_ms: getCurrentTimestamp(),
        message_id: messageID,
        reaction: reactionValue,
        actor_id: ctx.userID,
        reaction_style: reactionStyle,
        sync_group: 1,
        send_attribution: 65537,
        dataclass_params: null,
        attachment_fbid: null
      };
      const task = {
        failure_count: null,
        label: "29",
        payload: JSON.stringify(taskPayload),
        queue_name: "reaction:" + messageID,
        task_id: taskID
      };
      const mqttForm = {
        app_id: "2220391788200892",
        payload: JSON.stringify({
          epoch_id: parseInt(generateOfflineThreadingID()),
          tasks: [task],
          version_id: "24585299697835063"
        }),
        request_id: reqID,
        type: 3
      };

      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.mqttClient.removeListener("message", handleResponse);
        err ? reject(err) : resolve({ success: true });
      };
      const handleResponse = (topic, message) => {
        if (topic !== "/ls_resp") return;
        let json;
        try {
          json = JSON.parse(message.toString());
        } catch {
          return;
        }
        if (String(json.request_id) !== String(reqID)) return;
        finish(null);
      };
      // A missing ack must not leave the caller hanging forever.
      const timer = setTimeout(() => finish(new Error("setMessageReaction timed out")), 15000);
      if (timer.unref) timer.unref();

      ctx.mqttClient.on("message", handleResponse);
      ctx.mqttClient.publish("/ls_req", JSON.stringify(mqttForm), { qos: 1, retain: false }, (err) => {
        if (err) {
          logger("setMessageReaction" + err, "error");
          finish(err);
        }
      });
    });
  }

  return function setMessageReaction(reaction, messageID, threadID, callback, forceCustomReaction) {
    // ✅ R S Rifat Fix: threadID is now optional (backward compatible)
    if (typeof threadID === "function") {
      forceCustomReaction = callback;
      callback = threadID;
      threadID = null;
    } else if (typeof threadID === "boolean") {
      forceCustomReaction = threadID;
      callback = undefined;
      threadID = null;
    } else if (typeof callback === "boolean") {
      forceCustomReaction = callback;
      callback = undefined;
    }
    if (threadID && typeof threadID === "object") {
      forceCustomReaction = threadID.forceCustomReaction === true || forceCustomReaction;
      threadID = threadID.threadID || null;
    }
    if (callback && typeof callback === "object") {
      forceCustomReaction = callback.forceCustomReaction === true || forceCustomReaction;
      callback = undefined;
    }
    const cb = typeof callback === "function" ? callback : undefined;
    const named = normalizeReaction(reaction);
    const reactionValue = named.value;
    const reactionStyle = forceCustomReaction ? 1 : named.style;

    // threadID না থাকলে e2ee bridge এর ম্যাপ থেকে বের করার চেষ্টা, তারপর ctx fallback
    const resolvedThreadID = threadID ||
      (api.e2ee && typeof api.e2ee.getThreadIdForMessage === "function" ? api.e2ee.getThreadIdForMessage(messageID) : null);
    const finalThreadID = resolvedThreadID || ctx.lastThreadID || "0";

    const isE2EEDM = ctx.threadTypes && ctx.threadTypes[String(finalThreadID)] === "dm" &&
      api.e2ee && typeof api.e2ee.isConnected === "function" && api.e2ee.isConnected();
    const isE2EEGroup = typeof api.e2ee?.isKnownE2EEGroup === "function" && api.e2ee.isKnownE2EEGroup(String(finalThreadID)) &&
      api.e2ee && typeof api.e2ee.isConnected === "function" && api.e2ee.isConnected();
    const isE2EEThread = isE2EEDM || isE2EEGroup;

    if (isE2EEThread) {
      // The Noise bridge only carries an emoji, so "care" arrives as a plain
      // heart inside encrypted threads — Facebook picks the style server-side.
      const e2eeResult = api.e2ee.sendReaction(String(finalThreadID), messageID, reactionValue);
      if (cb) e2eeResult.then(r => cb(null, r), e => cb(e));
      return e2eeResult;
    }

    const result = publish(finalThreadID, messageID, reactionValue, reactionStyle);

    if (cb) result.then(r => cb(null, r), e => cb(e));
    return result;
  };
};
