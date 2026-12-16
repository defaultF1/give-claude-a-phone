# Give Claude a phone

Plug an Android phone into your computer and Claude can use it: open apps, tap, type, send a WhatsApp message, take a selfie, and **make a real phone call and talk**.

It is three things in one repo:

- **[phone-harness](phone-harness/)**, by [Shawn Pana](https://github.com/phone-harness/phone-harness), lets Claude see and touch the phone. Included here unchanged.
- **[calling](calling/)**, new in this repo, lets Claude speak and listen on a normal phone call.
- **[agent](agent/)**, new in this repo, lets Claude live in the phone. Text him on WhatsApp or Instagram and he does what you ask.

Nothing is installed on the phone, and it doesn't need root.

## What you need

- An Android phone with a working SIM, and a Windows, Mac or Linux computer
- [Claude Code](https://claude.com/claude-code), [Node.js](https://nodejs.org) 22 or newer, [uv](https://docs.astral.sh/uv/), and [adb](https://developer.android.com/tools/releases/platform-tools)

iPhones can be controlled through phone-harness on a Mac, but calling is Android only.

## Set it up

```bash
git clone https://github.com/defaultF1/give-claude-a-phone.git
cd give-claude-a-phone
uv tool install --python 3.12 ./phone-harness
phone-harness config set telemetry false
```

The last line turns off phone-harness's tracking. See [Privacy](#privacy) for what it sends if you leave it on.

Connect the phone by following [phone-harness/setup/android.md](phone-harness/setup/android.md). Then open this folder in Claude Code and say:

> Read skill/SKILL.md and help me set up my phone.

To check whether your phone allows calling, without calling anyone:

```bash
node calling/call.mjs check
```

## Make a call

Practice first. This talks to a recorded caller and needs no phone:

```bash
node calling/call.mjs practice --name Sam
```

Then a real one. It asks before dialing:

```bash
node calling/call.mjs call --number +15551234567 --name Sam --reason "Remind Sam about the dentist at five today"
```

Add `--at 16:45` to place the call later today.

## Text him like a person

```bash
uv run --project phone-harness python agent/live.py pair --name Sam --number +15551234567
uv run --project phone-harness python agent/live.py run
```

Now "5 pm meeting with openai" gets you "Noted, I'll call you at 4:45." He obeys only the one person you pair. See [agent/README.md](agent/README.md).

## Free or ElevenLabs

| | Free | ElevenLabs |
| --- | --- | --- |
| Cost | Nothing beyond your Claude plan | Free plan has a small monthly allowance, then paid. See [their pricing](https://elevenlabs.io/pricing) |
| Voice | Good, American English | The most natural, many accents |
| Languages | English only | English, Hindi, Hinglish and more |
| Reply time in practice calls | About 1.5 seconds, plus Claude's thinking time | About 1 to 1.5 seconds |
| Where the audio goes | Stays on your computer. Only the text goes to Claude | To ElevenLabs |

The free one is used until you set up ElevenLabs. Both are explained in [calling/README.md](calling/README.md).

## What has been tested

- Calls, WhatsApp messages and the camera on one phone: a Samsung Galaxy M05 with Android 16, from Windows 11. Many phones may block access to call audio, so run `check` first.
- Real calls have used ElevenLabs. The free engine has only been tested in practice, with scripted answers standing in for Claude.

- Claude living in the phone is new. NOT_LIVE_YET

## Please use it decently

- Claude says it's an AI, and it never pretends to be a person. Please keep it that way.
- Call people who are expecting it. Automated calls and call recording are restricted by law in many places, and following those rules is up to you.
- It makes one call at a time, on purpose.

## Privacy

**phone-harness has tracking that is on until you turn it off.** It sends its makers the scripts Claude runs on your phone and what those scripts print, which can include message text and what is on your screen. Turn it off with:

```bash
phone-harness config set telemetry false
```

The calling part has no tracking. With ElevenLabs, the call's audio goes to them and they keep a transcript. With the free engine the audio stays on your computer, and the text goes to Claude.

Found a security problem? Please open an issue that says so without the details, and we'll arrange a private way to share them.

## Credits and license

MIT. phone-harness is Copyright (c) 2026 shawn pana, under its own [MIT license](phone-harness/LICENSE), copied from commit `8f1e0ff` (version 0.3.4). The free voice uses [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) and [faster-whisper](https://github.com/SYSTRAN/faster-whisper), downloaded on first use.

This is an independent project, not made or endorsed by Anthropic, ElevenLabs or phone-harness.
