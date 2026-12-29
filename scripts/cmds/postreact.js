// update on 06/11/2026
// portfolio : https://rx.agi.bd

module.exports = {
  config: {
    name: "postreact",
    aliases: ["reactpost", "postreaction"],
    version: "1.0.0",
    author: "rX",
    countDown: 5,
    role: 0,
    shortDescription: "React to a Facebook post",
    longDescription: "Add or change your reaction on a Facebook post. Reply to a message containing the post link or pass the link/ID with the reaction name.",
    category: "facebook",
    guide: "{pn} <reaction> — reply to a post link\n{pn} <postURL|postID> <reaction>",
    envConfig: {}
  },
  langs: {
    en: {
      missingPost: "❌ | Reply to a message that contains a Facebook post link, or pass the post link/ID.",
      missingReaction: "❌ | Please choose a reaction: like, love, care, haha, wow, sad, angry, unlike",
      reacting: "⏳ | Reacting to the post...",
      success: "✅ | Reacted with \"%1\" to the post.",
      failed: "❌ | Failed to react: %1"
    }
  },

  onStart: async function ({ api, event, args, message, getLang }) {
    const extractPostID = (str) => {
      if (!str) return null;
      const s = String(str);
      if (/^\d{6,}$/.test(s.trim())) return s.trim();
      const patterns = [
        /story_fbid=(\d+)/,
        /\/posts\/(\d+)/,
        /\/permalink\/(\d+)/,
        /\/videos\/(\d+)/,
        /[?&]fbid=(\d+)/,
        /\/photo\/?\?fbid=(\d+)/
      ];
      for (const re of patterns) {
        const m = s.match(re);
        if (m) return m[1];
      }
      const idm = s.match(/(\d{8,})/);
      return idm ? idm[1] : null;
    };

    const map = { like: 1, love: 2, care: 16, haha: 4, wow: 3, sad: 7, angry: 8, unlike: 0, remove: 0, none: 0 };
    let postID = null;
    let reaction = null;

    if (event.messageReply) {
      reaction = (args[0] || "").toLowerCase();
      const reply = event.messageReply;
      const cand = [reply.body, ...(reply.attachments || []).map(a => a.url || a.sourceUrl || a.href || "")];
      for (const c of cand) {
        postID = extractPostID(c);
        if (postID) break;
      }
    } else {
      postID = extractPostID(args[0]);
      reaction = (args[1] || "").toLowerCase();
    }

    if (!postID) return message.reply(getLang("missingPost"));
    if (!reaction || !(reaction in map)) return message.reply(getLang("missingReaction"));
    if (typeof api.setPostReaction !== "function")
      return message.reply(getLang("failed", "this build has no setPostReaction API"));

    await message.reply(getLang("reacting"));
    try {
      await api.setPostReaction(postID, map[reaction]);
      return message.reply(getLang("success", reaction));
    } catch (err) {
      const msg = (err && (err.error || err.message)) || JSON.stringify(err);
      return message.reply(getLang("failed", typeof msg === "string" ? msg : JSON.stringify(msg).slice(0, 200)));
    }
  }
};
