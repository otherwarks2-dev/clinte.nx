"use strict";

const logger = require("../../../func/logger");
const { makeParsable } = require("./textUtils");
const { delay, createEmit, headerOf, buildUrl, formatCookie } = require("./helpers");
const { createMaybeAutoLogin } = require("./autoLogin");
const { globalAntiSuspension } = require("../antiSuspension");

/**
 * Trả về hàm async (res) => parsed | throw.
 * Xử lý: retry 5xx, parse JSON, redirect, cookie/DTSG, checkpoint và auto login.
 */
/**
 * Logs the "account is checkpointed" explanation once per session. The flag
 * lives on ctx, so it survives the per-request recreation of
 * parseAndCheckLogin — otherwise every in-flight request would print the same
 * line and flood the log.
 */
function logCheckpointOnce(ctx, type) {
  if (ctx._checkpointLogged) return;
  ctx._checkpointLogged = true;
  logger(`Facebook checkpoint ${type} detected on this account — it is blocked until you clear the checkpoint at facebook.com. The bot cannot bypass this.`, "error");
}

function parseAndCheckLogin(ctx, http, retryCount = 0) {
  const emit = createEmit(ctx);
  const helpers = { buildUrl, headerOf, formatCookie };
  const maybeAutoLogin = createMaybeAutoLogin(ctx, http, helpers, emit, parseAndCheckLogin);

  return async function handleResponse(res) {
    const status = res?.status ?? 0;

    // Retry khi 5xx
    if (status >= 500 && status < 600) {
      if (retryCount >= 5) {
        const err = new Error(
          "Request retry failed. Check the `res` and `statusCode` property on this error."
        );
        err.statusCode = status;
        err.res = res?.data;
        err.error =
          "Request retry failed. Check the `res` and `statusCode` property on this error.";
        logger(`parseAndCheckLogin: Max retries (5) reached for status ${status}`, "error");
        throw err;
      }
      const baseDelay = retryCount === 0 ? 1500 : 1000 * Math.pow(2, retryCount);
      const jitter = Math.floor(Math.random() * 200);
      const retryTime = Math.min(baseDelay + jitter, 10000);
      const method = String(res?.config?.method || "GET").toUpperCase();
      const url = buildUrl(res?.config);
      logger(
        `parseAndCheckLogin: [${method}] ${url || "(no url)"} -> Retrying request (attempt ${
          retryCount + 1
        }/5) after ${retryTime}ms for status ${status}`,
        "warn"
      );
      await delay(retryTime);
      const ctype = String(
        headerOf(res?.config?.headers, "content-type") || ""
      ).toLowerCase();
      const isMultipart = ctype.includes("multipart/form-data");
      const payload = res?.config?.data;
      const params = res?.config?.params;
      const nextRetry = retryCount + 1;
      try {
        if (method === "GET") {
          const newData = await http.get(url, ctx.jar, params || null, ctx.globalOptions, ctx);
          return await parseAndCheckLogin(ctx, http, nextRetry)(newData);
        }
        if (isMultipart) {
          const newData = await http.postFormData(
            url,
            ctx.jar,
            payload,
            params,
            ctx.globalOptions,
            ctx
          );
          return await parseAndCheckLogin(ctx, http, nextRetry)(newData);
        }
        const newData = await http.post(url, ctx.jar, payload, ctx.globalOptions, ctx);
        return await parseAndCheckLogin(ctx, http, nextRetry)(newData);
      } catch (retryErr) {
        if (
          retryErr?.code === "ERR_INVALID_CHAR" ||
          (retryErr?.message && retryErr.message.includes("Invalid character in header"))
        ) {
          logger(
            `parseAndCheckLogin: Invalid header detected, aborting retry. Error: ${retryErr.message}`,
            "error"
          );
          const err = new Error(
            "Invalid header content detected. Request aborted to prevent crash."
          );
          err.error = "Invalid header content";
          err.statusCode = status;
          err.res = res?.data;
          err.originalError = retryErr;
          throw err;
        }
        if (nextRetry >= 5) {
          logger(
            `parseAndCheckLogin: Max retries reached, returning error instead of crashing`,
            "error"
          );
          const err = new Error(
            "Request retry failed after 5 attempts. Check the `res` and `statusCode` property on this error."
          );
          err.statusCode = status;
          err.res = res?.data;
          err.error = "Request retry failed after 5 attempts";
          err.originalError = retryErr;
          throw err;
        }
        return await parseAndCheckLogin(ctx, http, nextRetry)(res);
      }
    }

    // Returning undefined here made every caller that does `resData.error`
    // (markAsSeen, getThreadPictures, ...) crash with "Cannot read properties
    // of undefined". Throw a descriptive error instead so callers surface a
    // real, catchable failure.
    if (status === 404) {
      const err = new Error(
        "parseAndCheckLogin: endpoint returned 404 (retired Facebook endpoint). Check the `url` property on this error."
      );
      err.error = "endpoint_not_found";
      err.statusCode = 404;
      err.url = buildUrl(res?.config);
      err.res = res?.data;
      throw err;
    }
    if (status !== 200) {
      const err = new Error(
        "parseAndCheckLogin got status code: " +
          status +
          ". Bailing out of trying to parse response."
      );
      err.statusCode = status;
      err.res = res?.data;
      throw err;
    }

    const resBodyRaw = res?.data;
    const body = typeof resBodyRaw === "string" ? makeParsable(resBodyRaw) : resBodyRaw;
    let parsed;
    try {
      parsed = typeof body === "object" && body !== null ? body : JSON.parse(body);
    } catch (e) {
      const err = new Error("JSON.parse error. Check the `detail` property on this error.");
      err.error = "JSON.parse error. Check the `detail` property on this error.";
      err.detail = e;
      err.res = resBodyRaw;
      throw err;
    }

    const method = String(res?.config?.method || "GET").toUpperCase();
    if (parsed?.redirect && method === "GET") {
      const redirectRes = await http.get(parsed.redirect, ctx.jar, null, ctx.globalOptions, ctx);
      return await parseAndCheckLogin(ctx, http)(redirectRes);
    }

    // Cookie từ jsmods
    if (
      parsed?.jsmods &&
      parsed.jsmods.require &&
      Array.isArray(parsed.jsmods.require[0]) &&
      parsed.jsmods.require[0][0] === "Cookie"
    ) {
      parsed.jsmods.require[0][3][0] = String(parsed.jsmods.require[0][3][0] || "").replace(
        "_js_",
        ""
      );
      const requireCookie = parsed.jsmods.require[0][3];
      await ctx.jar.setCookie(
        formatCookie(requireCookie, "facebook"),
        "https://www.facebook.com"
      );
      await ctx.jar.setCookie(
        formatCookie(requireCookie, "messenger"),
        "https://www.messenger.com"
      );
    }

    // DTSG token
    if (parsed?.jsmods && Array.isArray(parsed.jsmods.require)) {
      for (const item of parsed.jsmods.require) {
        if (item[0] === "DTSG" && item[1] === "setToken") {
          ctx.fb_dtsg = item[3][0];
          ctx.ttstamp = "2";
          for (let j = 0; j < ctx.fb_dtsg.length; j++) ctx.ttstamp += ctx.fb_dtsg.charCodeAt(j);
          break;
        }
      }
    }

    if (parsed?.error === 1357001) {
      const err = new Error("Facebook blocked the login");
      err.error = "login_blocked";
      err.res = parsed;
      emit("loginBlocked", { res: parsed });
      throw err;
    }

    const resData = parsed;
    const resStr = JSON.stringify(resData);

    if (
      resStr.includes("XCheckpointFBScrapingWarningController") ||
      resStr.includes("601051028565049")
    ) {
      globalAntiSuspension.detectSuspensionSignal("automated behavior checkpoint scraping warning");
      emit("checkpoint", { type: "scraping_warning", res: resData });
      // Dismiss it the same way a human tapping "Dismiss" on that screen
      // would — an unacknowledged warning left sitting is worse than one
      // that's been cleared. Fire-and-forget: this must never block or
      // fail the actual response being parsed.
      http
        .post("https://www.facebook.com/api/graphql/", ctx.jar, {
          av: ctx.userID,
          __user: ctx.userID,
          fb_dtsg: ctx.fb_dtsg || "",
          fb_api_caller_class: "RelayModern",
          fb_api_req_friendly_name: "FBScrapingWarningMutation",
          server_timestamps: "true",
          doc_id: "6339492849481770",
          variables: "{}"
        }, ctx.globalOptions, ctx)
        .then(() => logger("Dismissed automated-behavior warning", "info"))
        .catch((e) => logger(`Dismissing automated-behavior warning failed (non-fatal): ${e && e.message ? e.message : String(e)}`, "warn"));
      return await maybeAutoLogin(resData, res?.config);
    }
    if (
      resStr.includes("https://www.facebook.com/login.php?") ||
      String(parsed?.redirect || "").includes("login.php?")
    ) {
      return await maybeAutoLogin(resData, res?.config);
    }
    if (resStr.includes("1501092823525282")) {
      globalAntiSuspension.detectSuspensionSignal("checkpoint 282");
      logCheckpointOnce(ctx, "282");
      const err = new Error("Checkpoint 282 detected");
      err.error = "checkpoint_282";
      err.res = resData;
      emit("checkpoint", { type: "282", res: resData });
      emit("checkpoint_282", { res: resData });
      throw err;
    }
    if (resStr.includes("828281030927956")) {
      globalAntiSuspension.detectSuspensionSignal("checkpoint 956");
      logCheckpointOnce(ctx, "956");
      const err = new Error("Checkpoint 956 detected");
      err.error = "checkpoint_956";
      err.res = resData;
      emit("checkpoint", { type: "956", res: resData });
      emit("checkpoint_956", { res: resData });
      throw err;
    }

    return parsed;
  };
}

module.exports = {
  parseAndCheckLogin
};
