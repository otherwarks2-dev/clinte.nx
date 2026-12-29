const axios = require("axios");
const { card } = require("./assets/msgCard");

// Message effects ride on the MQTT `power_up_style` field. Names are resolved
// to the Messenger enum ids in fca/src/api/socket/sendMessage.js, so the same
// keys must stay in sync with TEXT_EFFECTS / AVATAR_EFFECTS there.
const EFFECTS = {
  hearts: { id: 1, emoji: "💕" },
  gift: { id: 2, emoji: "🎁" },
  confetti: { id: 3, emoji: "🎉" },
  fire: { id: 4, emoji: "🔥" },
  halloween: { id: 5, emoji: "🎃", seasonal: true },
  nomnom: { id: 6, emoji: "🍫" },
  newyear: { id: 7, emoji: "🎆", seasonal: true },
  // Messenger retired both Valentine styles: it accepts the ids but renders
  // "sent with <effect>" placeholder text, so they map to hearts and are kept
  // out of every auto-pick pool. halloween/newyear only animate in their season
  // and show the same placeholder otherwise.
  valentine: { id: 1, emoji: "💘", retired: true },
  antivalentine: { id: 1, emoji: "💔", retired: true },
  avatar_love: { id: 1000, emoji: "😍", avatar: true },
  avatar_angry: { id: 1001, emoji: "😡", avatar: true },
  avatar_laugh: { id: 1002, emoji: "😂", avatar: true },
  avatar_cry: { id: 1003, emoji: "😭", avatar: true }
};

const ALIASES = {
  heart: "hearts", love: "hearts", like: "hearts",
  present: "gift", box: "gift", giftbox: "gift",
  party: "confetti", celebrate: "confetti", celebration: "confetti",
  flame: "fire", hot: "fire",
  nom: "nomnom", nom_nom: "nomnom", chocolate: "nomnom",
  new_year: "newyear", newyears: "newyear", new_years: "newyear",
  valentines: "valentine", valentines_day: "valentine",
  anti_valentine: "antivalentine", anti_valentines: "antivalentine", broken_heart: "antivalentine",
  angry: "avatar_angry", laugh: "avatar_laugh", cry: "avatar_cry"
};

const TEXT_KEYS = Object.keys(EFFECTS).filter(k => !EFFECTS[k].avatar && !EFFECTS[k].retired);
const AVATAR_KEYS = Object.keys(EFFECTS).filter(k => EFFECTS[k].avatar);
const ALL_KEYS = Object.keys(EFFECTS);
const RANDOM_KEYS = ALL_KEYS.filter(k => !EFFECTS[k].retired && !EFFECTS[k].seasonal);

function normalize(raw) {
  const key = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!key) return null;
  if (EFFECTS[key]) return key;
  if (ALIASES[key]) return ALIASES[key];
  if (/^\d+$/.test(key)) {
    const id = Number(key);
    return ALL_KEYS.find(k => EFFECTS[k].id === id) || null;
  }
  return null;
}

let lastRandom = null;
function pickRandom() {
  const pool = RANDOM_KEYS.filter(k => k !== lastRandom);
  lastRandom = pool[Math.floor(Math.random() * pool.length)];
  return lastRandom;
}

// Three effects per row keeps each line inside a Messenger bubble.
function effectRows(keys, indent) {
  const rows = [];
  for (let i = 0; i < keys.length; i += 3) {
    const row = keys.slice(i, i + 3).map(k => `${EFFECTS[k].emoji} ${k}${EFFECTS[k].seasonal ? "*" : ""}`).join("  ");
    rows.push(indent + row);
  }
  return rows;
}

function usageCard(prefix) {
  return card("🎭", [
    "📝 Text",
    ...effectRows(TEXT_KEYS, "   "),
    "🧑 Avatar",
    ...effectRows(AVATAR_KEYS, "   "),
    "",
    `⚡ ${prefix}effect <name> <message>`,
    `💬 ${prefix}effect <name> (reply)`,
    `🎲 ${prefix}effect random <message>`,
    "",
    "* শুধু নিজের সিজনে দেখায়"
  ]);
}

async function streamFromReply(reply) {
  const attachments = reply && Array.isArray(reply.attachments) ? reply.attachments : [];
  const att = attachments.find(a => a && (a.url || a.playableUrl || a.downloadUrl));
  if (!att) return null;
  const url = att.url || att.playableUrl || att.downloadUrl;
  try {
    if (global.utils && typeof global.utils.getStreamFromURL === "function") {
      const stream = await global.utils.getStreamFromURL(url);
      if (stream) return stream;
    }
  } catch (err) {
    console.error("[effect.js - getStreamFromURL]", err && err.message ? err.message : err);
  }
  try {
    const res = await axios.get(url, { responseType: "stream", timeout: 30000 });
    return res.data;
  } catch (err) {
    console.error("[effect.js - axios stream]", err && err.message ? err.message : err);
    return null;
  }
}

module.exports = {
  config: {
    name: "effect",
    aliases: ["textEffect", "fx", "effact"],
    version: "1.0",
    author: "RS. RIFAT",
    countDown: 3,
    role: 0,
    description: {
      en: "Send a message with a Messenger effect (text or avatar effect)",
      vi: "Gửi tin nhắn kèm hiệu ứng Messenger"
    },
    category: "tools",
    guide: {
      en: "   {pn} <effect> <message>\n   {pn} <effect> (reply to a message)\n   {pn} random <message>\n   {pn} list",
      vi: "   {pn} <effect> <message>"
    }
  },

  onStart: async function ({ api, event, args, message, prefix }) {
    const { threadID, messageID, messageReply } = event;
    const pn = prefix || (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix) || "";
    const sub = String(args[0] || "").toLowerCase();

    if (!args.length || sub === "list" || sub === "help") {
      return message.reply(usageCard(pn));
    }

    const isRandom = sub === "random";
    const effectKey = isRandom ? pickRandom() : normalize(args[0]);
    const retired = Boolean(effectKey && EFFECTS[effectKey].retired);
    const seasonal = Boolean(effectKey && EFFECTS[effectKey].seasonal);
    const typed = args.slice(1).join(" ").trim();
    const repliedBody = messageReply && typeof messageReply.body === "string" ? messageReply.body.trim() : "";

    if (!effectKey) {
      return message.reply(card("❓", [
        `❌ Effect পাওয়া যায়নি : ${args[0]}`,
        "",
        `📋 ${pn}effect list`
      ]));
    }

    const body = typed || repliedBody;
    const attachment = await streamFromReply(messageReply);

    if (!body && !attachment) {
      return message.reply(card("ℹ️", [
        `⚡ Effect : ${effectKey}`,
        "",
        `📝 ${pn}effect ${effectKey} তোমার মেসেজ`,
        "💬 অথবা কোনো মেসেজে reply দিয়ে লিখো"
      ]));
    }

    const form = { body, textEffect: effectKey };
    if (attachment) form.attachment = attachment;

    // Effect first; if the media upload or the effect send fails, keep the
    // effect and drop the attachment, and only then fall back to plain text.
    const attempts = attachment
      ? [form, { body: body || effectKey, textEffect: effectKey }, { body: body || effectKey }]
      : [form, { body: body || effectKey }];

    let lastErr = null;
    for (const attempt of attempts) {
      try {
        await api.sendMessage(attempt, threadID, null, messageID);
        if (seasonal) {
          await message.reply(card("ℹ️", [
            `⚠️ "${effectKey}" ইফেক্টটা শুধু নিজের সিজনে animate হয়`,
            "",
            "🗓️ এখন Messenger শুধু \"sent with\" লেখা দেখাবে",
            "💕 hearts/gift/confetti/fire/nomnom সবসময় কাজ করে"
          ]));
        }
        if (retired) {
          await message.reply(card("ℹ️", [
            `⚠️ "${args[0]}" ইফেক্টটা Messenger বন্ধ করে দিয়েছে`,
            "",
            "💕 তাই hearts ইফেক্ট দিয়ে পাঠানো হলো",
            `📋 ${pn}effect list`
          ]));
        }
        return;
      } catch (err) {
        lastErr = err;
        console.error("[effect.js - send]", err && (err.error || err.message) ? (err.error || err.message) : err);
      }
    }

    return message.reply(card("⚠️", [
      "❌ মেসেজ পাঠানো যায়নি",
      `📝 ${(lastErr && (lastErr.error || lastErr.message)) || "unknown error"}`
    ]));
  }
};
