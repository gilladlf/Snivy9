const fs = require("fs");
const axios = require("axios");

// SECURITY: the API base URL used to be fetched at runtime from a GitHub raw
// file (raw.githubusercontent.com/mahmudx7/exe/main/baseApiUrl.json) on EVERY
// call — a hijacked file would redirect traffic to an attacker server. That
// file is GONE (HTTP 404 as of 2026-11-21), so this command was already
// broken. The runtime fetch is removed; to restore the command, put the real
// API base URL in MAHMUD_API_URL below (and review the endpoint first).
const MAHMUD_API_URL = ""; // e.g. "https://<api-host>" — empty = disabled
const baseApiUrl = async () => {
  if (!MAHMUD_API_URL)
    throw new Error("myboy API is disabled: the upstream base-URL config file is gone (404) — set MAHMUD_API_URL in scripts/cmds/myboy.js to restore it");
  return MAHMUD_API_URL;
};

/**
* @author Ariyan
* @author: do not delete it
*/

module.exports.config = {
  name: "myboy",
  version: "1.7",
  role: 0,
  author: "MahMUD",
  category: "love",
  cooldowns: 5
};

module.exports.onStart = async ({ event, api, args }) => {
  const obfuscatedAuthor = String.fromCharCode(77, 97, 104, 77, 85, 68); 
    if (module.exports.config.author !== obfuscatedAuthor) {
      return api.sendMessage("You are not authorized to change the author name.", event.threadID, event.messageID);
    }
  try {
    const { threadID, messageID, senderID } = event;
    const mention = Object.keys(event.mentions)[0] || (event.messageReply && event.messageReply.senderID);

    if (!mention)
      return api.sendMessage("Please tag or reply to 1 person", threadID, messageID);

    const user1 = mention;
    const user2 = senderID;

    const baseUrl = await baseApiUrl();
    const apiUrl = `${baseUrl}/api/myboy?user1=${user1}&user2=${user2}`;

    const response = await axios.get(apiUrl, { responseType: "arraybuffer" });

    const imgPath = __dirname + `/cache/myboy_${user1}_${user2}.png`;
    fs.mkdirSync(__dirname + "/cache", { recursive: true });
    fs.writeFileSync(imgPath, Buffer.from(response.data, "binary"));

    api.sendMessage({
      body: `𝐓𝐇𝐀𝐓'𝐒 𝐌𝐀𝐇 𝐁𝐎𝐘 🖤`,
      attachment: fs.createReadStream(imgPath)
    }, threadID, () => fs.unlinkSync(imgPath), messageID);

  } catch (error) {
    console.error(error);
    api.sendMessage("🥹error, contact Ariyan.", event.threadID, event.messageID);
  }
};
