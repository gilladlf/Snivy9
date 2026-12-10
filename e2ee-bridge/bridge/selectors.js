'use strict';

/**
 * Centralized DOM selectors for the Messenger web UI (facebook.com/messages
 * by default; BRIDGE_BASE_URL can point the bridge at messenger.com).
 *
 * EVERY selector here is FRAGILE: Meta's web app is React-rendered with
 * obfuscated class names that change on deploy, and even aria-labels change
 * and are language-dependent (a UI in another language breaks aria-label
 * selectors). When a send or a read starts failing, this file is the first
 * place to look. Prefer role/text-based locators over CSS classes; each
 * target carries a fallback list tried in order.
 *
 * Sources (REPORTED, from prior art — re-verify live before trusting):
 * - composer div[aria-label="Message"], type + Enter to send:
 *   rabbitWrighter fb_messenger.py
 * - PIN dialog selectors (div[role="dialog"], input[type="password"],
 *   input[placeholder*="PIN"], input[maxlength="6"]):
 *   messenger-ops skill (cu130-slim)
 * - E2EE thread URL /messages/e2ee/t/<id>/ vs /messages/t/<id>/:
 *   fbkit, messenger-ops skill
 * See docs/RESEARCH.md §3 for the full evidence trail.
 */
const SELECTORS = Object.freeze({
  composer: {
    primary: 'div[aria-label="Message"]',
    fallbacks: [
      'div[contenteditable="true"][role="textbox"]',
      '[aria-label="Message"]',
      'div[contenteditable="true"]',
    ],
    description: 'Message composer textbox in the open thread. Type text, press Enter to send.',
    fragile: true,
  },
  sendButton: {
    primary: 'div[aria-label="Send"]',
    fallbacks: ['[aria-label="Send"]', 'button[aria-label="Send"]'],
    description: 'Send button next to the composer (only visible once text is typed).',
    fragile: true,
  },
  threadList: {
    primary: 'div[aria-label="Chats"]',
    fallbacks: ['[aria-label="Chats"]', 'div[role="navigation"]'],
    description: 'Left-hand chat/thread list; its presence means the Messenger UI loaded.',
    fragile: true,
  },
  threadRow: {
    primary: 'a[href*="/messages/t/"]',
    fallbacks: ['a[href*="/t/"]', '[role="row"]'],
    description: 'One row in the thread list.',
    fragile: true,
  },
  messageRow: {
    primary: '[data-testid="message"]',
    fallbacks: ['div[aria-label*="Message"]', '[role="row"]'],
    description: 'One message bubble/row in the open thread.',
    fragile: true,
  },
  messageText: {
    primary: '[data-testid="message"] span',
    fallbacks: ['div[dir="auto"]'],
    description: 'Text content inside a message row.',
    fragile: true,
  },
  pinDialog: {
    primary: 'div[role="dialog"]',
    fallbacks: ['div[aria-label*="PIN"]', '[aria-label*="secure storage" i]'],
    description: 'Secure-storage PIN dialog container.',
    fragile: true,
  },
  pinInput: {
    primary: 'input[type="password"]',
    fallbacks: [
      'input[placeholder*="PIN"]',
      'input[autocomplete="off"][maxlength="6"]',
      'input[maxlength="6"]',
    ],
    description: 'PIN entry field inside the secure-storage dialog (6 digits).',
    fragile: true,
  },
  pinSubmit: {
    primary: 'div[role="dialog"] div[aria-label="Continue"]',
    fallbacks: ['[aria-label="Continue"]', 'button[type="submit"]'],
    description: 'Confirm button in the PIN dialog.',
    fragile: true,
  },
  loginEmail: {
    primary: 'input#email',
    fallbacks: ['input[name="email"]', 'input[type="text"][placeholder*="mail" i]'],
    description: 'Login-page email field; visible only when logged out.',
    fragile: true,
  },
  loginPassword: {
    primary: 'input#pass',
    fallbacks: ['input[name="pass"]', 'input[type="password"]'],
    description: 'Login-page password field; visible only when logged out.',
    fragile: true,
  },
  loggedInIndicator: {
    primary: 'div[aria-label="Chats"]',
    fallbacks: ['[aria-label="Messenger"]', 'div[aria-label="Profile"]'],
    description: 'Element present only when the Messenger UI is loaded (logged in).',
    fragile: true,
  },
  dontSyncButton: {
    primary: 'div[aria-label="Don\'t sync"]',
    fallbacks: ['[aria-label="Don\'t sync"]', 'div[aria-label="Close"]'],
    description: '"Don\'t sync" / dismiss prompt that can appear on first open.',
    fragile: true,
  },
  closeDialog: {
    primary: 'div[aria-label="Close"]',
    fallbacks: ['[aria-label="Close"]'],
    description: 'Generic dialog close button.',
    fragile: true,
  },
  e2eeBadge: {
    primary: '[aria-label*="end-to-end encrypted" i]',
    fallbacks: ['[aria-label*="encrypted" i]'],
    description: 'E2EE indicator shown in an encrypted thread header.',
    fragile: true,
  },
  replyButton: {
    primary: '[aria-label*="Reply" i]',
    fallbacks: [
      '[data-testid*="reply" i]',
      'button[aria-label*="Reply" i]',
      'div[role="button"][aria-label*="Reply" i]',
    ],
    description: 'Reply action on a hovered message (opens the composer in reply/quote mode).',
    fragile: true,
  },
  replyQuote: {
    primary: '[aria-label*="Replying to" i]',
    fallbacks: [
      '[aria-label*="Reply to" i]',
      '[data-testid*="reply" i]',
    ],
    description: 'Quote preview above the composer while replying to a message.',
    fragile: true,
  },
});

/** Primary selector first, then fallbacks, for one target. */
function allSelectors(target) {
  const entry = SELECTORS[target];
  if (!entry) throw new Error(`unknown selector target: ${target}`);
  return [entry.primary, ...entry.fallbacks];
}

module.exports = { SELECTORS, allSelectors };
