const axios = require("axios");

const API = "https://sawwa-zb84.onrender.com";

const RATIOS = {
  "1:1": "10",
  "16:9": "20",
  "9:16": "30",
  "4:3": "40",
  "3:4": "50"
};

const MODELS = ["davinci2", "DaVinci2", "z-image"];

module.exports = {
  config: {
    name: "sawwa",
    version: "1.0",
    author: "Ariyan",
    countDown: 10,
    role: 0,
    category: "ai-image",
    guide: {
      en: "{pn} prompt --ar ratio --m model"
    }
  },

  onStart: async function ({ message, args, api }) {

    let ratio = "1:1";
    let model = null;
    let promptParts = [];

    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--ar") {
        ratio = args[i + 1];
        i++;
      } else if (args[i] === "--m") {
        model = args[i + 1];
        i++;
      } else {
        promptParts.push(args[i]);
      }
    }

    const prompt = promptParts.join(" ");

    if (!prompt) return message.reply("Prompt required.");
    if (!RATIOS[ratio]) return message.reply("Invalid ratio.");
    if (model && !MODELS.includes(model)) return message.reply("Invalid model.");

    try {

      let url = `${API}/generate?prompt=${encodeURIComponent(prompt)}&ratio=${ratio}`;
      if (model) url += `&model=${model}`;

      const gen = await axios.get(url);
      const taskId = gen.data.task_id;

      const loadingMsg = await message.reply(
`⏳ Lütfen bekleyin… görseliniz oluşturuluyor.
Bu işlem yaklaşık 1–2 dakika sürebilir.
Task ID: ${taskId}

Sabrınız için teşekkür ederiz.`
      );

      let image = null;

      for (let i = 0; i < 25; i++) {

        await new Promise(r => setTimeout(r, 7000));

        const status = await axios.get(`${API}/status/${taskId}`);

        if (status.data.status === "completed") {
          image = status.data.images[0];
          break;
        }
      }

      if (!image) throw new Error("Generation timeout");

      const stream = await axios.get(image, { responseType: "stream" });

      await api.unsendMessage(loadingMsg.messageID);

      await message.reply({
        body: `Image Generated\nPrompt: ${prompt}\nRatio: ${ratio}${model ? `\nModel: ${model}` : ""}`,
        attachment: stream.data
      });

    } catch (err) {
      message.reply(`Error: ${err.message}`);
    }
  }
};
