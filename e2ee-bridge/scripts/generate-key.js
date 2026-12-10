#!/usr/bin/env node
'use strict';

// Prints a fresh random API key for BRIDGE_API_KEY. It never writes the key
// anywhere — copy it into your .env yourself.
//
//   node scripts/generate-key.js
const crypto = require('node:crypto');

const key = crypto.randomBytes(32).toString('hex');
console.log(key);
console.log('');
console.log('Put it in .env as BRIDGE_API_KEY=<the key above>. Do not commit .env.');
