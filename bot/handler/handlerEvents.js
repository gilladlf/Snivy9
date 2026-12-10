const fs = require("fs-extra");
const SpamTracker = require("../../func/spamTracker.js");
const CooldownManager = require("../../func/cooldownManager.js");
const analyticsBatcher = require("../../func/analyticsBatcher.js");
const { threadIndex, userIndex } = require("../../func/arrayIndex.js");
const { pickRandomTextEffect, toTextEffectId } = require("../../Ariyan/src/utils/textEffects");
const nullAndUndefined = [undefined, null];

// Cache of language-file existence: createGetText2 runs on every command
// dispatch and used to stat the disk each time. Language files are static
// during a bot run (loaded once at startup), so caching existence is safe.
const langFileExistsCache = new Map();
function langFileExists(path) {
	if (!langFileExistsCache.has(path))
		langFileExistsCache.set(path, fs.existsSync(path));
	return langFileExistsCache.get(path);
}

// E2EE: empty-body 1:1 messages are logged ONCE per thread per hour (see the
// empty-body check in the exported handler). The map is pruned when it grows
// past 1000 entries so it can't grow without bound.
const e2eeLoggedThreads = new Map();
function logE2EEOnce(threadID) {
	const now = Date.now();
	if (now - (e2eeLoggedThreads.get(threadID) || 0) < 60 * 60 * 1000)
		return;
	e2eeLoggedThreads.set(threadID, now);
	if (e2eeLoggedThreads.size > 1000) {
		for (const [tid, ts] of e2eeLoggedThreads) {
			if (now - ts > 60 * 60 * 1000)
				e2eeLoggedThreads.delete(tid);
		}
	}
	global.utils.log.warn("E2EE", `[e2ee_message_unreadable] thread ${threadID}: received a message with an empty body — most likely an end-to-end encrypted (E2EE) 1:1 message this bot cannot read (a sticker/attachment-only message looks the same). This bot does not support Messenger E2EE — see E2EE_VERDICT.md.`);
}

const spamTracker = new SpamTracker({
	commandThreshold: 8,
	timeWindow: 10000,
	banDuration: 24 * 60 * 60 * 1000,
	maxEntries: 1000,
	cleanupInterval: 60000
});

const cooldownManager = require("../../func/cooldownManager.js");

function getType(obj) {
	return Object.prototype.toString.call(obj).slice(8, -1);
}

function isOwner(senderID) {
	if (!senderID) return false;
	const config = global.GoatBot.config;
	const masterUIDs = config.master || [];
	return masterUIDs.includes(String(senderID));
}

// Human-like reply delay (2026-11-21, after Meta detected automation):
// the bot "reads" the incoming message before answering — an instant
// reply is a strong automation signal. Reading time scales with the
// incoming length (~15ms/char, capped) plus 0-700ms jitter, bounded by
// config.replyDelay {minMs, maxMs} (defaults 800ms / 3000ms). The
// `rand` parameter exists so tests can pin the jitter deterministically.
function computeReplyDelay(body, options = {}, rand = Math.random) {
	const text = typeof body === "string" ? body : "";
	const minMs = options.minMs ?? 800;
	const maxMs = options.maxMs ?? 3000;
	const readingMs = Math.min(1500, text.length * 15);
	return Math.round(Math.min(maxMs, minMs + readingMs + rand() * 700));
}

// Sleep the human reply delay ONLY when config.replyDelay.enabled is
// explicitly true. Default is OFF (2026-11-21: the user chose speed over
// human-like pacing — "ager motoi fast"). An absent section means no delay.
async function humanReplyDelay(body) {
	const cfg = (global.GoatBot.config && global.GoatBot.config.replyDelay) || {};
	if (cfg.enabled !== true) return;
	const ms = computeReplyDelay(body, { minMs: cfg.minMs, maxMs: cfg.maxMs });
	if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms));
}

const ownerNameCache = new Map();
async function getOwnerName(api, senderID) {
	if (!senderID) return "Master";
	const sid = String(senderID);
	if (ownerNameCache.has(sid)) {
		const cached = ownerNameCache.get(sid);
		if (Date.now() - cached.timestamp < 3600000) {
			return cached.name;
		}
	}
	
	try {
		const userInfo = await api.getUserInfo(sid);
		const name = (userInfo && userInfo[sid] && userInfo[sid].name) ? userInfo[sid].name : "Master";
		ownerNameCache.set(sid, { name, timestamp: Date.now() });
		return name;
	} catch (err) {
		return "Master";
	}
}

function buildMention(text, name, senderID) {
	if (!name || !senderID) return { body: text, mentions: [] };
	
	const nameIndex = text.indexOf(name);
	
	if (nameIndex === -1) {
		return {
			body: text.replace(/%5/g, name),
			mentions: [{ tag: name, id: String(senderID) }]
		};
	}
	
	return {
		body: text,
		mentions: [{
			tag: name,
			id: String(senderID),
			fromIndex: nameIndex
		}]
	};
}

async function sendOwnerReply(message, text, ownerName, senderID, effect) {
	const mentionData = buildMention(text, ownerName, senderID);
	const reply = {
		body: mentionData.body,
		mentions: mentionData.mentions
	};
	// Optional Messenger message effect (bare-prefix reply only — see the
	// trimmedBody === prefix branch). message.reply passes the object through
	// to api.sendMessage unchanged (utils.js `message()`).
	if (effect)
		reply.effect = effect;
	return await message.reply(reply);
}

function parseArrayFromString(str) {
	if (!str || typeof str !== 'string') return null;
	const trimmed = str.trim();
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed) && parsed.length > 0) {
				return parsed;
			}
		} catch(e) {
			return null;
		}
	}
	return null;
}

function getOwnerMessage(utils, lang, key, commandName, prefix, ownerName) {
	const raw = utils.getText({ lang, head: "handlerEvents" }, key);
	let arr = raw;
	
	if (typeof raw === 'string' && raw.startsWith('[')) {
		try { arr = JSON.parse(raw); } catch(e) { arr = raw; }
	}
	
	let msg;
	if (Array.isArray(arr)) {
		msg = arr[Math.floor(Math.random() * arr.length)];
	} else if (typeof arr === 'string') {
		msg = arr;
	} else {
		msg = String(arr);
	}
	
	return msg
		.replace(/%1/g, commandName || "")
		.replace(/%2/g, prefix || "")
		.replace(/%5/g, ownerName || "Master");
}

function getNormalMessage(utils, lang, key, commandName, prefix) {
	const raw = utils.getText({ lang, head: "handlerEvents" }, key);
	let msg;
	
	if (Array.isArray(raw)) {
		msg = raw[0];
	} else if (typeof raw === 'string') {
		msg = raw;
	} else {
		msg = String(raw);
	}
	
	return msg
		.replace(/%1/g, commandName || "")
		.replace(/%2/g, prefix || "");
}

async function checkSpamBannedThread(threadID, globalData) {
	if (spamTracker.isBanned(threadID)) {
		return true;
	}

	const spamBannedThreads = await globalData.get("spamBannedThreads", "data", {});
	if (spamBannedThreads[threadID]) {
		if (spamBannedThreads[threadID].expireTime > Date.now()) {
			spamTracker.banThread(threadID, spamBannedThreads[threadID].reason, spamBannedThreads[threadID].expireTime - Date.now());
			return true;
		} else {
			delete spamBannedThreads[threadID];
			await globalData.set("spamBannedThreads", spamBannedThreads, "data");
		}
	}
	return false;
}

async function trackCommandSpam(threadID, threadName, globalData, message) {
	const config = global.GoatBot.config;
	const spamConfig = config.spamProtection || {
		commandThreshold: 8,
		timeWindow: 10,
		banDuration: 24
	};

	spamTracker.options.commandThreshold = spamConfig.commandThreshold;
	spamTracker.options.timeWindow = spamConfig.timeWindow * 1000;
	spamTracker.options.banDuration = spamConfig.banDuration * 60 * 60 * 1000;

	const result = spamTracker.trackCommand(threadID, message.body?.split(' ')[0] || 'unknown');

	if (result.shouldBan) {
		const spamBannedThreads = await globalData.get("spamBannedThreads", "data", {});
		const banDuration = spamConfig.banDuration * 60 * 60 * 1000;
		const now = Date.now();

		spamBannedThreads[threadID] = {
			bannedAt: now,
			expireTime: now + banDuration,
			threadName: threadName || "Unknown",
			reason: "Command spam flood detected"
		};

		await globalData.set("spamBannedThreads", spamBannedThreads, "data");

		const hours = spamConfig.banDuration;
		message.reply(`⛔ | This group has been temporarily banned for ${hours} hours due to command spam.\n\nPlease wait or contact an admin to unban.`);

		global.utils.log.warn("SPAM_BAN", `Thread ${threadID} (${threadName}) banned for command spam`);

		return true;
	}

	return false;
}

function getRole(threadData, senderID) {
	const config = global.GoatBot.config;
	const adminBot = config.adminBot || [];
	const devUsers = config.devUsers || [];
	const premiumUsers = config.premiumUsers || [];
	const masterUIDs = config.master || [];
	
	if (!senderID)
		return 0;
	const adminBox = threadData ? threadData.adminIDs || [] : [];
	const sid = String(senderID);

	if (masterUIDs.includes(sid))
		return 5;
	if (devUsers.includes(sid))
		return 4;
	if (adminBot.includes(sid))
		return 2;
	if (premiumUsers.includes(sid)) {
		const userData = userIndex.get(senderID);
		if (userData && userData.data && userData.data.premiumExpireTime) {
			if (userData.data.premiumExpireTime < Date.now()) {
				global.temp.expiredPremiumUsers = global.temp.expiredPremiumUsers || [];
				if (!global.temp.expiredPremiumUsers.includes(senderID))
					global.temp.expiredPremiumUsers.push(senderID);
				return adminBox.some(id => String(id) === sid) ? 1 : 0;
			}
		}
		return 3;
	}
	if (adminBox.some(id => String(id) === sid))
		return 1;
	return 0;
}

function canUseCommand(userRole, needRole) {
	// SECURITY (F4): only master (5) and dev (4) bypass role requirements.
	// Bot admins (2) follow the normal hierarchy — they may use roles 0-2
	// but NOT role 3 (premium) or 4 (dev) commands. Premium (3) is not part
	// of the hierarchy: it only grants role 0 and role 3 commands.
	if (userRole === 5 || userRole === 4)
		return true;
	if (userRole === 3)
		return needRole === 0 || needRole === 3;
	return needRole <= userRole;
}

async function checkMoneyRequirement(userData, requiredMoney) {
	if (!requiredMoney || requiredMoney <= 0)
		return true;
	const userMoney = userData.money || 0;
	return userMoney >= requiredMoney;
}

function replaceShortcutInLang(text, prefix, commandName) {
	return text
		.replace(/\{(?:p|prefix)\}/g, prefix)
		.replace(/\{(?:n|name)\}/g, commandName)
		.replace(/\{pn\}/g, `${prefix}${commandName}`);
}

function getRoleConfig(utils, command, isGroup, threadData, commandName) {
	let roleConfig;
	if (utils.isNumber(command.config.role)) {
		roleConfig = { onStart: command.config.role };
	}
	else if (typeof command.config.role == "object" && !Array.isArray(command.config.role)) {
		if (!command.config.role.onStart)
			command.config.role.onStart = 0;
		roleConfig = command.config.role;
	}
	else {
		roleConfig = { onStart: 0 };
	}

	if (isGroup)
		roleConfig.onStart = threadData.data.setRole?.[commandName] ?? roleConfig.onStart;

	for (const key of ["onChat", "onStart", "onReaction", "onReply"]) {
		if (roleConfig[key] == undefined)
			roleConfig[key] = roleConfig.onStart;
	}

	return roleConfig;
}

async function isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, lang, ownerName, prefix) {
	const config = global.GoatBot.config;
	const { adminBot, hideNotiMessage } = config;
	const isUserOwner = isOwner(senderID);
	const utils = global.utils;

	const infoBannedUser = userData.banned;
	if (infoBannedUser.status == true) {
		const { reason, date } = infoBannedUser;
		if (hideNotiMessage.userBanned == false) {
			if (isUserOwner && ownerName) {
				const msg = getOwnerMessage(utils, lang, "userBannedOwner", String(senderID), prefix, ownerName);
				await sendOwnerReply(message, msg, ownerName, senderID);
			} else {
				const msg = getNormalMessage(utils, lang, "userBanned", String(senderID), prefix);
				message.reply(msg);
			}
		}
		return true;
	}

	if (
		config.adminOnly.enable == true
		&& !adminBot.some(id => String(id) === String(senderID))
		&& !isUserOwner
		&& !config.adminOnly.ignoreCommand.includes(commandName)
	) {
		if (hideNotiMessage.adminOnly == false) {
			const msg = getNormalMessage(utils, lang, "onlyAdminBot", commandName, prefix);
			message.reply(msg);
		}
		return true;
	}

	if (isGroup == true) {
		if (
			threadData.data.onlyAdminBox === true
			&& !threadData.adminIDs.some(id => String(id) === String(senderID))
			&& !isUserOwner
			&& !(threadData.data.ignoreCommanToOnlyAdminBox || []).includes(commandName)
		) {
			if (!threadData.data.hideNotiMessageOnlyAdminBox) {
				const msg = getNormalMessage(utils, lang, "onlyAdminBox", commandName, prefix);
				message.reply(msg);
			}
			return true;
		}

		const infoBannedThread = threadData.banned;
		if (infoBannedThread.status == true) {
			const { reason, date } = infoBannedThread;
			if (hideNotiMessage.threadBanned == false) {
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, lang, "threadBannedOwner", String(threadID), prefix, ownerName);
					await sendOwnerReply(message, msg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, lang, "threadBanned", String(threadID), prefix);
					message.reply(msg);
				}
			}
			return true;
		}
	}
	return false;
}

function createGetText2(langCode, pathCustomLang, prefix, command) {
	const commandType = command.config.countDown ? "command" : "command event";
	const commandName = command.config.name;
	let customLang = {};
	let getText2 = () => { };
	if (langFileExists(pathCustomLang))
		customLang = require(pathCustomLang)[commandName]?.text || {};
	if (command.langs || customLang || {}) {
		getText2 = function (key, ...args) {
			let lang = command.langs?.[langCode]?.[key] || customLang[key] || "";
			lang = replaceShortcutInLang(lang, prefix, commandName);
			for (let i = args.length - 1; i >= 0; i--)
				lang = lang.replace(new RegExp(`%${i + 1}`, "g"), args[i]);
			return lang || `❌ Can't find text on language "${langCode}" for ${commandType} "${commandName}" with key "${key}"`;
		};
	}
	return getText2;
}

module.exports = function (api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData) {
	return async function (event, message) {

		const { utils, client, GoatBot } = global;
		const { getPrefix, removeHomeDir, log, getTime } = utils;
		const { config, configCommands: { envGlobal, envCommands, envEvents } } = GoatBot;
		const { autoRefreshThreadInfoFirstTime } = config.database;
		let { hideNotiMessage = {} } = config;

		const { body, messageID, threadID, isGroup } = event;

		if (!threadID)
			return;

		const senderID = event.userID || event.senderID || event.author;

		// Non-message events (log events, reactions, unsends) have no `body`
		// and must still reach handlerEvent()/onEvent()/onReaction() — the
		// old code returned here for ALL body-less events, so scripts/events/*
		// and onReaction continuations never ran. Only text-message events
		// require a body, and only those can be commands (onStart guards
		// itself separately below).
		if ((event.type === "message" || event.type === "message_reply") && (!body || typeof body !== "string")) {
			// An empty body on a 1:1 thread is usually an end-to-end
			// encrypted message: the bot gets the event but the ciphertext
			// is unreadable. Log it once per thread instead of dropping it
			// silently (E2EE_VERDICT.md §5).
			if (isGroup === false)
				logE2EEOnce(threadID);
			return;
		}

		const isUserOwner = isOwner(senderID);
		let ownerName = null;

		let threadData = threadIndex.get(threadID);
		let userData = userIndex.get(senderID);

		if (!userData && !isNaN(senderID))
			userData = await usersData.create(senderID);

		if (isUserOwner) {
			if (userData && userData.name) {
				ownerName = userData.name;
			} else {
				ownerName = await getOwnerName(api, senderID);
			}
		}

		if (!threadData && !isNaN(threadID)) {
			// createThreadDataError is a Set (Goat.js), not an array.
			if (global.temp.createThreadDataError.has(threadID))
				return;
			threadData = await threadsData.create(threadID);
			global.db.receivedTheFirstMessage[threadID] = true;
		}
		else {
			if (
				autoRefreshThreadInfoFirstTime === true
				&& !global.db.receivedTheFirstMessage[threadID]
			) {
				global.db.receivedTheFirstMessage[threadID] = true;
				await threadsData.refreshInfo(threadID);
			}
		}

		if (typeof threadData.settings.hideNotiMessage == "object")
			hideNotiMessage = threadData.settings.hideNotiMessage;

		const prefix = getPrefix(threadID);
		const role = getRole(threadData, senderID);
		const parameters = {
			api, usersData, threadsData, message, event,
			userModel, threadModel, prefix, dashBoardModel,
			globalModel, dashBoardData, globalData, envCommands,
			envEvents, envGlobal, role,
			removeCommandNameFromBody: function removeCommandNameFromBody(body_, prefix_, commandName_) {
				if ([body_, prefix_, commandName_].every(x => nullAndUndefined.includes(x)))
					throw new Error("Please provide body, prefix and commandName to use this function, this function without parameters only support for onStart");
				for (let i = 0; i < arguments.length; i++)
					if (typeof arguments[i] != "string")
						throw new Error(`The parameter "${i + 1}" must be a string, but got "${getType(arguments[i])}"`);

				// The prefix is optional: admins with noPrefix send the bare
				// command name ("mj a cat"), so the regex must strip the
				// name with or without the prefix in front of it.
				return body_.replace(new RegExp(`^(?:${prefix_})?(\\s+|)${commandName_}`, "i"), "").trim();
			}
		};
		const langCode = threadData.data.lang || config.language || "en";

		function createMessageSyntaxError(commandName) {
			message.SyntaxError = async function () {
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "commandSyntaxErrorOwner", commandName, prefix, ownerName);
					await sendOwnerReply(message, msg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, langCode, "commandSyntaxError", commandName, prefix);
					await message.reply(msg);
				}
			};
		}

		let isUserCallCommand = false;
		async function onStart() {
			// Only text messages can be commands; handlerAction also calls
			// onStart for message_unsend events, which have no body.
			if (!body || typeof body !== "string")
				return;
			const noPrefixEnabled = config.noPrefix === true;
			const userCanSkipPrefix = role === 2 || role === 4 || role === 5;
			const hasPrefix = body.startsWith(prefix);
			const hasNoPrefix = noPrefixEnabled && userCanSkipPrefix && !hasPrefix;

			if (!hasPrefix && !hasNoPrefix)
				return;

			// Human-like reply delay (see computeReplyDelay): the bot
			// "reads" the message before answering. This is the single
			// choke point for command replies — it covers the bare-prefix
			// reply below with the SAME delay (no special-casing), and
			// non-command messages already returned above, so they are
			// never delayed. Reactions and other non-command traffic
			// are untouched.
			await humanReplyDelay(body);

			const trimmedBody = body.trim();
			if (trimmedBody === prefix) {
				// Bare-prefix reply only: attach a RANDOM Messenger message
				// effect ("love" | "gift" | "fire" | "confetti" | "sparkles").
				// No other send path gets an effect — this limits the
				// suspension-risk surface (fca-nx removed effects in v7.2.5 as
				// a checkpoint/suspend trigger; user accepted the risk
				// 2026-11-21). The effect rides on the same send request, so
				// it adds zero latency.
				const effect = pickRandomTextEffect();
				// Diagnostic (2026-11-21): the user reports no visible effect.
				// This log proves the branch ran and which effect ID was
				// attached — if the log shows it but nothing renders, Meta
				// is dropping/not rendering it, or the animation was missed
				// (effects play once, on arrival, with no persistent mark).
				global.utils.log.info("PREFIX_EFFECT", `Bare-prefix reply: effect "${effect}" (id ${toTextEffectId(effect)}) to thread ${threadID}`);
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "onlyPrefixOwner", prefix, prefix, ownerName);
					await sendOwnerReply(message, msg, ownerName, senderID, effect);
				} else {
					const msg = getNormalMessage(utils, langCode, "onlyPrefix", prefix, prefix);
					await message.reply({ body: msg, effect });
				}
				return;
			}

			if (isGroup && !isUserOwner) {
				const isSpamBanned = await checkSpamBannedThread(threadID, globalData);
				if (isSpamBanned) {
					if (!hideNotiMessage.threadBanned)
						message.reply("This group is temporarily banned for command spam.");
					return;
				}
			}

			const args = hasPrefix
				? body.slice(prefix.length).trim().split(/ +/)
				: body.trim().split(/ +/);
			let commandName = args.shift().toLowerCase();
			let command = GoatBot.commands.get(commandName) || GoatBot.commands.get(GoatBot.aliases.get(commandName));
			const aliasesData = threadData.data.aliases || {};
			for (const cmdName in aliasesData) {
				if (aliasesData[cmdName].includes(commandName)) {
					command = GoatBot.commands.get(cmdName);
					break;
				}
			}
			if (command)
				commandName = command.config.name;

			function removeCommandNameFromBody(body_, prefix_, commandName_) {
				if (arguments.length) {
					if (typeof body_ != "string")
						throw new Error(`The first argument (body) must be a string, but got "${getType(body_)}"`);
					if (typeof prefix_ != "string")
						throw new Error(`The second argument (prefix) must be a string, but got "${getType(prefix_)}"`);
					if (typeof commandName_ != "string")
						throw new Error(`The third argument (commandName) must be a string, but got "${getType(commandName_)}"`);
					// The prefix is optional (see the parameters version
					// above): a prefix-less body must strip the same way.
					return body_.replace(new RegExp(`^(?:${prefix_})?(\\s+|)${commandName_}`, "i"), "").trim();
				}
				else {
					return body.replace(new RegExp(`^(?:${prefix})?(\\s+|)${commandName}`, "i"), "").trim();
				}
			}

			if (await isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, ownerName, prefix))
				return;

			if (!command) {
				if (!hasPrefix)
					return;
				if (!hideNotiMessage.commandNotFound) {
					if (!commandName) {
						if (isUserOwner && ownerName) {
							const msg = getOwnerMessage(utils, langCode, "onlyPrefixOwner", prefix, prefix, ownerName);
							await sendOwnerReply(message, msg, ownerName, senderID);
						} else {
							const msg = getNormalMessage(utils, langCode, "onlyPrefix", prefix, prefix);
							await message.reply(msg);
						}
						return;
					}

					function getCachedCommandNames() {
						const cmdCount = GoatBot.commands.size;
						const aliasCount = GoatBot.aliases.size;
						const cache = GoatBot._cmdNameCache || {};
						if (!cache.list || cache.cmdCount !== cmdCount || cache.aliasCount !== aliasCount) {
							const list = [...GoatBot.commands.keys(), ...GoatBot.aliases.keys()];
							GoatBot._cmdNameCache = {
								list,
								lower: list.map(s => s.toLowerCase()),
								cmdCount,
								aliasCount
							};
						}
						return GoatBot._cmdNameCache;
					}

					const { list, lower } = getCachedCommandNames();
					const input = commandName.toLowerCase();

					let index = lower.findIndex(n => n.startsWith(input));
					let bestMatch = index !== -1 ? list[index] : null;

					if (!bestMatch) {
						function editDistance(a, b) {
							const m = a.length, n = b.length;
							if (Math.abs(m - n) > 2) return 99;
							const dp = Array.from({ length: m + 1 }, (_, i) => i);
							for (let j = 1; j <= n; j++) {
								let prev = j - 1;
								let cur = j;
								for (let i = 1; i <= m; i++) {
									const cost = a[i - 1] === b[j - 1] ? 0 : 1;
									const tmp = Math.min(dp[i] + 1, cur + 1, dp[i - 1] + cost);
									dp[i - 1] = prev;
									prev = tmp;
									cur = tmp;
								}
								dp[m] = cur;
							}
							return dp[m];
						}
						let best = { name: null, dist: 3 };
						for (let i = 0; i < lower.length; i++) {
							const name = lower[i];
							if (Math.abs(name.length - input.length) > 2) continue;
							const d = editDistance(input, name);
							if (d < best.dist) {
								best = { name: list[i], dist: d };
								if (d === 0) break;
							}
						}
						if (best.dist <= 2) bestMatch = best.name;
					}

					let suggestionMsg;
					if (isUserOwner && ownerName) {
						suggestionMsg = getOwnerMessage(utils, langCode, "commandNotFoundOwner", commandName, prefix, ownerName);
					} else {
						suggestionMsg = getNormalMessage(utils, langCode, "commandNotFound", commandName, prefix);
					}

					if (bestMatch) {
						suggestionMsg += ` Try: ${prefix}${bestMatch}`;
					}

					if (isUserOwner && ownerName) {
						await sendOwnerReply(message, suggestionMsg, ownerName, senderID);
					} else {
						await message.reply(suggestionMsg);
					}
					return;
				}
				else
					return true;
			}

			const requiredMoney = command.config.requiredMoney;
			if (requiredMoney && requiredMoney > 0 && !isUserOwner) {
				const hasEnoughMoney = await checkMoneyRequirement(userData, requiredMoney);
				if (!hasEnoughMoney) {
					const userMoney = userData.money || 0;
					return await message.reply(
						`You need at least $${requiredMoney} to use this command.\nYour balance: $${userMoney}\nMissing: $${requiredMoney - userMoney}`
					);
				}
			}

			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onStart;

			if (!canUseCommand(role, needRole)) {
				if (!hideNotiMessage.needRoleToUseCmd) {
					if (needRole == 1) {
						const msg = getNormalMessage(utils, langCode, "onlyAdmin", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 2) {
						const msg = getNormalMessage(utils, langCode, "onlyAdminBot2", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 3)
						return await message.reply("This command requires premium access.");
					else if (needRole == 4)
						return await message.reply("Developers only.");
					else
						return await message.reply("You don't have permission to use this command.");
				}
				else {
					return true;
				}
			}

			// countDown is the canonical key; a few commands use `cooldowns`
			// instead — honour both (previously `cooldowns` was ignored and
			// those commands silently fell back to the 1s default).
			let getCoolDown = command.config.countDown ?? command.config.cooldowns;
			if ((!getCoolDown && getCoolDown !== 0) || isNaN(getCoolDown))
				getCoolDown = 1;
			const cooldownMs = getCoolDown * 1000;

			const cooldownCheck = cooldownManager.checkCooldown(commandName, senderID, cooldownMs);
			if (cooldownCheck.onCooldown) {
				const remaining = String(cooldownCheck.remainingTime);
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "waitingForCommandOwner", remaining, prefix, ownerName);
					await sendOwnerReply(message, msg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, langCode, "waitingForCommand", remaining, prefix);
					await message.reply(msg);
				}
				return;
			}

			const time = getTime("DD/MM/YYYY HH:mm:ss");
			isUserCallCommand = true;

			if (isGroup && !isUserOwner) {
				const threadName = threadData?.threadName || "Unknown Group";
				const wasSpamBanned = await trackCommandSpam(threadID, threadName, globalData, message);
				if (wasSpamBanned) {
					return;
				}
			}

			try {
				analyticsBatcher.record(commandName);

				createMessageSyntaxError(commandName);
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				await command.onStart({
					...parameters,
					args,
					commandName,
					getLang: getText2,
					removeCommandNameFromBody,
					isOwner: isUserOwner,
					ownerName
				});

				cooldownManager.setCooldown(commandName, senderID);

				if (requiredMoney && requiredMoney > 0 && !isUserOwner) {
					try {
						await usersData.subtractMoney(senderID, requiredMoney);
					} catch (err) {
						log.err("MONEY", `Failed to deduct $${requiredMoney} from ${senderID}`, err);
					}
				}

				log.info("CALL COMMAND", `${commandName} | ${userData?.name || ownerName} | ${senderID} | ${threadID} | ${args.join(" ")}`);
			}
			catch (err) {
				log.err("CALL COMMAND", `An error occurred when calling the command ${commandName}`, err);
				const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "errorOccurredOwner", commandName, prefix, ownerName);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await sendOwnerReply(message, finalMsg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, langCode, "errorOccurred", commandName, prefix);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await message.reply(finalMsg);
				}
			}
		}

		async function onChat() {
			const allOnChat = GoatBot.onChat || [];
			const args = body ? body.split(/ +/) : [];
			for (const key of allOnChat) {
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;

				const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
				const needRole = roleConfig.onChat;
				if (!canUseCommand(role, needRole))
					continue;

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				if (getType(command.onChat) == "Function") {
					const defaultOnChat = command.onChat;
					command.onChat = async function () {
						return defaultOnChat(...arguments);
					};
				}

				command.onChat({
					...parameters,
					isUserCallCommand,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							if (await isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, ownerName, prefix))
								return;
							try {
								await handler();
								log.info("onChat", `${commandName} | ${userData?.name || ownerName} | ${senderID} | ${threadID} | ${args.join(" ")}`);
							}
							catch (err) {
								const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
								if (isUserOwner && ownerName) {
									const msg = getOwnerMessage(utils, langCode, "errorOccurred2Owner", commandName, prefix, ownerName);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									await sendOwnerReply(message, finalMsg, ownerName, senderID);
								} else {
									const msg = getNormalMessage(utils, langCode, "errorOccurred2", commandName, prefix);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									await message.reply(finalMsg);
								}
							}
						}
					})
					.catch(err => {
						log.err("onChat", `An error occurred when calling the command onChat ${commandName}`, err);
					});
			}
		}

		async function onAnyEvent() {
			const allOnAnyEvent = GoatBot.onAnyEvent || [];
			let args = [];
			if (typeof event.body == "string" && event.body.startsWith(prefix))
				args = event.body.split(/ +/);

			for (const key of allOnAnyEvent) {
				if (typeof key !== "string")
					continue;
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, command);

				if (getType(command.onAnyEvent) == "Function") {
					const defaultOnAnyEvent = command.onAnyEvent;
					command.onAnyEvent = async function () {
						return defaultOnAnyEvent(...arguments);
					};
				}

				command.onAnyEvent({
					...parameters,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							try {
								await handler();
								log.info("onAnyEvent", `${commandName} | ${senderID} | ${userData?.name || ownerName} | ${threadID}`);
							}
							catch (err) {
								const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
								const msg = getNormalMessage(utils, langCode, "errorOccurred7", commandName, prefix);
								const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
								message.reply(finalMsg);
								log.err("onAnyEvent", `An error occurred when calling the command onAnyEvent ${commandName}`, err);
							}
						}
					})
					.catch(err => {
						log.err("onAnyEvent", `An error occurred when calling the command onAnyEvent ${commandName}`, err);
					});
			}
		}

		async function onFirstChat() {
			if (GoatBot.onFirstChat.has(threadID))
				return;

			const args = body ? body.split(/ +/) : [];

			for (const commandName of GoatBot.onFirstChat._commandNames || []) {
				const command = GoatBot.commands.get(commandName);
				if (!command || !command.onFirstChat)
					continue;

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				if (getType(command.onFirstChat) == "Function") {
					const defaultOnFirstChat = command.onFirstChat;
					command.onFirstChat = async function () {
						return defaultOnFirstChat(...arguments);
					};
				}

				command.onFirstChat({
					...parameters,
					isUserCallCommand,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							if (await isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, ownerName, prefix))
								return;
							try {
								await handler();
								log.info("onFirstChat", `${commandName} | ${userData?.name || ownerName} | ${senderID} | ${threadID} | ${args.join(" ")}`);
							}
							catch (err) {
								const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
								if (isUserOwner && ownerName) {
									const msg = getOwnerMessage(utils, langCode, "errorOccurred2Owner", commandName, prefix, ownerName);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									await sendOwnerReply(message, finalMsg, ownerName, senderID);
								} else {
									const msg = getNormalMessage(utils, langCode, "errorOccurred2", commandName, prefix);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									await message.reply(finalMsg);
								}
							}
						}
					})
					.catch(err => {
						log.err("onFirstChat", `An error occurred when calling the command onFirstChat ${commandName}`, err);
					});
			}

			GoatBot.onFirstChat.add(threadID);
		}

		async function onReply() {
			if (!event.messageReply)
				return;
			const { onReply } = GoatBot;
			const Reply = onReply.get(event.messageReply.messageID);
			if (!Reply)
				return;
			Reply.delete = () => onReply.delete(messageID);
			const commandName = Reply.commandName;
			if (!commandName) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommandName"));
				return log.err("onReply", `Can't find command name to execute this reply!`, Reply);
			}
			const command = GoatBot.commands.get(commandName);
			if (!command) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommand", commandName));
				return log.err("onReply", `Command "${commandName}" not found`, Reply);
			}

			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onReply;
			if (!canUseCommand(role, needRole)) {
				if (!hideNotiMessage.needRoleToUseCmdOnReply) {
					if (needRole == 1) {
						const msg = getNormalMessage(utils, langCode, "onlyAdminToUseOnReply", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 2) {
						const msg = getNormalMessage(utils, langCode, "onlyAdminBot2ToUseOnReply", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 3)
						return await message.reply("This command requires premium access.");
					else if (needRole == 4)
						return await message.reply("Developers only.");
				}
				else {
					return true;
				}
			}

			const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
			const time = getTime("DD/MM/YYYY HH:mm:ss");
			try {
				if (!command)
					throw new Error(`Cannot find command with commandName: ${commandName}`);
				const args = body ? body.split(/ +/) : [];
				createMessageSyntaxError(commandName);
				if (await isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, ownerName, prefix))
					return;
				await command.onReply({
					...parameters,
					Reply,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				});
				log.info("onReply", `${commandName} | ${userData?.name || ownerName} | ${senderID} | ${threadID} | ${args.join(" ")}`);
			}
			catch (err) {
				log.err("onReply", `An error occurred when calling the command onReply ${commandName}`, err);
				const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "errorOccurred3Owner", commandName, prefix, ownerName);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await sendOwnerReply(message, finalMsg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, langCode, "errorOccurred3", commandName, prefix);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await message.reply(finalMsg);
				}
			}
		}

		async function onReaction() {
			const { onReaction } = GoatBot;
			const Reaction = onReaction.get(messageID);
			const reaction = event.reaction;

			if ((reaction === "😡" || reaction === "😠") && role >= 4) {
				try {
					await api.unsendMessage(messageID);
					if (Reaction) {
						onReaction.delete(messageID);
					}
					return;
				} catch (err) {
					log.err("onReaction", "Failed to unsend message", err);
				}
			}

			if (!Reaction)
				return;
			Reaction.delete = () => onReaction.delete(messageID);
			const commandName = Reaction.commandName;
			if (!commandName) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommandName"));
				return log.err("onReaction", `Can't find command name to execute this reaction!`, Reaction);
			}
			const command = GoatBot.commands.get(commandName);
			if (!command) {
				message.reply(utils.getText({ lang: langCode, head: "handlerEvents" }, "cannotFindCommand", commandName));
				return log.err("onReaction", `Command "${commandName}" not found`, Reaction);
			}

			const roleConfig = getRoleConfig(utils, command, isGroup, threadData, commandName);
			const needRole = roleConfig.onReaction;
			if (!canUseCommand(role, needRole)) {
				if (!hideNotiMessage.needRoleToUseCmdOnReaction) {
					if (needRole == 1) {
						const msg = getNormalMessage(utils, langCode, "onlyAdminToUseOnReaction", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 2) {
						const msg = getNormalMessage(utils, langCode, "onlyAdminBot2ToUseOnReaction", commandName, prefix);
						return await message.reply(msg);
					}
					else if (needRole == 3)
						return await message.reply("This command requires premium access.");
					else if (needRole == 4)
						return await message.reply("Developers only.");
				}
				else {
					return true;
				}
			}

			const time = getTime("DD/MM/YYYY HH:mm:ss");
			try {
				if (!command)
					throw new Error(`Cannot find command with commandName: ${commandName}`);
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/cmds/${langCode}.js`, prefix, command);
				const args = [];
				createMessageSyntaxError(commandName);
				if (await isBannedOrOnlyAdmin(userData, threadData, senderID, threadID, isGroup, commandName, message, langCode, ownerName, prefix))
					return;
				await command.onReaction({
					...parameters,
					Reaction,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				});
				log.info("onReaction", `${commandName} | ${userData?.name || ownerName} | ${senderID} | ${threadID} | ${event.reaction}`);
			}
			catch (err) {
				log.err("onReaction", `An error occurred when calling the command onReaction ${commandName}`, err);
				const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
				if (isUserOwner && ownerName) {
					const msg = getOwnerMessage(utils, langCode, "errorOccurred4Owner", commandName, prefix, ownerName);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await sendOwnerReply(message, finalMsg, ownerName, senderID);
				} else {
					const msg = getNormalMessage(utils, langCode, "errorOccurred4", commandName, prefix);
					const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
					await message.reply(finalMsg);
				}
			}
		}

		async function handlerEvent() {
			const { author } = event;
			const allEventCommand = GoatBot.eventCommands.entries();
			for (const [key] of allEventCommand) {
				const getEvent = GoatBot.eventCommands.get(key);
				if (!getEvent)
					continue;
				const commandName = getEvent.config.name;
				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, getEvent);
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				try {
					const handler = await getEvent.onStart({
						...parameters,
						commandName,
						getLang: getText2,
						isOwner: isUserOwner,
						ownerName
					});
					if (typeof handler == "function") {
						await handler();
						log.info("EVENT COMMAND", `Event: ${commandName} | ${author} | ${userData?.name || ownerName} | ${threadID}`);
					}
				}
				catch (err) {
					log.err("EVENT COMMAND", `An error occurred when calling the command event ${commandName}`, err);
					const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
					if (isUserOwner && ownerName) {
						const msg = getOwnerMessage(utils, langCode, "errorOccurred5Owner", commandName, prefix, ownerName);
						const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
						await sendOwnerReply(message, finalMsg, ownerName, senderID);
					} else {
						const msg = getNormalMessage(utils, langCode, "errorOccurred5", commandName, prefix);
						const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
						await message.reply(finalMsg);
					}
				}
			}
		}

		async function onEvent() {
			const allOnEvent = GoatBot.onEvent || [];
			const args = [];
			const { author } = event;
			for (const key of allOnEvent) {
				if (typeof key !== "string")
					continue;
				const command = GoatBot.commands.get(key);
				if (!command)
					continue;
				const commandName = command.config.name;
				const time = getTime("DD/MM/YYYY HH:mm:ss");
				createMessageSyntaxError(commandName);

				const getText2 = createGetText2(langCode, `${process.cwd()}/languages/events/${langCode}.js`, prefix, command);

				if (getType(command.onEvent) == "Function") {
					const defaultOnEvent = command.onEvent;
					command.onEvent = async function () {
						return defaultOnEvent(...arguments);
					};
				}

				command.onEvent({
					...parameters,
					args,
					commandName,
					getLang: getText2,
					isOwner: isUserOwner,
					ownerName
				})
					.then(async (handler) => {
						if (typeof handler == "function") {
							try {
								await handler();
								log.info("onEvent", `${commandName} | ${author} | ${userData?.name || ownerName} | ${threadID}`);
							}
							catch (err) {
								const errStack = removeHomeDir(err.stack ? err.stack.split("\n").slice(0, 5).join("\n") : JSON.stringify(err, null, 2));
								if (isUserOwner && ownerName) {
									const msg = getOwnerMessage(utils, langCode, "errorOccurred6Owner", commandName, prefix, ownerName);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									await sendOwnerReply(message, finalMsg, ownerName, senderID);
								} else {
									const msg = getNormalMessage(utils, langCode, "errorOccurred6", commandName, prefix);
									const finalMsg = msg.replace(/%3/g, commandName).replace(/%4/g, errStack);
									message.reply(finalMsg);
								}
								log.err("onEvent", `An error occurred when calling the command onEvent ${commandName}`, err);
							}
						}
					})
					.catch(err => {
						log.err("onEvent", `An error occurred when calling the command onEvent ${commandName}`, err);
					});
			}
		}

		async function presence() {
		}

		async function read_receipt() {
		}

		async function typ() {
		}

		return {
			onAnyEvent,
			onFirstChat,
			onChat,
			onStart,
			onReaction,
			onReply,
			onEvent,
			handlerEvent,
			presence,
			read_receipt,
			typ
		};
	};
};

module.exports.computeReplyDelay = computeReplyDelay;
