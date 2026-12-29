// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");
const { getType } = require("../../utils/format");
const mobile = require("../../utils/mobileGraph");
function formatData(resData) {
  return {
    viewer_feedback_reaction_info:
      resData.feedback_react.feedback.viewer_feedback_reaction_info,
    supported_reactions: resData.feedback_react.feedback.supported_reactions,
    top_reactions: resData.feedback_react.feedback.top_reactions.edges,
    reaction_count: resData.feedback_react.feedback.reaction_count
  };
}

// Android app ViewerReactionsMutation; used when a mobile token is configured.
function reactMobile(ctx, postID, type) {
  const feedbackID = Buffer.from("feedback:" + String(postID)).toString("base64");
  return mobile
    .graphql(ctx, {
      name: "ViewerReactionsMutation",
      docId: "285778409312252063475292901552",
      variables: {
        input: {
          feedback_id: feedbackID,
          feedback_reaction: type,
          feedback_source: "native_timeline",
          actor_id: String(ctx.i_userID || ctx.userID),
          client_mutation_id: "1"
        }
      }
    })
    .then((body) => {
      if (!body.data || !body.data.feedback_react) throw mobile.toError(body, 200);
      return formatData(body.data);
    });
}

module.exports = function(defaultFuncs, api, ctx) {
  return function setPostReaction(postID, type, callback) {
    let resolveFunc = function() {};
    let rejectFunc = function() {};
    const returnPromise = new Promise(function(resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      if (
        getType(type) === "Function" ||
        getType(type) === "AsyncFunction"
      ) {
        callback = type;
        type = 0;
      } else {
        callback = function(err, data) {
          if (err) {
            return rejectFunc(err);
          }
          resolveFunc(data);
        };
      }
    }

    const map = {
      unlike: 0,
      like: 1,
      heart: 2,
      love: 16,
      haha: 4,
      wow: 3,
      sad: 7,
      angry: 8
    };

    if (getType(type) !== "Number" && getType(type) === "String") {
      type = map[type.toLowerCase()];
    }

    if (getType(type) !== "Number" && getType(type) !== "String") {
      throw {
        error: "setPostReaction: Invalid reaction type"
      };
    }

    if (type != 0 && !type) {
      throw {
        error: "setPostReaction: Invalid reaction type"
      };
    }

    const form = {
      av: ctx.userID,
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: "CometUFIFeedbackReactMutation",
      doc_id: "4769042373179384",
      variables: JSON.stringify({
        input: {
          actor_id: ctx.userID,
          feedback_id: Buffer.from("feedback:" + postID).toString("base64"),
          feedback_reaction: type,
          feedback_source: "OBJECT",
          is_tracking_encrypted: true,
          tracking: [],
          session_id: "f7dd50dd-db6e-4598-8cd9-561d5002b423",
          client_mutation_id: Math.round(Math.random() * 19).toString()
        },
        useDefaultActor: false,
        scale: 3
      })
    };

    defaultFuncs
      .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function(resData) {
        if (resData.errors) {
          throw resData;
        }
        return callback(null, formatData(resData.data));
      })
      .catch(function(err) {
        if (ctx.globalOptions && ctx.globalOptions.accessToken) {
          return reactMobile(ctx, postID, type)
            .then((data) => callback(null, data))
            .catch((e) => {
              log.error("setPostReaction", e);
              return callback(e);
            });
        }
        log.error("setPostReaction", err);
        return callback(err);
      });

    return returnPromise;
  };
};
