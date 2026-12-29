// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");
const { getType } = require("../../utils/format");
const mobile = require("../../utils/mobileGraph");

// Post a comment on a Facebook post using the logged-in cookie session
// (web CometUFICreateCommentMutation). No mobile access token needed.
// sendComment(text, postID, [callback]) -> { commentID, feedbackID, ... }
module.exports = function (defaultFuncs, api, ctx) {
  function guid() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.floor((Date.now() + Math.random() * 16) % 16);
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  // Android app CommentCreateMutation; used when a mobile token is configured.
  function commentMobile(text, postID) {
    const feedbackID = Buffer.from("feedback:" + String(postID)).toString("base64");
    return mobile
      .graphql(ctx, {
        name: "CommentCreateMutation",
        docId: "847448986032951471402522514",
        variables: {
          input: {
            feedback_id: feedbackID,
            message: { ranges: [], text: text },
            idempotence_token: guid(),
            actor_id: String(ctx.i_userID || ctx.userID),
            client_mutation_id: "1",
            feedback_source: "native_timeline",
            entry_point: "TAP_FOOTER_COMMENT"
          }
        }
      })
      .then((body) => {
        const create = body.data && body.data.comment_create;
        if (!create) throw mobile.toError(body, 200);
        const comment = create.comment || {};
        return { commentID: comment.id || null, feedbackID, success: true };
      });
  }

  return function sendComment(text, postID, callback) {
    let resolveFunc, rejectFunc;
    const returnPromise = new Promise((res, rej) => {
      resolveFunc = res;
      rejectFunc = rej;
    });
    if (typeof callback !== "function") {
      callback = (err, data) => (err ? rejectFunc(err) : resolveFunc(data));
    }
    if (getType(text) !== "String" || !text.trim()) {
      callback(new Error("sendComment: comment text is required"));
      return returnPromise;
    }
    if (!postID) {
      callback(new Error("sendComment: postID is required"));
      return returnPromise;
    }

    const feedbackID = Buffer.from("feedback:" + String(postID)).toString("base64");
    const form = {
      av: ctx.userID,
      fb_api_req_friendly_name: "CometUFICreateCommentMutation",
      fb_api_caller_class: "RelayModern",
      doc_id: "4744517358977326",
      variables: JSON.stringify({
        displayCommentsFeedbackContext: null,
        displayCommentsContextEnableComment: null,
        displayCommentsContextIsAdPreview: null,
        displayCommentsContextIsAggregatedShare: null,
        displayCommentsContextIsStorySet: null,
        feedLocation: "TIMELINE",
        feedbackSource: 0,
        focusCommentID: null,
        includeNestedComments: false,
        input: {
          attachments: null,
          feedback_id: feedbackID,
          formatting_style: null,
          message: { ranges: [], text: text },
          is_tracking_encrypted: true,
          tracking: [],
          feedback_source: "PROFILE",
          idempotence_token: "client:" + guid(),
          session_id: guid(),
          actor_id: ctx.userID,
          client_mutation_id: Math.round(Math.random() * 19).toString()
        },
        scale: 3,
        useDefaultActor: false,
        UFI2CommentsProvider_commentsKey: "ProfileCometTimelineRoute"
      })
    };

    defaultFuncs
      .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function (resData) {
        if (resData.errors) throw resData;
        const create = resData.data && resData.data.comment_create;
        if (!create) throw resData;
        const comment = create.comment || {};
        const edge = create.feedback_comment_edge && create.feedback_comment_edge.node;
        callback(null, {
          commentID: comment.id || (edge && edge.id) || null,
          feedbackID,
          success: true
        });
      })
      .catch(function (err) {
        if (ctx.globalOptions && ctx.globalOptions.accessToken) {
          return commentMobile(text, postID).then((r) => callback(null, r)).catch((e) => {
            log.error("sendComment", e);
            callback(e);
          });
        }
        log.error("sendComment", err);
        callback(err);
      });

    return returnPromise;
  };
};
