"use strict";

// Messenger text ("bubble") effect IDs, as sent by the fca ecosystem.
// Source: fca-nx src/utils/textEffects.js (v7.2.0 / v7.2.5).
//
// ⚠️ UNRESOLVED CONFLICT: neokex-fca's README lists fire id = 4, conflicting
// with fire = "3" here. Do NOT "fix" this by guessing — a live visual test
// (send each candidate ID, record which effect actually appears) is the only
// adjudication. See ~/workspace/prefix-effect-research/RESEARCH.md §3.2, §7
// and README-RUN.md "Message effects (bare-prefix reply)".
//
// ⚠️ SUSPENSION RISK: fca-nx removed effects in v7.2.5 — their README:
// "Sending them was a non-browser payload and a common checkpoint/suspend
// trigger." The user accepted this risk on 2026-11-21 (~04:37 +06). To limit
// the surface, effects are scoped to the BARE-PREFIX reply only
// (bot/handler/handlerEvents.js) — no other send path attaches an effect.
//
// The effect rides on the SAME send request (Mercury form field
// `text_effect_id`, MQTT label-46 fields `text_effect_id` +
// `text_effect_ids`) — zero extra round-trip, zero extra latency.
const TEXT_EFFECTS = Object.freeze({
  love: "1", hearts: "1", heart: "1",
  gift: "2", present: "2", box: "2", giftbox: "2",
  fire: "3", flame: "3", hot: "3",
  confetti: "4", party: "4", celebrate: "4", celebration: "4",
  sparkles: "5", sparkle: "5", star: "5", stars: "5", magic: "5",
});

// Canonical names for the random picker (one per distinct ID).
const TEXT_EFFECT_NAMES = ["love", "gift", "fire", "confetti", "sparkles"];

function toTextEffectId(effect) {
  if (effect == null) return null;
  if (typeof effect === "number" && Number.isFinite(effect)) return String(effect);
  if (typeof effect !== "string") return null;
  const value = effect.trim();
  if (!value) return null;
  return TEXT_EFFECTS[value.toLowerCase()] || value; // unknown names pass through
}

function getTextEffectId(message) {
  if (!message || typeof message !== "object") return null;
  for (const prop of ["effect", "textEffect", "text_effect", "effect_id", "text_effect_id", "effectName"]) {
    if (message[prop] != null) {
      const id = toTextEffectId(message[prop]);
      if (id) return id;
    }
  }
  return null;
}

function getTextEffectIds(message) {
  if (!message || typeof message !== "object") return [];
  const raw = Array.isArray(message.text_effect_ids) ? message.text_effect_ids : [message.text_effect_ids];
  const ids = raw.map(toTextEffectId).filter(Boolean);
  if (!ids.length) {
    const single = getTextEffectId(message);
    if (single) ids.push(single);
  }
  return ids;
}

function pickRandomTextEffect() {
  return TEXT_EFFECT_NAMES[Math.floor(Math.random() * TEXT_EFFECT_NAMES.length)];
}

module.exports = { TEXT_EFFECTS, TEXT_EFFECT_NAMES, toTextEffectId, getTextEffectId, getTextEffectIds, pickRandomTextEffect };
