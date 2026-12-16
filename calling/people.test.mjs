// node --test calling/people.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
process.env.CLAUDE_PHONE_HOME = mkdtempSync(path.join(tmpdir(), "people-"));
const { askedNotToCall, ownerSaysCall, rememberNo, saidNo } = await import("./people.mjs");

test("hears 'don't call me' in English and Hindi", () => {
  for (const s of ["Don't call me!", "I said don’t ever call me again", "Stop calling me", "Never call this number", "Bhai call mat karo", "mujhe phone mat karna", "मुझे फोन मत करना", "Do not call again"])
    assert.equal(askedNotToCall(["Them: " + s]), s);
  for (const s of ["I'll call you later", "Don't call it that", "I never got your call", "Stop, let me call you back", "Can you call him?", "Don't worry, call me", "फोन करो"])
    assert.equal(askedNotToCall(["Them: " + s]), "", s);
  assert.equal(askedNotToCall(["You: don't call me"]), "", "only the other person counts");
});

test("nobody is blocked: the owner's yes clears it, and it can be said again", () => {
  rememberNo({ number: "+1 555-010-0199", name: "Brother", said: "Don't call me" });
  assert.equal(saidNo("+15550100199").said, "Don't call me");
  ownerSaysCall("+15550100199");
  assert.equal(saidNo("+15550100199"), null);
});
