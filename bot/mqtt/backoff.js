"use strict";
// bot/mqtt/backoff.js — re-export of the shared backoff helpers.
//
// The canonical implementation lives in Ariyan/src/utils/backoff.js (the
// transport package — listenMqtt.js must not require outside its own
// package). This module re-exports it so the bot layer (bot/mqtt/*) can
// import from "./backoff" without reaching across the tree.
module.exports = require("../../Ariyan/src/utils/backoff.js");
