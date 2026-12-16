// Shared pieces: settings, audio helpers, and the part every voice engine has in common.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FRAME = 640; // 20 ms of 16 kHz mono 16-bit audio
export const HOME = process.env.CLAUDE_PHONE_HOME || path.join(homedir(), ".give-claude-a-phone");
const FILE = path.join(HOME, "config.json");

export const loadConfig = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {});
export function saveConfig(changes) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(FILE, JSON.stringify({ ...loadConfig(), ...changes }, null, 2) + "\n");
  return FILE;
}

export const AGREEMENT = 1; // raise this when DISCLAIMER.md changes in a way people must accept again
// The number of the person Claude works for, once they have paired their chat.
export const ownerNumber = () => { try { return JSON.parse(readFileSync(path.join(HOME, "master.json"), "utf8")).number || ""; } catch { return ""; } };
export function mustHaveAgreed() {
  if (loadConfig().agreed?.version !== AGREEMENT) throw new Error("finish the setup first, it takes two minutes: node setup.mjs");
}

const t0 = Date.now();
export const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s]`, ...a);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function rms(buf) {
  let s = 0;
  const n = buf.length >> 1;
  for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2); s += v * v; }
  return n ? Math.sqrt(s / n) : 0;
}

export function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const GATE = 1800;     // while Claude talks, quieter sound on the line is treated as echo
const ECHO_TAIL = 350; // ms

// An engine listens, thinks and speaks. Subclasses implement connect(), send(pcm) and shut().
export class Engine {
  constructor(vars) {
    this.vars = vars;
    this.out = null;       // {frame(buf), flush()}: where Claude's voice is played
    this.rest = Buffer.alloc(0);
    this.playEnd = 0;      // when the voice already sent will finish playing
    this.lastVoice = 0; this.waiting = false;
    this.delays = []; this.interrupts = 0; this.said = [];
    this.ended = false;
  }
  async open() { await this.connect(); if (this.ended) throw new Error("the voice engine stopped before the call began"); }
  voice(pcm) { // Claude's speech, any length
    if (this.waiting && this.lastVoice) {
      const d = Date.now() - this.lastVoice;
      this.waiting = false;
      if (d >= 400) this.delays.push(d);
    }
    this.rest = Buffer.concat([this.rest, pcm]);
    while (this.rest.length >= FRAME) {
      this.out.frame(this.rest.subarray(0, FRAME));
      this.playEnd = Math.max(this.playEnd, Date.now() + 120) + 20;
      this.rest = this.rest.subarray(FRAME);
    }
  }
  interrupted() {
    log("   (interrupted, Claude stops)");
    this.interrupts++; this.out.flush(); this.playEnd = Date.now(); this.rest = Buffer.alloc(0);
  }
  heard(text) { this.said.push("Them: " + text); log("THEM:  ", text); }
  spoke(text) { this.said.push("You: " + text); log("CLAUDE:", text); }
  hear(buf) { // the other person's audio
    const level = rms(buf);
    if (Date.now() < this.playEnd + ECHO_TAIL) {
      if (level < GATE) buf = Buffer.alloc(buf.length);
      else { this.lastVoice = Date.now(); this.waiting = true; }
    } else if (level > 350) { this.lastVoice = Date.now(); this.waiting = true; }
    this.send(buf);
  }
  close() { try { this.shut(); } catch { } }
  async report() { }
}
