#!/usr/bin/env node
// Creates the voice agent in your own ElevenLabs account. Needs ELEVENLABS_API_KEY.
//   node calling/setup-elevenlabs.mjs --owner "Sam" [--voice VOICE_ID] [--style indian] [--record]
// Running it again updates the same agent.
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig, saveConfig } from "./lib.mjs";
import { PROMPT, STYLES } from "./persona.mjs";

const DEFAULT_VOICE = "cjVigY5qzO86Huf0OWal"; // Eric, works on the free plan

export function agent({ voice = DEFAULT_VOICE, record = false }) {
  return {
    name: "Claude's phone",
    conversation_config: {
      agent: {
        first_message: "{{opening}}",
        language: "en",
        dynamic_variables: { dynamic_variable_placeholders: { opening: "Hello.", callee: "Alex", owner: "Alex", reason: "A test call.", style: "Speak plainly.", recorded: "no." } },
        prompt: {
          prompt: PROMPT,
          llm: "claude-haiku-5-5",
          reasoning_effort: "low",
          temperature: 0.7,
          max_tokens: -1, // a small limit can be used up before Claude says a word
          backup_llm_config: { preference: "override", order: ["claude-haiku-4-5", "claude-sonnet-5-5"] },
          cascade_timeout_seconds: 2,
          built_in_tools: {
            end_call: {
              type: "system", name: "end_call",
              description: "End the call after saying a short goodbye, once the other person says bye or has nothing more to say.",
              params: { system_tool_type: "end_call" },
            },
          },
        },
      },
      tts: {
        model_id: "eleven_v4_turbo", voice_id: voice, agent_output_audio_format: "pcm_16000",
        stability: 0.7, similarity_boost: 0.95, speed: 1,
        clone_strength: 1, // at 0 a cloned voice loses its own accent
      },
      asr: { user_input_audio_format: "pcm_16000" },
      turn: {
        turn_eagerness: "normal", speculative_turn: true, silence_end_call_timeout: 25,
        soft_timeout_config: { timeout_seconds: 1.6, message: "Hmm.", additional_soft_timeout_messages: ["One second.", "Hmm, let me see."], randomize_fillers: true, pause_after_filler: true, disable_until_first_user_message: true },
      },
      conversation: {
        max_duration_seconds: 150,
        client_events: ["conversation_initiation_metadata", "ping", "audio", "interruption", "user_transcript", "agent_response", "client_error"],
      },
    },
    platform_settings: { auth: { enable_auth: true }, privacy: { record_voice: record } },
  };
}

async function main() {
  const { values: o } = parseArgs({ options: { owner: { type: "string" }, voice: { type: "string" }, style: { type: "string" }, record: { type: "boolean" } } });
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error("set ELEVENLABS_API_KEY first. Make a key at https://elevenlabs.io/app/settings/api-keys");
  if (o.style && !STYLES[o.style]) throw new Error(`unknown style, use one of: ${Object.keys(STYLES).join(", ")}`);
  const headers = { "xi-api-key": key, "content-type": "application/json" };
  if (o.voice) {
    const r = await fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(o.voice)}`, { headers });
    if (!r.ok) throw new Error(`that voice isn't in your ElevenLabs account (${r.status}). Add it under My Voices first. Library voices need a paid plan`);
    console.log("Voice:", (await r.json()).name);
  }
  const old = loadConfig().agentId;
  const r = await fetch(`https://api.elevenlabs.io/v1/convai/agents/${old ? encodeURIComponent(old) : "create"}`, { method: old ? "PATCH" : "POST", headers, body: JSON.stringify(agent(o)) });
  if (!r.ok) throw new Error(`ElevenLabs said no (${r.status}): ${(await r.text()).slice(0, 400)}`);
  const { agent_id } = await r.json();
  const file = saveConfig({ agentId: agent_id, engine: "elevenlabs", record: !!o.record, ...(o.owner && { owner: o.owner }), ...(o.style && { style: o.style }) });
  console.log(old ? "Updated" : "Created", "the agent. Settings saved in", file);
  console.log("Try it: node calling/call.mjs practice");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error("Stopped:", e.message); process.exit(1); });
