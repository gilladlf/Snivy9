const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const sharp = require("sharp");

// Lunart Image Edit API (own wrapper, port 8086). Edit an image with a
// prompt: reply to an image with "-edit <prompt>".
// The API rotates through multiple Lunart accounts, so when one account's
// credits run out the next one is used automatically.
// Model: pass a model word at the END of the prompt, e.g.
//   "-edit make it sunset --banana" (Nano Banana 2, 6 credits)
//   "-edit change the shirt to red --deal" (GPT 2.5 Deal, 1 credit)
// No model flag = default GPT Image 2.5 Flare (12 credits, best for edits).

// Last-arg model keywords -> Lunart Edit API model alias.
const MODEL_WORDS = {
  gpt25: "gpt25",
  flare: "gpt25",
  gpt26: "gpt26",
  gpt25sunburst: "gpt25sunburst",
  gpt26sunburst: "gpt26sunburst",
  gpt2: "gpt2",
  deal: "deal",
  gpt25deal: "deal",
  banana: "banana",
  banana21: "banana21",
  bananapro: "bananapro",
  seedream: "seedream",
  seedream55: "seedream",
  flash: "flash",
};

// Strip leading dashes so "--banana", "-banana" and "banana" all match.
function normWord(w) {
  return String(w).toLowerCase().replace(/^--+/, "");
}

function lookupModel(word) {
  const key = normWord(word);
  return Object.prototype.hasOwnProperty.call(MODEL_WORDS, key)
    ? MODEL_WORDS[key]
    : null;
}

function parseModel(args) {
  if (!args || args.length === 0) return { model: "gpt25", rest: [] };
  const rest = [...args];
  // Model flag at the end of the prompt.
  const model = lookupModel(rest[rest.length - 1]);
  if (model) {
    rest.pop();
    return { model, rest };
  }
  return { model: "gpt25", rest };
}

function resolveEditApiUrl() {
  try {
    const cfg = global.GoatBot && global.GoatBot.config ? global.GoatBot.config : {};
    if (cfg.lunartEdit && cfg.lunartEdit.apiUrl) return cfg.lunartEdit.apiUrl;
  } catch (_) {}
  return "http://127.0.0.1:8086";
}

module.exports = {
  config: {
    name: "edit",
    version: "1.0",
    author: "Ariyan",
    countDown: 10,
    role: 0,
    category: "ai",
    description: "Edit an image with AI via the Lunart Edit API. Reply to an image with '-edit <prompt>'.",
    guide: {
      en: "-edit <prompt> (reply to an image)\n-edit <prompt> --banana (Nano Banana 2, 6 credits)\n-edit <prompt> --deal (GPT 2.5 Deal, 1 credit)\n-edit <prompt> --seedream (Seedream 5.5, 4 credits)\nModels: gpt25 (default, 12cr), gpt26 (12cr), deal (1cr), banana (6cr), banana21 (8cr), bananapro (10cr), seedream (4cr), flash (4cr)",
    },
    aliases: ["edit2", "ledit", "lunartedit"],
  },

  onStart: async function ({ api, event, args, message }) {
    const { model, rest } = parseModel(args);
    const prompt = rest.join(" ");

    // Image source: reply to an image, or a direct image URL in the args.
    let imageUrl = null;
    const replyAtts = (event.messageReply && event.messageReply.attachments) || [];
    for (const att of replyAtts) {
      if (att && att.url && att.type === "photo") { imageUrl = att.url; break; }
    }
    if (!imageUrl && replyAtts.length > 0 && replyAtts[0].url) imageUrl = replyAtts[0].url;
    if (!imageUrl) {
      const urlArg = rest.find((a) => /^https?:\/\//i.test(a));
      if (urlArg) imageUrl = urlArg;
    }

    if (!prompt || !imageUrl) {
      return message.reply(
        "Usage: reply to an image with -edit <prompt>\n" +
        "Example: -edit make the panda wear sunglasses\n" +
        "Models (put at the end): --banana (6cr), --deal (1cr), --seedream (4cr), --bananapro (10cr)\n" +
        "Default is GPT Image 2.5 Flare (12cr).",
      );
    }

    api.setMessageReaction("⏳", event.messageID, () => {}, true);

    try {
      const baseUrl = resolveEditApiUrl();
      const res = await axios.post(
        `${baseUrl}/v1/edit-and-wait`,
        { prompt, imageUrl, model, timeoutSeconds: 240 },
        { timeout: 300000 },
      );
      const data = res.data || {};

      if (data.status !== "succeeded" || !Array.isArray(data.imageUrls) || data.imageUrls.length === 0) {
        const reason = data.error || data.status || "unknown error";
        throw new Error(`Lunart edit failed: ${reason}`);
      }

      const outUrl = data.imageUrls[0];
      const imgRes = await axios.get(outUrl, { responseType: "arraybuffer", timeout: 60000 });
      const imgBuffer = Buffer.from(imgRes.data);

      const cacheDir = path.join(__dirname, "cache");
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir);

      const filePath = path.join(cacheDir, `edit_${event.senderID}.png`);
      await sharp(imgBuffer).png().toFile(filePath);

      const modelName = data.modelName || model;
      return api.sendMessage(
        {
          body: `Image Edited (Lunart, ${modelName})`,
          attachment: fs.createReadStream(filePath),
        },
        event.threadID,
        (err) => {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          if (err) return;
          api.setMessageReaction("✅", event.messageID, () => {}, true);
        },
      );
    } catch (e) {
      api.setMessageReaction("❌", event.messageID, () => {}, true);
      return message.reply(`Edit failed: ${e.message}`);
    }
  },
};
