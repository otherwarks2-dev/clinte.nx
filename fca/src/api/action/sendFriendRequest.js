"use strict";

const log = require("../../../func/logAdapter");
const mobile = require("../../utils/mobileGraph");

// FriendRequestSendCoreMutation (FB4A). Needs api.setAccessToken().
// sendFriendRequest(userID | userID[], [{ channel }], [callback])
//   channel: "PROFILE_BUTTON" (default) | "FRIENDS_HOME_MAIN"; attributionId: optional analytics string
module.exports = function (defaultFuncs, api, ctx) {
  return function sendFriendRequest(userIDs, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    options = options || {};
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }

    const ids = (Array.isArray(userIDs) ? userIDs : [userIDs]).map(String).filter(Boolean);
    if (!ids.length) {
      const e = new Error("sendFriendRequest: userID is required");
      callback(e);
      return returnPromise;
    }
    const channel = options.channel || "PROFILE_BUTTON";
    const input =
      channel === "FRIENDS_HOME_MAIN"
        ? {
            friending_channel: channel,
            friend_requestee_ids: ids,
            people_you_may_know_location: "friends_home_main"
          }
        : {
            origin: "UNKNOWN",
            friending_channel: channel,
            friend_requestee_ids: ids,
            extra_data: {}
          };

    // Optional analytics string the app attaches; not required for the request.
    if (options.attributionId) input.attribution_id_v2 = String(options.attributionId);

    mobile
      .graphql(ctx, {
        name: "FriendRequestSendCoreMutation",
        docId: "8268251073225141407390300850",
        variables: { input }
      })
      .then((body) => {
        const send = body.data && body.data.friend_request_send;
        if (!send) throw mobile.toError(body, 200);
        const list = (send.friend_requestees || []).map((u) => ({
          id: u.id,
          name: u.name,
          friendshipStatus: u.friendship_status
        }));
        callback(null, ids.length === 1 ? list[0] || { id: ids[0] } : list);
      })
      .catch((err) => {
        log.error("sendFriendRequest", err);
        callback(err);
      });
    return returnPromise;
  };
};
