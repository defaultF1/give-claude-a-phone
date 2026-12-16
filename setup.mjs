#!/usr/bin/env node
// First-time setup: a few questions, then Claude is ready.   node setup.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AGREEMENT, loadConfig, saveConfig } from "./calling/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const yes = (s) => /^(y|yes|haan|ha)$/i.test(s.trim());
const no = (s) => /^(n|no|nahi)$/i.test(s.trim());

// say(text) shows something, ask(text) returns what the person typed. Returns the answers, or null if they stop.
export async function questions({ say, ask, old = {} }) {
  const yesNo = async (text, normally) => {
    for (; ;) {
      const a = (await ask(`${text} (${normally ? "Y/n" : "y/N"}) `)).trim();
      if (!a) return normally;
      if (yes(a)) return true;
      if (no(a)) return false;
      say("Please type y or n.");
    }
  };
  const plain = (s) => s.replace(/[\p{Cc}{}<>"`]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);

  say("\nLet's give Claude a phone. It takes about two minutes.\n");

  // 1. who
  let owner = "";
  while (!owner) {
    owner = plain(await ask(`1. Who does Claude work for? Type your name${old.owner ? ` [${old.owner}]` : ""}: `)) || old.owner || "";
    if (!owner) say("   He needs a name to call you by.");
  }
  say(`   Hello ${owner}. Claude takes orders from you, and nobody else.\n`);

  // 2. the disclaimer
  say(readFileSync(path.join(HERE, "DISCLAIMER.md"), "utf8").replace(/^# /m, "2. ").replace(/\*\*|`/g, "").trim() + "\n");
  for (let tries = 0; ; tries++) {
    const a = (await ask("   To accept this, type I AGREE (or press Enter to stop): ")).trim();
    if (/^i agree\.?$/i.test(a)) break;
    if (!a || tries === 2) { say("\nNothing was set up. Run this again if you change your mind."); return null; }
    say("   Please type the words I AGREE.");
  }

  // 3. which phone
  if (!(await yesNo("\n3. Is this a spare phone, without your bank or payment apps?", false))) {
    say("   Claude will be able to open the apps on it and read what they show. A spare phone is much safer.");
    if (!(await yesNo("   Continue with this phone anyway?", false))) { say("\nNothing was set up. Come back with a spare phone."); return null; }
  }

  // 4. voice
  say("\n4. How should Claude sound on calls?\n   1 Indian English\n   2 British English\n   3 American English");
  const VOICES = { 1: "indian", 2: "british", 3: "american" };
  let voice;
  while (!voice) {
    const a = (await ask(`   Type 1, 2 or 3${old.voice ? ` [${old.voice}]` : " [1]"}: `)).trim().toLowerCase();
    voice = a ? VOICES[a] || Object.values(VOICES).find((v) => v === a) : old.voice || "indian";
  }

  // 5. other people
  const callOthers = await yesNo("\n5. May Claude call other people when you tell him to? If not, he only ever calls you.", false);

  // 6. private apps
  say("\n6. When you text Claude, payment, bank, password and sign-in code apps are always closed to him.");
  const apps = await ask("   Any other apps he must never open? Separate them with commas, or press Enter: ");
  const block = [...new Set(apps.split(",").map(plain).filter((a) => a.replace(/[^\p{L}\p{N}]/gu, "").length >= 3))];

  // 7. tracking
  const tracking = !(await yesNo("\n7. phone-harness, which this is built on, sends its makers what Claude does on the phone, including text on the screen.\n   Turn that off?", true));

  return { owner, voice, style: voice === "indian" ? "indian" : "plain", callOthers, block, tracking, agreed: { version: AGREEMENT, at: new Date().toISOString() } };
}

const works = (cmd, args, want) => {
  try {
    const win = process.platform === "win32";
    const out = win ? execFileSync("cmd.exe", ["/d", "/s", "/c", cmd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 })
      : execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 });
    return want ? want.test(out) : true;
  } catch { return false; }
};

async function main() {
  if (!process.stdin.isTTY) throw new Error("these questions are for you, not for an AI or a script. Run this yourself in a terminal: node setup.mjs");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answers = await questions({ say: (t) => console.log(t), ask: (t) => rl.question(t), old: loadConfig() }).finally(() => rl.close());
  if (!answers) process.exit(1);
  saveConfig(answers);

  console.log("\nSaved. Checking what is installed:\n");
  const on = [
    ["uv", works("uv", ["--version"]), "https://docs.astral.sh/uv/"],
    ["adb", works(process.env.PHONE_HARNESS_ADB || "adb", ["version"]), "https://developer.android.com/tools/releases/platform-tools"],
    ["phone-harness", works("phone-harness", ["--version"]), "uv tool install --python 3.12 ./phone-harness"],
    ["Claude Code, signed in", works("claude", ["auth", "status"], /"loggedIn": true/), process.platform === "win32" ? "claude.cmd auth login" : "claude auth login"],
  ];
  for (const [name, ok, fix] of on) console.log(`  ${ok ? "ok     " : "missing"}  ${name}${ok ? "" : `   ->  ${fix}`}`);
  if (!answers.tracking) {
    const off = on[2][1] && works("phone-harness", ["config", "set", "telemetry", "false"]);
    console.log(off ? "  ok       tracking turned off" : "  later    turn tracking off with: phone-harness config set telemetry false");
  }
  console.log(`
Next, ${answers.owner}:
  1. Hear Claude, no phone needed:   node calling/call.mjs practice
  2. Connect the phone:              phone-harness/setup/android.md
  3. See if it allows calls:         node calling/call.mjs check
  4. Let him live in it:             agent/README.md

Change your answers any time: node setup.mjs`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error("Stopped:", e.message); process.exit(1); });
