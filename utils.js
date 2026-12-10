const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const cheerio = require("cheerio");
const https = require("https");
const dns = require("dns").promises;
const net = require("net");
const moment = require("moment-timezone");
const mimeDB = require("mime-db");
const _ = require("lodash");
const ora = require("ora");
const log = require("./logger/log.js");
const { isHexColor, colors } = require("./func/colors.js");
const Prism = require("./func/prism.js");
const { threadIndex } = require("./func/arrayIndex.js");

const { config } = global.GoatBot;

const word = [
        'A', 'Á', 'À', 'Ả', 'Ã', 'Ạ', 'a', 'á', 'à', 'ả', 'ã', 'ạ',
        'Ă', 'Ắ', 'Ằ', 'Ẳ', 'Ẵ', 'Ặ', 'ă', 'ắ', 'ằ', 'ẳ', 'ẵ', 'ặ',
        'Â', 'Ấ', 'Ầ', 'Ẩ', 'Ẫ', 'Ậ', 'â', 'ấ', 'ầ', 'ẩ', 'ẫ', 'ậ',
        'B', 'b',
        'C', 'c',
        'D', 'Đ', 'd', 'đ',
        'E', 'É', 'È', 'Ẻ', 'Ẽ', 'Ẹ', 'e', 'é', 'è', 'ẻ', 'ẽ', 'ẹ',
        'Ê', 'Ế', 'Ề', 'Ể', 'Ễ', 'Ệ', 'ê', 'ế', 'ề', 'ể', 'ễ', 'ệ',
        'F', 'f',
        'G', 'g',
        'H', 'h',
        'I', 'Í', 'Ì', 'Ỉ', 'Ĩ', 'Ị', 'i', 'í', 'ì', 'ỉ', 'ĩ', 'ị',
        'J', 'j',
        'K', 'k',
        'L', 'l',
        'M', 'm',
        'N', 'n',
        'O', 'Ó', 'Ò', 'Ỏ', 'Õ', 'Ọ', 'o', 'ó', 'ò', 'ỏ', 'õ', 'ọ',
        'Ô', 'Ố', 'Ồ', 'Ổ', 'Ỗ', 'Ộ', 'ô', 'ố', 'ồ', 'ổ', 'ỗ', 'ộ',
        'Ơ', 'Ớ', 'Ờ', 'Ở', 'Ỡ', 'Ợ', 'ơ', 'ớ', 'ờ', 'ở', 'ỡ', 'ợ',
        'P', 'p',
        'Q', 'q',
        'R', 'r',
        'S', 's',
        'T', 't',
        'U', 'Ú', 'Ù', 'Ủ', 'Ũ', 'Ụ', 'u', 'ú', 'ù', 'ủ', 'ũ', 'ụ',
        'Ư', 'Ứ', 'Ừ', 'Ử', 'Ữ', 'Ự', 'ư', 'ứ', 'ừ', 'ử', 'ữ', 'ự',
        'V', 'v',
        'W', 'w',
        'X', 'x',
        'Y', 'Ý', 'Ỳ', 'Ỷ', 'Ỹ', 'Ỵ', 'y', 'ý', 'ỳ', 'ỷ', 'ỹ', 'ỵ',
        'Z', 'z',
        ' '
];

const regCheckURL = /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/;

class CustomError extends Error {
        constructor(obj) {
                if (typeof obj === 'string')
                        obj = { message: obj };
                if (typeof obj !== 'object' || obj === null)
                        throw new TypeError('Object required');
                obj.message ? super(obj.message) : super();
                Object.assign(this, obj);
        }
}

function lengthWhiteSpacesEndLine(text) {
        let length = 0;
        for (let i = text.length - 1; i >= 0; i--) {
                if (text[i] == ' ')
                        length++;
                else
                        break;
        }
        return length;
}

function lengthWhiteSpacesStartLine(text) {
        let length = 0;
        for (let i = 0; i < text.length; i++) {
                if (text[i] == ' ')
                        length++;
                else
                        break;
        }
        return length;
}

function setErrorUptime() {
        global.statusAccountBot = 'block spam';
        global.responseUptimeCurrent = global.responseUptimeError;
}
const defaultStderrClearLine = process.stderr.clearLine;


function convertTime(miliSeconds, replaceSeconds = "s", replaceMinutes = "m", replaceHours = "h", replaceDays = "d", replaceMonths = "M", replaceYears = "y", notShowZero = false) {
        if (typeof replaceSeconds == 'boolean') {
                notShowZero = replaceSeconds;
                replaceSeconds = "s";
        }
        const second = Math.floor(miliSeconds / 1000 % 60);
        const minute = Math.floor(miliSeconds / 1000 / 60 % 60);
        const hour = Math.floor(miliSeconds / 1000 / 60 / 60 % 24);
        const day = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 % 30);
        const month = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 / 30 % 12);
        const year = Math.floor(miliSeconds / 1000 / 60 / 60 / 24 / 30 / 12);
        let formattedDate = '';

        const dateParts = [
                { value: year, replace: replaceYears },
                { value: month, replace: replaceMonths },
                { value: day, replace: replaceDays },
                { value: hour, replace: replaceHours },
                { value: minute, replace: replaceMinutes },
                { value: second, replace: replaceSeconds }
        ];

        for (let i = 0; i < dateParts.length; i++) {
                const datePart = dateParts[i];
                if (datePart.value)
                        formattedDate += datePart.value + datePart.replace;
                else if (formattedDate != '')
                        formattedDate += '00' + datePart.replace;
                else if (i == dateParts.length - 1)
                        formattedDate += '0' + datePart.replace;
        }

        if (formattedDate == '')
                formattedDate = '0' + replaceSeconds;

        if (notShowZero)
                formattedDate = formattedDate.replace(/00\w+/g, '');

        return formattedDate;
}

function createOraDots(text) {
        const spin = new ora({
                text: text,
                spinner: {
                        interval: 80,
                        frames: [
                                '⠋', '⠙', '⠹',
                                '⠸', '⠼', '⠴',
                                '⠦', '⠧', '⠇',
                                '⠏'
                        ]
                }
        });
        spin._start = () => {
                utils.enableStderrClearLine(false);
                spin.start();
        };
        spin._stop = () => {
                utils.enableStderrClearLine(true);
                spin.stop();
        };
        return spin;
}

class TaskQueue {
        constructor(callback) {
                this.queue = [];
                this.running = null;
                this.callback = callback;
        }
        push(task) {
                this.queue.push(task);
                if (this.queue.length == 1)
                        this.next();
        }
        next() {
                if (this.queue.length > 0) {
                        const task = this.queue[0];
                        this.running = task;
                        this.callback(task, async (err, result) => {
                                this.running = null;
                                this.queue.shift();
                                this.next();
                        });
                }
        }
        length() {
                return this.queue.length;
        }
}

function enableStderrClearLine(isEnable = true) {
        process.stderr.clearLine = isEnable ? defaultStderrClearLine : () => { };
}

function formatNumber(number) {
        const regionCode = global.GoatBot.config.language;
        if (isNaN(number))
                throw new Error('The first argument (number) must be a number');

        number = Number(number);
        return number.toLocaleString(regionCode || "en-US");
}

function getExtFromAttachmentType(type) {
        switch (type) {
                case "photo":
                        return 'png';
                case "animated_image":
                        return "gif";
                case "video":
                        return "mp4";
                case "audio":
                        return "mp3";
                default:
                        return "txt";
        }
}

function getExtFromMimeType(mimeType = "") {
        return mimeDB[mimeType] ? (mimeDB[mimeType].extensions || [])[0] || "unknow" : "unknow";
}

function getExtFromUrl(url = "") {
        if (!url || typeof url !== "string")
                throw new Error('The first argument (url) must be a string');
        const reg = /(?<=https:\/\/cdn.fbsbx.com\/v\/.*?\/|https:\/\/video.xx.fbcdn.net\/v\/.*?\/|https:\/\/scontent.xx.fbcdn.net\/v\/.*?\/).*?(\/|\?)/g;
        const fileName = url.match(reg)[0].slice(0, -1);
        return fileName.slice(fileName.lastIndexOf(".") + 1);
}

function getPrefix(threadID) {
        if (!threadID || isNaN(threadID))
                throw new Error('The first argument (threadID) must be a number');
        threadID = String(threadID);
        let prefix = global.GoatBot.config.prefix;
        const threadData = threadIndex.get(threadID);
        if (threadData)
                prefix = threadData.data.prefix || prefix;
        return prefix;
}

function getTime(timestamps, format) {
        // check if just have timestamps -> format = timestamps
        if (!format && typeof timestamps == 'string') {
                format = timestamps;
                timestamps = undefined;
        }
        return moment(timestamps).tz(config.timeZone).format(format);
}

/**
 * @param {any} value
 * @returns {("Null" | "Undefined" | "Boolean" | "Number" | "String" | "Symbol" | "Object" | "Function" | "AsyncFunction" | "Array" | "Date" | "RegExp" | "Error" | "Map" | "Set" | "WeakMap" | "WeakSet" | "Int8Array" | "Uint8Array" | "Uint8ClampedArray" | "Int16Array" | "Uint16Array" | "Int32Array" | "Uint32Array" | "Float32Array" | "Float64Array" | "BigInt" | "BigInt64Array" | "BigUint64Array")}
 */
function getType(value) {
        return Object.prototype.toString.call(value).slice(8, -1);
}

function isNumber(value) {
        return !isNaN(parseFloat(value));
}

function compareVersion(version1, version2) {
        const v1 = version1.split(".");
        const v2 = version2.split(".");
        for (let i = 0; i < 3; i++) {
                if (parseInt(v1[i]) > parseInt(v2[i]))
                        return 1;
                if (parseInt(v1[i]) < parseInt(v2[i]))
                        return -1;
        }
        return 0;
}

function jsonStringifyColor(obj, filter, indent, level) {
        // source: https://www.npmjs.com/package/node-json-color-stringify
        indent = indent || 0;
        level = level || 0;
        let output = '';

        if (typeof obj === 'string')
                output += colors.green(`"${obj}"`);
        else if (typeof obj === 'number' || typeof obj === 'boolean' || obj === null)
                output += colors.yellow(obj);
        else if (obj === undefined)
                output += colors.gray('undefined');
        else if (obj !== undefined && typeof obj !== 'function')
                if (!Array.isArray(obj)) {
                        if (Object.keys(obj).length === 0)
                                output += '{}';
                        else {
                                output += colors.gray('{\n');
                                Object.keys(obj).forEach(key => {
                                        let value = obj[key];

                                        if (filter) {
                                                if (typeof filter === 'function')
                                                        value = filter(key, value);
                                                else if (typeof filter === 'object' && filter.length !== undefined)
                                                        if (filter.indexOf(key) < 0)
                                                                return;
                                        }

                                        // if (value === undefined)
                                        //      return;
                                        if (!isNaN(key[0]) || key.match(/[^a-zA-Z0-9_]/))
                                                key = colors.green(JSON.stringify(key));

                                        output += ' '.repeat(indent + level * indent) + `${key}:${indent ? ' ' : ''}`;
                                        output += utils.jsonStringifyColor(value, filter, indent, level + 1) + ',\n';
                                });

                                output = output.replace(/,\n$/, '\n');
                                output += ' '.repeat(level * indent) + colors.gray('}');
                        }
                }
                else {
                        if (obj.length === 0)
                                output += '[]';
                        else {
                                output += colors.gray('[\n');
                                obj.forEach(subObj => {
                                        output += ' '.repeat(indent + level * indent) + utils.jsonStringifyColor(subObj, filter, indent, level + 1) + ',\n';
                                });

                                output = output.replace(/,\n$/, '\n');
                                output += ' '.repeat(level * indent) + colors.gray(']');
                        }
                }
        else if (typeof obj === 'function')
                output += colors.green(obj.toString());

        output = output.replace(/,$/gm, colors.gray(','));
        if (indent === 0)
                return output.replace(/\n/g, '');

        return output;
}

// Human-like typing-indicator duration (2026-11-21, after Meta detected
// automation): the indicator shows for about as long as typing the
// outgoing reply would take — ~50 chars/sec with ±20% jitter, at least
// 1s (even a short reply gets a visible indicator), capped at maxMs
// (config typingIndicator.maxDuration, default 4000ms). The `rand`
// parameter exists so tests can pin the jitter deterministically.
function computeTypingDuration(body, options = {}, rand = Math.random) {
        const text = typeof body === "string" ? body : "";
        const charsPerSec = options.charsPerSec || 50;
        const minMs = options.minMs ?? 1000;
        const maxMs = options.maxMs ?? 4000;
        const base = (text.length / charsPerSec) * 1000;
        const jittered = base * (0.8 + rand() * 0.4);
        return Math.round(Math.min(maxMs, Math.max(minMs, jittered)));
}


function message(api, event) {
        async function sendMessageError(err) {
                if (typeof err === "object" && !err.stack)
                        err = utils.removeHomeDir(JSON.stringify(err, null, 2));
                else
                        err = utils.removeHomeDir(`${err.name || err.error}: ${err.message}`);
                return await api.sendMessage(utils.getText("utils", "errorOccurred", err), event.threadID, event.messageID);
        }

        // Helper function to send typing indicator
        async function sendTypingIndicator(threadID, duration = 2000) {
                try {
                        // Enable typing indicator
                        await api.sendTypingIndicator(true, threadID);
                        // Wait for specified duration to simulate typing
                        await new Promise(resolve => setTimeout(resolve, duration));
                        // Disable typing indicator
                        await api.sendTypingIndicator(false, threadID);
                } catch (err) {
                        // Silently fail - typing indicator is not critical
                }
        }

            return {
                    send: async (form, callback, options = {}) => {
                            try {
                                    global.statusAccountBot = 'good';

                                    // Typing indicator: human-like duration scaled
                                    // to the outgoing reply length (see
                                    // computeTypingDuration). maxDuration caps
                                    // it; the legacy `duration` field still
                                    // works as the cap for old configs.
                                    const typingConfig = global.GoatBot?.config?.typingIndicator;
                                    const typingEnabled = typingConfig === true || (typeof typingConfig === 'object' && typingConfig?.enable === true);
                                    if (typingEnabled && (typeof form === 'string' || form.body)) {
                                            const body = typeof form === 'string' ? form : (form.body || '');
                                            const maxMs = (typeof typingConfig === 'object' && (typingConfig.maxDuration ?? typingConfig.duration)) || 4000;
                                            await sendTypingIndicator(event.threadID, computeTypingDuration(body, { maxMs }));
                                    }

                                    return await api.sendMessage(form, event.threadID, callback);
                            }
                            catch (err) {
                                    if (JSON.stringify(err).includes('spam')) {
                                            setErrorUptime();
                                            throw err;
                                    }
                                    // Send failures used to be swallowed silently here,
                                    // so a bot that could not send looked "dead" with no
                                    // clue in the logs. Log every non-spam send error
                                    // (thread + error) so the next failure is visible
                                    // in pm2 logs.
                                    log.err("SEND", `Failed to send message to thread ${event.threadID}`, err);
                            }
                    },
                    reply: async (form, callback, options = {}) => {
                            try {
                                    global.statusAccountBot = 'good';

                                    // Typing indicator: human-like duration scaled
                                    // to the outgoing reply length (see
                                    // computeTypingDuration). maxDuration caps
                                    // it; the legacy `duration` field still
                                    // works as the cap for old configs.
                                    const typingConfig = global.GoatBot?.config?.typingIndicator;
                                    const typingEnabled = typingConfig === true || (typeof typingConfig === 'object' && typingConfig?.enable === true);
                                    if (typingEnabled && (typeof form === 'string' || form.body)) {
                                            const body = typeof form === 'string' ? form : (form.body || '');
                                            const maxMs = (typeof typingConfig === 'object' && (typingConfig.maxDuration ?? typingConfig.duration)) || 4000;
                                            await sendTypingIndicator(event.threadID, computeTypingDuration(body, { maxMs }));
                                    }

                                    return await api.sendMessage(form, event.threadID, callback, event.messageID);
                            }
                            catch (err) {
                                    if (JSON.stringify(err).includes('spam')) {
                                            setErrorUptime();
                                            throw err;
                                    }
                                    // Send failures used to be swallowed silently here,
                                    // so a bot that could not send looked "dead" with no
                                    // clue in the logs. Log every non-spam send error
                                    // (thread + error) so the next failure is visible
                                    // in pm2 logs.
                                    log.err("SEND", `Failed to send message to thread ${event.threadID}`, err);
                            }
                    },
                unsend: async (messageID, callback) => await api.unsendMessage(messageID, callback),
                reaction: async (emoji, messageID, callback) => {
                        try {
                                global.statusAccountBot = 'good';
                                return await api.setMessageReaction(emoji, messageID, callback, true);
                        }
                        catch (err) {
                                if (JSON.stringify(err).includes('spam')) {
                                        setErrorUptime();
                                        throw err;
                                }
                                console.error("❌ [REACTION] Error setting reaction:", err.message || err);
                        }
                },
                err: async (err) => await sendMessageError(err),
                error: async (err) => await sendMessageError(err)
        };
}

function randomString(max, onlyOnce = false, possible) {
        if (!max || isNaN(max))
                max = 10;
        let text = "";
        possible = possible || "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        for (let i = 0; i < max; i++) {
                let random = Math.floor(Math.random() * possible.length);
                if (onlyOnce) {
                        while (text.includes(possible[random]))
                                random = Math.floor(Math.random() * possible.length);
                }
                text += possible[random];
        }
        return text;
}

function randomNumber(min, max) {
        if (!max) {
                max = min;
                min = 0;
        }
        if (min == null || min == undefined || isNaN(min))
                throw new Error('The first argument (min) must be a number');
        if (max == null || max == undefined || isNaN(max))
                throw new Error('The second argument (max) must be a number');
        return Math.floor(Math.random() * (max - min + 1)) + min;
}

function removeHomeDir(fullPath) {
        if (!fullPath || typeof fullPath !== "string")
                throw new Error('The first argument (fullPath) must be a string');
        while (fullPath.includes(process.cwd()))
                fullPath = fullPath.replace(process.cwd(), "");
        return fullPath;
}

function splitPage(arr, limit) {
        const allPage = _.chunk(arr, limit);
        return {
                totalPage: allPage.length,
                allPage
        };
}

async function translateAPI(text, lang) {
        try {
                const res = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${lang}&dt=t&q=${encodeURIComponent(text)}`);
                return res.data[0][0][0];
        }
        catch (err) {
                throw new CustomError(err.response ? err.response.data : err);
        }
}

async function downloadFile(url = "", path = "") {
        if (!url || typeof url !== "string")
                throw new Error(`The first argument (url) must be a string`);
        if (!path || typeof path !== "string")
                throw new Error(`The second argument (path) must be a string`);
        let getFile;
        try {
                getFile = await axios.get(url, {
                        responseType: "arraybuffer"
                });
        }
        catch (err) {
                throw new CustomError(err.response ? err.response.data : err);
        }
        fs.writeFileSync(path, Buffer.from(getFile.data));
        return path;
}

async function findUid(link) {
        try {
                const response = await axios.post(
                        'https://seomagnifier.com/fbid',
                        new URLSearchParams({
                                'facebook': '1',
                                'sitelink': link
                        }),
                        {
                                headers: {
                                        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
                                }
                        }
                );
                const id = response.data;
                // try another method if this one fails
                if (isNaN(id)) {
                        const html = await axios.get(link);
                        const $ = cheerio.load(html.data);
                        const el = $('meta[property="al:android:url"]').attr('content');
                        if (!el) {
                                throw new Error('UID not found');
                        }
                        const number = el.split('/').pop();
                        return number;
                }
                return id;
        } catch (error) {
                throw new Error('An unexpected error occurred. Please try again.');
        }
}

async function getStreamsFromAttachment(attachments) {
        const streams = [];
        for (const attachment of attachments) {
                const url = attachment.url;
                const ext = utils.getExtFromUrl(url);
                const fileName = `${utils.randomString(10)}.${ext}`;
                streams.push({
                        pending: axios({
                                url,
                                method: "GET",
                                responseType: "stream"
                        }),
                        fileName
                });
        }
        for (let i = 0; i < streams.length; i++) {
                const stream = await streams[i].pending;
                stream.data.path = streams[i].fileName;
                streams[i] = stream.data;
        }
        return streams;
}

// SECURITY (M9/H5): SSRF guard for fetched URLs. Commands fetch image URLs
// that come from third-party API responses (or from chat), so a hostile
// response could otherwise make the bot request internal/metadata addresses
// (http://169.254.169.254/, localhost services, LAN hosts).
function isPrivateOrReservedIP(ip) {
        if (net.isIP(ip) === 4) {
                const [a, b] = ip.split(".").map(Number);
                if (a === 10) return true; // 10/8
                if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
                if (a === 192 && b === 168) return true; // 192.168/16
                if (a === 127) return true; // loopback
                if (a === 169 && b === 254) return true; // link-local (incl. cloud metadata 169.254.169.254)
                if (a === 0) return true; // 0/8
                if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
                if (a >= 224) return true; // multicast + reserved
                return false;
        }
        if (net.isIP(ip) === 6) {
                const l = ip.toLowerCase();
                if (l === "::1" || l === "::") return true;
                if (l.startsWith("::ffff:")) // IPv4-mapped: check the embedded v4 address
                        return isPrivateOrReservedIP(l.slice(7));
                if (l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb")) return true; // fe80::/10 link-local
                if (l.startsWith("fc") || l.startsWith("fd")) return true; // fc00::/7 unique-local
                if (l.startsWith("ff")) return true; // multicast
                return false;
        }
        return true; // not an IP at all: fail closed
}

// Throws unless `url` is http(s) and resolves only to public IPs.
// Hostnames are resolved (DNS rebinding between check and fetch is a known
// residual risk; the check still closes the direct-URL vector).
async function validatePublicUrl(url) {
        let parsed;
        try {
                parsed = new URL(url);
        }
        catch {
                throw new Error(`Invalid URL: ${String(url).slice(0, 120)}`);
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
                throw new Error(`Blocked URL scheme: ${parsed.protocol}`);
        const host = parsed.hostname.toLowerCase();
        if (host === "localhost" || host.endsWith(".localhost"))
                throw new Error(`Blocked host: ${host}`);
        if (net.isIP(host)) {
                if (isPrivateOrReservedIP(host))
                        throw new Error(`Blocked private/reserved IP: ${host}`);
                return;
        }
        let addrs;
        try {
                addrs = await dns.lookup(host, { all: true });
        }
        catch {
                throw new Error(`Cannot resolve host: ${host}`);
        }
        if (!addrs || addrs.length === 0)
                throw new Error(`Cannot resolve host: ${host}`);
        for (const a of addrs) {
                if (isPrivateOrReservedIP(a.address))
                        throw new Error(`Blocked host ${host}: resolves to private/reserved IP`);
        }
}

async function getStreamFromURL(url = "", pathName = "", options = {}) {
        if (!options && typeof pathName === "object") {
                options = pathName;
                pathName = "";
        }
        if (!url || typeof url !== "string")
                throw new Error(`The first argument (url) must be a string`);
        await validatePublicUrl(url);
        // Follow redirects manually so every hop is re-validated (axios would
        // otherwise follow a redirect to an internal address unchecked).
        let currentUrl = url;
        let response;
        for (let hop = 0; hop <= 5; hop++) {
                response = await axios({
                        url: currentUrl,
                        method: "GET",
                        timeout: 30000,
                        ...options,
                        responseType: "stream",
                        maxRedirects: 0,
                        validateStatus: (s) => s < 400
                });
                if (response.status >= 300 && response.status < 400) {
                        const location = response.headers.location;
                        if (!location)
                                throw new Error(`Redirect without Location from ${currentUrl}`);
                        try { response.data.destroy(); } catch (_) { /* ignore */ }
                        currentUrl = new URL(location, currentUrl).toString();
                        await validatePublicUrl(currentUrl);
                        continue;
                }
                break;
        }
        if (response.status >= 300)
                throw new Error(`Too many redirects fetching ${url}`);
        if (!pathName)
                pathName = utils.randomString(10) + (response.headers["content-type"] ? '.' + utils.getExtFromMimeType(response.headers["content-type"]) : ".noext");
        response.data.path = pathName;
        return response.data;
}

async function translate(text, lang) {
        if (typeof text !== "string")
                throw new Error(`The first argument (text) must be a string`);
        if (!lang)
                lang = 'en';
        if (typeof lang !== "string")
                throw new Error(`The second argument (lang) must be a string`);
        const wordTranslate = [''];
        const wordNoTranslate = [''];
        const wordTransAfter = [];
        let lastPosition = 'wordTranslate';

        if (word.indexOf(text.charAt(0)) == -1)
                wordTranslate.push('');
        else
                wordNoTranslate.splice(0, 1);

        for (let i = 0; i < text.length; i++) {
                const char = text[i];
                if (word.indexOf(char) !== -1) { // is word
                        const lengWordNoTranslate = wordNoTranslate.length - 1;
                        if (wordNoTranslate[lengWordNoTranslate] && wordNoTranslate[lengWordNoTranslate].includes('{') && !wordNoTranslate[lengWordNoTranslate].includes('}')) {
                                wordNoTranslate[lengWordNoTranslate] += char;
                                continue;
                        }
                        const lengWordTranslate = wordTranslate.length - 1;
                        if (lastPosition == 'wordTranslate') {
                                wordTranslate[lengWordTranslate] += char;
                        }
                        else {
                                wordTranslate.push(char);
                                lastPosition = 'wordTranslate';
                        }
                }
                else { // is no word
                        const lengWordNoTranslate = wordNoTranslate.length - 1;
                        const twoWordLast = wordNoTranslate[lengWordNoTranslate]?.slice(-2) || '';
                        if (lastPosition == 'wordNoTranslate') {
                                if (twoWordLast == '}}') {
                                        wordTranslate.push("");
                                        wordNoTranslate.push(char);
                                }
                                else
                                        wordNoTranslate[lengWordNoTranslate] += char;
                        }
                        else {
                                wordNoTranslate.push(char);
                                lastPosition = 'wordNoTranslate';
                        }
                }
        }

        for (let i = 0; i < wordTranslate.length; i++) {
                const text = wordTranslate[i];
                if (!text.match(/[^\s]+/))
                        wordTransAfter.push(text);
                else
                        wordTransAfter.push(utils.translateAPI(text, lang));
        }

        let output = '';

        for (let i = 0; i < wordTransAfter.length; i++) {
                let wordTrans = (await wordTransAfter[i]);
                if (wordTrans.trim().length === 0) {
                        output += wordTrans;
                        if (wordNoTranslate[i] != undefined)
                                output += wordNoTranslate[i];
                        continue;
                }

                wordTrans = wordTrans.trim();
                const numberStartSpace = lengthWhiteSpacesStartLine(wordTranslate[i]);
                const numberEndSpace = lengthWhiteSpacesEndLine(wordTranslate[i]);

                wordTrans = ' '.repeat(numberStartSpace) + wordTrans.trim() + ' '.repeat(numberEndSpace);

                output += wordTrans;
                if (wordNoTranslate[i] != undefined)
                        output += wordNoTranslate[i];
        }
        return output;
}

async function shortenURL(url) {
        try {
                const result = await axios.get(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`);
                return result.data;
        }
        catch (err) {
                let error;
                if (err.response) {
                        error = new Error();
                        Object.assign(error, err.response.data);
                }
                else
                        error = new Error(err.message);
        }
}

async function uploadImgbb(file /* stream or image url */) {
        let type = "file";
        try {
                if (!file)
                        throw new Error('The first argument (file) must be a stream or a image url');
                if (regCheckURL.test(file) == true)
                        type = "url";
                if (
                        (type != "url" && (!(typeof file._read === 'function' && typeof file._readableState === 'object')))
                        || (type == "url" && !regCheckURL.test(file))
                )
                        throw new Error('The first argument (file) must be a stream or an image URL');

                const res_ = await axios({
                        method: 'GET',
                        url: 'https://imgbb.com'
                });

                // SECURITY (M10): the imgbb auth token used to be hardcoded here. It now

                // comes from the IMGBB_AUTH_TOKEN environment variable (operator-owned).

                const auth_token = process.env.IMGBB_AUTH_TOKEN || "";

                if (!auth_token)

                	throw new Error("IMGBB_AUTH_TOKEN is not set in the environment");
                const timestamp = Date.now();

                const res = await axios({
                        method: 'POST',
                        url: 'https://imgbb.com/json',
                        headers: {
                                "content-type": "multipart/form-data"
                        },
                        data: {
                                source: file,
                                type: type,
                                action: 'upload',
                                timestamp: timestamp,
                                auth_token: auth_token
                        }
                });

                return res.data;
                // {
                //      "status_code": 200,
                //      "success": {
                //              "message": "image uploaded",
                //              "code": 200
                //      },
                //      "image": {
                //              "name": "Banner-Project-Goat-Bot",
                //              "extension": "png",
                //              "width": 2560,
                //              "height": 1440,
                //              "size": 194460,
                //              "time": 1688352855,
                //              "expiration": 0,
                //              "likes": 0,
                //              "description": null,
                //              "original_filename": "Banner Project Goat Bot.png",
                //              "is_animated": 0,
                //              "is_360": 0,
                //              "nsfw": 0,
                //              "id_encoded": "D1yzzdr",
                //              "size_formatted": "194.5 KB",
                //              "filename": "Banner-Project-Goat-Bot.png",
                //              "url": "https://i.ibb.co/wdXBBtc/Banner-Project-Goat-Bot.png",  // => this is url image
                //              "url_viewer": "https://ibb.co/D1yzzdr",
                //              "url_viewer_preview": "https://ibb.co/D1yzzdr",
                //              "url_viewer_thumb": "https://ibb.co/D1yzzdr",
                //              "image": {
                //                      "filename": "Banner-Project-Goat-Bot.png",
                //                      "name": "Banner-Project-Goat-Bot",
                //                      "mime": "image/png",
                //                      "extension": "png",
                //                      "url": "https://i.ibb.co/wdXBBtc/Banner-Project-Goat-Bot.png",
                //                      "size": 194460
                //              },
                //              "thumb": {
                //                      "filename": "Banner-Project-Goat-Bot.png",
                //                      "name": "Banner-Project-Goat-Bot",
                //                      "mime": "image/png",
                //                      "extension": "png",
                //                      "url": "https://i.ibb.co/D1yzzdr/Banner-Project-Goat-Bot.png"
                //              },
                //              "medium": {
                //                      "filename": "Banner-Project-Goat-Bot.png",
                //                      "name": "Banner-Project-Goat-Bot",
                //                      "mime": "image/png",
                //                      "extension": "png",
                //                      "url": "https://i.ibb.co/tHtQQRL/Banner-Project-Goat-Bot.png"
                //              },
                //              "display_url": "https://i.ibb.co/tHtQQRL/Banner-Project-Goat-Bot.png",
                //              "display_width": 2560,
                //              "display_height": 1440,
                //              "delete_url": "https://ibb.co/D1yzzdr/<TOKEN>",
                //              "views_label": "lượt xem",
                //              "likes_label": "thích",
                //              "how_long_ago": "mới đây",
                //              "date_fixed_peer": "2023-07-03 02:54:15",
                //              "title": "Banner-Project-Goat-Bot",
                //              "title_truncated": "Banner-Project-Goat-Bot",
                //              "title_truncated_html": "Banner-Project-Goat-Bot",
                //              "is_use_loader": false
                //      },
                //      "request": {
                //              "type": "file",
                //              "action": "upload",
                //              "timestamp": "1688352853967",
                //              "auth_token": "<example-token>"
                //      },
                //      "status_txt": "OK"
                // }
        }
        catch (err) {
                throw new CustomError(err.response ? err.response.data : err);
        }
}

async function uploadZippyshare(stream) {
        const res = await axios({
                method: 'POST',
                url: 'https://api.zippysha.re/upload',
                headers: {
                        'Content-Type': 'multipart/form-data'
                },
                data: {
                        file: stream
                }
        });

        const fullUrl = res.data.data.file.url.full;
        const res_ = await axios({
                method: 'GET',
                url: fullUrl,
                headers: {
                        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 Edg/114.0.1823.43"
                }
        });

        const downloadUrl = res_.data.match(/id="download-url"(?:.|\n)*?href="(.+?)"/)[1];
        res.data.data.file.url.download = downloadUrl;

        return res.data;
}

const utils = {
        CustomError,
        TaskQueue,

        colors,
        convertTime,
        createOraDots,
        defaultStderrClearLine,
        enableStderrClearLine,
        formatNumber,
        getExtFromAttachmentType,
        getExtFromMimeType,
        getExtFromUrl,
        getPrefix,
        getText: require("./languages/makeFuncGetLangs.js"),
        getTime,
        getType,
        compareVersion,
        isHexColor,
        isNumber,
        jsonStringifyColor,
        loading: require("./logger/loading.js"),
        log,
        logColor: require("./logger/logColor.js"),
        message,
        computeTypingDuration,
        randomString,
        randomNumber,
        removeHomeDir,
        splitPage,
        translateAPI,
        // async functions
        downloadFile,
        findUid,
        getStreamsFromAttachment,
        getStreamFromURL,
        getStreamFromUrl: getStreamFromURL,
        validatePublicUrl,
        isPrivateOrReservedIP,
        Prism,
        translate,
        shortenURL,
        uploadZippyshare,
        uploadImgbb,

};

module.exports = utils;
