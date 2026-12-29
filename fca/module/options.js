const { getType } = require("../src/utils/format");
const { setProxy } = require("../src/utils/request");
const logger = require("../func/logger");
const { getDefaultUserAgent } = require("../src/utils/fingerprint");
const Boolean_Option = [
  "online",
  "selfListen",
  "listenEvents",
  "updatePresence",
  "forceLogin",
  "autoMarkRead",
  "autoMarkDelivery",
  "listenTyping",
  "autoReconnect",
  "emitReady",
  "selfListenEvent"
];
// Keys that are documentation/UI hints or handled elsewhere — never warn about
// them, they are expected to be present in the bot's optionsFca config.
const IGNORED_OPTIONS = [
  "notes",
  "notesLanguage",
  "notesTypingIndicator"
];
const VALID_LOG_LEVELS = ["silly", "verbose", "info", "warn", "error", "silent"];
function setOptions(globalOptions, options) {
  for (const key of Object.keys(options || {})) {
    if (Boolean_Option.includes(key)) {
      globalOptions[key] = Boolean(options[key]);
      if (key === "autoMarkDelivery") globalOptions.autoMarkRead = globalOptions.autoMarkDelivery;
      continue;
    }
    switch (key) {
      case "userAgent": {
        globalOptions.userAgent = options.userAgent || getDefaultUserAgent();
        break;
      }
      case "humanize": {
        globalOptions.humanize = options.humanize;
        break;
      }
      case "logLevel": {
        const level = String(options.logLevel || "").toLowerCase();
        if (VALID_LOG_LEVELS.includes(level)) globalOptions.logLevel = level;
        break;
      }
      case "proxy": {
        if (typeof options.proxy !== "string") {
          delete globalOptions.proxy;
          setProxy();
        } else {
          globalOptions.proxy = options.proxy;
          setProxy(globalOptions.proxy);
        }
        break;
      }
      case "accessToken":
      case "messengerAccessToken": {
        if (typeof options[key] === "string" && options[key].trim()) {
          globalOptions[key] = options[key].trim().replace(/^OAuth\s+/i, "");
        } else {
          delete globalOptions[key];
        }
        break;
      }
      case "mobileUserAgent":
      case "bloksVersionId":
      case "countryCode": {
        if (typeof options[key] === "string" && options[key]) globalOptions[key] = options[key];
        else delete globalOptions[key];
        break;
      }
      case "mqttCycleMinutes":
      case "mqttIdleMinutes": {
        const n = Number(options[key]);
        if (Number.isFinite(n) && n >= 0) globalOptions[key] = n;
        break;
      }
      default: {
        if (IGNORED_OPTIONS.includes(key)) break;
        logger("setOptions Unrecognized option given to setOptions: " + key, "warn");
        break;
      }
    }
  }
}
module.exports = { setOptions, Boolean_Option };
