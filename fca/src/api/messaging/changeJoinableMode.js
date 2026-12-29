"use strict";

const log = require("../../../func/logAdapter");
const mobile = require("../../utils/mobileGraph");

// changeJoinableMode(threadID, mode) — mode e.g. "JOINABLE" (verified in capture). Other enum values are passed through as given. Needs a Messenger token.
module.exports = function (defaultFuncs, api, ctx) {
  return function changeJoinableMode(threadID, mode, callback) {
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }
    if (!threadID || !mode) {
      callback(new Error("changeJoinableMode: threadID and mode are required"));
      return returnPromise;
    }
    const variables = { data: { thread_fbid: String(threadID), mode: String(mode).toUpperCase() } };
    mobile
      .graphql(ctx, {
        name: "ChangeJoinableModeMutation",
        docId: "14212068703016670028430282318",
        kind: "messenger",
        variables: variables
      })
      .then((body) => {
        if (!body.data || !body.data.xfb_messenger_change_thread_group_link_joinable_mode) throw mobile.toError(body, 200);
        callback(null, true);
      })
      .catch((err) => {
        log.error("changeJoinableMode", err);
        callback(err);
      });
    return returnPromise;
  };
};
