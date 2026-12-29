const recent = new Map();

function react(api, emoji, messageID, threadID) {
	try {
		const p = api.setMessageReaction(emoji, messageID, threadID);
		if (p && p.catch)
			p.catch(() => {});
	} catch {}
}

async function play(api, event, raw) {
	const { threadID, messageID } = event;
	let query = (raw || "").trim();
	let mode = "audio";
	const flag = query.match(/^-s(?:\s+(.*))?$/i);
	if (flag) {
		mode = "sticker";
		query = (flag[1] || "").trim();
	}
	if (!query) {
		const prefix = global.utils?.getPrefix?.(threadID) || global.GoatBot?.config?.prefix || "/";
		return api.sendMessage(`🎵 ${prefix}music <song name> = audio\n🎵 ${prefix}music -s <song name> = sticker\nExample: ${prefix}music akash`, threadID, messageID);
	}
	const key = threadID + ":" + mode + ":" + query.toLowerCase();
	const now = Date.now();
	if (now - (recent.get(key) || 0) < 5000)
		return;
	recent.set(key, now);
	react(api, "⏳", messageID, threadID);
	try {
		const t0 = Date.now();
		const tracks = await api.searchMusic(query, { limit: 20 });
		console.log("[music timing] search=" + (Date.now() - t0) + "ms query=" + query);
		if (!tracks || !tracks.length) {
			react(api, "❌", messageID, threadID);
			return api.sendMessage(`🎵 "${query}" pawa gelo na.`, threadID, messageID);
		}
		await api.sendMusicSticker(tracks[0], threadID, { mode });
		react(api, "✅", messageID, threadID);
	} catch (err) {
		console.error("[ms]", err);
		react(api, "❌", messageID, threadID);
		return api.sendMessage("🎵 Music ta pathano gelo na, abar try koro.", threadID, messageID);
	}
}

module.exports = {
	config: {
		name: "music",
		aliases: ["ms"],
		version: "1.1.0",
		author: "EryXenX",
		countDown: 5,
		role: 0,
		description: {
			en: "music: {pn} <song> audio, {pn} -s <song> sticker"
		},
		category: "media",
		guide: {
			en: "{pn} <song name>  |  {pn} -s <song name>"
		}
	},

	onStart: async function ({ api, event, args }) {
		return play(api, event, args.join(" ").trim());
	},

	onChat: async function ({ api, event }) {
		const body = (event.body || "").trim();
		const match = body.match(/^\.ms(?:\s+(.+))?$/i);
		if (!match)
			return;
		if (String(event.senderID) === String(api.getCurrentUserID()))
			return;
		return play(api, event, (match[1] || "").trim());
	}
};
