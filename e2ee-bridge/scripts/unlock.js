#!/usr/bin/env node
'use strict';

// CLI PIN entry: prompts for the 6-digit secure-storage PIN with no echo
// and POSTs it to the local bridge API. The PIN is never logged or stored.
//
//   node scripts/unlock.js
//
// Reads BRIDGE_API_KEY / BRIDGE_HOST / BRIDGE_PORT from the environment or
// from .env (same tiny parser as the server — no dependency).

const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { loadDotEnvFile } = require('../bridge/config');

loadDotEnvFile(path.join(__dirname, '..', '.env'));
loadDotEnvFile(path.join(process.cwd(), '.env'));

function promptPin() {
  process.stdout.write('Secure storage PIN (6 digits): ');
  // Swallow readline's output so typed characters are not echoed.
  const sink = new Writable({ write(_chunk, _enc, cb) { cb(); } });
  const rl = readline.createInterface({ input: process.stdin, output: sink, terminal: true });
  return new Promise((resolve) => {
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

function postPin({ host, port, apiKey, pin }) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ pin });
    const req = http.request(
      {
        host,
        port,
        path: '/v1/pin',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-api-key': apiKey,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let parsed = {};
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            // Keep {} — the status code still tells us what happened.
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function main() {
  const apiKey = process.env.BRIDGE_API_KEY;
  if (!apiKey) {
    console.error('BRIDGE_API_KEY is not set (put it in .env or export it).');
    process.exit(1);
  }
  const host = process.env.BRIDGE_HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.BRIDGE_PORT || '8083', 10);
  const pin = await promptPin();
  if (!/^\d{6}$/.test(pin)) {
    console.error('PIN must be exactly 6 digits. Nothing was sent.');
    process.exit(1);
  }
  let result;
  try {
    result = await postPin({ host, port, apiKey, pin });
  } catch (err) {
    console.error(`Could not reach the bridge API at http://${host}:${port} — is it running? (${err.message})`);
    process.exit(1);
  }
  if (result.status === 200 && result.body.ok) {
    console.log(result.body.pinRequired
      ? 'PIN submitted, but secure storage still asks for a PIN.'
      : 'Secure storage unlocked.');
  } else {
    console.error('PIN rejected: ' + (result.body.message || `HTTP ${result.status}`));
    if (result.body.code === 'PIN_ATTEMPTS_EXCEEDED') {
      console.error('No attempts left — restart the bridge before trying again.');
    }
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('unlock failed: ' + err.message);
    process.exit(1);
  });
}
