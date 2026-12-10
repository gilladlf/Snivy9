const fs = require('fs');
const path = require('path');

module.exports = {
	config: {
		name: "file",
		aliases: ["files"],
		version: "1.1",
		author: "Ariyan",
		countDown: 5,
		role: 4,
		shortDescription: "Send bot script",
		longDescription: "Send bot specified file ",
		category: "𝗢𝗪𝗡𝗘𝗥",
		guide: "{pn} file name. Ex: .{pn} filename"
	},

	onStart: async function ({ message, args, api, event }) {
		// Role 4 (developer) is enforced by the handler; the inline DEV check
		// stays as defense-in-depth.
		const permission = global.GoatBot?.config?.DEV || [];
		if (!permission.includes(event.senderID)) {
			api.sendMessage("- মাদারচুদ বট কি তর বাপের নাকি..!😾", event.threadID, event.messageID);
			return;
		}

		const fileName = args[0];
		if (!fileName) {
			return api.sendMessage("Please provide a file name.", event.threadID, event.messageID);
		}

		// SECURITY (M4): resolve the requested file and reject anything that
		// escapes scripts/cmds/ — a name like "../../config" used to traverse
		// out of the command directory.
		const cmdsDir = path.resolve(__dirname);
		const filePath = path.resolve(cmdsDir, `${fileName}.js`);
		if (filePath !== cmdsDir && !filePath.startsWith(cmdsDir + path.sep)) {
			return api.sendMessage("Invalid file name.", event.threadID, event.messageID);
		}
		if (!fs.existsSync(filePath)) {
			return api.sendMessage(`File not found: ${fileName}.js`, event.threadID, event.messageID);
		}

		const fileContent = fs.readFileSync(filePath, 'utf8');
		api.sendMessage({ body: fileContent }, event.threadID);
	}
};
