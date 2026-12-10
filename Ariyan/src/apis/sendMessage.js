"use strict";

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const utils = require('../utils');
const { globalAntiSuspension } = require('../utils/antiSuspension');
const { getCachedE2EE, markE2EE } = require('./isE2EEThread');
const { getTextEffectId } = require('../utils/textEffects');
// NOTE: the custom `.NKX-E2EE|` encrypt hook was removed with its
// module (not shipped in this tree; never enabled; group-only; unrelated to
// Meta's Messenger E2EE). See E2EE_VERDICT.md.

// E2EE fail-fast (see E2EE_VERDICT.md §5): never post plaintext to a thread
// known to be end-to-end encrypted, and never retry a thread Facebook says
// cannot be replied to. Both checks are cache-only (no network): the E2EE
// cache is filled by isE2EEThread()/send-failure detection, the thread cache
// by getThreadInfo(). Throws an Error named "E2EE_THREAD" (or "CANNOT_REPLY"
// for non-encryption reasons).
function failFastIfE2EE(ctx, threadID, isSingleUser) {
  if (!isSingleUser || Array.isArray(threadID)) return;
  const tid = String(threadID);
  if (getCachedE2EE(ctx, tid) === true) {
    const err = new Error(`Cannot send to thread ${tid}: it is end-to-end encrypted (E2EE) and this bot cannot send to E2EE threads (see E2EE_VERDICT.md)`);
    err.name = "E2EE_THREAD";
    throw err;
  }
  const cachedInfo = ctx.cache ? ctx.cache.get("thread_" + tid) : null;
  if (cachedInfo && cachedInfo.canReply === false) {
    const reason = cachedInfo.cannotReplyReason || "unknown";
    const isE2EEish = /e2ee|end[- ]to[- ]end|encrypt/i.test(String(reason));
    if (isE2EEish) markE2EE(ctx, tid, true);
    const err = new Error(`Cannot send to thread ${tid}: Facebook reports this thread cannot be replied to (cannot_reply_reason: ${reason})`);
    err.name = isE2EEish ? "E2EE_THREAD" : "CANNOT_REPLY";
    throw err;
  }
}

// Detects E2EE-related send failures by error text. Facebook's exact error
// codes for E2EE sends are NOT documented here — they need a live test
// (E2EE_VERDICT.md §6); do not invent codes. Text matching is the honest
// approach until a live failure is observed.
const E2EE_ERROR_RE = /e2ee|end[- ]to[- ]end|encrypted/i;
function isE2EESendError(err) {
  if (!err) return false;
  return E2EE_ERROR_RE.test(String(err.message || err));
}

// E2EE bridge send (opt-in, see bot/e2eeBridge/): routes a message through
// the local messenger-e2ee-bridge HTTP API instead of Mercury. The bridge
// confirms the send itself, so this returns the same result shape as
// sendContent. Only call when ctx.e2eeBridge exists (attached at login by
// bot/e2eeBridge/setup.js). Effect props and mentions are NOT supported on
// this path — they are silently ignored here (see CHANGES.md §18). One image
// attachment IS supported (sent via the bridge composer). A threaded reply
// IS supported best-effort: replyToMessageId names the message being
// answered and the bridge tries to open the composer in quote/reply mode
// for it; when that is not possible the message is sent normally.
async function sendViaBridge(ctx, threadID, text, image, replyToMessage, audio) {
  const options = {};
  if (image && typeof image.imageUrl === 'string') options.imageUrl = image.imageUrl;
  if (image && typeof image.imagePath === 'string') options.imagePath = image.imagePath;
  if (audio && typeof audio.audioUrl === 'string') options.audioUrl = audio.audioUrl;
  if (audio && typeof audio.audioPath === 'string') options.audioPath = audio.audioPath;
  if (typeof replyToMessage === 'string' && replyToMessage) options.replyToMessageId = replyToMessage;
  const result = await ctx.e2eeBridge.send(String(threadID), text, options);
  return { threadID: String(threadID), messageID: result.messageId, timestamp: Date.now() };
}

/**
 * Extract one image for the bridge from a sendMessage msg. Handles the
 * shapes commands produce: a URL string, a local path string, a readable
 * stream (getStreamFromURL returns one, usually with .path pointing at a
 * temp file), or an array of those. A stream without a usable .path is
 * piped to a temp file. Returns {imagePath|imageUrl, temp} or null when
 * there is no usable image. Never throws — an unusable image just means
 * the text-only bridge path is used.
 */
async function extractBridgeImage(msg) {
  try {
    const raw = msg && (msg.attachment !== undefined ? msg.attachment : msg.attachments);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first) return null;
    if (typeof first === 'string') {
      if (/^https?:\/\//.test(first)) return { imageUrl: first, temp: false };
      return { imagePath: first, temp: false };
    }
    if (typeof first === 'object') {
      if (typeof first.url === 'string' && /^https?:\/\//.test(first.url)) return { imageUrl: first.url, temp: false };
      if (typeof first.path === 'string' && first.path && !/^https?:\/\//.test(first.path)) {
        const st = await fs.promises.stat(first.path).catch(() => null);
        if (st && st.isFile()) return { imagePath: first.path, temp: false };
      }
      if (typeof first.pipe === 'function') {
        // Preserve the image extension from the stream's suggested path
        // (getStreamFromURL names it from the content-type, e.g. .jpg).
        // A ".bin" temp file is NOT recognised as an image by Messenger —
        // the bridge attaches it as a generic file and the user sees a
        // file/PNG instead of an inline image. Fall back to .jpg.
        const suggested = typeof first.path === 'string' ? first.path : '';
        const extMatch = suggested.match(/\.([a-z0-9]{2,5})$/i);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
        const tmp = path.join(os.tmpdir(), `goat2-img-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`);
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(tmp);
          first.pipe(out);
          out.on('finish', resolve);
          out.on('error', reject);
          first.on('error', reject);
        });
        return { imagePath: tmp, temp: true };
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

async function cleanupBridgeImage(image) {
  if (image && image.temp && typeof image.imagePath === 'string') {
    await fs.promises.unlink(image.imagePath).catch(() => {});
  }
}

const BRIDGE_AUDIO_EXTS = new Set(['mp3', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'flac']);

/** True when a filename/URL/stream path looks like an audio file. */
function looksLikeAudio(name) {
  if (typeof name !== 'string') return false;
  const m = name.match(/\.([a-z0-9]{2,5})(?:[?#].*)?$/i);
  return !!m && BRIDGE_AUDIO_EXTS.has(m[1].toLowerCase());
}

/**
 * Extract an audio (voice message) attachment for the bridge, mirroring
 * extractBridgeImage. Returns {audioUrl} / {audioPath, temp} or null.
 * Detects audio by file extension (mp3/wav/m4a/ogg/opus/aac/flac) on the
 * URL, path, or stream's suggested path. Non-audio attachments return null
 * so the caller falls through to the image extractor.
 */
async function extractBridgeAudio(msg) {
  try {
    const raw = msg && (msg.attachment !== undefined ? msg.attachment : msg.attachments);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first) return null;
    if (typeof first === 'string') {
      if (/^https?:\/\//.test(first)) return looksLikeAudio(first) ? { audioUrl: first, temp: false } : null;
      return looksLikeAudio(first) ? { audioPath: first, temp: false } : null;
    }
    if (typeof first === 'object') {
      if (typeof first.url === 'string' && /^https?:\/\//.test(first.url)) {
        return looksLikeAudio(first.url) ? { audioUrl: first.url, temp: false } : null;
      }
      if (typeof first.path === 'string' && first.path && !/^https?:\/\//.test(first.path)) {
        if (!looksLikeAudio(first.path)) return null;
        const st = await fs.promises.stat(first.path).catch(() => null);
        if (st && st.isFile()) return { audioPath: first.path, temp: false };
        // A stream with a usable .path falls through to the pipe branch.
        if (typeof first.pipe !== 'function') return null;
      }
      if (typeof first.pipe === 'function') {
        const suggested = typeof first.path === 'string' ? first.path : '';
        if (!looksLikeAudio(suggested)) return null;
        const extMatch = suggested.match(/\.([a-z0-9]{2,5})$/i);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3';
        const tmp = path.join(os.tmpdir(), `goat2-audio-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`);
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(tmp);
          first.pipe(out);
          out.on('finish', resolve);
          out.on('error', reject);
          first.on('error', reject);
        });
        return { audioPath: tmp, temp: true };
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

async function cleanupBridgeAudio(audio) {
  if (audio && audio.temp && typeof audio.audioPath === 'string') {
    await fs.promises.unlink(audio.audioPath).catch(() => {});
  }
}

const allowedProperties = {
  attachment: true,
  url: true,
  sticker: true,
  emoji: true,
  emojiSize: true,
  body: true,
  mentions: true,
  location: true,
  effect: true,
  textEffect: true,
  text_effect_ids: true,
};

module.exports = (defaultFuncs, api, ctx) => {
  function getThreadCache() {
    if (!ctx.threadTypeCache) ctx.threadTypeCache = Object.create(null);
    return ctx.threadTypeCache;
  }

  async function isGroupThread(threadID, explicitIsGroup) {
    if (utils.getType(explicitIsGroup) === "Boolean") return !!explicitIsGroup;
    const tid = threadID.toString();
    const cache = getThreadCache();
    if (Object.prototype.hasOwnProperty.call(cache, tid)) return !!cache[tid];
    try {
      const info = await api.getThreadInfo(tid);
      cache[tid] = !!info.isGroup;
      return !!info.isGroup;
    } catch (_) {
      // getThreadInfo fails for E2EE threads (Facebook returns a GraphQL
      // field_exception — the thread info is unreadable because it is
      // encrypted). But an E2EE thread is always a 1:1 inbox thread in
      // this bot's use case (the bridge only watches 1:1 threads), so a
      // thread already cached as E2EE is single-user, not a group. The
      // old length fallback (16+ digits = group) misclassified the E2EE
      // inbox thread and skipped the bridge route entirely.
      if (getCachedE2EE(ctx, tid) === true) {
        cache[tid] = false;
        return false;
      }
      const fallback = tid.length >= 16;
      cache[tid] = fallback;
      return fallback;
    }
  }

  function detectAttachmentType(attachment) {
    const path = attachment.path || '';
    const ext = path.toLowerCase().split('.').pop();

    const audioTypes = ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'flac'];
    const videoTypes = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv'];
    const imageTypes = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg'];

    if (audioTypes.includes(ext)) return { voice_clip: "true" };
    if (videoTypes.includes(ext)) return { video: "true" };
    if (imageTypes.includes(ext)) return { image: "true" };
    return { file: "true" };
  }

  async function uploadSingleAttachment(attachment, threadIDHint) {
    if (!utils.isReadableStream(attachment)) {
      throw new Error("Attachment should be a readable stream and not " + utils.getType(attachment) + ".");
    }
    const uploadType = detectAttachmentType(attachment);
    const oksir = await defaultFuncs.postFormData(
      "https://upload.facebook.com/ajax/mercury/upload.php",
      ctx.jar,
      { upload_1024: attachment, ...uploadType },
      {},
      { ...ctx, requestThreadID: threadIDHint }
    ).then(utils.parseAndCheckLogin(ctx, defaultFuncs));

    if (oksir.error) throw new Error(JSON.stringify(oksir));
    return oksir.payload.metadata[0];
  }

  async function uploadAttachment(attachments, threadIDHint) {
    const CONCURRENT_UPLOADS = 3;
    const uploads = [];
    for (let i = 0; i < attachments.length; i += CONCURRENT_UPLOADS) {
      const batch = attachments.slice(i, i + CONCURRENT_UPLOADS);
      const results = await Promise.all(batch.map(a => uploadSingleAttachment(a, threadIDHint)));
      uploads.push(...results);
      if (i + CONCURRENT_UPLOADS < attachments.length) {
        await globalAntiSuspension.addSmartDelay();
      }
    }
    return uploads;
  }

  async function getUrl(url) {
    const resData = await defaultFuncs.post(
      "https://www.facebook.com/message_share_attachment/fromURI/",
      ctx.jar,
      { image_height: 960, image_width: 960, uri: url }
    ).then(utils.parseAndCheckLogin(ctx, defaultFuncs));
    if (!resData || resData.error || !resData.payload) throw new Error("Invalid url");
    return resData.payload.share_data.share_params;
  }

  async function sendContent(form, threadID, isSingleUser, messageAndOTID) {
    if (utils.getType(threadID) === "Array") {
      for (let i = 0; i < threadID.length; i++) {
        form["specific_to_list[" + i + "]"] = "fbid:" + threadID[i];
      }
      form["specific_to_list[" + threadID.length + "]"] = "fbid:" + ctx.userID;
      form["client_thread_id"] = "root:" + messageAndOTID;
      utils.log("sendMessage", "Sending message to multiple users: " + threadID);
    } else {
      if (isSingleUser) {
        form["specific_to_list[0]"] = "fbid:" + threadID;
        form["specific_to_list[1]"] = "fbid:" + ctx.userID;
        form["other_user_fbid"] = threadID;
        form["client_thread_id"] = "root:" + messageAndOTID;
      } else {
        form["thread_fbid"] = threadID;
      }
    }

    if (ctx.globalOptions.pageID) {
      form["author"] = "fbid:" + ctx.globalOptions.pageID;
      form["specific_to_list[1]"] = "fbid:" + ctx.globalOptions.pageID;
      form["creator_info[creatorID]"] = ctx.userID;
      form["creator_info[creatorType]"] = "direct_admin";
      form["creator_info[labelType]"] = "sent_message";
      form["creator_info[pageID]"] = ctx.globalOptions.pageID;
      form["request_user_id"] = ctx.globalOptions.pageID;
      form["creator_info[profileURI]"] = "https://www.facebook.com/profile.php?id=" + ctx.userID;
    }

    const resData = await defaultFuncs.post(
      "https://www.facebook.com/messaging/send/",
      ctx.jar,
      form,
      { ...ctx, requestThreadID: threadID }
    ).then(utils.parseAndCheckLogin(ctx, defaultFuncs));

    if (!resData) throw new Error("Send message failed.");
    if (resData.error) {
      if (resData.error === 1545012) {
        utils.warn("sendMessage", "Got error 1545012. This might mean that you're not part of the conversation " + threadID);
      }
      // Check for suspension signals in error
      globalAntiSuspension.detectSuspensionSignal(String(resData.error) + ' ' + JSON.stringify(resData));
      throw new Error(JSON.stringify(resData));
    }

    const messageInfo = resData.payload.actions.reduce((p, v) => {
      return { threadID: v.thread_fbid, messageID: v.message_id, timestamp: v.timestamp } || p;
    }, null);
    return messageInfo;
  }

  return async (msg, threadID, callback, replyToMessage, isGroup) => {
    if (!callback && (utils.getType(threadID) === "Function" || utils.getType(threadID) === "AsyncFunction")) {
      throw new Error("Pass a threadID as a second argument.");
    }
    if (!replyToMessage && utils.getType(callback) === "String") {
      replyToMessage = callback;
      callback = undefined;
    }

    let resolveFunc = () => {};
    let rejectFunc = () => {};
    let returnPromise = new Promise((resolve, reject) => {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      callback = (err, data) => {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    let msgType = utils.getType(msg);
    let threadIDType = utils.getType(threadID);
    let messageIDType = utils.getType(replyToMessage);

    if (msgType !== "String" && msgType !== "Object") {
      return callback(new Error("Message should be of type string or object and not " + msgType + "."));
    }
    if (threadIDType !== "Array" && threadIDType !== "Number" && threadIDType !== "String") {
      return callback(new Error("ThreadID should be of type number, string, or array and not " + threadIDType + "."));
    }
    if (replyToMessage && messageIDType !== 'String') {
      return callback(new Error("MessageID should be of type string and not " + messageIDType + "."));
    }

    if (!ctx.validator.isValidMessage(msg)) {
      return callback(new Error("Invalid message content"));
    }
    const threadIDs = Array.isArray(threadID) ? threadID : [threadID];
    if (!ctx.validator.validateIDArray(threadIDs, ctx.validator.isValidThreadID)) {
      return callback(new Error("Invalid thread ID(s)"));
    }

    if (msgType === "String") msg = { body: msg };

    let disallowedProperties = Object.keys(msg).filter(prop => !allowedProperties[prop]);
    if (disallowedProperties.length > 0) {
      return callback(new Error("Dissallowed props: `" + disallowedProperties.join(", ") + "`"));
    }

    try {
      let messageAndOTID = utils.generateOfflineThreadingID();

      // Resolve 1:1 vs group early so the E2EE fail-fast runs BEFORE any
      // attachment upload — uploading to a thread we cannot send to is
      // wasted work. Throws E2EE_THREAD / CANNOT_REPLY (delivered via the
      // catch below).
      const isSingleUser = !(await isGroupThread(threadID, isGroup));

      // E2EE bridge route (opt-in): a thread already known to be E2EE goes
      // straight to the bridge — skipping the Mercury form build, attachment
      // uploads, typing simulation and the per-thread queue entirely (the
      // bridge confirms sends itself; the anti-suspension queue is for the
      // Facebook paths). Message/threadID validation above still ran.
      // Without an attached bridge this block is skipped and the behavior
      // below is exactly as before (failFastIfE2EE throws E2EE_THREAD).
      if (isSingleUser && !Array.isArray(threadID) && ctx.e2eeBridge && typeof ctx.e2eeBridge.send === "function") {
        const tid = String(threadID);
        if (getCachedE2EE(ctx, tid) === true) {
          const bridgeText = (msg && msg.body) || "";
          const bridgeImage = await extractBridgeImage(msg);
          const bridgeAudio = bridgeImage ? null : await extractBridgeAudio(msg);
          if (bridgeText || bridgeImage || bridgeAudio) {
            try {
              const bridged = await sendViaBridge(ctx, tid, bridgeText, bridgeImage, replyToMessage, bridgeAudio);
              await cleanupBridgeImage(bridgeImage);
              await cleanupBridgeAudio(bridgeAudio);
              callback(null, bridged);
              return returnPromise;
            } catch (bridgeErr) {
              if (bridgeErr && bridgeErr.code === "NOT_E2EE") {
                // The thread is not encrypted after all — unmark it and fall
                // through to the normal send path (one attempt).
                await cleanupBridgeImage(bridgeImage);
                await cleanupBridgeAudio(bridgeAudio);
                markE2EE(ctx, tid, false);
              } else if (bridgeErr && bridgeErr.code === "SEND_TIMEOUT") {
                // Retry ONCE via the bridge, then report the failure. Do not
                // loop — the message may have sent without confirmation.
                try {
                  const retried = await sendViaBridge(ctx, tid, bridgeText, bridgeImage, replyToMessage, bridgeAudio);
                  await cleanupBridgeImage(bridgeImage);
                  await cleanupBridgeAudio(bridgeAudio);
                  callback(null, retried);
                } catch (retryErr) {
                  await cleanupBridgeImage(bridgeImage);
                  await cleanupBridgeAudio(bridgeAudio);
                  callback(retryErr);
                }
                return returnPromise;
              } else {
                // Fail closed: log and report, never crash, never hang.
                await cleanupBridgeImage(bridgeImage);
                await cleanupBridgeAudio(bridgeAudio);
                utils.warn("sendMessage", `E2EE bridge send failed for thread ${tid} (${(bridgeErr && bridgeErr.code) || "unknown"}): ${bridgeErr && bridgeErr.message}`);
                callback(bridgeErr);
                return returnPromise;
              }
            }
          }
          // Empty text and no image: an empty bridge send is meaningless —
          // fall through to the normal handling below (which fails fast
          // for E2EE).
          await cleanupBridgeImage(bridgeImage);
          await cleanupBridgeAudio(bridgeAudio);
        }
      }

      failFastIfE2EE(ctx, threadID, isSingleUser);

      let form = {
        client: "mercury",
        action_type: "ma-type:user-generated-message",
        author: "fbid:" + ctx.userID,
        timestamp: Date.now(),
        timestamp_absolute: "Today",
        timestamp_relative: utils.generateTimestampRelative(),
        timestamp_time_passed: "0",
        is_unread: false,
        is_cleared: false,
        is_forward: false,
        is_filtered_content: false,
        is_filtered_content_bh: false,
        is_filtered_content_account: false,
        is_filtered_content_quasar: false,
        is_filtered_content_invalid_app: false,
        is_spoof_warning: false,
        source: "source:chat:web",
        "source_tags[0]": "source:chat",
        ...(msg.body && { body: msg.body }),
        html_body: false,
        ui_push_phase: "V3",
        status: "0",
        offline_threading_id: messageAndOTID,
        message_id: messageAndOTID,
        threading_id: utils.generateThreadingID(ctx.clientID),
        "ephemeral_ttl_mode:": "0",
        manual_retry_cnt: "0",
        has_attachment: !!(msg.attachment || msg.url || msg.sticker),
        signatureID: utils.getSignatureID(),
        ...(replyToMessage && { replied_to_message_id: replyToMessage })
      };

      // Messenger message effect (bare-prefix reply only): one extra form
      // field on the SAME Mercury POST — zero extra round-trip. See
      // Ariyan/src/utils/textEffects.js (fire/confetti ID conflict unresolved).
      const textEffectId = getTextEffectId(msg);
      if (textEffectId) form.text_effect_id = textEffectId;

      if (msg.location) {
        if (!msg.location.latitude || !msg.location.longitude) {
          return callback(new Error("location property needs both latitude and longitude"));
        }
        form["location_attachment[coordinates][latitude]"] = msg.location.latitude;
        form["location_attachment[coordinates][longitude]"] = msg.location.longitude;
        form["location_attachment[is_current_location]"] = !!msg.location.current;
      }
      if (msg.sticker) form["sticker_id"] = msg.sticker;
      if (msg.attachment) {
        form.image_ids = [];
        form.gif_ids = [];
        form.file_ids = [];
        form.video_ids = [];
        form.audio_ids = [];
        if (utils.getType(msg.attachment) !== "Array") msg.attachment = [msg.attachment];
        const files = await uploadAttachment(msg.attachment, threadID);
        files.forEach(file => {
          const type = Object.keys(file)[0];
          form["" + type + "s"].push(file[type]);
        });
      }
      if (msg.url) {
        form["shareable_attachment[share_type]"] = "100";
        const params = await getUrl(msg.url);
        form["shareable_attachment[share_params]"] = params;
      }
      if (msg.emoji) {
        if (!msg.emojiSize) msg.emojiSize = "medium";
        if (msg.emojiSize !== "small" && msg.emojiSize !== "medium" && msg.emojiSize !== "large") {
          return callback(new Error("emojiSize property is invalid"));
        }
        if (form.body && form.body !== "") return callback(new Error("body is not empty"));
        form.body = msg.emoji;
        form["tags[0]"] = "hot_emoji_size:" + msg.emojiSize;
      }
      if (msg.mentions) {
        for (let i = 0; i < msg.mentions.length; i++) {
          const mention = msg.mentions[i];
          const tag = mention.tag;
          if (typeof tag !== "string") return callback(new Error("Mention tags must be strings."));
          const offset = msg.body.indexOf(tag, mention.fromIndex || 0);
          if (offset < 0) utils.warn("handleMention", 'Mention for "' + tag + '" not found in message string.');
          if (!mention.id) utils.warn("handleMention", "Mention id should be non-null.");
          const id = mention.id || 0;
          const emptyChar = '\u200E';
          form["body"] = emptyChar + msg.body;
          form["profile_xmd[" + i + "][offset]"] = offset + 1;
          form["profile_xmd[" + i + "][length]"] = tag.length;
          form["profile_xmd[" + i + "][id]"] = id;
          form["profile_xmd[" + i + "][type]"] = "p";
        }
      }

      // ── Optimised anti-suspension send flow ───────────────────────────────
      // Step 1: enforce thread throttle (single delay — no stacking).
      await globalAntiSuspension.prepareBeforeMessage(threadID, msg.body || '');

      // Step 2: start typing indicator BEFORE the typing delay so the delay
      // is "hidden" inside the visible typing indicator — zero extra latency.
      let typingStarted = false;
      let typingTimeout;
      const shouldSimulateTyping = ctx.globalOptions && ctx.globalOptions.simulateTyping && api.sendTypingIndicator;
      if (shouldSimulateTyping) {
        try {
          await api.sendTypingIndicator(true, threadID);
          typingStarted = true;

          // Typing delay runs while the indicator is already showing.
          const msgLen = (msg.body || '').length;
          const typingMs = await globalAntiSuspension.simulateTyping(threadID, msgLen);
          await new Promise(resolve => setTimeout(resolve, typingMs));

          typingTimeout = setTimeout(() => {
            if (typingStarted) {
              try { api.sendTypingIndicator(false, threadID); } catch (_) {}
              typingStarted = false;
            }
          }, 10000);
        } catch (_) {}
      }

      // Step 3: send, serialized per thread (enqueueForThread) so concurrent
      // command handlers can't burst into one thread.
      try {
        await globalAntiSuspension.enqueueForThread(threadID, async () => {
          try {
            const result = await sendContent(form, threadID, isSingleUser, messageAndOTID);
            globalAntiSuspension.recordSendSuccess(threadID);
            callback(null, result);
          } catch (primaryErr) {
            globalAntiSuspension.recordSendError(threadID);
            if (isE2EESendError(primaryErr)) {
              // E2EE bridge retry (opt-in): the normal path just proved this
              // thread is E2EE. If the bridge is attached, mark the thread
              // and retry ONCE via the bridge. On bridge failure the code
              // below still reports the ORIGINAL E2EE error (the caller
              // understands E2EE_THREAD, not bridge codes). Without a bridge
              // this block is skipped and the behavior below is unchanged.
              if (ctx.e2eeBridge && typeof ctx.e2eeBridge.send === "function" && !Array.isArray(threadID) && ((typeof msg.body === "string" && msg.body.length > 0) || msg.attachment !== undefined || msg.attachments !== undefined)) {
                markE2EE(ctx, String(threadID), true);
                const retryImage = await extractBridgeImage(msg);
                const retryAudio = retryImage ? null : await extractBridgeAudio(msg);
                try {
                  const bridged = await sendViaBridge(ctx, threadID, msg.body || "", retryImage, replyToMessage, retryAudio);
                  await cleanupBridgeImage(retryImage);
                  await cleanupBridgeAudio(retryAudio);
                  callback(null, bridged);
                  return;
                } catch (_) {
                  await cleanupBridgeImage(retryImage);
                  await cleanupBridgeAudio(retryAudio);
                  // Fall through to the original E2EE error below.
                }
              }
              // E2EE send failure: remember the thread so the next send
              // fails fast instead of retrying — and skip the MQTT fallback,
              // which would fail the same way.
              if (!Array.isArray(threadID)) markE2EE(ctx, String(threadID), true);
              const e2eeErr = new Error(`Cannot send to thread ${threadID}: Facebook rejected the send — the thread appears to be end-to-end encrypted (E2EE). This bot cannot send to E2EE threads (see E2EE_VERDICT.md). Original error: ${primaryErr.message}`);
              e2eeErr.name = "E2EE_THREAD";
              e2eeErr.cause = primaryErr;
              callback(e2eeErr);
              return;
            }
            // Fallback to MQTT for group threads or when HTTP send fails.
            if (api.sendMessageMqtt) {
              try {
                const mqttRes = await api.sendMessageMqtt(msg, threadID, replyToMessage);
                callback(null, mqttRes);
              } catch (fallbackErr) {
                callback(primaryErr);
              }
            } else {
              callback(primaryErr);
            }
          }
        });
      } finally {
        if (typingTimeout) clearTimeout(typingTimeout);
        if (typingStarted) {
          try { await api.sendTypingIndicator(false, threadID); } catch (_) {}
        }
      }
    } catch (err) {
      callback(err);
    }
    return returnPromise;
  };
};
