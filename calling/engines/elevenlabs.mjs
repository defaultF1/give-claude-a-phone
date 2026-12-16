// ElevenLabs Agents: the most natural voice and the fastest replies.
import { Engine, log, loadConfig } from "../lib.mjs";

const API = "https://api.elevenlabs.io/v1/convai";

export class ElevenLabs extends Engine {
  async link() {
    if (process.env.ELEVENLABS_SIGNED_URL) return process.env.ELEVENLABS_SIGNED_URL;
    const key = process.env.ELEVENLABS_API_KEY, id = loadConfig().agentId;
    if (!key) throw new Error("set ELEVENLABS_API_KEY first (see calling/README.md)");
    if (!id) throw new Error("run this first: node calling/setup-elevenlabs.mjs");
    const r = await fetch(`${API}/conversation/get-signed-url?agent_id=${encodeURIComponent(id)}`, { headers: { "xi-api-key": key } });
    if (!r.ok) throw new Error(`ElevenLabs refused the connection (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return (await r.json()).signed_url;
  }
  async connect() {
    this.ws = new WebSocket(await this.link());
    await new Promise((ok, bad) => {
      this.ws.addEventListener("open", ok, { once: true });
      this.ws.addEventListener("error", () => bad(new Error("could not reach ElevenLabs")), { once: true });
    });
    const ready = new Promise((ok) => (this.onReady = ok));
    this.ws.addEventListener("message", (m) => this.event(JSON.parse(m.data)));
    this.ws.addEventListener("close", (e) => this.closed(e));
    this.ws.send(JSON.stringify({ type: "conversation_initiation_client_data", dynamic_variables: this.vars }));
    await ready;
  }
  closed(e) {
    if ((e.code === 1002 || this.drop) && !this.retried) { // failed mid-call: reconnect once and carry on
      this.retried = true; this.drop = false; this.rest = Buffer.alloc(0);
      log("   the voice service dropped, reconnecting");
      this.vars = {
        ...this.vars, opening: "Sorry, the line went for a second. What were you saying?",
        reason: this.vars.reason + " This call is already in progress and the line glitched, so carry on from here. Don't repeat anything already said. So far:\n" + this.said.join("\n"),
      };
      this.connect().catch(() => { this.ended = true; });
      return;
    }
    if (e.code !== 1000 && e.reason) log("voice service closed:", e.code, e.reason);
    this.ended = true; this.onReady?.();
  }
  event(e) {
    if (e.type === "conversation_initiation_metadata") { this.id = e.conversation_initiation_metadata_event.conversation_id; this.onReady(); }
    else if (e.type === "ping") this.ws.send(JSON.stringify({ type: "pong", event_id: e.ping_event.event_id }));
    else if (e.type === "audio") this.voice(Buffer.from(e.audio_event.audio_base_64, "base64"));
    else if (e.type === "interruption") this.interrupted();
    else if (e.type === "user_transcript") this.heard(e.user_transcription_event.user_transcript);
    else if (e.type === "agent_response") this.spoke(e.agent_response_event.agent_response);
    else if (e.type === "client_error") log("voice service error:", JSON.stringify(e).slice(0, 300));
  }
  send(buf) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ user_audio_chunk: buf.toString("base64") })); }
  shut() { this.ws?.close(); }
  // ElevenLabs quietly swaps in its default voice when yours isn't available. Say so.
  async report() {
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key || !this.id) return;
    const r = await fetch(`${API}/conversations/${this.id}`, { headers: { "xi-api-key": key } }).catch(() => null);
    const warnings = r?.ok ? (await r.json()).metadata?.warnings ?? [] : [];
    for (const w of warnings) log("ElevenLabs warning:", w);
  }
}
