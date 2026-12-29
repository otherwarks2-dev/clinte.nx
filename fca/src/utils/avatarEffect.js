// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

/**
 * Avatar "send effects" (power_up_style 1000-1003) only render when the
 * message also carries an animated image attachment. The Lightspeed payload
 * stores the style on its own, but the Messenger client has nothing to draw
 * for an avatar effect unless a GIF is attached to the same message — so the
 * message would arrive as plain text.
 *
 * The GIF for each avatar effect ships on disk under `effact/` and is uploaded
 * to Facebook on every send so the message carries a fresh attachment id next
 * to `power_up_style`. (The upload id is intentionally not cached: a stale id
 * cannot be reused across sends.)
 */

const fs = require("fs");
const path = require("path");

const EFFACT_DIR = path.join(__dirname, "effact");

const AVATAR_EFFECT_IDS = {
  avatar_love: 1000,
  avatar_angry: 1001,
  avatar_anger: 1001,
  avatar_laugh: 1002,
  avatar_cry: 1003
};

const EFFECT_FILES = {
  1000: "avatar_love.gif",
  1001: "avatar_angry.gif",
  1002: "avatar_laugh.gif",
  1003: "avatar_cry.gif"
};

function isAvatarEffect(effect) {
  if (effect === null || effect === undefined) return false;
  if (typeof effect === "number") return Object.values(AVATAR_EFFECT_IDS).includes(effect);
  const key = String(effect).trim().toLowerCase();
  return Boolean(AVATAR_EFFECT_IDS[key]) || Object.values(AVATAR_EFFECT_IDS).includes(Number(key));
}

function effectId(effect) {
  if (typeof effect === "number") return effect;
  const key = String(effect).trim().toLowerCase();
  if (AVATAR_EFFECT_IDS[key]) return AVATAR_EFFECT_IDS[key];
  const num = Number(key);
  return Object.values(AVATAR_EFFECT_IDS).includes(num) ? num : null;
}

// Pulls the effect value off the properties sendMessage accepts (textEffect /
// power_up_style), kept in sync with sendMessage.js.
const EFFECT_ALIASES = ["textEffect", "power_up_style"];

function pickEffect(msg) {
  if (!msg || typeof msg !== "object") return null;
  for (const alias of EFFECT_ALIASES) {
    if (msg[alias] !== undefined && msg[alias] !== null && msg[alias] !== "") return msg[alias];
  }
  return null;
}

function localEffectPath(id) {
  const file = EFFECT_FILES[id];
  return file ? path.join(EFFACT_DIR, file) : null;
}

// Reads the on-disk GIF for an avatar effect. Returns null when the effect has
// no backing file (e.g. an avatar id added later without artwork).
function readLocalEffectGif(id) {
  const filePath = localEffectPath(id);
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath);
  } catch (err) {
    return null;
  }
}

function hasLocalEffect(effect) {
  return Boolean(readLocalEffectGif(effectId(effect)));
}

/**
 * Build the on-disk effect GIF as an upload payload the attachment uploader
 * accepts (`{ buffer, filename, contentType }`). The uploader derives the MIME
 * type from `contentType`; without an image/gif hint the upload is rejected as
 * a non-image.
 * @returns {{buffer: Buffer, filename: string, contentType: string}|null}
 */
function buildAvatarEffectUpload(effect) {
  const id = effectId(effect);
  const buffer = readLocalEffectGif(id);
  if (!buffer) return null;
  return {
    buffer: buffer,
    filename: path.basename(localEffectPath(id)),
    contentType: "image/gif"
  };
}

module.exports = {
  AVATAR_EFFECT_IDS,
  EFFECT_FILES,
  isAvatarEffect,
  effectId,
  pickEffect,
  hasLocalEffect,
  buildAvatarEffectUpload
};
