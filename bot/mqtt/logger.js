"use strict";
// bot/mqtt/logger.js — tiny leveled logger for the MQTT layer.
//
// No dependencies and no colors: it is used by modules that must load in
// tests and in minimal runtimes. Levels: error (0) < warn (1) < info (2)
// < debug (3). The level comes from options.level or the LOG_LEVEL /
// MQTT_LOG_LEVEL environment variable; default is "info". A custom sink
// (any object with error/warn/info/debug functions, or a single function
// receiving (level, ...args)) can be injected — tests use this to capture
// output instead of writing to the console.
//
// Usage:
//   const log = createLogger({ prefix: "MQTT" });
//   log.info("connected", url);
//   log.warn("reconnecting in %sms", delay);
//   const child = log.child("BRIDGE"); // same level/sink, new prefix

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function _parseLevel(value, fallback = "info") {
	if (typeof value === "string" && value.toLowerCase() in LEVELS)
		return value.toLowerCase();
	return fallback;
}

function _resolveLevel(options = {}) {
	return _parseLevel(
		options.level
		|| process.env.MQTT_LOG_LEVEL
		|| process.env.LOG_LEVEL,
		"info"
	);
}

function createLogger(options = {}) {
	const prefix = options.prefix || "MQTT";
	const levelName = _resolveLevel(options);
	const level = LEVELS[levelName];
	const sink = options.sink;
	const silent = options.silent === true;

	function emit(level, args) {
		if (silent || LEVELS[level] > level)
			return;
		const stamp = new Date().toISOString();
		const line = `[${stamp}] [${level.toUpperCase()}] [${prefix}]`;
		if (typeof sink === "function") {
			sink(level, line, ...args);
			return;
		}
		if (sink && typeof sink[level] === "function") {
			sink[level](line, ...args);
			return;
		}
		const out = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
		out(line, ...args);
	}

	const logger = {
		level: levelName,
		error: (...args) => emit("error", args),
		warn: (...args) => emit("warn", args),
		info: (...args) => emit("info", args),
		debug: (...args) => emit("debug", args),
		child(childPrefix) {
			return createLogger({
				prefix: `${prefix}:${childPrefix}`,
				level: levelName,
				sink,
				silent
			});
		}
	};
	return logger;
}

module.exports = { createLogger, LEVELS };
