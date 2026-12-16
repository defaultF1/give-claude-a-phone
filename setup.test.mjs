// node --test setup.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { questions } from "./setup.mjs";

function person(...answers) {
  const seen = [];
  return { seen, io: { say: (t) => seen.push(t), ask: async (t) => { seen.push(t); assert.ok(answers.length, "asked more than expected: " + t); return answers.shift(); } }, left: answers };
}

test("a normal setup", async () => {
  const p = person("Sam", "i agree", "y", "1", "n", "Snapchat, Photos", "");
  const a = await questions(p.io);
  assert.equal(a.owner, "Sam");
  assert.deepEqual([a.voice, a.style, a.callOthers, a.tracking], ["indian", "indian", false, false]);
  assert.deepEqual(a.block, ["Snapchat", "Photos"]);
  assert.equal(a.agreed.version, 1);
  assert.equal(p.left.length, 0);
  assert.match(p.seen.join("\n"), /not liable/);
});

test("without I AGREE nothing is set up", async () => {
  assert.equal(await questions(person("Sam", "").io), null);
  assert.equal(await questions(person("Sam", "yes", "ok", "sure").io), null);
});

test("a main phone needs a second yes", async () => {
  assert.equal(await questions(person("Sam", "I AGREE", "n", "").io), null);
  assert.equal((await questions(person("Sam", "I AGREE", "n", "y", "2", "y", "", "n").io)).voice, "british");
});

test("odd answers are asked again or cleaned", async () => {
  const a = await questions(person("", '  {{Sam}} "<b>" ', "I agree.", "maybe", "y", "9", "american", "", "ab, , Photos,Photos", "y").io);
  assert.equal(a.owner, "Sam b");
  assert.deepEqual([a.voice, a.style, a.callOthers], ["american", "plain", false]);
  assert.deepEqual(a.block, ["Photos"]);
});

test("running it again keeps the old answers on Enter, but asks for I AGREE again", async () => {
  const a = await questions({ ...person("", "I AGREE", "y", "", "", "", "").io, old: { owner: "Sam", voice: "british" } });
  assert.deepEqual([a.owner, a.voice], ["Sam", "british"]);
});
