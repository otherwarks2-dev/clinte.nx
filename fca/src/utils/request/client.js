"use strict";

const axios = require("axios");
const { CookieJar } = require("tough-cookie");
const { wrapper } = require("axios-cookiejar-support");

const jar = new CookieJar();
const client = wrapper(
  axios.create({
    jar,
    withCredentials: true,
    timeout: 60000,
    validateStatus: (s) => s >= 200 && s < 600,
    maxRedirects: 5,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  })
);

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Fresh HTTPS agent for external downloads (music audio from
// fbcdn): a new agent per attempt so one stuck/aborted socket
// pool cannot make every retry fail the same way. If a proxy
// agent was configured via setProxy(), return a fresh proxy
// agent for the same proxy instead of bypassing it.
function getFreshExternalHttpsAgent() {
  const configured = client.defaults && client.defaults.httpsAgent;
  if (configured && configured.proxy) {
    try {
      const { HttpsProxyAgent } = require("https-proxy-agent");
      const href = typeof configured.proxy === "string"
        ? configured.proxy
        : configured.proxy.href;
      if (href) return new HttpsProxyAgent(href);
    } catch {}
    return configured;
  }
  const agent = new (require("https").Agent)({ keepAlive: false, maxSockets: 8 });
  return agent;
}

module.exports = {
  jar,
  client,
  delay,
  getFreshExternalHttpsAgent,
};
