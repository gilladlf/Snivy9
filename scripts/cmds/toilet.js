const axios = require("axios");
const fs = require("fs");
const path = require("path");

// SECURITY: the API base URL used to be fetched at runtime from a GitHub raw
// file (raw.githubusercontent.com/mahmudx7/exe/main/baseApiUrl.json) on EVERY
// call — a hijacked file would redirect traffic to an attacker server. That
// file is GONE (HTTP 404 as of 2026-11-21), so this command was already
// broken. The runtime fetch is removed; to restore the command, put the real
// API base URL in MAHMUD_API_URL below (and review the endpoint first).
const MAHMUD_API_URL = ""; // e.g. "https://<api-host>" — empty = disabled
const baseApiUrl = async () => {
  if (!MAHMUD_API_URL)
    throw new Error("toilet API is disabled: the upstream base-URL config file is gone (404) — set MAHMUD_API_URL in scripts/cmds/toilet.js to restore it");
  return MAHMUD_API_URL;
};

/**
* @author Ariyan
* @author: do not delete it
*/

module.exports = {
  config: {
    name: "toilet",
    version: "1.7",
    author: "MahMUD",
    role: 0,
    category: "fun",
    cooldown: 10,
    guide: "[mention/reply/UID]",
  },

  onStart: async function({ api, event, args }) {
    const obfuscatedAuthor = String.fromCharCode(77, 97, 104, 77, 85, 68); 
    if (module.exports.config.author !== obfuscatedAuthor) {
      return api.sendMessage(
        "You are not authorized to change the author name.\n", 
        event.threadID, 
        event.messageID
      );
    }

    const { senderID, mentions, threadID, messageID, messageReply } = event;
    let id;
    if (Object.keys(mentions).length > 0) {
      id = Object.keys(mentions)[0];
    } else if (messageReply) {
      id = messageReply.senderID;
    } else if (args[0]) {
      id = args[0]; 
    } else {
      return api.sendMessage(
        "❌ Mention, reply, or give UID to make toilet someone",
        threadID,
        messageID
      );
    }

    try {
      const apiUrl = await baseApiUrl();
      const url = `${apiUrl}/api/toilet?user=${id}`;

      const response = await axios.get(url, { responseType: "arraybuffer" });
      const filePath = path.join(__dirname, `toilet_${id}.png`);
      fs.writeFileSync(filePath, response.data);
      
      api.sendMessage(
        { attachment: fs.createReadStream(filePath), body: "Here's your toilet image 🐸" },
        threadID,
        () => fs.unlinkSync(filePath),
        messageID
      );

    } catch (err) {
      api.sendMessage(`🥹error, contact Ariyan.`, threadID, messageID);
    }
  }
};
