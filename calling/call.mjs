#!/usr/bin/env node
// Claude makes a phone call from an Android phone.
//   node calling/call.mjs practice                      talk to a recorded caller, no phone needed
//   node calling/call.mjs check                         see whether this phone supports it, no call is made
//   node calling/call.mjs call --number +15551234567 --name Sam --reason "..." [--at 16:45]
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { FRAME, HERE, loadConfig, log, mustHaveAgreed, ownerNumber, rms, sleep, wav } from "./lib.mjs";
import { STYLES } from "./persona.mjs";
import { askedNotToCall, ownerSaysCall, rememberNo, saidNo } from "./people.mjs";
import { ElevenLabs } from "./engines/elevenlabs.mjs";
import { Free } from "./engines/free.mjs";

const USAGE = `Usage:
  node calling/call.mjs practice                     talk to a recorded caller, no phone needed
  node calling/call.mjs check                        does this phone support it? No call is made
  node calling/call.mjs call --number N --name NAME --reason "why Claude is calling"

Options:
  --contact "Full Name"   look the number up in the phone's contacts instead of --number
  --at 16:45              wait until this time today, then call
  --owner NAME            whose Claude this is (default: the person being called)
  --opening "..."         the first thing Claude says
  --engine free           elevenlabs or free (default: elevenlabs if it is set up, else free)
  --style indian          plain or indian
  --voice indian          free engine: american, british or indian
  --save FILE             practice only: where to save the recording
  --even-so               call someone who asked not to be called. Only when the owner has said so
  --yes                   don't ask before dialing. Only use it when the person in charge has said yes`;

const REMOTE = "/data/local/tmp/claude-callaudio.jar";
const RING_LIMIT = 40, CALL_LIMIT = 150;
const config = loadConfig();

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(["number", "contact", "name", "owner", "reason", "opening", "engine", "style", "voice", "at", "save", "lines"]
    .map((k) => [k, { type: "string" }]).concat([["yes", { type: "boolean" }], ["even-so", { type: "boolean" }], ["help", { type: "boolean", short: "h" }]])),
});

const engineName = opt.engine || config.engine || (config.agentId || process.env.ELEVENLABS_SIGNED_URL ? "elevenlabs" : "free");

function makeEngine() {
  const Kind = { elevenlabs: ElevenLabs, free: Free }[engineName];
  if (!Kind) throw new Error(`unknown engine "${engineName}", use elevenlabs or free`);
  const callee = opt.name || opt.contact || config.owner || "Alex";
  const owner = opt.owner || config.owner || callee;
  const style = STYLES[opt.style || config.style || "plain"];
  if (!style) throw new Error(`unknown style, use one of: ${Object.keys(STYLES).join(", ")}`);
  if (opt.voice && engineName !== "free") throw new Error("--voice is for the free engine. For ElevenLabs, choose the voice with setup-elevenlabs.mjs");
  log("engine:", engineName);
  const recorded = engineName === "elevenlabs" && config.record;
  let opening = opt.opening || (callee === owner ? `Hello ${callee}, this is Claude.` : `Hello ${callee}, this is Claude, ${owner}'s AI.`);
  if (recorded && !/record/i.test(opening)) opening += " This call is recorded.";
  return new Kind({
    callee, owner, style, voice: engineName === "free" ? opt.voice || config.voice : undefined,
    opening,
    reason: opt.reason || `A reminder ${owner} asked for. ${callee} has a team meeting today at five.`,
    recorded: engineName === "free" ? "no, it isn't recorded."
      : recorded ? "yes, a recording is saved." : "the audio isn't saved, but a text transcript is.",
  });
}

// ---- phone -----------------------------------------------------------------

function findAdb() {
  const tool = process.env.PHONE_HARNESS_ADB || config.adb || "adb";
  try { execFileSync(tool, ["version"], { stdio: "ignore" }); return tool; }
  catch { throw new Error("adb not found. Install Android platform-tools, or set PHONE_HARNESS_ADB to its full path"); }
}
let ADB, SERIAL;
const adb = (...a) => execFileSync(ADB, [...SERIAL, ...a], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] });

function connectPhone() {
  ADB = findAdb(); SERIAL = [];
  const list = adb("devices").split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((l) => l[1] === "device").map((l) => l[0]);
  const want = process.env.ANDROID_SERIAL;
  if (!list.length) throw new Error("no phone connected. See phone-harness/setup/android.md");
  if (list.length > 1 && !want) throw new Error(`more than one phone is connected, set ANDROID_SERIAL to one of: ${list.join(", ")}`);
  SERIAL = ["-s", want || list[0]];
  adb("push", path.join(HERE, "phone", "callaudio.jar"), REMOTE);
  adb("shell", `chmod 600 ${REMOTE}`);
}

const callState = () => { // 1 active, 3 dialing, 4 ringing, 0 idle; two SIMs report two lines
  const all = [...adb("shell", "dumpsys telephony.registry").matchAll(/mForegroundCallState=(-?\d+)/g)].map((m) => Number(m[1]));
  return all.find((s) => s > 0) ?? all[0] ?? -1;
};
const isNumber = (n) => /^\+?\d{7,15}$/.test(n);

function contactNumber(name) {
  const rows = adb("shell", "content query --uri content://com.android.contacts/data/phones --projection display_name:data1");
  const found = new Set();
  for (const l of rows.split(/\r?\n/)) {
    const m = l.match(/display_name=(.*), data1=(.+)$/);
    if (m && m[1] === name) found.add(m[2].replace(/[^\d+]/g, ""));
  }
  if (found.size !== 1) throw new Error(`expected one number for "${name}", found ${found.size}. Use --number`);
  return [...found][0];
}

function helper(mode) {
  return spawn(ADB, [...SERIAL, "shell", `CLASSPATH=${REMOTE} app_process / CallAudio ${mode}`], { stdio: ["pipe", "ignore", "pipe"] });
}

async function check() {
  connectPhone();
  const p = helper("probe");
  let text = "";
  p.stderr.on("data", (d) => (text += d));
  await new Promise((r) => p.on("exit", r));
  console.log(`${adb("shell", "getprop ro.product.model").trim()}, Android ${adb("shell", "getprop ro.build.version.release").trim()}`);
  console.log(text.trim());
  const good = /telephonyDevice=true preferred=true/.test(text) && /downlink: state=1/.test(text);
  console.log(good ? "\nLooks good: Claude should be able to hear and speak on calls." : "\nThis phone doesn't let Claude into the call audio, so calling won't work on it.");
}

function untilTime(hhmm) {
  const m = hhmm.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new Error("--at needs a 24-hour time such as 16:45");
  const at = new Date();
  at.setHours(+m[1], +m[2], 0, 0);
  const ms = at - Date.now();
  if (ms < -60000) throw new Error(`${hhmm} has already passed today`);
  return Math.max(0, ms);
}

async function call() {
  mustHaveAgreed();
  if (!opt.reason) throw new Error('say why Claude is calling: --reason "..."');
  const wait = opt.at ? untilTime(opt.at) : 0;
  connectPhone();
  const number = opt.number ? opt.number.replace(/[\s()-]/g, "") : opt.contact ? contactNumber(opt.contact) : "";
  if (!isNumber(number)) throw new Error("give --number or --contact");
  if (opt.yes && !config.callOthers && number.replace(/\D/g, "") !== ownerNumber().replace(/\D/g, "")) {
    throw new Error("in the setup you chose that Claude only calls you. To call someone else, run this yourself without --yes, or change it: node setup.mjs");
  }
  const before = saidNo(number);
  if (before && opt.yes && !opt["even-so"]) {
    throw new Error(`last time, on ${new Date(before.at).toDateString()}, ${before.name || "this person"} said: "${before.said}". Ask the owner whether to call anyway, then add --even-so`);
  }
  if (!opt.yes) {
    if (!process.stdin.isTTY) throw new Error("not dialing without a yes. Ask the person in charge, then add --yes");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (before) console.log(`Last time, on ${new Date(before.at).toDateString()}, ${before.name || "this person"} said: "${before.said}".`);
    const a = await rl.question(`${before ? "Call anyway: " : ""}Call ${opt.name || opt.contact || "this person"} on ${number}${opt.at ? " at " + opt.at : " now"}? (y/N) `);
    rl.close();
    if (!/^y(es)?$/i.test(a.trim())) return console.log("Not calling.");
  }
  if (before) ownerSaysCall(number);
  if (wait) { log(`waiting until ${opt.at}. Keep this computer awake`); while (untilTime(opt.at) > 0) await sleep(Math.min(5000, untilTime(opt.at) + 50)); connectPhone(); }
  if (callState() !== 0) throw new Error("the phone is already in a call");

  const engine = makeEngine();
  if (engine.start) await engine.open(); // local engine: load before dialing so nobody waits
  // A new socket name, port and password for every call, so no other program can listen in.
  // They travel over stdin because command lines can be read by other programs.
  const name = "claude_call_" + randomBytes(8).toString("hex"), password = randomBytes(32).toString("hex");
  const port = Number(adb("forward", "tcp:0", `localabstract:${name}`).trim());
  if (!port) throw new Error("adb could not open a connection to the phone");
  const phone = helper("run 120");
  phone.stdin.on("error", () => { });
  phone.stdin.write(`${name} ${password}\n`);
  let dialed = false, sock = null;
  const hangUp = () => { if (dialed) { dialed = false; try { adb("shell", "input keyevent KEYCODE_ENDCALL"); } catch { log("could not hang up, please end the call on the phone"); } } };
  process.once("SIGINT", () => { hangUp(); process.exit(130); });
  try {
    await new Promise((ok, bad) => {
      phone.stderr.on("data", (d) => { const s = String(d).trim(); if (process.env.DEBUG || /FAILED|voice:|turned away/.test(s)) log("phone:", s.replace(/\s+/g, " ")); if (s.includes("READY")) ok(); });
      phone.on("exit", () => bad(new Error("the helper on the phone stopped")));
      setTimeout(() => bad(new Error("the helper on the phone did not start")), 15000).unref();
    });
    log("dialing the number ending", number.slice(-3));
    dialed = true;
    adb("shell", `am start -a android.intent.action.CALL -d tel:${number}`);
    for (let last = null, begin = Date.now(); ;) {
      const st = callState();
      if (st !== last) {
        log({ 0: "idle", 1: "answered", 3: "dialing", 4: "ringing" }[st] ?? `state ${st}`);
        if (st === 0 && (last === 3 || last === 4)) return log("RESULT: not connected");
        last = st;
      }
      if (st === 1) break;
      if (Date.now() - begin > RING_LIMIT * 1000) return log("RESULT: no answer");
      await sleep(250);
    }
    const answered = Date.now();
    sock = net.connect(port, "127.0.0.1");
    sock.write(password); // always the first thing sent
    sock.setNoDelay(true);
    sock.on("error", (e) => log("audio link:", e.code));
    const HEAD = Buffer.from([1, FRAME >> 8, FRAME & 255]);
    engine.out = { frame: (f) => sock.write(Buffer.concat([HEAD, f])), flush: () => sock.write(Buffer.from([2, 0, 0])) };
    let inBuf = Buffer.alloc(0), ready = false;
    sock.on("data", (d) => {
      if (!ready) return;
      inBuf = Buffer.concat([inBuf, d]);
      while (inBuf.length >= FRAME * 2) { engine.hear(inBuf.subarray(0, FRAME * 2)); inBuf = inBuf.subarray(FRAME * 2); }
    });
    if (engine.start) engine.start(); else await engine.open();
    ready = true;
    while (Date.now() - answered < CALL_LIMIT * 1000) {
      await sleep(700);
      if (engine.ended && Date.now() > engine.playEnd + 900) break;
      if (callState() !== 1) { log("they hung up"); dialed = false; break; }
    }
    summary(engine);
    const no = askedNotToCall(engine.said);
    if (no && number.replace(/\D/g, "") !== ownerNumber().replace(/\D/g, "")) {
      rememberNo({ number, name: opt.name || opt.contact || "", said: no });
      log(`NOTE: ${opt.name || opt.contact || "they"} said: "${no}". Nobody is blocked. The owner decides, and will be asked before the next call`);
    }
    if (engine.failed) throw new Error(`the call was cut short, ${engine.failed}`);
    log("RESULT: call completed");
    await engine.report();
  } finally {
    engine.close();
    hangUp();
    sock?.end();
    await sleep(1200);
    phone.kill();
    try { adb("forward", "--remove", `tcp:${port}`); } catch { }
  }
}

// ---- practice --------------------------------------------------------------

function pace(fn) { // fn every 20 ms without drifting
  const start = Date.now();
  let n = 0;
  const h = setInterval(() => { const due = Math.floor((Date.now() - start) / 20); while (n < due) { n++; fn(); } }, 5);
  return () => clearInterval(h);
}

function speechOnly(file) { // a 16 kHz mono wav without the silence around it
  const b = readFileSync(file).subarray(44);
  let a = 0, z = b.length - (b.length % FRAME);
  while (a < z && rms(b.subarray(a, a + FRAME)) < 350) a += FRAME;
  while (z > a && rms(b.subarray(z - FRAME, z)) < 350) z -= FRAME;
  return b.subarray(a, z);
}

function summary(engine) {
  const d = engine.delays;
  if (d.length) log(`reply delay: ${(d.reduce((a, b) => a + b, 0) / d.length / 1000).toFixed(1)}s on average, longest ${(Math.max(...d) / 1000).toFixed(1)}s`);
}

async function practice() {
  const files = opt.lines ? opt.lines.split(",") : [1, 2, 3, 4].map((i) => path.join(HERE, "practice", `caller${i}.wav`));
  const missing = files.find((f) => !existsSync(f));
  if (missing) throw new Error(`no such recording: ${missing}`);
  const lines = files.map(speechOnly);
  const engine = makeEngine(), queue = [], tape = [], silence = Buffer.alloc(FRAME);
  engine.out = { frame: (f) => queue.push(Buffer.from(f)), flush: () => { queue.length = 0; } };
  await engine.open();
  engine.start?.();
  let line = null, pos = 0, playing = false, quietSince = Date.now(), spoke = false, mic = [];
  const stop = pace(() => {
    const f = queue.shift();
    playing = !!f;
    if (f) { spoke = true; quietSince = Date.now(); }
    let mine = silence;
    if (line) { mine = line.subarray(pos, pos + FRAME); pos += FRAME; if (pos >= line.length) line = null; }
    mic.push(mine);
    if (mic.length === 2) { engine.hear(Buffer.concat(mic)); mic = []; }
    const mix = Buffer.alloc(FRAME);
    for (let i = 0; i < FRAME; i += 2) mix.writeInt16LE(Math.max(-32768, Math.min(32767, mine.readInt16LE(i) + (f ? f.readInt16LE(i) : 0))), i);
    tape.push(mix);
  });
  for (const l of lines) {
    const begin = Date.now();
    while (!(spoke && !playing && Date.now() - quietSince > 700) && Date.now() - begin < 20000 && !engine.ended) await sleep(30);
    if (engine.ended) break;
    spoke = false; pos = 0; line = l;
    while (line) await sleep(20);
  }
  for (const begin = Date.now(); !engine.ended && Date.now() - begin < 12000;) await sleep(100);
  while (queue.length) await sleep(50);
  stop();
  engine.close();
  const file = path.resolve(opt.save || "practice-call.wav");
  writeFileSync(file, wav(Buffer.concat(tape)));
  summary(engine);
  log("recording saved:", file);
  if (engine.failed) throw new Error(engine.failed);
  await engine.report();
}

const jobs = { practice, check, call };
const job = jobs[positionals[0]];
if (opt.help || !job) { console.log(USAGE); process.exit(opt.help ? 0 : 1); }
job().then(() => process.exit(0), (e) => { console.error("Stopped:", e.message); process.exit(1); });
