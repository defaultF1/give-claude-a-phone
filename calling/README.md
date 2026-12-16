# Calling

Claude makes a normal phone call from the Android phone's own SIM, listens, and answers.

```
the other person  <->  phone call  <->  Android phone  <->  your computer  <->  voice engine + Claude
```

A small helper ([phone/CallAudio.java](phone/CallAudio.java)) runs on the phone through adb. It passes the call's sound to the computer and plays Claude's voice into the call. The phone's microphone is muted during the call, so the room isn't heard.

## The free engine

Nothing to sign up for except Claude Code. Sign in once with `claude auth login`, then:

```bash
node calling/call.mjs practice --engine free
```

Choose an accent with `--voice`: `indian`, `british` or `american`. They are all in the same download.

```bash
node calling/call.mjs practice --engine free --voice indian --style indian
```

The Indian voice is a Hindi speaker's voice from Kokoro, with Indian pronunciation added by this project.

The first run downloads about 750 MB: speech recognition (Whisper), the voice (Kokoro), and what they need to run. During a call Claude Code answers using your normal Claude plan, with all its tools switched off.

| Setting | Default | What it does |
| --- | --- | --- |
| `CLAUDE_PHONE_VOICE` | `american` | `american`, `british`, `indian`, or any [Kokoro voice](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md) in English |
| `CLAUDE_PHONE_MODEL` | `haiku` | The Claude model. Haiku is the fastest |
| `CLAUDE_PHONE_WHISPER` | `base` | `small` hears better but is slower |

## The ElevenLabs engine

1. Make a key at [elevenlabs.io/app/settings/api-keys](https://elevenlabs.io/app/settings/api-keys) and put it in `ELEVENLABS_API_KEY`. Keep it out of the code and out of chats.
2. Create the agent in your own account:

```bash
node calling/setup-elevenlabs.mjs --owner Sam
```

3. Practice: `node calling/call.mjs practice`

- **Voice:** add `--voice VOICE_ID`. The voice must be in your account first. Voices from their library need a paid plan. The free plan is for non-commercial use.
- **Indian English and light Hinglish:** add `--style indian`.
- **Recording:** off by default. ElevenLabs still keeps a text transcript. `--record` saves the audio, and Claude will say so if asked.

If ElevenLabs can't use your voice, it swaps in its default one without saying so. After each call this tool prints a warning when that happens.

## What Claude says

[persona.mjs](persona.mjs) holds the instructions: short, calm answers, always honest about being an AI. After changing it, run the ElevenLabs setup again.

## If something goes wrong

| You see | Try |
| --- | --- |
| `no phone connected` | Turn Wireless debugging back on. Its address changes each time |
| `check` says calling won't work | That phone blocks access to call audio. Another model may work |
| The voice breaks up | Move the phone closer to the Wi-Fi router, or use a USB cable |
| `more than one phone is connected` | Set `ANDROID_SERIAL` to the one you want |

Add `DEBUG=1` to see everything.

## Rebuilding the phone helper

`phone/callaudio.jar` is built from `CallAudio.java`. To build it yourself you need a JDK and the Android SDK (platform 36 and build-tools):

```bash
javac --release 11 -cp "$ANDROID_HOME/platforms/android-36/android.jar" -d out calling/phone/CallAudio.java
d8 --min-api 31 --output calling/phone/callaudio.jar out/*.class
```
