const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const sharp = require("sharp");

// Lunart Midjourney API (own wrapper, port 8085). One generation returns
// a single 2048x2048 image which is the Midjourney 2x2 grid of 4 images.
// U1-U4 crops one quadrant out of that grid and sends it full-size.
// The API rotates through multiple Lunart accounts, so when one account's
// credits run out the next one is used automatically.
// Version: pass a version word first, e.g. "-mj2 niji <prompt>" for Niji 7,
// "-mj2 7 <prompt>" for V7, or nothing for the default V8.2.

// First/last-arg version keywords -> Lunart version string.
// The flag goes at the END of the prompt, Midjourney style:
//   "-mj2 a cute cat --niji7" / "-mj2 a cute cat --niji 7" -> Niji 7
//   "-mj2 a cute cat --v 7" -> V7, "-mj2 a cute cat --v 8.1" -> V8.1
// No flag = default V8.2. A flag at the start also works.
const VERSION_WORDS = {
  niji: "niji 7",
  niji7: "niji 7",
  niji_7: "niji 7",
  "niji-7": "niji 7",
  7: "7",
  v7: "7",
  "8.1": "8.1",
  v81: "8.1",
  "8.2": "8.2",
  v82: "8.2",
};

// Strip leading dashes so "--niji7", "-niji7" and "niji7" all match.
function normWord(w) {
  return String(w).toLowerCase().replace(/^--+/, "");
}

function lookupVersion(word) {
  const key = normWord(word);
  return Object.prototype.hasOwnProperty.call(VERSION_WORDS, key)
    ? VERSION_WORDS[key]
    : null;
}

function parseVersion(args) {
  if (!args || args.length === 0) return { version: "8.2", rest: [] };
  const rest = [...args];

  // 1) Two-token flag at the end: "--niji 7", "--v 7", "--v 8.1", "--v 8.2".
  if (rest.length >= 2) {
    const flag = normWord(rest[rest.length - 2]);
    const num = normWord(rest[rest.length - 1]);
    if ((flag === "niji" || flag === "v") && Object.prototype.hasOwnProperty.call(VERSION_WORDS, num)) {
      const version = flag === "niji" ? "niji 7" : VERSION_WORDS[num];
      rest.splice(rest.length - 2, 2);
      return { version, rest };
    }
  }

  // 2) One-token flag at the end: "--niji7", "--niji", "--v7", "--v81", "--v82".
  if (rest.length >= 1) {
    const version = lookupVersion(rest[rest.length - 1]);
    if (version) {
      rest.pop();
      return { version, rest };
    }
  }

  // 3) One-token flag at the start (backwards compatible).
  if (rest.length >= 1) {
    const version = lookupVersion(rest[0]);
    if (version) {
      rest.shift();
      return { version, rest };
    }
  }

  return { version: "8.2", rest };
}

function resolveLunartApiUrl() {
  try {
    const config = require("../../config.json");
    if (config && config.lunart && typeof config.lunart.apiUrl === "string" && config.lunart.apiUrl.trim()) {
      return config.lunart.apiUrl.trim().replace(/\/+$/, "");
    }
  } catch (_) {
    // No config or no lunart section — fall through to env/default.
  }
  return (process.env.LUNART_API_URL || "http://127.0.0.1:8085").replace(/\/+$/, "");
}

// Quadrant (left, top) for each U-choice inside the 2048x2048 grid.
const QUADRANTS = {
  U1: { left: 0, top: 0 },
  U2: { left: 1024, top: 0 },
  U3: { left: 0, top: 1024 },
  U4: { left: 1024, top: 1024 },
};

module.exports = {
  config: {
    name: "mj2",
    version: "3.1",
    author: "Ariyan",
    countDown: 6,
    category: "ai",
    description: "Generate Midjourney images via the Lunart API (multi-account rotation). Put the version at the end: '-mj2 <prompt> --niji7' for Niji 7, default is V8.2.",
  },

  onStart: async function ({ api, event, args, message }) {
    const { version, rest } = parseVersion(args);
    const prompt = rest.join(" ");
    if (!prompt) return message.reply("Usage: -mj2 <prompt> (default V8.2)\n-mj2 <prompt> --niji7 (Niji 7)\n-mj2 <prompt> --niji 7 (Niji 7)\n-mj2 <prompt> --v 7 (V7)\n-mj2 <prompt> --v 8.1 (V8.1)\nExample: -mj2 a cute cat, anime style --niji7");

    api.setMessageReaction("⏳", event.messageID, () => {}, true);

    try {
      const baseUrl = resolveLunartApiUrl();
      const res = await axios.post(
        `${baseUrl}/v1/generate-and-wait`,
        { prompt, version, timeoutSeconds: 240 },
        { timeout: 300000 },
      );
      const data = res.data || {};

      if (data.status !== "succeeded" || !Array.isArray(data.imageUrls) || data.imageUrls.length === 0) {
        const reason = data.error || data.status || "unknown error";
        throw new Error(`Lunart generation failed: ${reason}`);
      }

      const gridUrl = data.imageUrls[0];
      const gridRes = await axios.get(gridUrl, { responseType: "arraybuffer", timeout: 60000 });
      const gridBuffer = Buffer.from(gridRes.data);

      const cacheDir = path.join(__dirname, "cache");
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir);

      const filePath = path.join(cacheDir, `mj2_${event.senderID}.png`);
      // The Lunart image is already a 2048x2048 grid; convert to png for send.
      await sharp(gridBuffer).png().toFile(filePath);

      return api.sendMessage(
        {
          body: `Midjourney Result (Lunart, ${version})\nReply with U1, U2, U3, or U4 to upscale.`,
          attachment: fs.createReadStream(filePath),
        },
        event.threadID,
        (err, info) => {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          if (err) return;

          api.setMessageReaction("✅", event.messageID, () => {}, true);

          global.GoatBot.onReply.set(info.messageID, {
            commandName: this.config.name,
            author: event.senderID,
            gridUrl,
          });
        },
        event.messageID,
      );
    } catch (err) {
      console.error("MJ2 ERROR:", err.message);
      api.setMessageReaction("❌", event.messageID, () => {}, true);
      const msg = err.response && err.response.data && err.response.data.error
        ? String(err.response.data.error)
        : err.message;
      return message.reply(`MJ2 failed: ${msg}`);
    }
  },

  onReply: async function ({ api, event, Reply, message }) {
    const { author, gridUrl } = Reply;
    if (event.senderID !== author) return;

    const choice = event.body.trim().toUpperCase();
    if (!(choice in QUADRANTS)) return;

    try {
      api.setMessageReaction("⏬", event.messageID, () => {}, true);

      const res = await axios.get(gridUrl, { responseType: "arraybuffer", timeout: 60000 });
      const q = QUADRANTS[choice];
      const single = await sharp(Buffer.from(res.data))
        .extract({ left: q.left, top: q.top, width: 1024, height: 1024 })
        .png()
        .toBuffer();

      const filePath = path.join(__dirname, "cache", `mj2up_${event.senderID}.png`);
      fs.writeFileSync(filePath, single);

      api.sendMessage(
        {
          body: `✨ Image ${choice}`,
          attachment: fs.createReadStream(filePath),
        },
        event.threadID,
        () => {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        },
        event.messageID,
      );
    } catch (e) {
      console.error("MJ2 UPSCALE ERROR:", e.message);
      api.setMessageReaction("❌", event.messageID, () => {}, true);
    }
  },
};
