const NAMED = ["like", "love", "care", "haha", "wow", "sad", "angry"];

module.exports = {
config: {
name: "react",
aliases: ["reaction"],
version: "1.0.0",
author: "RS Rifat",
countDown: 2,
role: 0,
shortDescription: "React to a message with the Messenger reaction set",
longDescription: "Reacts to the replied message (or the command itself) using the animated Facebook reactions: like, love, care, haha, wow, sad, angry — or any emoji.",
category: "system",
guide: {
en: "   {pn} <like|love|care|haha|wow|sad|angry|emoji> (reply to a message)\n   {pn} care"
}
},

langs: {
en: {
guide: "React usage: {pn} <like|love|care|haha|wow|sad|angry|emoji>",
failed: "❌ | React korte parlam na: %1"
}
},

onStart: async function ({ api, event, args, message, getLang }) {
const { threadID, messageID } = event;
const input = (args[0] || "").trim();
if (!input) return message.reply(getLang("guide"));

const target = event.messageReply && event.messageReply.messageID
? event.messageReply.messageID
: messageID;
const reaction = NAMED.includes(input.toLowerCase()) ? input.toLowerCase() : input;

try {
await api.setMessageReaction(reaction, target, threadID);
} catch (err) {
return message.reply(getLang("failed", err && (err.error || err.message) || err));
}
}
};
