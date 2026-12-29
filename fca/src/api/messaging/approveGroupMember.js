// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");
const mobile = require("../../utils/mobileGraph");

// Approve or deny a pending member in a Facebook group. Uses the cookie
// session first (web Comet group-approval mutations) and falls back to the
// Messenger app mutation when a mobile access token is configured.
// approveGroupMember(threadID, userID, approve = true, [callback])
const DOC = { approve: "2261853580790833", deny: "1205134861206560" };

module.exports = function (defaultFuncs, api, ctx) {
  function approveMobile(threadID, userID, approve) {
    return mobile
      .graphql(ctx, {
        name: "MessengerGroupInviteApprovalMutation",
        docId: "12735293347486387527164227141",
        kind: "messenger",
        variables: {
          input: {
            user_id: String(userID),
            surface: "THREAD_DETAILS",
            response: approve ? "ACCEPT" : "REJECT",
            thread_fbid: String(threadID),
            actor_id: String(ctx.i_userID || ctx.userID)
          }
        }
      })
      .then((body) => {
        if (!body.data || !body.data.messenger_group_personal_approval_request_to_respond)
          throw mobile.toError(body, 200);
        return { threadID: String(threadID), userID: String(userID), approved: !!approve };
      });
  }

  return function approveGroupMember(threadID, userID, approve, callback) {
    if (typeof approve === "function") {
      callback = approve;
      approve = true;
    }
    if (approve == null) approve = true;
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }
    if (!threadID || !userID) {
      callback(new Error("approveGroupMember: threadID and userID are required"));
      return returnPromise;
    }

    const form = {
      av: ctx.userID,
      dpr: 1,
      fb_api_req_friendly_name: "CometGroupApprovePendingMemberMutation",
      fb_api_caller_class: "RelayModern",
      doc_id: approve ? DOC.approve : DOC.deny,
      variables: JSON.stringify({
        data: {
          thread_id: String(threadID),
          user_id: String(userID),
          client_mutation_id: "1",
          actor_id: ctx.userID
        }
      })
    };

    defaultFuncs
      .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function (resData) {
        if (resData.errors) throw resData;
        callback(null, { threadID: String(threadID), userID: String(userID), approved: !!approve });
      })
      .catch(function (err) {
        if (ctx.globalOptions && (ctx.globalOptions.messengerAccessToken || ctx.globalOptions.accessToken)) {
          return approveMobile(threadID, userID, approve)
            .then((r) => callback(null, r))
            .catch((e) => {
              log.error("approveGroupMember", e);
              callback(e);
            });
        }
        log.error("approveGroupMember", err);
        callback(err);
      });

    return returnPromise;
  };
};
