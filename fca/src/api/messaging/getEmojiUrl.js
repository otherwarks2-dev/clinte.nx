"use strict";

const util = require("util");

module.exports = function() {
  return function getEmojiUrl(c, size, pixelRatio) {
    /*
		 Resolves Facebook Messenger emoji image asset URL for an emoji character.
		 Supported sizes are 32, 64, and 128.
		 Supported pixel ratios are '1.0' and '1.5' (possibly more; haven't tested)
		 */
    const baseUrl = "https://static.xx.fbcdn.net/images/emoji.php/v8/z%s/%s";
    pixelRatio = pixelRatio || "1.0";

    // Accept either an emoji character ("😀") or a numeric code point
    // (0x1f600). Passing a number used to crash with
    // "c.codePointAt is not a function" because the value was used as a string.
    let codePoint;
    if (typeof c === "number" && Number.isFinite(c)) codePoint = c;
    else if (typeof c === "string" && c.length) codePoint = c.codePointAt(0);
    else throw new Error("getEmojiUrl: expected an emoji character or a code point");

    const ending = util.format(
      "%s/%s/%s.png",
      pixelRatio,
      size || 32,
      codePoint.toString(16)
    );
    let base = 317426846;
    for (let i = 0; i < ending.length; i++) {
      base = (base << 5) - base + ending.charCodeAt(i);
    }

    const hashed = (base & 255).toString(16);
    return util.format(baseUrl, hashed, ending);
  };
};
