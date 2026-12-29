// update on 06/11/2026
// portfolio : https://rx.agi.bd

"use strict";

const fs = require("fs");
const path = require("path");
const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");
const mobile = require("../../utils/mobileGraph");

// Change the profile cover photo. Uploads the image through the cookie session
// (profile/picture/upload) and saves it with ProfileCometCoverPhotoUpdateMutation;
// falls back to the FB4A upload + batch flow when no cookie session is available.
// changeCover(image, [{ focusX, focusY }], [callback]) -> { photoID }
// `image` may be a file path, Buffer, stream, http(s) URL, or an existing photo id.
module.exports = function (defaultFuncs, api, ctx) {
  function readSource(src) {
    if (Buffer.isBuffer(src)) return Promise.resolve({ buffer: src, filename: "photo.jpg", contentType: "image/jpeg" });
    if (src && typeof src.pipe === "function") {
      return new Promise((resolve, reject) => {
        const chunks = [];
        src.on("data", (c) => chunks.push(Buffer.from(c)));
        src.on("end", () => resolve({ buffer: Buffer.concat(chunks), filename: "photo.jpg", contentType: "image/jpeg" }));
        src.on("error", reject);
      });
    }
    if (typeof src !== "string" || !src) return Promise.reject(new Error("Invalid image source"));
    if (/^https?:\/\//i.test(src)) {
      return mobile
        .readSource(src)
        .then((r) => ({ buffer: r.buffer, filename: r.filename, contentType: r.contentType }));
    }
    return fs.promises.readFile(src).then((buffer) => {
      const ext = path.extname(src).toLowerCase();
      const contentType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      return { buffer, filename: path.basename(src), contentType };
    });
  }

  function changeCoverWeb(image, options) {
    const uid = String(ctx.i_userID || ctx.userID);
    return (async () => {
      let photoID;
      if (typeof image === "string" && /^\d{8,}$/.test(image)) {
        photoID = image;
      } else {
        const { buffer, filename, contentType } = await readSource(image);
        const res = await defaultFuncs.postFormData(
          "https://www.facebook.com/profile/picture/upload/",
          ctx.jar,
          {
            profile_id: uid,
            photo_source: 57,
            av: uid,
            file: { value: buffer, options: { filename, contentType } }
          },
          {}
        );
        const parsed = await parseAndCheckLogin(ctx, defaultFuncs)(res);
        if (parsed.error || parsed.errors || !parsed.payload) throw parsed;
        photoID = parsed.payload.fbid;
      }
      const form = {
        av: uid,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "ProfileCometCoverPhotoUpdateMutation",
        doc_id: "8247793861913071",
        server_timestamps: true,
        variables: JSON.stringify({
          input: {
            cover_photo_id: String(photoID),
            focus: {
              x: options.focusX != null ? options.focusX : 0.5,
              y: options.focusY != null ? options.focusY : 0.5
            },
            target_user_id: uid,
            actor_id: uid,
            client_mutation_id: Math.round(Math.random() * 19).toString()
          },
          scale: 1,
          contextualProfileContext: null
        })
      };
      const resData = await defaultFuncs
        .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
        .then(parseAndCheckLogin(ctx, defaultFuncs));
      if (resData.errors) throw resData;
      const photo = resData.data && resData.data.user_update_cover_photo;
      if (!photo) throw resData;
      const url = photo.user && photo.user.cover_photo && photo.user.cover_photo.photo && photo.user.cover_photo.photo.url;
      return { photoID, url };
    })();
  }

  function changeCoverMobile(image, options) {
    const uid = String(ctx.i_userID || ctx.userID);
    const cc = (ctx.globalOptions && ctx.globalOptions.countryCode) || "BD";
    return (async () => {
      const photoID =
        typeof image === "string" && /^\d{8,}$/.test(image) ? image : await mobile.uploadPhoto(ctx, image);
      const body = new URLSearchParams({
        qn: mobile.uuid(),
        photo: photoID,
        focus_x: String(options.focusX != null ? options.focusX : 0.5),
        focus_y: String(options.focusY != null ? options.focusY : 0.5),
        cover_photo_type: "PHOTO",
        cover_video_type: "SLIDESHOW",
        no_feed_story: "true",
        locale: "en_US",
        client_country_code: cc,
        fb_api_req_friendly_name: "publish-photo"
      }).toString();
      const { status, body: res } = await mobile.batch(
        ctx,
        [{ method: "POST", body, name: "publish", omit_response_on_success: false, relative_url: uid + "/cover" }],
        "single_photo_publish",
        "PhotoPublisher"
      );
      const first = Array.isArray(res) ? [].concat(res[0] || []) : [];
      const head = first.find((x) => x && typeof x.code === "number");
      if (status >= 400 || (head && head.code >= 400)) {
        throw mobile.toError({ error: { message: "changeCover failed (code " + (head ? head.code : status) + ")" }, res }, status);
      }
      return { photoID };
    })();
  }

  return function changeCover(image, options, callback) {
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
    if (!image) {
      callback(new Error("changeCover: image is required"));
      return returnPromise;
    }
    changeCoverWeb(image, options)
      .catch((err) => {
        if (ctx.globalOptions && ctx.globalOptions.accessToken) return changeCoverMobile(image, options);
        throw err;
      })
      .then((r) => callback(null, r))
      .catch((err) => {
        log.error("changeCover", err);
        callback(err);
      });
    return returnPromise;
  };
};
