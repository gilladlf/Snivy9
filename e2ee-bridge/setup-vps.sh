#!/bin/bash
# One-command VPS setup for the bot + messenger-e2ee-bridge.
# Run ON the VPS, inside the bridge folder:
#   cd /data/Ariyan-Goat2/e2ee-bridge && bash setup-vps.sh
#
# It does the whole setup with no manual steps:
#   1. npm install (bot deps, then bridge deps incl. Playwright)
#   2. Playwright Chromium + system deps
#   3. Fresh API key + .env (only if .env does not exist yet;
#      an existing .env is kept, gaining only a BRIDGE_PIN line if missing)
#   4. session.json built from the bot's own account.txt — the bridge logs in
#      as the SAME bot account, so no manual cookie export is needed.
#   5. Bot + bridge started under pm2 as ONE process (fbbot) — the bot's
#      index.js starts the bridge itself; the old separate bridge process
#      is deleted if present. pm2 saved.
#   6. Waits for bridge health (up to ~60s) and reports it.
#   7. Checks the bot config has e2eeBridge enabled. (No manual key export:
#      index.js reads BRIDGE_API_KEY from the bridge .env itself.)
#
# The PIN is never asked for here: the bridge auto-unlocks once from the
# BRIDGE_PIN line in .env (see bridge/autoUnlock.js). If that one-shot
# attempt fails, fix BRIDGE_PIN, delete .pin-auto-attempted, and restart.
set -e
cd "$(dirname "$0")"

BOT_DIR=/data/Ariyan-Goat2
# The PIN placeholder is defined exactly once here and used via the variable
# below, so the literal string appears a single time in the whole repo.
PIN_PLACEHOLDER='708050'

echo "== 1/7 npm install (bot + bridge) =="
(cd "$BOT_DIR" && npm install)
npm install

echo "== 2/7 Playwright Chromium + system deps =="
npx playwright install chromium
npx playwright install-deps chromium

echo "== 3/7 API key + .env =="
if [ -f .env ]; then
	echo ".env already exists — keeping it."
	if grep -q '^BRIDGE_PIN=' .env; then
		echo "BRIDGE_PIN line already present in .env — keeping it."
	else
		printf '%s\n' "BRIDGE_PIN=$PIN_PLACEHOLDER" >> .env
		echo "Added BRIDGE_PIN line to the existing .env."
	fi
else
	KEY=$(node scripts/generate-key.js | head -1)
	cat > .env <<EOF
BRIDGE_PORT=8083
BRIDGE_HOST=127.0.0.1
BRIDGE_API_KEY=$KEY
BRIDGE_PIN=$PIN_PLACEHOLDER
BRIDGE_PROFILE_DIR=./profile
BRIDGE_SESSION_FILE=./session.json
BRIDGE_HEADLESS=true
BRIDGE_BASE_URL=https://www.messenger.com
EOF
	chmod 600 .env
	echo ".env created with a fresh API key."
fi

echo "== 4/7 session.json from the bot's account.txt =="
node scripts/account-to-session.js "$BOT_DIR/account.txt" ./session.json

echo "== 5/7 starting the bot + bridge under pm2 (one process) =="
if pm2 describe messenger-e2ee-bridge > /dev/null 2>&1; then
	pm2 delete messenger-e2ee-bridge
	echo "Removed the old separate bridge process (index.js runs it now)."
fi
pm2 delete fbbot > /dev/null 2>&1 || true
(cd "$BOT_DIR" && pm2 start index.js --name fbbot)
pm2 save
echo "Bot + bridge started under pm2 as 'fbbot'. pm2 process list saved."

echo "== 6/7 waiting for bridge health (up to ~60s) =="
HEALTH_OK=0
for _ in $(seq 1 30); do
	if curl -fsS --max-time 2 http://127.0.0.1:8083/health 2>/dev/null | grep -q '"loggedIn":true'; then
		HEALTH_OK=1
		break
	fi
	sleep 2
done
if [ "$HEALTH_OK" = 1 ]; then
	echo "Bridge is up and logged in."
else
	echo "WARNING: the bridge did not report loggedIn within ~60s."
	echo "Check what happened with: pm2 logs fbbot"
	echo "The bot still runs — E2EE threads will fail closed until the bridge is up."
fi

echo "== 7/7 checking the bot config =="
if [ -f "$BOT_DIR/config.json" ] && command -v python3 > /dev/null 2>&1; then
	if python3 -c "import json,sys; sys.exit(0 if json.load(open('$BOT_DIR/config.json')).get('e2eeBridge',{}).get('enabled') is True else 1)" 2>/dev/null; then
		echo "Bot config: e2eeBridge.enabled is true."
	else
		echo "WARNING: bot config e2eeBridge.enabled is not true."
		echo "Run 'git pull' in $BOT_DIR to pick up the enabled config, then restart the bot."
	fi
else
	echo "Could not verify the bot config (python3 or $BOT_DIR/config.json missing)."
	echo "Check that e2eeBridge.enabled is true in $BOT_DIR/config.json."
fi

echo ""
echo "Done. The bridge unlocks itself once from BRIDGE_PIN in .env."
echo "Check status with: curl -s http://127.0.0.1:8083/health; echo"
echo "Watch the bot + bridge log with: pm2 logs fbbot"
