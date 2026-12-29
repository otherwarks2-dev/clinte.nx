"use strict";

/**
 * mobileGraph — minimal client for the Facebook / Messenger *mobile* GraphQL
 * endpoints (b-graph.facebook.com, graph.facebook.com), as observed in app
 * traffic captures (FB4A 510 / Messenger).
 *
 * These endpoints authenticate with an OAuth access token, NOT the web cookie
 * jar the rest of the FCA uses, so the token must be supplied via:
 *   - setOptions({ accessToken, messengerAccessToken })
 *   - api.setAccessToken(token[, messengerToken])
 *   - env FCA_ACCESS_TOKEN / FCA_MESSENGER_ACCESS_TOKEN
 *   - fca-config.json  { "accessToken": "...", "messengerAccessToken": "..." }
 *
 * Never hard-code a token in source.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const FormData = require("form-data");
const { CookieJar } = require("tough-cookie");
const { client } = require("./request/client");
const { cfg } = require("./request/config");

const FB_HOST = "b-graph.facebook.com";
const MESSENGER_HOST = "graph.facebook.com";
const DEFAULT_MOBILE_UA =
  "[FBAN/FB4A;FBAV/510.0.0.72.41;FBBV/725719263;FBDM/{density=2.0,width=720,height=1554};" +
  "FBLC/en_US;FBRV/0;FBCR/Grameenphone;FBMF/vivo;FBBD/vivo;FBPN/com.facebook.katana;" +
  "FBDV/V2029;FBSV/12;FBOP/1;FBCA/arm64-v8a:;]";
// Bloks version id seen in the capture; override with options.bloksVersionId.
const DEFAULT_BLOKS_VERSION_ID =
  "c11a8c0d160df62b2395f6153824f0bc6c6e316a74ab1aff67da02cdd7cc890b";
const BLOKS_ROOT_DOC_ID = "11994080426203054249997361787";

function uuid() {
  return crypto.randomUUID();
}

function readConfigToken(key) {
  try {
    const { loadConfig } = require("../../module/config");
    const { config } = loadConfig();
    return config && config[key] ? String(config[key]) : "";
  } catch (_) {
    return "";
  }
}

function getToken(ctx, kind) {
  const go = (ctx && ctx.globalOptions) || {};
  let token = "";
  if (kind === "messenger") {
    token =
      go.messengerAccessToken ||
      process.env.FCA_MESSENGER_ACCESS_TOKEN ||
      readConfigToken("messengerAccessToken") ||
      go.accessToken ||
      process.env.FCA_ACCESS_TOKEN ||
      readConfigToken("accessToken");
  } else {
    token =
      go.accessToken ||
      process.env.FCA_ACCESS_TOKEN ||
      readConfigToken("accessToken");
  }
  if (!token) {
    const e = new Error(
      "No mobile access token set. Use api.setAccessToken(token), " +
        "setOptions({ accessToken }), env FCA_ACCESS_TOKEN or fca-config.json."
    );
    e.code = "NO_ACCESS_TOKEN";
    throw e;
  }
  return String(token).replace(/^OAuth\s+/i, "");
}

function mobileHeaders(ctx, token, friendlyName, extra) {
  const go = (ctx && ctx.globalOptions) || {};
  return Object.assign(
    {
      Authorization: "OAuth " + token,
      "User-Agent": go.mobileUserAgent || DEFAULT_MOBILE_UA,
      "X-FB-Friendly-Name": friendlyName,
      "X-GraphQL-Client-Library": "graphservice",
      "X-FB-HTTP-Engine": "Tigon/Liger",
      "X-FB-Connection-Type": "WIFI",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    extra || {}
  );
}

function parseBody(data) {
  if (data && typeof data === "object") return data;
  let s = String(data == null ? "" : data).trim();
  s = s.replace(/^for \(;;\);/, "");
  try {
    return JSON.parse(s);
  } catch (_) {
    const e = new Error("Unparseable response from Facebook: " + s.slice(0, 200));
    e.raw = s;
    throw e;
  }
}

function toError(body, status) {
  const err = body && (body.error || (body.errors && body.errors[0]));
  const e = new Error(
    (err && (err.message || err.summary || err.description)) ||
      "Facebook request failed (HTTP " + status + ")"
  );
  e.status = status;
  e.response = body;
  if (err && err.code) e.code = err.code;
  return e;
}

async function post(ctx, url, data, headers) {
  const res = await client.post(
    url,
    data,
    cfg({ reqJar: new CookieJar(), headers })
  );
  return { status: res.status, body: parseBody(res.data) };
}

/**
 * POST a mobile GraphQL query/mutation addressed by client_doc_id.
 * @param {object} ctx
 * @param {{name:string, docId:string, variables:object, kind?:"fb"|"messenger",
 *          purpose?:string}} o
 */
async function graphql(ctx, o) {
  const kind = o.kind === "messenger" ? "messenger" : "fb";
  const token = getToken(ctx, kind);
  const host = kind === "messenger" ? MESSENGER_HOST : FB_HOST;
  const form = new URLSearchParams();
  form.set("method", "post");
  form.set("pretty", "false");
  form.set("format", "json");
  form.set("server_timestamps", "true");
  form.set("locale", "en_US");
  if (o.purpose) form.set("purpose", o.purpose);
  form.set("fb_api_req_friendly_name", o.name);
  form.set("fb_api_caller_class", "graphservice");
  form.set("client_doc_id", o.docId);
  form.set("fb_api_client_context", JSON.stringify({ is_background: false }));
  form.set("variables", JSON.stringify(o.variables || {}));
  form.set("client_trace_id", uuid());
  const { status, body } = await post(
    ctx,
    "https://" + host + "/graphql",
    form.toString(),
    mobileHeaders(ctx, token, o.name)
  );
  if (status >= 400 || body.error || (body.errors && body.errors.length && !body.data)) {
    throw toError(body, status);
  }
  return body;
}

/** Bloks action (used by poke etc.): wraps server params the way the app does. */
async function bloksAction(ctx, appId, serverParams, o) {
  o = o || {};
  const bloksVersion =
    (ctx.globalOptions && ctx.globalOptions.bloksVersionId) || DEFAULT_BLOKS_VERSION_ID;
  const inner = JSON.stringify({
    client_input_params: {},
    server_params: Object.assign({}, serverParams, {
      INTERNAL__latency_qpl_marker_id: 36707139,
      INTERNAL__latency_qpl_instance_id: Math.floor(Math.random() * 1e14)
    })
  });
  const variables = {
    params: {
      params: JSON.stringify({ params: inner }),
      bloks_versioning_id: bloksVersion,
      app_id: appId
    },
    scale: "2",
    use_native_entrypoint_for_stars_on_reels: true,
    nt_context: {
      using_white_navbar: true,
      styles_id: "c433035a5d4cdfd79b9c77d0bcd9006b",
      pixel_ratio: 2,
      is_push_on: true,
      debug_tooling_metadata_token: null,
      is_flipper_enabled: false,
      theme_params: [
        {
          value: ["BLUEPRINT_TEST_ROUNDED_CORNERS_NO_GUTTERS", "BLUEPRINT_TEST_GUTTER"],
          design_system_name: "FDS"
        }
      ],
      bloks_version: bloksVersion
    }
  };
  const body = await graphql(ctx, {
    name: "FbBloksActionRootQuery-" + appId,
    docId: o.docId || BLOKS_ROOT_DOC_ID,
    variables,
    purpose: "fetch"
  });
  // Decode the bloks bundle so callers can read embedded GraphQL results.
  let bundle = null;
  try {
    const raw =
      body.data.fb_bloks_action.root_action.action.action_bundle.bloks_bundle_action;
    bundle = JSON.parse(raw);
  } catch (_) {}
  return { body, bundle };
}

/** Pull `{query_name: parsedData}` out of a decoded bloks bundle. */
function bloksGqlResults(bundle) {
  const out = {};
  try {
    for (const item of bundle.layout.bloks_payload.data || []) {
      if (item && item.type === "gql" && item.data) {
        const name =
          item.data.metadata && item.data.metadata.graphql && item.data.metadata.graphql.query_name;
        let parsed = null;
        try {
          parsed = JSON.parse(item.data.data);
        } catch (_) {}
        if (name) out[name] = parsed;
      }
    }
  } catch (_) {}
  return out;
}

/** Normalise a file source (path | Buffer | stream | http(s) URL) to {buffer, filename, contentType}. */
async function readSource(src) {
  if (Buffer.isBuffer(src)) return { buffer: src, filename: "photo.jpg", contentType: "image/jpeg" };
  if (src && typeof src.pipe === "function") {
    const chunks = [];
    for await (const c of src) chunks.push(Buffer.from(c));
    return { buffer: Buffer.concat(chunks), filename: "photo.jpg", contentType: "image/jpeg" };
  }
  if (typeof src !== "string" || !src) throw new Error("Invalid image source");
  if (/^https?:\/\//i.test(src)) {
    const res = await client.get(src, { responseType: "arraybuffer", timeout: 60000 });
    if (res.status >= 400) throw new Error("Could not download image (HTTP " + res.status + ")");
    return {
      buffer: Buffer.from(res.data),
      filename: "photo.jpg",
      contentType: (res.headers && res.headers["content-type"]) || "image/jpeg"
    };
  }
  const buffer = await fs.promises.readFile(src);
  const ext = path.extname(src).toLowerCase();
  const contentType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return { buffer, filename: path.basename(src), contentType };
}

/** Upload an unpublished photo (as the app's photo composer does). Resolves to the photo id. */
async function uploadPhoto(ctx, src) {
  const token = getToken(ctx, "fb");
  const { buffer, filename, contentType } = await readSource(src);
  const session = uuid();
  const cc = (ctx.globalOptions && ctx.globalOptions.countryCode) || "BD";
  const fd = new FormData();
  fd.append("published", "false");
  fd.append("audience_exp", "true");
  fd.append("qn", session);
  fd.append("composer_session_id", session);
  fd.append("idempotence_token", session + "_" + (Math.floor(Math.random() * 4e9) - 2e9) + "_0");
  fd.append("locale", "en_US");
  fd.append("client_country_code", cc);
  fd.append("fb_api_req_friendly_name", "upload-photo");
  fd.append("fb_api_caller_class", "MultiPhotoUploader");
  fd.append("source", buffer, { filename, contentType });
  const headers = mobileHeaders(ctx, token, "upload-photo", fd.getHeaders());
  const { status, body } = await post(ctx, "https://" + FB_HOST + "/me/photos", fd, headers);
  if (status >= 400 || body.error || !body.id) throw toError(body, status);
  return String(body.id);
}

/** Graph batch call (the app wraps cover/profile publishes in one). */
async function batch(ctx, requests, friendlyName, callerClass) {
  const token = getToken(ctx, "fb");
  const cc = (ctx.globalOptions && ctx.globalOptions.countryCode) || "BD";
  const url =
    "https://" + FB_HOST +
    "?include_headers=false&decode_body_json=false&streamable_json_response=true&locale=en_US&client_country_code=" +
    encodeURIComponent(cc);
  const form = new URLSearchParams();
  form.set("batch", JSON.stringify(requests));
  form.set("fb_api_caller_class", callerClass);
  form.set("fb_api_req_friendly_name", friendlyName);
  return post(ctx, url, form.toString(), mobileHeaders(ctx, token, friendlyName));
}

module.exports = {
  FB_HOST,
  MESSENGER_HOST,
  getToken,
  graphql,
  bloksAction,
  bloksGqlResults,
  uploadPhoto,
  batch,
  uuid,
  toError
};
