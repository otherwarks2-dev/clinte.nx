const FB_REACTIONS = ["like", "love", "care", "haha", "wow", "sad", "angry"];
const DELAY_MS = Number(process.env.FCA_AUTOREACT_DELAY_MS) || 800;

module.exports = {
config: {
name: "autoreact",
version: "5.0.0",
author: "RS Rifat",
role: 0,
category: "system",
shortDescription: "Auto react with the new Messenger reactions",
longDescription: "Reads each new message and reacts with the Facebook reaction set (like/love/care/haha/wow/sad/angry) instead of a plain emoji."
},

onStart: async function () { },

onChat: async function ({ api, event }) {
try {
const { messageID, body, senderID, threadID } = event;
if (!messageID || !body) return;
if (senderID === api.getCurrentUserID()) return;

// Commands set their own reaction; reacting on top of them was what made a
// fresh styled reaction flip back to the old one a moment later.
if (typeof global.utils?.getPrefix === "function") {
const prefix = global.utils.getPrefix(threadID);
if (prefix && body.startsWith(prefix)) return;
}
const firstWord = body.trim().split(/\s+/)[0].toLowerCase();
const registry = global.GoatBot;
if (registry && ((registry.commands && registry.commands.has(firstWord)) || (registry.aliases && registry.aliases.has(firstWord))))
return;

global.__autoReactCooldown ??= {};
if (
global.__autoReactCooldown[threadID] &&
Date.now() - global.__autoReactCooldown[threadID] < 2500
) return;

const text = body.toLowerCase();
const emojiRules = [
{ e: ["😂", "🤣", "😆", "😄", "😁"], r: "haha" },
{ e: ["😭", "😢", "🥺", "💔"], r: "sad" },
{ e: ["❤️", "💖", "💘", "😍"], r: "love" },
{ e: ["🥰", "🤗"], r: "care" },
{ e: ["😡", "🤬"], r: "angry" },
{ e: ["😮", "😱", "😲"], r: "wow" },
{ e: ["👍", "👌", "🙏"], r: "like" }
];
const textRules = [
{ k: ["haha", "lol", "moja", "xd", "hasi", "hasir", "funny"], r: "haha" },
{ k: ["sad", "kharap", "mon kharap", "cry", "dukkho", "koshto", "kanna"], r: "sad" },
{ k: ["love", "valobasi", "valobasha", "bhalobasha", "miss"], r: "love" },
{ k: ["care", "adore", "shonali", "sundor", "wish"], r: "care" },
{ k: ["rag", "angry", "rage", "raag", "khepa"], r: "angry" },
{ k: ["wow", "omg", "woww", "obak"], r: "wow" },
{ k: ["ok", "yes", "okay", "hmm", "thik", "acha", "accha"], r: "like" }
];

let react = null;
for (const rule of emojiRules) {
if (rule.e.some(x => text.includes(x))) { react = rule.r; break; }
}
if (!react) {
for (const rule of textRules) {
if (rule.k.some(x => text.includes(x))) { react = rule.r; break; }
}
}
if (!react || !FB_REACTIONS.includes(react)) return;

global.__autoReactCooldown[threadID] = Date.now();

// Human-like delay before reacting.
await new Promise(r => setTimeout(r, DELAY_MS));

api.setMessageReaction(react, messageID);
} catch (e) { }
}
};
