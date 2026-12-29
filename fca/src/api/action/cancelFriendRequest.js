"use strict";

const log = require("../../../func/logAdapter");
const mobile = require("../../utils/mobileGraph");

// FriendRequestCancelCoreMutation (FB4A). Needs api.setAccessToken().
// cancelFriendRequest(userID, [{ channel }], [callback])
module.exports = function (defaultFuncs, api, ctx) {
  return function cancelFriendRequest(userID, options, callback) {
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
    if (!userID) {
      callback(new Error("cancelFriendRequest: userID is required"));
      return returnPromise;
    }
    mobile
      .graphql(ctx, {
        name: "FriendRequestCancelCoreMutation",
        docId: "27146462951210513382529174164",
        variables: {
          input: {
            friending_channel: options.channel || "PROFILE_BUTTON",
            cancelled_friend_requestee_id: String(userID)
          }
        }
      })
      .then((body) => {
        const c = body.data && body.data.friend_request_cancel;
        if (!c) throw mobile.toError(body, 200);
        const u = c.cancelled_friend_requestee || {};
        callback(null, { id: u.id, name: u.name, friendshipStatus: u.friendship_status });
      })
      .catch((err) => {
        log.error("cancelFriendRequest", err);
        callback(err);
      });
    return returnPromise;
  };
};
