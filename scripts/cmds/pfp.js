const axios = require("axios");

module.exports = {
  config: {
    name: "profile",
    aliases: ["pp", "dp", "av"],
    version: "2.1",
    author: "Ariyan",
    role: 0,
    category: "media",
    guide: {
      en: "{pn} [mention/reply/userID/facebook link] - Get profile picture in HD"
    }
  },

  onStart: async function ({ event, message, usersData, args }) {
    const getUserId = () => {
      const mentionedUid = Object.keys(event.mentions)[0];
      const repliedUid = event.messageReply ? event.messageReply.senderID : null;
      return mentionedUid || repliedUid || args[0] || event.senderID;
    };

    let uid = getUserId();

    try {
      const facebookUrl = args.find(arg => arg.includes("facebook.com"));
      if (facebookUrl) {
        if (facebookUrl.includes("profile.php?id=")) {
          uid = facebookUrl.split("profile.php?id=")[1].split("&")[0];
        } else {
          return message.reply("Use profile.php?id= format only.");
        }
      }

      const apiUrl = `https://nagi-sheishiro7x.vercel.app/pp?uid=${uid}`;
      const check = await axios.get(apiUrl, { responseType: "arraybuffer" });

      if (!check || check.status !== 200) {
        throw new Error("API failed");
      }

      const imageStream = await global.utils.getStreamFromURL(apiUrl);
      return message.reply({ attachment: imageStream });

    } catch (error) {
      try {
        const fallbackUrl = await usersData.getAvatarUrl(uid);
        if (fallbackUrl) {
          const fallbackStream = await global.utils.getStreamFromURL(fallbackUrl);
          return message.reply({ attachment: fallbackStream });
        }
      } catch (e) {}

      return message.reply("Failed to fetch profile image.");
    }
  }
};
