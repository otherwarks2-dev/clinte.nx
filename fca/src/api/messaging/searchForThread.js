"use strict";

const { parseAndCheckLogin } = require("../../utils/client");
const { formatThread } = require("../../utils/format");
const log = require("../../../func/logAdapter");
module.exports = function(defaultFuncs, api, ctx) {
  return function searchForThread(name, callback) {
    let resolveFunc = function() {};
    let rejectFunc = function() {};
    const returnPromise = new Promise(function(resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      callback = function(err, friendList) {
        if (err) {
          return rejectFunc(err);
        }
        resolveFunc(friendList);
      };
    }

    const tmpForm = {
      client: "web_messenger",
      query: name,
      offset: 0,
      limit: 21,
      index: "fbid"
    };

    defaultFuncs
      .post(
        "https://www.facebook.com/ajax/mercury/search_threads.php",
        ctx.jar,
        tmpForm
      )
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function(resData) {
        if (resData.error) {
          throw resData;
        }
        if (!resData.payload.mercury_payload.threads) {
          return callback({ error: "Could not find thread `" + name + "`." });
        }
        return callback(
          null,
          resData.payload.mercury_payload.threads.map(formatThread)
        );
      })
      .catch(function(err) {
        // Without this the returned promise never settled: the legacy
        // search_threads.php endpoint now 404s, parseAndCheckLogin throws, and
        // the rejection had nowhere to go (unhandled rejection + a promise
        // that awaited forever).
        log.error("searchForThread", err);
        return callback(err);
      });

    return returnPromise;
  };
};
