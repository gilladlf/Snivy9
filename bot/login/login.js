// set bash title
process.stdout.write("\x1b]2;Goat Bot V2 - Made by Ariyan\x1b\x5c");
const defaultRequire = require;

// NOTE (security, 2026-11-21): this file no longer contains any email/password
// login code. The obfuscated loginMbasic.js (plaintext credentials + 2FA) was
// deleted and the readable getFbstate1.js email flow was removed with it —
// login is cookie-only (account.txt). See CHANGES.md.

const gradient = defaultRequire("gradient-string");
const axios = defaultRequire("axios");
const path = defaultRequire("path");
const readline = defaultRequire("readline");
const fs = defaultRequire("fs-extra");
const { login } = defaultRequire(`${process.cwd()}/Ariyan`);

async function getName(userID) {
        try {
                const user = await axios.post(`https://www.facebook.com/api/graphql/?q=${`node(${userID}){name}`}`);
                return user.data[userID].name;
        }
        catch (error) {
                return null;
        }
}

const { writeFileSync, readFileSync, existsSync, watch } = require("fs-extra");
const { createAccountFile } = require("./defaultAccount.js");
const handlerWhenListenHasError = require("./handlerWhenListenHasError.js");
const checkLiveCookie = require("./checkLiveCookie.js");
const multiAccountManager = require("./multiAccountManager.js");
const { callbackListenTime, storage5Message } = global.GoatBot;
const { log, logColor, getPrefix, createOraDots, jsonStringifyColor, getText, convertTime, colors, randomString } = global.utils;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Write a JSON config file ONLY when its content actually changed.
// The bot used to rewrite config.json on every startup (2-space indent
// vs the repo's tabs), which dirtied the working tree and blocked every
// `git pull` on the VPS with a merge conflict. Skipping identical writes
// keeps the tree clean; the repo file is kept in the same 2-space format
// this produces, so a pulled config stays untouched across restarts.
function writeJsonIfChanged(filePath, data) {
	// The trailing newline matches the repo file (config.json is stored
	// with one) — without it the comparison never matches and the bot
	// rewrites the file on every startup, dirtying the tree forever.
	const content = JSON.stringify(data, null, 2) + '\n';
	try {
		if (readFileSync(filePath, 'utf8') === content)
			return false;
	} catch {
		// Missing or unreadable — fall through and write it.
	}
	writeFileSync(filePath, content);
	return true;
}

const currentVersion = require(`${process.cwd()}/package.json`).version;

function centerText(text, length) {
        const width = process.stdout.columns;
        const leftPadding = Math.floor((width - (length || text.length)) / 2);
        const rightPadding = width - leftPadding - (length || text.length);
        const paddedString = ' '.repeat(leftPadding > 0 ? leftPadding : 0) + text + ' '.repeat(rightPadding > 0 ? rightPadding : 0);
        console.log(paddedString);
}

const titles = [
        [
                "██████╗  ██████╗  █████╗ ████████╗    ██╗   ██╗██████╗",
                "██╔════╝ ██╔═══██╗██╔══██╗╚══██╔══╝    ██║   ██║╚════██╗",
                "██║  ███╗██║   ██║███████║   ██║       ██║   ██║ █████╔╝",
                "██║   ██║██║   ██║██╔══██║   ██║       ╚██╗ ██╔╝██╔═══╝",
                "╚██████╔╝╚██████╔╝██║  ██║   ██║        ╚████╔╝ ███████╗",
                "╚═════╝  ╚═════╝ ╚═╝  ╚═╝   ╚═╝         ╚═══╝  ╚══════╝"
        ],
        [
                "█▀▀ █▀█ ▄▀█ ▀█▀  █▄▄ █▀█ ▀█▀  █░█ ▀█",
                "█▄█ █▄█ █▀█ ░█░  █▄█ █▄█ ░█░  ▀▄▀ █▄"
        ],
        [
                "G O A T B O T  V 2 @" + currentVersion
        ],
        [
                "GOATBOT V2"
        ]
];
const maxWidth = process.stdout.columns;
const title = maxWidth > 58 ?
        titles[0] :
        maxWidth > 36 ?
                titles[1] :
                maxWidth > 26 ?
                        titles[2] :
                        titles[3];

console.log(gradient("#f5af19", "#f12711")(createLine(null, true)));
console.log();
for (const text of title) {
        const textColor = gradient("#FA8BFF", "#2BD2FF", "#2BFF88")(text);
        centerText(textColor, text.length);
}
let subTitle = `GoatBot V2@${currentVersion}- A simple Bot chat messenger use personal account`;
const subTitleArray = [];
if (subTitle.length > maxWidth) {
        while (subTitle.length > maxWidth) {
                let lastSpace = subTitle.slice(0, maxWidth).lastIndexOf(' ');
                lastSpace = lastSpace == -1 ? maxWidth : lastSpace;
                subTitleArray.push(subTitle.slice(0, lastSpace).trim());
                subTitle = subTitle.slice(lastSpace).trim();
        }
        subTitle ? subTitleArray.push(subTitle) : '';
}
else {
        subTitleArray.push(subTitle);
}
const author = ("Created by Ariyan with ♡");
const modified = ("Maintained by Ariyan");
const srcUrl = ("Source code: https://github.com/mahimxudirvai-blip/Ariyan-Goat2");
const fakeRelease = ("ALL VERSIONS NOT RELEASED HERE ARE FAKE");
for (const t of subTitleArray) {
        const textColor2 = gradient("#9F98E8", "#AFF6CF")(t);
        centerText(textColor2, t.length);
}
centerText(gradient("#9F98E8", "#AFF6CF")(author), author.length);
centerText(gradient("#9F98E8", "#AFF6CF")(modified), modified.length);
centerText(gradient("#9F98E8", "#AFF6CF")(srcUrl), srcUrl.length);
centerText(gradient("#f5af19", "#f12711")(fakeRelease), fakeRelease.length);

let widthConsole = process.stdout.columns;
if (widthConsole > 50)
        widthConsole = 50;

function createLine(content, isMaxWidth = false) {
        if (!content)
                return Array(isMaxWidth ? process.stdout.columns : widthConsole).fill("─").join("");
        else {
                content = ` ${content.trim()} `;
                const lengthContent = content.length;
                const lengthLine = isMaxWidth ? process.stdout.columns - lengthContent : widthConsole - lengthContent;
                let left = Math.floor(lengthLine / 2);
                if (left < 0 || isNaN(left))
                        left = 0;
                const lineOne = Array(left).fill("─").join("");
                return lineOne + content + lineOne;
        }
}

const character = createLine();

const clearLines = (n) => {
        for (let i = 0; i < n; i++) {
                const y = i === 0 ? null : -1;
                process.stdout.moveCursor(0, y);
                process.stdout.clearLine(1);
        }
        process.stdout.cursorTo(0);
        process.stdout.write('');
};

async function input(prompt, isPassword = false) {
        const rl = readline.createInterface({
                input: process.stdin,
                output: process.stdout
        });

        if (isPassword)
                rl.input.on("keypress", function () {
                        const len = rl.line.length;
                        readline.moveCursor(rl.output, -len, 0);
                        readline.clearLine(rl.output, 1);
                        for (let i = 0; i < len; i++) {
                                rl.output.write("*");
                        }
                });

        return new Promise(resolve => rl.question(prompt, ans => {
                rl.close();
                resolve(ans);
        }));
}

const { dirAccount } = global.client;
const { facebookAccount } = global.GoatBot.config;

function responseUptimeSuccess(req, res) {
        res.type('json').send({
                status: "success",
                uptime: process.uptime(),
                unit: "seconds"
        });
}

function responseUptimeError(req, res) {
        res.status(500).type('json').send({
                status: "error",
                uptime: process.uptime(),
                statusAccountBot: global.statusAccountBot
        });
}

function checkAndTrimString(string) {
        if (typeof string == "string")
                return string.trim();
        return string;
}

function filterKeysAppState(appState) {
        return appState.filter(item => ["c_user", "xs", "datr", "fr", "sb", "i_user"].includes(item.key));
}

global.responseUptimeCurrent = responseUptimeSuccess;
global.responseUptimeSuccess = responseUptimeSuccess;
global.responseUptimeError = responseUptimeError;

global.statusAccountBot = 'good';
let changeFbStateByCode = false;
// account.txt may not exist on a fresh clone (it is auto-created on
// first run, in getAppStateToLogin) — don't crash at require time before
// that can run.
let latestChangeContentAccount = 0;
try {
        latestChangeContentAccount = fs.statSync(dirAccount).mtimeMs;
} catch (_) { /* missing account file — handled at login */ }
let dashBoardIsRunning = false;

multiAccountManager.scanAccounts();
let currentAccountFile = multiAccountManager.getCurrentAccount();
if (currentAccountFile) {
        global.client.dirAccount = currentAccountFile;
        log.info("MULTI_ACCOUNT", `Using account: ${path.basename(currentAccountFile)}`);
}

async function switchToNextAccount(reason = "Account issue detected") {
        if (!multiAccountManager.canSwitch()) {
                log.warn("MULTI_ACCOUNT", "Switch cooldown active, cannot switch accounts now");
                return false;
        }

        if (!multiAccountManager.hasMoreAccounts()) {
                log.warn("MULTI_ACCOUNT", "No more accounts available to switch");
                return false;
        }

        log.warn("MULTI_ACCOUNT", `${reason}, switching to next account...`);
        multiAccountManager.isSwitching = true;

        try {
                await stopListening();
                const nextAccount = multiAccountManager.nextAccount();
                global.client.dirAccount = nextAccount;
                log.info("MULTI_ACCOUNT", `Switched to: ${path.basename(nextAccount)}`);
                setTimeout(() => {
                        multiAccountManager.isSwitching = false;
                        startBot();
                }, 3000);
                return true;
        } catch (err) {
                log.err("MULTI_ACCOUNT", "Error switching accounts:", err);
                multiAccountManager.isSwitching = false;
                return false;
        }
}


function isNetScapeCookie(cookie) {
        if (typeof cookie !== 'string')
                return false;
        return /(.+)\t(1|TRUE|true)\t([\w\/.-]*)\t(1|TRUE|true)\t\d+\t([\w-]+)\t(.+)/i.test(cookie);
}

function netScapeToCookies(cookieData) {
        const cookies = [];
        const lines = cookieData.split('\n');
        lines.forEach((line) => {
                if (line.trim().startsWith('#')) {
                        return;
                }
                const fields = line.split('\t').map((field) => field.trim()).filter((field) => field.length > 0);
                if (fields.length < 7) {
                        return;
                }
                const cookie = {
                        key: fields[5],
                        value: fields[6],
                        domain: fields[0],
                        path: fields[2],
                        hostOnly: fields[1] === 'TRUE',
                        creation: new Date(fields[4] * 1000).toISOString(),
                        lastAccessed: new Date().toISOString()
                };
                cookies.push(cookie);
        });
        return cookies;
}

function pushI_user(appState, value) {
        appState.push({
                key: "i_user",
                value: value || facebookAccount.i_user,
                domain: "facebook.com",
                path: "/",
                hostOnly: false,
                creation: new Date().toISOString(),
                lastAccessed: new Date().toISOString()
        });
        return appState;
}

let spin;
async function getAppStateToLogin() {
        let appState = [];
        if (!existsSync(dirAccount)) {
                // No account file yet (fresh clone). Create one from the
                // built-in template — it documents the 4 accepted cookie
                // formats plus the security note — then exit cleanly so the
                // operator can paste their Facebook session into it and
                // restart. (Exiting here also avoids returning undefined,
                // which used to crash later in filterKeysAppState(undefined).)
                createAccountFile(dirAccount);
                log.warn("LOGIN FACEBOOK", `No account file found — created ${colors.green(dirAccount)}. Paste your Facebook session cookies into it (the file documents the 4 accepted formats) and restart the bot.`);
                process.exit(1);
        }
        // Strip comment lines (# ...) so the documented account.txt template
        // works even if the operator pastes credentials below the
        // instructions.
        const accountText = readFileSync(dirAccount, "utf8").split("\n").filter(line => !line.trim().startsWith("#")).join("\n").trim();

        try {
                if (accountText.startsWith('EAAAA')) {
                        try {
                                spin = createOraDots(getText('login', 'loginToken'));
                                spin._start();
                                appState = await require('./getFbstate.js')(accountText);
                        }
                        catch (err) {
                                err.name = "TOKEN_ERROR";
                                throw err;
                        }
                }
                else {
                        if (accountText.match(/^(?:\s*\w+\s*=\s*[^;]*;?)+/)) {
                                spin = createOraDots(getText('login', 'loginCookieString'));
                                spin._start();
                                appState = accountText.split(';')
                                        .map(i => {
                                                const [key, value] = i.split('=');
                                                return {
                                                        key: (key || "").trim(),
                                                        value: (value || "").trim(),
                                                        domain: "facebook.com",
                                                        path: "/",
                                                        hostOnly: true,
                                                        creation: new Date().toISOString(),
                                                        lastAccessed: new Date().toISOString()
                                                };
                                        })
                                        .filter(i => i.key && i.value && i.key != "x-referer");
                        }
                        else if (isNetScapeCookie(accountText)) {
                                spin = createOraDots(getText('login', 'loginCookieNetscape'));
                                spin._start();
                                appState = netScapeToCookies(accountText);
                        }
                        else {
                                try {
                                        spin = createOraDots(getText('login', 'loginCookieArray'));
                                        spin._start();
                                        appState = JSON.parse(accountText);
                                }
                                catch (err) {
                                        const error = new Error(`${path.basename(dirAccount)} is invalid`);
                                        error.name = "ACCOUNT_ERROR";
                                        throw error;
                                }
                                if (appState.some(i => i.name))
                                        appState = appState.map(i => {
                                                i.key = i.name;
                                                delete i.name;
                                                return i;
                                        });
                                else if (!appState.some(i => i.key)) {
                                        const error = new Error(`${path.basename(dirAccount)} is invalid`);
                                        error.name = "ACCOUNT_ERROR";
                                        throw error;
                                }
                                appState = appState
                                        .map(item => ({
                                                ...item,
                                                domain: "facebook.com",
                                                path: "/",
                                                hostOnly: false,
                                                creation: new Date().toISOString(),
                                                lastAccessed: new Date().toISOString()
                                        }))
                                        .filter(i => i.key && i.value && i.key != "x-referer");
                        }
                }
        }
        catch (err) {
                spin && spin._stop();
                if (err.name === "TOKEN_ERROR")
                        log.err("LOGIN FACEBOOK", getText('login', 'tokenError', colors.green("EAAAA..."), colors.green(dirAccount)));
                else if (err.name === "COOKIE_INVALID")
                        log.err("LOGIN FACEBOOK", getText('login', 'cookieError'));
                else if (err.name === "CHECKPOINT_ERROR") {
                        log.err("LOGIN FACEBOOK", colors.red(err.message));
                        log.warn("LOGIN FACEBOOK", "You must complete the Facebook checkpoint process before the bot can login.");
                        log.warn("LOGIN FACEBOOK", "After completing the checkpoint, export fresh cookies into account.txt and restart the bot.");
                }

                // No usable session in the account file. In a terminal, ask the
                // operator to paste one; headless (Railway/VPS/pm2) there is no
                // one to ask, so fail with a clear message instead of hanging.
                if (!process.stdin.isTTY) {
                        log.err("LOGIN FACEBOOK", `No valid session in ${dirAccount}. Paste fbstate cookies into ${dirAccount} (formats are documented inside ${path.basename(dirAccount)}) and restart the bot.`);
                        process.exit(1);
                }

                log.warn("LOGIN FACEBOOK", getText('login', 'cannotFindAccount'));
                const rl = readline.createInterface({
                        input: process.stdin,
                        output: process.stdout
                });
                const options = [
                        getText('login', 'chooseToken'),
                        getText('login', 'chooseCookieString'),
                        getText('login', 'chooseCookieArray')
                ];
                let currentOption = 0;
                await new Promise((resolve) => {
                        const character = '>';
                        function showOptions() {
                                rl.output.write(`\r${options.map((option, index) => index === currentOption ? colors.blueBright(`${character} (${index + 1}) ${option}`) : `  (${index + 1}) ${option}`).join('\n')}\u001B`);
                                rl.write('\u001B[?25l');
                        }
                        rl.input.on('keypress', (_, key) => {
                                if (key.name === 'up') {
                                        currentOption = (currentOption - 1 + options.length) % options.length;
                                }
                                else if (key.name === 'down') {
                                        currentOption = (currentOption + 1) % options.length;
                                }
                                else if (!isNaN(key.name)) {
                                        const number = parseInt(key.name);
                                        if (number >= 0 && number <= options.length)
                                                currentOption = number - 1;
                                        process.stdout.write('\x1b[1D');
                                }
                                else if (key.name === 'enter' || key.name === 'return') {
                                        rl.input.removeAllListeners('keypress');
                                        rl.close();
                                        clearLines(options.length + 1);
                                        showOptions();
                                        resolve();
                                }
                                else {
                                        process.stdout.write('\x1b[1D');
                                }

                                clearLines(options.length);
                                showOptions();
                        });
                        showOptions();
                });

                rl.write('\u001B[?25h\n');
                clearLines(options.length + 1);
                log.info("LOGIN FACEBOOK", getText('login', 'loginWith', options[currentOption]));

                if (currentOption == 0) {
                        const token = await input(getText('login', 'inputToken') + " ");
                        writeFileSync(global.client.dirAccount, token);
                }
                else if (currentOption == 1) {
                        const cookie = await input(getText('login', 'inputCookieString') + " ");
                        writeFileSync(global.client.dirAccount, cookie);
                }
                else {
                        const cookie = await input(getText('login', 'inputCookieArray') + " ");
                        writeFileSync(global.client.dirAccount, JSON.stringify(JSON.parse(cookie), null, 2));
                }
                return await getAppStateToLogin();
        }
        return appState;
}

function stopListening(keyListen) {
        keyListen = keyListen || Object.keys(callbackListenTime).pop();
        return new Promise((resolve) => {
                global.GoatBot.fcaApi.stopListening?.(() => {
                        if (callbackListenTime[keyListen]) {
                                callbackListenTime[keyListen] = () => { };
                        }
                        resolve();
                }) || resolve();
        });
}

async function startBot() {
        console.log(colors.hex("#f5ab00")(createLine("START LOGGING IN", true)));
        // NOTE (security): the upstream "tooOldVersions" remote kill-switch check
        // was removed — the bot must never exit because of a remote list it does
        // not control. Updates are the operator's job (git pull), not a remote kill.

        if (global.GoatBot.Listening)
                await stopListening();

        log.info("LOGIN FACEBOOK", getText('login', 'currentlyLogged'));

        let appState = await getAppStateToLogin();
        changeFbStateByCode = true;
        appState = filterKeysAppState(appState);
        writeFileSync(dirAccount, JSON.stringify(appState, null, 2));
        setTimeout(() => changeFbStateByCode = false, 1000);
        
        (function loginBot(appState) {
                global.GoatBot.commands = new Map();
                global.GoatBot.eventCommands = new Map();
                global.GoatBot.aliases = new Map();
                global.GoatBot.onChat = [];
                global.GoatBot.onEvent = [];
                global.GoatBot.onReply = new Map();
                global.GoatBot.onReaction = new Map();
                clearInterval(global.intervalRestartListenMqtt);
                delete global.intervalRestartListenMqtt;

                if (facebookAccount.i_user)
                        pushI_user(appState, facebookAccount.i_user);

                let isSendNotiErrorMessage = false;

                login({ appState }, global.GoatBot.config.optionsFca, async function (error, api) {
                        // NOTE: the old intervalGetNewCookie timer re-logged in with
                        // email/password to refresh cookies — removed with email login.
                        // The live session is still refreshed into account.txt after
                        // each successful login when config.autoRefreshFbstate is true.
                        spin ? spin._stop() : null;

                        if (error) {
                                log.err("LOGIN FACEBOOK", getText('login', 'loginError'), error);
                                global.statusAccountBot = 'can\'t login';

                                if (multiAccountManager.isSingleAccount()) {
                                        multiAccountManager.singleAccountRetryCount++;
                                        const retryDelay = multiAccountManager.getRetryDelay(multiAccountManager.singleAccountRetryCount);
                                        
                                        log.warn("SINGLE ACCOUNT", `Only one account configured. Will retry in ${(retryDelay / 1000).toFixed(0)} seconds (attempt #${multiAccountManager.singleAccountRetryCount})...`);
                                        
                                        setTimeout(() => {
                                                log.info("SINGLE ACCOUNT", "Retrying login with same account...");
                                                startBot();
                                        }, retryDelay);
                                        return;
                                }

                                if (multiAccountManager.getAvailableAccounts().length > 1) {
                                        log.warn("LOGIN FACEBOOK", "Login failed, attempting to switch to next account...");
                                        const switched = await switchToNextAccount(`Login failed: ${error.message || error}`);
                                        if (switched) {
                                                return;
                                        }
                                }

                                if (global.GoatBot.config.dashBoard?.enable == true) {
                                        try {
                                                await require("../../dashboard/app.js")(null);
                                                log.info("DASHBOARD", getText('login', 'openDashboardSuccess'));
                                        }
                                        catch (err) {
                                                log.err("DASHBOARD", getText('login', 'openDashboardError'), err);
                                        }
                                        return;
                                }
                                else {
                                        process.exit();
                                }
                        }

                        global.GoatBot.fcaApi = api;
                        global.GoatBot.botID = api.getCurrentUserID();
                        // MQTT health: the Facebook listener is live from here
                        // (see bot/mqtt/health.js — reported by /health).
                        require("../mqtt/health.js").noteFcaConnect();
                        log.info("LOGIN FACEBOOK", getText('login', 'loginSuccess'));

                        multiAccountManager.markCurrentAsWorking();

                        global.botID = api.getCurrentUserID();
                        logColor("#f5ab00", createLine("BOT INFO"));
                        log.info("NODE VERSION", process.version);
                        log.info("PROJECT VERSION", currentVersion);
                        log.info("BOT ID", `${global.botID} - ${await getName(global.botID)}`);
                        log.info("PREFIX", global.GoatBot.config.prefix);
                        log.info("LANGUAGE", global.GoatBot.config.language);
                        log.info("BOT NICK NAME", global.GoatBot.config.nickNameBot || "GOAT BOT");

			// NOTE (security, H2): the upstream GBAN list fetch and its
			// process.exit() kill-switch were removed. This fork answers
			// to no upstream ban list. Local bans live in the database
			// (threadsData/usersData `banned` fields) and are enforced
			// by bot/handler/handlerEvents.js (isBannedOrOnlyAdmin).
                        if (global.GoatBot.config.autoRefreshFbstate == true) {
                                changeFbStateByCode = true;
                                try {
                                        writeFileSync(dirAccount, JSON.stringify(filterKeysAppState(api.getAppState()), null, 2));
                                        log.info("REFRESH FBSTATE", getText('login', 'refreshFbstateSuccess', path.basename(dirAccount)));
                                }
                                catch (err) {
                                        log.warn("REFRESH FBSTATE", getText('login', 'refreshFbstateError', path.basename(dirAccount)), err);
                                }
                                setTimeout(() => changeFbStateByCode = false, 1000);
                        }
                        const { threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, sequelize } = await require(process.env.NODE_ENV === 'development' ? "./loadData.dev.js" : "./loadData.js")(api, createLine);
                        await require("../custom.js")({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, getText });
                        await require(process.env.NODE_ENV === 'development' ? "./loadScripts.dev.js" : "./loadScripts.js")(api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, createLine);
                        // Created ONCE per login and reused for every event — it used
                        // to be re-created inside callBackListen on every message
                        // (factory call + handlerEvents factory per event).
                        const handlerAction = require("../handler/handlerAction.js")(api, threadModel, userModel, dashBoardModel, globalModel, usersData, threadsData, dashBoardData, globalData);
                        if (global.GoatBot.config.autoLoadScripts?.enable == true) {
                                const ignoreCmds = global.GoatBot.config.autoLoadScripts.ignoreCmds?.replace(/[ ,]+/g, ' ').trim().split(' ') || [];
                                const ignoreEvents = global.GoatBot.config.autoLoadScripts.ignoreEvents?.replace(/[ ,]+/g, ' ').trim().split(' ') || [];

                                watch(`${process.cwd()}/scripts/cmds`, async (event, filename) => {
                                        if (filename.endsWith('.js')) {
                                                if (ignoreCmds.includes(filename) || filename.endsWith('.eg.js'))
                                                        return;
                                                if ((event == 'change' || event == 'rename') && existsSync(`${process.cwd()}/scripts/cmds/${filename}`)) {
                                                        try {
                                                                const contentCommand = global.temp.contentScripts.cmds[filename] || "";
                                                                const currentContent = readFileSync(`${process.cwd()}/scripts/cmds/${filename}`, 'utf-8');
                                                                if (contentCommand == currentContent)
                                                                        return;
                                                                global.temp.contentScripts.cmds[filename] = currentContent;
                                                                filename = filename.replace('.js', '');

                                                                const infoLoad = global.utils.loadScripts("cmds", filename, log, global.GoatBot.configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData);
                                                                if (infoLoad.status == "success")
                                                                        log.master("AUTO LOAD SCRIPTS", `Command ${filename}.js (${infoLoad.command.config.name}) has been reloaded`);
                                                                else
                                                                        log.err("AUTO LOAD SCRIPTS", `Error when reload command ${filename}.js`, infoLoad.error);
                                                        }
                                                        catch (err) {
                                                                log.err("AUTO LOAD SCRIPTS", `Error when reload command ${filename}.js`, err);
                                                        }
                                                }
                                        }
                                });

                                watch(`${process.cwd()}/scripts/events`, async (event, filename) => {
                                        if (filename.endsWith('.js')) {
                                                if (ignoreEvents.includes(filename) || filename.endsWith('.eg.js'))
                                                        return;
                                                if ((event == 'change' || event == 'rename') && existsSync(`${process.cwd()}/scripts/events/${filename}`)) {
                                                        try {
                                                                const contentEvent = global.temp.contentScripts.events[filename] || "";
                                                                const currentContent = readFileSync(`${process.cwd()}/scripts/events/${filename}`, 'utf-8');
                                                                if (contentEvent == currentContent)
                                                                        return;
                                                                global.temp.contentScripts.events[filename] = currentContent;
                                                                filename = filename.replace('.js', '');

                                                                const infoLoad = global.utils.loadScripts("events", filename, log, global.GoatBot.configCommands, api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData);
                                                                if (infoLoad.status == "success")
                                                                        log.master("AUTO LOAD SCRIPTS", `Event ${filename}.js (${infoLoad.command.config.name}) has been reloaded`);
                                                                else
                                                                        log.err("AUTO LOAD SCRIPTS", `Error when reload event ${filename}.js`, infoLoad.error);
                                                        }
                                                        catch (err) {
                                                                log.err("AUTO LOAD SCRIPTS", `Error when reload event ${filename}.js`, err);
                                                        }
                                                }
                                        }
                                });
                        }
                        if (global.GoatBot.config.dashBoard?.enable == true && dashBoardIsRunning == false) {
                                logColor('#f5ab00', createLine('DASHBOARD'));
                                try {
                                        await require("../../dashboard/app.js")(api);
                                        log.info("DASHBOARD", getText('login', 'openDashboardSuccess'));
                                        dashBoardIsRunning = true;
                                }
                                catch (err) {
                                        log.err("DASHBOARD", getText('login', 'openDashboardError'), err);
                                }
                        }
                        logColor('#f5ab00', character);
                        let i = 0;
                        const adminBot = global.GoatBot.config.adminBot
                                .filter(item => !isNaN(item))
                                .map(item => item = item.toString());
                        for (const uid of adminBot) {
                                try {
                                        const userName = await usersData.getName(uid);
                                        log.master("ADMINBOT", `[${++i}] ${uid} | ${userName}`);
                                }
                                catch (e) {
                                        log.master("ADMINBOT", `[${++i}] ${uid}`);
                                }
                        }
                        log.master("SUCCESS", getText('login', 'runBot'));
                        log.master("LOAD TIME", `${convertTime(Date.now() - global.GoatBot.startTime)}`);
                        logColor("#f5ab00", createLine("COPYRIGHT"));
                        console.log(`\x1b[1m\x1b[33m${("COPYRIGHT:")}\x1b[0m\x1b[1m\x1b[37m \x1b[0m\x1b[1m\x1b[36m${("Project GoatBot v2 maintained by Ariyan (https://github.com/mahimxudirvai-blip), please do not sell this source code or claim it as your own. Thank you!")}\x1b[0m`);
                        logColor("#f5ab00", character);
                        global.GoatBot.config.adminBot = adminBot;
                        writeJsonIfChanged(global.client.dirConfig, global.GoatBot.config);
                        writeJsonIfChanged(global.client.dirConfigCommands, global.GoatBot.configCommands);

                        const shutdownManager = require("../../func/gracefulShutdown.js");
                        const analyticsBatcher = require("../../func/analyticsBatcher.js");
                        
                        shutdownManager.onShutdown(async () => {
                                log.info("SHUTDOWN", "Flushing analytics...");
                                await analyticsBatcher.forceFlush();
                        }, 1);
                        
                        shutdownManager.onShutdown(async () => {
                                log.info("SHUTDOWN", "Stopping MQTT listener...");
                                await stopListening();
                        }, 2);

                        shutdownManager.onShutdown(async () => {
                                log.info("SHUTDOWN", "Stopping MQTT status bridge...");
                                const bridge = require("../mqtt/health.js").getBridge();
                                if (bridge) {
                                        await bridge.stop();
                                }
                        }, 3);

                        shutdownManager.onShutdown(async () => {
                                log.info("SHUTDOWN", "Closing database connections...");
                                if (sequelize) {
                                        await sequelize.close();
                                }
                        }, 4);

                        const { restartListenMqtt } = global.GoatBot.config;
                        let intervalCheckLiveCookieAndRelogin = false;
                        
                        async function callBackListen(error, event) {
                                if (error) {
                                        // MQTT health: record the listener error /
                                        // reconnect for the /health endpoint.
                                        const mqttHealth = require("../mqtt/health.js");
                                        mqttHealth.noteFcaError(error);
                                        mqttHealth.noteFcaReconnect();
                                        global.responseUptimeCurrent = responseUptimeError;
                                        if (
                                                error.error == "Not logged in" ||
                                                error.error == "Not logged in." ||
                                                error.error == "Connection refused: Server unavailable" ||
                                                error.error?.includes("logout") ||
                                                error.error?.includes("suspended") ||
                                                error.error?.includes("checkpoint") ||
                                                error.error?.includes("locked")
                                        ) {
                                                log.err("ACCOUNT ISSUE", getText('login', 'notLoggedIn'), error);
                                                global.responseUptimeCurrent = responseUptimeError;
                                                global.statusAccountBot = 'can\'t login';

                                                if (multiAccountManager.isSingleAccount()) {
                                                        if (!isSendNotiErrorMessage) {
                                                                await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
                                                                isSendNotiErrorMessage = true;
                                                        }

                                                        multiAccountManager.singleAccountRetryCount++;
                                                        const retryDelay = multiAccountManager.getRetryDelay(multiAccountManager.singleAccountRetryCount);
                                                        
                                                        log.warn("SINGLE ACCOUNT", `Account issue detected. Will retry in ${(retryDelay / 1000).toFixed(0)} seconds (attempt #${multiAccountManager.singleAccountRetryCount})...`);
                                                        
                                                        setTimeout(() => {
                                                                multiAccountManager.singleAccountRetryCount = 0;
                                                                log.info("SINGLE ACCOUNT", "Retry count reset after cooldown period");
                                                        }, 600000);
                                                        
                                                        setTimeout(async () => {
                                                                log.info("SINGLE ACCOUNT", "Retrying with same account...");
                                                                const cookieString = appState.map(i => i.key + "=" + i.value).join("; ");
                                                                const cookieIsLive = await checkLiveCookie(cookieString, facebookAccount.userAgent);
                                                                if (cookieIsLive) {
                                                                        isSendNotiErrorMessage = false;
                                                                        global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
                                                                } else {
                                                                        startBot();
                                                                }
                                                        }, retryDelay);
                                                        return;
                                                }

                                                if (multiAccountManager.hasMoreAccounts() && multiAccountManager.canSwitch()) {
                                                        if (!isSendNotiErrorMessage) {
                                                                await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
                                                                isSendNotiErrorMessage = true;
                                                        }

                                                        const switched = await switchToNextAccount(`Account issue: ${error.error || error}`);
                                                        if (switched) {
                                                                return;
                                                        }
                                                }

                                                if (!isSendNotiErrorMessage) {
                                                        await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
                                                        isSendNotiErrorMessage = true;
                                                }

                                                if (global.GoatBot.config.autoRestartWhenListenMqttError)
                                                        process.exit(2);
                                                else {
                                                        const keyListen = Object.keys(callbackListenTime).pop();
                                                        if (callbackListenTime[keyListen])
                                                                callbackListenTime[keyListen] = () => { };
                                                        const cookieString = appState.map(i => i.key + "=" + i.value).join("; ");

                                                        let times = 5;

                                                        const spin = createOraDots(getText('login', 'retryCheckLiveCookie', times));
                                                        const countTimes = setInterval(() => {
                                                                times--;
                                                                if (times == 0)
                                                                        times = 5;
                                                                spin.text = getText('login', 'retryCheckLiveCookie', times);
                                                        }, 1000);

                                                        if (intervalCheckLiveCookieAndRelogin == false) {
                                                                intervalCheckLiveCookieAndRelogin = true;
                                                                const interval = setInterval(async () => {
                                                                        const cookieIsLive = await checkLiveCookie(cookieString, facebookAccount.userAgent);
                                                                        if (cookieIsLive) {
                                                                                clearInterval(interval);
                                                                                clearInterval(countTimes);
                                                                                intervalCheckLiveCookieAndRelogin = false;
                                                                                const keyListen = Date.now();
                                                                                isSendNotiErrorMessage = false;
                                                                                global.GoatBot.Listening = api.listenMqtt(createCallBackListen(keyListen));
                                                                        }
                                                                }, 5000);
                                                        }
                                                }
                                                return;
                                        }
                                        else if (error == "Connection closed." || error == "Connection closed by user.") {
                                                return;
                                        }
                                        else {
                                                await handlerWhenListenHasError({ api, threadModel, userModel, dashBoardModel, globalModel, threadsData, usersData, dashBoardData, globalData, error });
                                                return log.err("LISTEN_MQTT", getText('login', 'callBackError'), error);
                                        }
                                }
                                global.responseUptimeCurrent = responseUptimeSuccess;
                                global.statusAccountBot = 'good';
                                const configLog = global.GoatBot.config.logEvents;
                                if (isSendNotiErrorMessage == true)
                                        isSendNotiErrorMessage = false;

                                const senderID = String(event.senderID);
                                const threadID = String(event.threadID);
                                const adminBot = (global.GoatBot.config.adminBot || []).map(id => String(id));
                                const devUsers = (global.GoatBot.config.devUsers || []).map(id => String(id));
                                const whiteListIds = (global.GoatBot.config.whiteListMode?.whiteListIds || []).map(id => String(id));
                                const whiteListThreadIds = (global.GoatBot.config.whiteListModeThread?.whiteListThreadIds || []).map(id => String(id));
                                
                                const isAdminOrDev = adminBot.includes(senderID) || devUsers.includes(senderID);
                                const isWhitelistedUser = whiteListIds.includes(senderID);
                                const isWhitelistedThread = whiteListThreadIds.includes(threadID);
                                
                                const whiteListModeEnabled = global.GoatBot.config.whiteListMode?.enable == true;
                                const whiteListModeThreadEnabled = global.GoatBot.config.whiteListModeThread?.enable == true;

                                if (whiteListModeEnabled && whiteListModeThreadEnabled) {
                                        if (!isAdminOrDev && !isWhitelistedUser && !isWhitelistedThread)
                                                return;
                                }
                                else if (whiteListModeEnabled) {
                                        if (!isAdminOrDev && !isWhitelistedUser)
                                                return;
                                }
                                else if (whiteListModeThreadEnabled) {
                                        if (!isAdminOrDev && !isWhitelistedThread)
                                                return;
                                }

                                const MAX_CALLBACKS = 3;
                                if (event.messageID && event.type == "message") {
                                        if (global.GoatBot.storage5Message?.includes(event.messageID)) {
                                                const keys = Object.keys(callbackListenTime);
                                                if (keys.length > MAX_CALLBACKS) {
                                                        const keysToRemove = keys.slice(0, keys.length - MAX_CALLBACKS);
                                                        keysToRemove.forEach(key => delete callbackListenTime[key]);
                                                }
                                        } else {
                                                if (!global.GoatBot.storage5Message) global.GoatBot.storage5Message = [];
                                                global.GoatBot.storage5Message.push(event.messageID);
                                                if (global.GoatBot.storage5Message.length > 5)
                                                        global.GoatBot.storage5Message.shift();
                                        }
                                }

                                if (configLog.disableAll === false && configLog[event.type] !== false) {
                                        const participantIDs_ = [...event.participantIDs || []];
                                        if (event.participantIDs)
                                                event.participantIDs = 'Array(' + event.participantIDs.length + ')';

                                        console.log(colors.green((event.type || "").toUpperCase() + ":"), jsonStringifyColor(event, null, 2));

                                        if (event.participantIDs)
                                                event.participantIDs = participantIDs_;
                                }


                                handlerAction(event);
                        }
                        
                        const MAX_CALLBACK_LISTENERS = 5;

                        function createCallBackListen(key) {
                                key = randomString(10) + (key || Date.now());
                                
                                const keys = Object.keys(callbackListenTime);
                                if (keys.length >= MAX_CALLBACK_LISTENERS) {
                                        delete callbackListenTime[keys[0]];
                                }
                                
                                callbackListenTime[key] = callBackListen;
                                return function (error, event) {
                                        if (callbackListenTime[key]) {
                                                callbackListenTime[key](error, event);
                                        }
                                };
                        }
                        
                        await stopListening();
                        global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
                        global.GoatBot.callBackListen = callBackListen;

                        // MQTT status bridge (opt-in, MQTT_BROKER_URL env or
                        // config.mqttBridge.url): publishes health to a generic
                        // MQTT broker and answers ping/status on a control
                        // topic. This block NEVER throws — a bridge failure
                        // must never take the bot down. See bot/mqtt/bridge.js.
                        try {
                                const { startBridge } = require("../mqtt/bridge.js");
                                const bridge = await startBridge({
                                        botID: global.GoatBot.botID,
                                        url: global.GoatBot.config.mqttBridge?.url
                                });
                                if (bridge)
                                        global.GoatBot.mqttBridge = bridge;
                        }
                        catch (err) {
                                log.warn("MQTT_BRIDGE", "MQTT status bridge failed to start — continuing without it", err);
                        }

                        // E2EE bridge (opt-in, config.e2eeBridge.enabled):
                        // attach the local bridge client (bot/e2eeBridge/
                        // setup.js) and poll it for E2EE 1:1 messages,
                        // dispatching them through the same handlerAction as
                        // MQTT events. This block NEVER throws — a bridge
                        // failure must never take the bot down. NOTE: the
                        // bridge session belongs to ONE Facebook account;
                        // on account switch the old poller is stopped here
                        // and a new one only attaches on the next login —
                        // multi-account bridge switching is untested (see
                        // README-RUN.md "E2EE bridge").
                        try {
                                if (global.GoatBot.e2eeBridgePoller) {
                                        global.GoatBot.e2eeBridgePoller.stop();
                                        global.GoatBot.e2eeBridgePoller = null;
                                }
                                const bridgeSetup = require("../e2eeBridge/setup.js");
                                const bridge = bridgeSetup({ api, config: global.GoatBot.config });
                                if (bridge) {
                                        const { startPoller } = require("../e2eeBridge/poller.js");
                                        global.GoatBot.e2eeBridgePoller = startPoller({
                                                client: bridge.client,
                                                api,
                                                handlerAction,
                                                pollIntervalMs: bridge.pollIntervalMs
                                        });
                                }
                        }
                        catch (err) {
                                log.warn("E2EE_BRIDGE", "E2EE bridge setup failed — continuing without it", err);
                        }
                        
                        if (global.GoatBot.config.serverUptime.enable == true && !global.GoatBot.config.dashBoard?.enable && !global.serverUptimeRunning) {
                                const http = require('http');
                                const express = require('express');
                                const app = express();
                                const server = http.createServer(app);
                                let html = "<!DOCTYPE html><html><head><title>Goat Bot V2</title></head><body><h1>Goat Bot V2 is running</h1></body></html>";
				// NOTE (security, H2): the uptime page used to be fetched from a
				// remote GitHub repo on every boot. It now always uses the
				// built-in page above — no remote HTML is served.
                                const PORT = global.GoatBot.config.dashBoard?.port || (!isNaN(global.GoatBot.config.serverUptime.port) && global.GoatBot.config.serverUptime.port) || 3001;
                                app.get('/', (req, res) => res.send(html));
                                app.get('/uptime', global.responseUptimeCurrent);
                                // Same health snapshot as the dashboard's /health
                                // (uptime, MQTT status, command counts).
                                app.get('/health', (req, res) => {
                                        const { collectHealth } = require('../mqtt/health.js');
                                        res.status(200).json(collectHealth({
                                                uptime: process.uptime(),
                                                commands: global.GoatBot?.commands?.size ?? 0,
                                                eventCommands: global.GoatBot?.eventCommands?.size ?? 0,
                                                loggedIn: !!global.GoatBot?.fcaApi
                                        }));
                                });
                                let nameUpTime;
                                try {
                                        nameUpTime = `https://${process.env.REPL_OWNER ?
                                                `${process.env.REPL_SLUG}.${process.env.REPL_OWNER}.repl.co` :
                                                process.env.API_SERVER_EXTERNAL == "https://api.glitch.com" ?
                                                        `${process.env.PROJECT_DOMAIN}.glitch.me` :
                                                        `localhost:${PORT}`}`;
                                        nameUpTime.includes('localhost') && (nameUpTime = nameUpTime.replace('https', 'http'));
                                        await server.listen(PORT);
                                        log.info("UPTIME", getText('login', 'openServerUptimeSuccess', nameUpTime));
                                        if (global.GoatBot.config.serverUptime.socket?.enable == true)
                                                require('./socketIO.js')(server);
                                        global.serverUptimeRunning = true;
                                }
                                catch (err) {
                                        log.err("UPTIME", getText('login', 'openServerUptimeError'), err);
                                }
                        }

                        if (restartListenMqtt.enable == true) {
                                if (restartListenMqtt.logNoti == true) {
                                        log.info("LISTEN_MQTT", getText('login', 'restartListenMessage', convertTime(restartListenMqtt.timeRestart, true)));
                                        log.info("BOT_STARTED", getText('login', 'startBotSuccess'));

                                        logColor("#f5ab00", character);
                                }
                                const restart = setInterval(async function () {
                                        if (restartListenMqtt.enable == false) {
                                                clearInterval(restart);
                                                return log.warn("LISTEN_MQTT", getText('login', 'stopRestartListenMessage'));
                                        }
                                        try {
                                                await stopListening();
                                                await sleep(1000);
                                                global.GoatBot.Listening = api.listenMqtt(createCallBackListen());
                                                log.info("LISTEN_MQTT", getText('login', 'restartListenMessage2'));
                                        }
                                        catch (e) {
                                                log.err("LISTEN_MQTT", getText('login', 'restartListenMessageError'), e);
                                        }
                                }, restartListenMqtt.timeRestart);
                                global.intervalRestartListenMqtt = restart;
                        }
                        require('../autoUptime.js');
                });
        })(appState);

        if (global.GoatBot.config.autoReloginWhenChangeAccount) {
                setTimeout(function () {
                        watch(dirAccount, async (type) => {
                                if (type == 'change' && changeFbStateByCode == false && latestChangeContentAccount != fs.statSync(dirAccount).mtimeMs) {
                                        clearInterval(global.intervalRestartListenMqtt);
                                        global.compulsoryStopLisening = true;
                                        latestChangeContentAccount = fs.statSync(dirAccount).mtimeMs;
                                        startBot();
                                }
                        });
                }, 10000);
        }
}

global.GoatBot.reLoginBot = startBot;
global.switchToNextAccount = switchToNextAccount;
startBot();