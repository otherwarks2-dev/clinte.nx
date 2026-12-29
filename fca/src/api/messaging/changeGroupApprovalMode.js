"use strict";

const log = require("../../../func/logAdapter");
const mobile = require("../../utils/mobileGraph");

// changeGroupApprovalMode(threadID, mode) — mode e.g. "OPEN" (verified in capture). Other enum values are passed through as given. Needs a Messenger token (api.setAccessToken(fb, messenger)).
module.exports = function (defaultFuncs, api, ctx) {
  return function changeGroupApprovalMode(threadID, mode, callback) {
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }
    if (!threadID || !mode) {
      callback(new Error("changeGroupApprovalMode: threadID and mode are required"));
      return returnPromise;
    }
    const variables = {
      input: { mode: String(mode).toUpperCase(), thread_fbid: String(threadID), actor_id: String(ctx.i_userID || ctx.userID) }
    };
    mobile
      .graphql(ctx, {
        name: "ChangeGroupApprovalModeSetting",
        docId: "31123554054610192704457257510",
        kind: "messenger",
        variables: variables
      })
      .then((body) => {
        if (!body.data || !body.data.messenger_group_change_thread_approval_settings) throw mobile.toError(body, 200);
        callback(null, true);
      })
      .catch((err) => {
        log.error("changeGroupApprovalMode", err);
        callback(err);
      });
    return returnPromise;
  };
};
