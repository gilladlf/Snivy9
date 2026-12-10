const fs = require("fs-extra");
const path = require("path");

module.exports = {
	config: {
		name: "event",
		version: "1.9",
		author: "Ariyan",
		countDown: 5,
		role: 2,
		description: {
			vi: "Quản lý các tệp lệnh event của bạn",
			en: "Manage your event command files"
		},
		category: "owner",
		guide: {
			vi: "{pn} load <tên file lệnh>"
				+ "\n{pn} loadAll",
			en: "{pn} load <command file name>"
				+ "\n{pn} loadAll"
		}
	},

	langs: {
		vi: {
			missingFileName: "⚠ | Vui lòng nhập vào tên lệnh bạn muốn reload",
			loaded: "✓ | Đã load event command \"%1\" thành công",
			loadedError: "✗ | Load event command \"%1\" thất bại với lỗi\n%2: %3",
			loadedSuccess: "✓ | Đã load thành công \"%1\" event command",
			loadedFail: "✗ | Load thất bại event command \"%1\"\n%2",
			missingCommandNameUnload: "⚠ | Vui lòng nhập vào tên lệnh bạn muốn unload",
			unloaded: "✓ | Đã unload event command \"%1\" thành công",
			unloadedError: "✗ | Unload event command \"%1\" thất bại với lỗi\n%2: %3",
			missingFile: "⚠ | Không tìm thấy tệp lệnh \"%1\"",
			invalidFileName: "⚠ | Tên tệp lệnh không hợp lệ",
			unloadedFile: "✓ | Đã unload lệnh \"%1\""
		},
		en: {
			missingFileName: "⚠ | Please enter the command name you want to reload",
			loaded: "✓ | Loaded event command \"%1\" successfully",
			loadedError: "✗ | Loaded event command \"%1\" failed with error\n%2: %3",
			loadedSuccess: "✓ | Loaded \"%1\" event command successfully",
			loadedFail: "✗ | Loaded event command \"%1\" failed\n%2",
			missingCommandNameUnload: "⚠ | Please enter the command name you want to unload",
			unloaded: "✓ | Unloaded event command \"%1\" successfully",
			unloadedError: "✗ | Unloaded event command \"%1\" failed with error\n%2: %3",
			missingFile: "⚠ | File \"%1\" not found",
			invalidFileName: "⚠ | Invalid file name",
			unloadedFile: "✓ | Unloaded command \"%1\""
		}
	},

	onStart: async ({ args, message, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, commandName, event, getLang }) => {
		const { configCommands } = global.GoatBot;
		const { log, loadScripts } = global.utils;

		if (args[0] == "load" && args.length == 2) {
			if (!args[1])
				return message.reply(getLang("missingFileName"));
			const infoLoad = loadScripts("events", args[1], log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang);
			infoLoad.status == "success" ?
				message.reply(getLang("loaded", infoLoad.name)) :
				message.reply(getLang("loadedError", infoLoad.name, infoLoad.error, infoLoad.message));
		}
		else if ((args[0] || "").toLowerCase() == "loadall" || (args[0] == "load" && args.length > 2)) {
			const allFile = args[0].toLowerCase() == "loadall" ?
				fs.readdirSync(path.join(__dirname, "..", "events"))
					.filter(file =>
						file.endsWith(".js") &&
						!file.match(/(eg)\.js$/g) &&
						(process.env.NODE_ENV == "development" ? true : !file.match(/\.dev\.js$/g)) &&
						!configCommands.commandEventUnload?.includes(file)
					)
					.map(item => item = item.split(".")[0]) :
				args.slice(1);
			const arraySucces = [];
			const arrayFail = [];
			for (const fileName of allFile) {
				const infoLoad = loadScripts("events", fileName, log, configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getLang);
				infoLoad.status == "success" ?
					arraySucces.push(fileName) :
					arrayFail.push(`${fileName} => ${infoLoad.error.name}: ${infoLoad.error.message}`);
			}
			let msg = "";
			if (arraySucces.length > 0)
				msg += getLang("loadedSuccess", arraySucces.length) + '\n';
			if (arrayFail.length > 0)
				msg += (msg ? '\n' : '') + getLang("loadedFail", arrayFail.length, "!" + arrayFail.join("\n! "));
			message.reply(msg);
		}
		else if (args[0] == "unload") {
			if (!args[1])
				return message.reply(getLang("missingCommandNameUnload"));
			const infoUnload = global.utils.unloadScripts("events", args[1], configCommands, getLang);
			infoUnload.status == "success" ?
				message.reply(getLang("unloaded", infoUnload.name)) :
				message.reply(getLang("unloadedError", infoUnload.name, infoUnload.error.name, infoUnload.error.message));
		}
		else
			message.SyntaxError();
	},
};