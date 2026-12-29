// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");
const mobile = require("../../utils/mobileGraph");

// Poke a user. Uses the logged-in cookie session first
// (web PokesMutatorPokeMutation); when that fails and a mobile access token is
// configured it falls back to the FB4A Bloks poke. poke(userID, [{ referrer }], [callback])
module.exports = function (defaultFuncs, api, ctx) {
  function pokeWeb(userID) {
    return new Promise((resolve, reject) => {
      const form = {
        av: ctx.userID,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "PokesMutatorPokeMutation",
        doc_id: "29511440545169840",
        server_timestamps: true,
        variables: JSON.stringify({
          input: {
            client_mutation_id: Math.round(Math.random() * 19).toString(),
            actor_id: ctx.userID,
            user_id: String(userID)
          }
        })
      };
      defaultFuncs
        .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
        .then(parseAndCheckLogin(ctx, defaultFuncs))
        .then(function (resData) {
          if (resData.errors) throw resData;
          const poke = resData.data && resData.data.user_poke;
          if (!poke || !poke.user || poke.user.poke_status !== "PENDING")
            throw new Error("poke: Facebook did not confirm the poke (already poked or pokes blocked)");
          resolve({ userID: String(poke.user.strong_id__ || userID), pokeStatus: "PENDING" });
        })
        .catch(reject);
    });
  }

  function pokeMobile(userID, options) {
    const pokee = /^\d+$/.test(String(userID)) ? Number(userID) : String(userID);
    return mobile
      .bloksAction(ctx, "com.bloks.www.bloks.async_controller.send_poke", {
        referrer: options.referrer || "profile_surface",
        pokee_id: pokee
      })
      .then(({ bundle }) => {
        const res = mobile.bloksGqlResults(bundle).FBPokesPlusPokeMutation;
        const key = res && Object.keys(res).find((k) => k.indexOf("user_poke") === 0);
        const user = key && res[key] && res[key].user;
        if (!user) throw new Error("poke: Facebook did not confirm the poke");
        const sub = user.dashboard_pokes_section_item && user.dashboard_pokes_section_item.subtext;
        return {
          userID: String(user.strong_id__ || userID),
          pokeStatus: user.poke_status,
          subtext: sub && sub.text
        };
      });
  }

  return function poke(userID, options, callback) {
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
      callback(new Error("poke: userID is required"));
      return returnPromise;
    }

    pokeWeb(userID)
      .catch((err) => {
        if (ctx.globalOptions && ctx.globalOptions.accessToken) return pokeMobile(userID, options);
        throw err;
      })
      .then((r) => callback(null, r))
      .catch((err) => {
        log.error("poke", err);
        callback(err);
      });
    return returnPromise;
  };
};
