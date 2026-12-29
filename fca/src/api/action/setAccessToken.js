"use strict";

// api.setAccessToken(fbToken[, messengerToken])
// Stores the OAuth token(s) used by the mobile-GraphQL methods
// (sendFriendRequest, cancelFriendRequest, poke, changeCover, group approval).
module.exports = function (defaultFuncs, api, ctx) {
  return function setAccessToken(token, messengerToken) {
    if (!ctx.globalOptions) ctx.globalOptions = {};
    if (typeof token === "string" && token.trim()) {
      ctx.globalOptions.accessToken = token.trim().replace(/^OAuth\s+/i, "");
    }
    if (typeof messengerToken === "string" && messengerToken.trim()) {
      ctx.globalOptions.messengerAccessToken = messengerToken.trim().replace(/^OAuth\s+/i, "");
    }
    return true;
  };
};
