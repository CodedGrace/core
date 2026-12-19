import { test } from "node:test";
import assert from "node:assert/strict";

import { friendbotUrlFor } from "./client.js";

test("friendbotUrlFor('testnet') returns the testnet Friendbot URL", () => {
  assert.equal(friendbotUrlFor("testnet"), "https://friendbot.stellar.org");
});

test("friendbotUrlFor('futurenet') returns the futurenet Friendbot URL", () => {
  assert.equal(friendbotUrlFor("futurenet"), "https://friendbot-futurenet.stellar.org");
});

test("friendbotUrlFor('mainnet') returns null (mainnet has no faucet)", () => {
  assert.equal(friendbotUrlFor("mainnet"), null);
});
