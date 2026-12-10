const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const allowedUIDs = ["61596751652149", "61582251488628", "61587649917001", "61587623613978"];
const restrictedCommands = ["rm -rf", "shutdown", "reboot", "poweroff", "mkfs", ":(){:|:&};:"];
const historyFile = path.join(__dirname, "shell_history.log");
const MAX_OUTPUT = 4000;

module.exports = {
	config: {
		name: "shell",
		aliases: ["$", ">", "sh"],
		version: "2.1",
		author: "Ariyan",
		countDown: 5,
		role: 0,
		shortDescription: "Execute shell commands",
		longDescription: "Execute shell commands securely with logging and streaming output.",
		category: "shell",
		guide: "{p}{n} <command> | {p}{n} history"
	},

	onStart: async function ({ args, message, event }) {
		if (!allowedUIDs.includes(String(event.senderID))) {
			return message.reply("❌ You don't have permission to use this command.");
		}

		if (args[0] === "history") {
			if (!fs.existsSync(historyFile))
				return message.reply("No command history found.");
			const lines = fs.readFileSync(historyFile, "utf-8").trim().split("\n");
			return message.reply(lines.slice(-30).join("\n") || "No command history found.");
		}

		const command = args.join(" ");
		if (!command)
			return message.reply("Please provide a command to execute.");

		if (restrictedCommands.some(cmd => command.includes(cmd))) {
			return message.reply("❌ This command is restricted for security reasons.");
		}

		fs.appendFileSync(historyFile, `[${new Date().toISOString()}] ${command}\n`);
		message.reply(`🖥️ Executing: ${command}`);

		const child = spawn(command, { shell: true, timeout: 15000 });
		let stdout = "";
		let stderr = "";

		child.stdout.on("data", data => { stdout += data.toString(); });
		child.stderr.on("data", data => { stderr += data.toString(); });
		child.on("error", err => message.reply(`⚠️ Spawn error: ${err.message}`));
		child.on("close", code => {
			let out = "";
			if (stdout.trim())
				out += `📝 Output:\n${stdout.trim()}`;
			if (stderr.trim())
				out += `${out ? "\n\n" : ""}⚠️ Error:\n${stderr.trim()}`;
			if (!out)
				out = "(no output)";
			if (code === null)
				out += "\n\n⏱️ Timed out after 15s (killed)";
			else
				out += `\n\n✅ Command exited with code ${code}`;
			if (out.length > MAX_OUTPUT)
				out = out.slice(0, MAX_OUTPUT) + "\n…(truncated)";
			message.reply(out);
		});
	}
};
