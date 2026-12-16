// Free engine: speech recognition and voice run on this computer, and Claude Code does the talking.
import { spawn } from "node:child_process";
import path from "node:path";
import { Engine, HERE, log } from "../lib.mjs";
import { PROMPT, fill } from "../persona.mjs";

export class Free extends Engine {
  async connect() {
    const py = process.env.CLAUDE_PHONE_PYTHON;
    const script = path.join(HERE, "engines", "free_engine.py");
    const env = { ...process.env, ...(this.vars.voice && { CLAUDE_PHONE_VOICE: this.vars.voice }) };
    this.p = py ? spawn(py, [script], { stdio: "pipe", env }) : spawn("uv", ["run", "--quiet", "--locked", "--python", "3.12", "--script", script], { stdio: "pipe", env });
    this.p.stdin.on("error", () => { });
    this.p.stderr.on("data", (d) => { if (process.env.DEBUG) process.stderr.write(d); else this.err = ((this.err || "") + d).slice(-600); });
    let buf = Buffer.alloc(0);
    const ready = new Promise((ok, bad) => {
      this.p.on("error", () => bad(new Error("the free engine needs uv: https://docs.astral.sh/uv/")));
      this.p.on("exit", (c) => { this.ended = true; if (c && !this.failed) this.failed = this.err || `the free engine stopped (${c})`; bad(new Error(this.failed)); });
      this.p.stdout.on("data", (d) => { // packets: type byte, 4-byte length, payload
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 5) {
          const n = buf.readUInt32LE(1);
          if (buf.length < 5 + n) break;
          const body = buf.subarray(5, 5 + n), type = buf[0];
          buf = buf.subarray(5 + n);
          if (type === 1) { this.voice(Buffer.from(body)); continue; }
          const e = JSON.parse(body.toString("utf8"));
          if (e.ready) ok();
          else if (e.note) log(e.note);
          else if (e.heard) this.heard(e.heard);
          else if (e.spoke) this.spoke(e.spoke);
          else if (e.interrupted) this.interrupted();
          else if (e.error) { this.failed = e.error; bad(new Error(e.error)); }
          else if (e.end) this.ended = true;
        }
      });
    });
    this.p.stdin.write(JSON.stringify({ prompt: fill(PROMPT, this.vars), opening: this.vars.opening }) + "\n");
    await ready;
  }
  // The call may only be answered later, so the greeting waits for this.
  start() { this.p.stdin.write(Buffer.from([2])); }
  send(buf) { if (!this.ended) this.p.stdin.write(Buffer.concat([Buffer.from([1, buf.length & 255, buf.length >> 8]), buf])); }
  shut() { this.p?.kill(); }
}
