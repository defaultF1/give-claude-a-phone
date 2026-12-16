// Remembers people who asked not to be called. Nobody is ever blocked here: the owner decides.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { HOME } from "./lib.mjs";

const FILE = path.join(HOME, "calls.json");
const digits = (n) => String(n).replace(/\D/g, "");

const read = () => { try { return JSON.parse(readFileSync(FILE, "utf8")); } catch { return { saidNo: {} }; } };
const write = (d) => { mkdirSync(HOME, { recursive: true }); writeFileSync(FILE, JSON.stringify(d, null, 2) + "\n"); };

// "don't call me", "stop calling", "call mat karo", "फोन मत करना"
const NO = /\b(don'?t|do not|never|not to)\s+(you\s+)?(dare\s+|ever\s+)*(call|phone|ring)\b(?!\s+(it|him|her|them|the|a|an|my|your)\b)|\bstop\s+(calling|phoning|ringing)\b|\b(call|phone|fone)\s+(mat|na)\s+(kar|kro|kiya)|\bmat\s+(call|phone)\s+kar|(फ़?ोन|कॉल|call|phone)\s*(मत|ना)\s*कर/iu;
export const askedNotToCall = (said) => said.filter((l) => l.startsWith("Them: ")).map((l) => l.slice(6)).find((l) => NO.test(l.replace(/’/g, "'"))) || "";

export function rememberNo({ number, name, said, now = Date.now() }) {
  const d = read();
  d.saidNo[digits(number)] = { name, said: said.slice(0, 200), at: now };
  write(d);
}
export const saidNo = (number) => read().saidNo[digits(number)] || null;
export function ownerSaysCall(number) { // asked and answered: don't ask again unless they say it again
  const d = read();
  delete d.saidNo[digits(number)];
  write(d);
}
