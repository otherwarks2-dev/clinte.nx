"use strict";

const log = require("../../../func/logAdapter");
const mobile = require("../../utils/mobileGraph");

// respondGroupInviteApproval(threadID, userID, response) — response true / "ACCEPT" approves a pending member (verified). For a rejection pass the explicit enum string; it was not in the capture. Needs a Messenger token.
module.exports = function (defaultFuncs, api, ctx) {
  return function respondGroupInviteApproval(threadID, userID, response, callback) {
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }
    if (!threadID || !userID) {
      callback(new Error("respondGroupInviteApproval: threadID and userID are required"));
      return returnPromise;
    }
    if (response === false) {
      callback(new Error("respondGroupInviteApproval: pass the explicit rejection enum string (only ACCEPT is verified)"));
      return returnPromise;
    }
    const variables = {
      input: {
        user_id: String(userID),
        surface: "THREAD_DETAILS",
        response: response === true || response == null ? "ACCEPT" : String(response).toUpperCase(),
        thread_fbid: String(threadID),
        actor_id: String(ctx.i_userID || ctx.userID)
      }
    };
    mobile
      .graphql(ctx, {
        name: "MessengerGroupInviteApprovalMutation",
        docId: "12735293347486387527164227141",
        kind: "messenger",
        variables: variables
      })
      .then((body) => {
        if (!body.data || !body.data.messenger_group_personal_approval_request_to_respond) throw mobile.toError(body, 200);
        callback(null, true);
      })
      .catch((err) => {
        log.error("respondGroupInviteApproval", err);
        callback(err);
      });
    return returnPromise;
  };
};
