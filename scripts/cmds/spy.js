const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { createCanvas, loadImage, registerFont } = require("canvas");

try {
  registerFont(path.join(__dirname, "fonts", "Poppins-Bold.ttf"), { family: "Poppins", weight: "bold" });
  registerFont(path.join(__dirname, "fonts", "Poppins-Regular.ttf"), { family: "Poppins" });
} catch (e) {
  console.log("Fonts not loaded");
}

module.exports = {
  config: {
    name: "spy",
    aliases: ["whoishe", "whoisshe", "whoami", "atake"],
    version: "1.4",
    role: 0,
    author: "Ariyan",
    description: "Stylish user info image",
    category: "info",
    countDown: 10,
  },

  onStart: async function ({ event, message, usersData, api, args }) {
    try {
      const uid1 = event.senderID;
      const uid2 = Object.keys(event.mentions)[0];
      let uid;

      if (args[0]) {
        if (/^\d+$/.test(args[0])) uid = args[0];
        else {
          const match = args[0].match(/profile\.php\?id=(\d+)/);
          if (match) uid = match[1];
        }
      }

      if (!uid) {
        uid = event.type === "message_reply" ? event.messageReply.senderID : uid2 || uid1;
      }

      const userInfo = await api.getUserInfo(uid);
      if (!userInfo[uid]) return;

      const avatarUrl = await usersData.getAvatarUrl(uid);
      const userData = await usersData.get(uid);
      const money = userData?.money || 0;
      const exp = userData?.exp || 0;

      const allUser = await usersData.getAll();
      const rank = allUser.slice().sort((a, b) => b.exp - a.exp).findIndex(u => u.userID === uid) + 1;
      const moneyRank = allUser.slice().sort((a, b) => b.money - a.money).findIndex(u => u.userID === uid) + 1;

      const canvas = createCanvas(1200, 700);
      const ctx = canvas.getContext("2d");

      const gradient = ctx.createLinearGradient(0, 0, 1200, 700);
      gradient.addColorStop(0, "#0a0a0a");
      gradient.addColorStop(0.5, "#1e1e2e");
      gradient.addColorStop(1, "#0d1b2a");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 1200, 700);

      ctx.fillStyle = "rgba(0, 255, 136, 0.05)";
      for (let i = 0; i < 20; i++) {
        const x = Math.random() * 1200;
        const y = Math.random() * 700;
        const r = Math.random() * 3 + 1;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(200, 200, 100, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();

      try {
        const profileImage = await loadImage(avatarUrl);
        ctx.drawImage(profileImage, 100, 100, 200, 200);
      } catch (error) {
        ctx.fillStyle = "#2d2d3d";
        ctx.fillRect(100, 100, 200, 200);
        ctx.fillStyle = "#00ff88";
        ctx.font = "50px Arial";
        ctx.fillText("👤", 180, 210);
      }
      ctx.restore();

      ctx.strokeStyle = "#00ff88";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(200, 200, 106, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(200, 200, 115, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(0, 255, 136, 0.4)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.shadowColor = "#00ff88";
      ctx.shadowBlur = 15;
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 48px Poppins, Arial";
      ctx.fillText("USER PROFILE", 450, 100);
      ctx.shadowBlur = 0;

      ctx.fillStyle = "#00ff88";
      ctx.font = "bold 32px Poppins, Arial";
      ctx.fillText("📋 BASIC INFORMATION", 450, 160);

      ctx.fillStyle = "#d4d4d8";
      ctx.font = "24px Poppins, Arial";
      ctx.fillText(`• Name: ${userInfo[uid].name}`, 450, 210);
      ctx.fillText(`• UID: ${uid}`, 450, 250);
      ctx.fillText(`• Username: ${userInfo[uid].vanity || "N/A"}`, 450, 290);
      ctx.fillText(`• Gender: ${getGenderEmoji(userInfo[uid].gender)}`, 450, 330);
      ctx.fillText(`• Birthday: ${userInfo[uid].isBirthday || "Private"}`, 450, 370);

      ctx.fillStyle = "#00ff88";
      ctx.font = "bold 32px Poppins, Arial";
      ctx.fillText("📊 USER STATISTICS", 450, 430);

      ctx.fillStyle = "#d4d4d8";
      ctx.font = "24px Poppins, Arial";
      ctx.fillText(`• Money: $${formatMoney(money)}`, 450, 480);
      ctx.fillText(`• EXP Rank: #${rank}`, 450, 520);
      ctx.fillText(`• Money Rank: #${moneyRank}`, 450, 560);
      ctx.fillText(`• Total Users: ${allUser.length}`, 450, 600);
      ctx.fillText(`• Level: ${Math.floor(exp / 1000) || 1}`, 450, 640);

      ctx.strokeStyle = "#00ff88";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(430, 420);
      ctx.lineTo(430, 660);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(450, 420);
      ctx.lineTo(1150, 420);
      ctx.stroke();

      ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
      ctx.font = "16px Arial";
      ctx.fillText("Spy System • Ariyan", 20, 685);

      ctx.fillStyle = "#00ff88";
      ctx.globalAlpha = 0.1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(1200, 700);
      ctx.stroke();

      ctx.globalAlpha = 1;

      const buffer = canvas.toBuffer("image/png");
      const imagePath = path.join(__dirname, "tmp", `spy_${uid}_${Date.now()}.png`);
      
      if (!fs.existsSync(path.join(__dirname, "tmp"))) fs.mkdirSync(path.join(__dirname, "tmp"));
      
      fs.writeFileSync(imagePath, buffer);

      message.reply({
        attachment: fs.createReadStream(imagePath)
      });

      setTimeout(() => {
        try { fs.unlinkSync(imagePath); } catch (e) {}
      }, 10000);

    } catch (error) {
      console.error("Error:", error);
    }
  },
};

function getGenderEmoji(genderCode) {
  switch (genderCode) {
    case 1: return "♀️ Female";
    case 2: return "♂️ Male";
    default: return "🌈 Unknown";
  }
}

function formatMoney(num) {
  if (!num || isNaN(num)) return "0";
  const units = ["", "K", "M", "B", "T"];
  let unit = 0;
  let n = parseFloat(num);
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1000;
    unit++;
  }
  return n.toFixed(1).replace(/\.0$/, "") + units[unit];
}