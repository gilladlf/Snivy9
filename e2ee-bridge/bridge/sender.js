'use strict';

/**
 * Send flow: open a thread, type into the composer, press Enter, and verify
 * the message appears in the DOM before claiming success (fbkit's rule:
 * refuse to claim success it did not verify).
 *
 * E2EE threads live at /messages/e2ee/t/<threadId>/ on messenger.com, plain
 * threads at /messages/t/<threadId>/ (REPORTED, fbkit + messenger-ops skill;
 * see docs/RESEARCH.md §3). The sender navigates to the E2EE URL first; if
 * the thread opens only as a plain thread, the send fails with NOT_E2EE
 * (when e2ee is requested) instead of silently sending unencrypted.
 *
 * Pure-ish design: sendMessage takes a page object, so tests pass a fake.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { allSelectors } = require('./selectors');
const { BridgeError } = require('./errors');

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_POLL_MS = 500;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB cap for downloaded images
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB cap for downloaded audio (voice messages)
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'opus', 'aac', 'flac']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildThreadUrl(baseUrl, threadId, { e2ee = true } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const segment = e2ee ? 'messages/e2ee/t' : 'messages/t';
  return `${base}/${segment}/${encodeURIComponent(threadId)}`;
}

// Runs inside the page (Playwright serializes it). Finds the most recent
// message row whose text exactly matches the sent text.
function findSentMessage(searchText) {
  const wanted = String(searchText || '').trim();
  if (!wanted) return null;
  const rows = document.querySelectorAll('[data-testid="message"], [data-message-id]');
  let found = null;
  rows.forEach((row) => {
    if ((row.textContent || '').trim() === wanted) {
      found = { id: row.getAttribute('data-message-id') || row.getAttribute('id') || null };
    }
  });
  return found;
}

/** Local fallback id when the confirmed DOM node carries no message id. */
function localMessageId() {
  return `bridge-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

async function waitForComposer(page, timeoutMs) {
  for (const selector of allSelectors('composer')) {
    try {
      await page.waitForSelector(selector, { timeout: timeoutMs, state: 'visible' });
      return page.locator(selector);
    } catch {
      // Try the next selector.
    }
  }
  return null;
}

async function tryOpenThread(page, url, timeoutMs) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  } catch {
    return { opened: false, url: null, composer: null };
  }
  const composer = await waitForComposer(page, timeoutMs);
  if (!composer) return { opened: false, url: null, composer: null };
  let currentUrl = null;
  try {
    currentUrl = page.url();
  } catch {
    // Ignore — URL check is best-effort.
  }
  return { opened: true, url: currentUrl, composer };
}

async function typeAndSend(page, composer, text) {
  await composer.click();
  try {
    await composer.fill(text);
  } catch {
    // contenteditable fill is not supported by every Playwright version.
    await page.keyboard.type(text);
  }
  // Enter sends in the Messenger composer (per prior art).
  await page.keyboard.press('Enter');
}

/**
 * Best-effort threaded reply: find the target message in the DOM, hover it
 * to reveal its action bar, and click its Reply control so the composer
 * opens in quote/reply mode. Returns true when reply mode looks active,
 * false otherwise. NEVER throws and never blocks the send — a false result
 * just means the caller sends as a normal (non-quoted) message. The reply
 * selectors are fragile (Meta renames them), so every step is guarded and
 * any failure falls through to false.
 */
async function tryEnterReplyMode(page, messageId) {
  try {
    if (typeof messageId !== 'string' || !messageId.trim()) return false;
    const esc = messageId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const msg = page.locator(`[data-message-id="${esc}"], [id="${esc}"]`).first();
    if ((await msg.count().catch(() => 0)) === 0) return false;
    await msg.scrollIntoViewIfNeeded().catch(() => {});
    await msg.hover({ timeout: 3000 }).catch(() => {});
    // The reply control lives in the hover action bar. Scope the search to
    // the message's subtree first (avoids clicking another message's
    // button), then fall back to a page-level visible Reply control.
    const scoped = msg.locator('xpath=ancestor-or-self::*[1]');
    for (const sel of allSelectors('replyButton')) {
      const btn = scoped.locator(sel).first();
      if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click({ timeout: 3000 }).catch(() => {});
        await sleep(700);
        for (const q of allSelectors('replyQuote')) {
          const quote = page.locator(q).first();
          if ((await quote.count().catch(() => 0)) > 0 && (await quote.isVisible().catch(() => false))) return true;
        }
        // Clicked something but no quote appeared — treat as reply mode
        // anyway only if the composer gained a reply context; otherwise
        // the click may have hit the wrong control, so keep trying.
        return false;
      }
    }
    for (const sel of allSelectors('replyButton')) {
      const btn = page.locator(sel).first();
      if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click({ timeout: 3000 }).catch(() => {});
        await sleep(700);
        for (const q of allSelectors('replyQuote')) {
          const quote = page.locator(q).first();
          if ((await quote.count().catch(() => 0)) > 0 && (await quote.isVisible().catch(() => false))) return true;
        }
        return false;
      }
    }
    return false;
  } catch (_) {
    return false;
  }
}

async function waitForConfirmation(page, text, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const found = await page.evaluate(findSentMessage, text);
      if (found) return found;
    } catch {
      // Page may be mid-navigation; keep polling.
    }
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

/**
 * Resolve an image to a local file path: download an http(s) URL to a temp
 * file (size-capped), or validate a local path. Returns the path, or null
 * when no image was requested. Throws BridgeError on failure.
 */
async function resolveImagePath({ imagePath, imageUrl } = {}) {
  if (imageUrl) {
    if (typeof imageUrl !== 'string' || !/^https?:\/\//.test(imageUrl))
      throw new BridgeError('BAD_REQUEST', 'imageUrl must be an http(s) URL');
    const res = await fetch(imageUrl, { redirect: 'follow' });
    if (!res.ok) throw new BridgeError('SEND_TIMEOUT', `could not download image: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) throw new BridgeError('SEND_TIMEOUT', 'downloaded image is empty');
    if (buf.length > MAX_IMAGE_BYTES) throw new BridgeError('BAD_REQUEST', `image exceeds ${MAX_IMAGE_BYTES} bytes`);
    const ext = (imageUrl.split('.').pop() || 'jpg').split(/[?#]/)[0].replace(/[^a-z0-9]/gi, '') || 'jpg';
    const tmp = path.join(os.tmpdir(), `bridge-img-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext.slice(0, 5)}`);
    await fs.promises.writeFile(tmp, buf);
    return { path: tmp, temp: true };
  }
  if (imagePath) {
    if (typeof imagePath !== 'string' || !imagePath.trim())
      throw new BridgeError('BAD_REQUEST', 'imagePath must be a non-empty string');
    const st = await fs.promises.stat(imagePath).catch(() => null);
    if (!st || !st.isFile()) throw new BridgeError('BAD_REQUEST', `image file not found: ${imagePath}`);
    if (st.size === 0) throw new BridgeError('BAD_REQUEST', 'image file is empty');
    if (st.size > MAX_IMAGE_BYTES) throw new BridgeError('BAD_REQUEST', `image exceeds ${MAX_IMAGE_BYTES} bytes`);
    return { path: imagePath, temp: false };
  }
  return null;
}

/** Count image messages currently rendered in the open thread. */
async function countImageMessages(page) {
  try {
    return await page.evaluate(() => document.querySelectorAll('[data-testid="message"] img').length);
  } catch {
    return 0;
  }
}

/**
 * Resolve an audio file (voice message) the same way images are resolved:
 * download an http(s) URL to a temp file (capped), or validate a local
 * path. Accepts mp3/wav/m4a/ogg/opus/aac/flac. Returns {path, temp} or null
 * when neither audioPath nor audioUrl was given.
 */
async function resolveAudioPath({ audioPath, audioUrl } = {}) {
  if (audioUrl) {
    if (typeof audioUrl !== 'string' || !/^https?:\/\//.test(audioUrl))
      throw new BridgeError('BAD_REQUEST', 'audioUrl must be an http(s) URL');
    const res = await fetch(audioUrl, { redirect: 'follow' });
    if (!res.ok) throw new BridgeError('SEND_TIMEOUT', `could not download audio: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) throw new BridgeError('SEND_TIMEOUT', 'downloaded audio is empty');
    if (buf.length > MAX_AUDIO_BYTES) throw new BridgeError('BAD_REQUEST', `audio exceeds ${MAX_AUDIO_BYTES} bytes`);
    const ext = (audioUrl.split('.').pop() || 'mp3').split(/[?#]/)[0].replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    const safeExt = AUDIO_EXTENSIONS.has(ext) ? ext : 'mp3';
    const tmp = path.join(os.tmpdir(), `bridge-audio-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${safeExt}`);
    await fs.promises.writeFile(tmp, buf);
    return { path: tmp, temp: true };
  }
  if (audioPath) {
    if (typeof audioPath !== 'string' || !audioPath.trim())
      throw new BridgeError('BAD_REQUEST', 'audioPath must be a non-empty string');
    const st = await fs.promises.stat(audioPath).catch(() => null);
    if (!st || !st.isFile()) throw new BridgeError('BAD_REQUEST', `audio file not found: ${audioPath}`);
    if (st.size === 0) throw new BridgeError('BAD_REQUEST', 'audio file is empty');
    if (st.size > MAX_AUDIO_BYTES) throw new BridgeError('BAD_REQUEST', `audio exceeds ${MAX_AUDIO_BYTES} bytes`);
    return { path: audioPath, temp: false };
  }
  return null;
}

/** Count audio/voice messages currently rendered in the open thread. */
async function countAudioMessages(page) {
  try {
    return await page.evaluate(() => document.querySelectorAll('[data-testid="message"] audio').length);
  } catch {
    return 0;
  }
}

/**
 * Attach a local image file to the composer via the file input.
 * Playwright setInputFiles works on hidden inputs, so no click is needed
 * when the input exists. When no file input is present, try the attach
 * button(s) first, then look again. Throws SEND_TIMEOUT when no input
 * can be found.
 */
async function attachImageFile(page, imagePath, timeoutMs) {
  const trySetFiles = async () => {
    const input = page.locator('input[type="file"]').first();
    try {
      await input.waitFor({ timeout: 3000, state: 'attached' });
      await input.setInputFiles(imagePath);
      return true;
    } catch {
      return false;
    }
  };
  if (await trySetFiles()) return true;
  // No file input yet — try opening the attach menu, then retry.
  const attachSelectors = ['[aria-label="Attach a file"]', '[aria-label*="Attach" i]', '[aria-label*="Add photo" i]', '[aria-label*="Add file" i]'];
  for (const sel of attachSelectors) {
    try {
      const btn = page.locator(sel).first();
      await btn.waitFor({ timeout: 2000, state: 'visible' });
      await btn.click();
      await sleep(800);
      if (await trySetFiles()) return true;
    } catch {
      // Try the next selector.
    }
  }
  throw new BridgeError('SEND_TIMEOUT', 'could not find a file input to attach the image (Messenger composer changed?)');
}

/** Wait until a new image message appears (count increased), or null. */
async function waitForImageConfirmation(page, beforeCount, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const now = await countImageMessages(page);
      if (now > beforeCount) return { id: null };
    } catch {
      // Page may be mid-navigation; keep polling.
    }
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

/** Wait until a new audio/voice message appears (count increased), or null. */
async function waitForAudioConfirmation(page, beforeCount, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const now = await countAudioMessages(page);
      if (now > beforeCount) return { id: null };
    } catch {
      // Page may be mid-navigation; keep polling.
    }
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

async function sendMessage(page, threadId, text, options = {}) {
  const {
    baseUrl = 'https://www.messenger.com',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    pollMs = DEFAULT_POLL_MS,
    e2ee = true,
    imagePath,
    imageUrl,
    audioPath,
    audioUrl,
    replyToMessageId,
  } = options;

  if (!page) throw new BridgeError('BRIDGE_NOT_READY', 'no browser page available');
  if (typeof threadId !== 'string' || !threadId.trim()) {
    throw new BridgeError('BAD_REQUEST', 'threadId must be a non-empty string');
  }
  const hasText = typeof text === 'string' && text.trim().length > 0;
  // Resolve the image first (download or validate) so a bad image fails
  // fast, before opening the thread. Text may be empty when an image is
  // provided (image-only message).
  let resolvedImage = null;
  try {
    resolvedImage = await resolveImagePath({ imagePath, imageUrl });
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    throw new BridgeError('SEND_TIMEOUT', `could not resolve image: ${err.message}`);
  }
  // Resolve audio (voice message) the same way. Text may be empty when
  // audio is provided (voice-only message). An audio file attached via the
  // composer file input is delivered as a playable audio/voice message.
  let resolvedAudio = null;
  try {
    resolvedAudio = await resolveAudioPath({ audioPath, audioUrl });
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    throw new BridgeError('SEND_TIMEOUT', `could not resolve audio: ${err.message}`);
  }
  if (!hasText && !resolvedImage && !resolvedAudio) {
    throw new BridgeError('BAD_REQUEST', 'text must be a non-empty string (or provide an image or audio)');
  }

  const e2eeUrl = buildThreadUrl(baseUrl, threadId, { e2ee: true });
  const plainUrl = buildThreadUrl(baseUrl, threadId, { e2ee: false });

  // Primary: the E2EE thread URL. If the thread is not E2EE, messenger.com
  // either redirects to the plain URL or the composer never appears there.
  let opened = await tryOpenThread(page, e2eeUrl, timeoutMs);
  let threadIsE2EE = false;
  if (opened.opened) {
    const landedOnE2EE = typeof opened.url === 'string' && opened.url.includes('/e2ee/');
    if (landedOnE2EE) {
      threadIsE2EE = true;
    } else if (e2ee) {
      // Thread exists but messenger.com served it as a plain (non-E2EE) thread.
      throw new BridgeError('NOT_E2EE', `thread ${threadId} is not end-to-end encrypted`);
    }
    // e2ee === false and we landed on a plain thread: fine, send here.
  } else {
    // E2EE URL did not open — try the plain URL to distinguish
    // "thread does not exist" from "thread exists but is not E2EE".
    const plain = await tryOpenThread(page, plainUrl, timeoutMs);
    if (!plain.opened) {
      throw new BridgeError('THREAD_NOT_FOUND', `thread ${threadId} could not be opened`);
    }
    if (e2ee) {
      throw new BridgeError('NOT_E2EE', `thread ${threadId} is not end-to-end encrypted`);
    }
    opened = plain;
  }

  // Threaded reply (best-effort): when the caller names the message being
  // answered, try to open the composer in quote/reply mode for it. A
  // failure here never blocks the send — the message just goes as a normal
  // (non-quoted) message. Attempted once, before any typing.
  let replyMode = false;
  if (typeof replyToMessageId === 'string' && replyToMessageId.trim()) {
    replyMode = await tryEnterReplyMode(page, replyToMessageId.trim());
  }

  // Image branch: attach the file, type an optional caption, send, and
  // verify a new image message appeared. Text-only flow below is untouched
  // when no image is provided.
  if (resolvedImage) {
    try {
      const beforeCount = await countImageMessages(page);
      let lastImageError = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          await attachImageFile(page, resolvedImage.path, timeoutMs);
          if (hasText) {
            const composer = opened.composer || (await waitForComposer(page, timeoutMs));
            if (!composer) throw new BridgeError('SEND_TIMEOUT', 'composer disappeared before sending');
            try {
              await composer.fill(text);
            } catch {
              await page.keyboard.type(text);
            }
          }
          await page.keyboard.press('Enter');
        } catch (err) {
          lastImageError = err instanceof BridgeError
            ? err
            : new BridgeError('SEND_TIMEOUT', `image send attempt ${attempt} failed: ${err.message}`);
          if (attempt >= maxAttempts) break;
          await sleep(pollMs);
          continue;
        }
        const confirmed = await waitForImageConfirmation(page, beforeCount, timeoutMs, pollMs);
        if (confirmed) {
          return {
            messageId: localMessageId(),
            threadId,
            e2ee: threadIsE2EE,
            attempts: attempt,
            image: true,
          };
        }
        lastImageError = new BridgeError(
          'SEND_TIMEOUT',
          `sent image did not appear in thread ${threadId} within ${timeoutMs}ms`,
        );
      }
      throw lastImageError;
    } finally {
      if (resolvedImage.temp) {
        await fs.promises.unlink(resolvedImage.path).catch(() => {});
      }
    }
  }

  // Audio branch (voice message): attach the audio file, type an optional
  // caption, send, and verify a new audio message appeared. Mirrors the
  // image branch. The composer file input accepts audio files; Messenger
  // delivers them as playable audio/voice messages. attachImageFile only
  // sets a file input, so it works for audio too.
  if (resolvedAudio) {
    try {
      const beforeCount = await countAudioMessages(page);
      let lastAudioError = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          await attachImageFile(page, resolvedAudio.path, timeoutMs);
          if (hasText) {
            const composer = opened.composer || (await waitForComposer(page, timeoutMs));
            if (!composer) throw new BridgeError('SEND_TIMEOUT', 'composer disappeared before sending');
            try {
              await composer.fill(text);
            } catch {
              await page.keyboard.type(text);
            }
          }
          await page.keyboard.press('Enter');
        } catch (err) {
          lastAudioError = err instanceof BridgeError
            ? err
            : new BridgeError('SEND_TIMEOUT', `audio send attempt ${attempt} failed: ${err.message}`);
          if (attempt >= maxAttempts) break;
          await sleep(pollMs);
          continue;
        }
        const confirmed = await waitForAudioConfirmation(page, beforeCount, timeoutMs, pollMs);
        if (confirmed) {
          return {
            messageId: localMessageId(),
            threadId,
            e2ee: threadIsE2EE,
            attempts: attempt,
            audio: true,
          };
        }
        lastAudioError = new BridgeError(
          'SEND_TIMEOUT',
          `sent audio did not appear in thread ${threadId} within ${timeoutMs}ms`,
        );
      }
      throw lastAudioError;
    } finally {
      if (resolvedAudio.temp) {
        await fs.promises.unlink(resolvedAudio.path).catch(() => {});
      }
    }
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const composer = opened.composer || (await waitForComposer(page, timeoutMs));
      if (!composer) throw new BridgeError('SEND_TIMEOUT', 'composer disappeared before sending');
      await typeAndSend(page, composer, text);
    } catch (err) {
      lastError = err instanceof BridgeError
        ? err
        : new BridgeError('SEND_TIMEOUT', `send attempt ${attempt} failed: ${err.message}`);
      if (attempt >= maxAttempts) break;
      await sleep(pollMs);
      continue;
    }
    const confirmed = await waitForConfirmation(page, text, timeoutMs, pollMs);
    if (confirmed) {
      return {
        messageId: confirmed.id || localMessageId(),
        threadId,
        e2ee: threadIsE2EE,
        attempts: attempt,
      };
    }
    lastError = new BridgeError(
      'SEND_TIMEOUT',
      `sent message did not appear in thread ${threadId} within ${timeoutMs}ms`,
    );
  }
  throw lastError;
}

module.exports = {
  buildThreadUrl,
  sendMessage,
  tryEnterReplyMode,
  findSentMessage,
  localMessageId,
  resolveImagePath,
  resolveAudioPath,
  attachImageFile,
  countImageMessages,
  countAudioMessages,
  waitForImageConfirmation,
  waitForAudioConfirmation,
  AUDIO_EXTENSIONS,
  MAX_AUDIO_BYTES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_ATTEMPTS,
};
