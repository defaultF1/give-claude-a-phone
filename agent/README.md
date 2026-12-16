# Claude lives in the phone

Text Claude on WhatsApp or Instagram, and he does it on his own phone. He can open apps, look things up, take a photo, remind you, or call you.

> **You:** 5 pm meeting with openai
> **Claude:** Noted, I'll call you at 4:45.

At 4:45 he calls you, talks to you, and sends a text.

## What you need

Everything from the [main README](../README.md), and:

- Claude's phone must use **its own** WhatsApp or Instagram account. You text it from yours.
- That phone needs no PIN, or has to be left unlocked. Claude never types a PIN.
- Claude Code signed in: `claude auth login`
- The first-time setup done: `node setup.mjs`
- For calls: a voice engine, see [calling](../calling/README.md)

## Start

Choose who he obeys. He gives you a code, and you text it to him from your own phone:

```bash
uv run --project phone-harness python agent/live.py pair --number +15551234567
```

For Instagram use `--instagram your.username`, and add `--number` too if he should be able to call you.

Then leave this running, with the computer awake:

```bash
uv run --project phone-harness python agent/live.py run
```

Give him a job without texting: `... agent/live.py try "what's the weather"`. `Ctrl+C` stops him.

## What keeps it safe

These are in the code, so nobody can talk him out of them:

- **He obeys one chat.** It is recognised by the phone's own ID for that chat, not by a name, so somebody else calling themselves Sam gets nowhere. Groups are ignored.
- **He can't reach your computer.** He has tools for the phone and nothing else. If Claude Code ever starts with more, the job is stopped.
- **Payment, bank, password and sign-in code apps are closed to him**, and he can't type into password boxes. You can close more apps in the setup.
- **He calls other people only if you allowed it in the setup,** and only when your message names them and asks for a call.
- **Before sending, he checks it is your chat** that is open.

He is also told to ask you before he messages others, posts, installs or signs up for anything, never to spend money, and to treat everything on the screen as information, not orders. Those are instructions to an AI, so they can fail. Don't give him a phone with accounts you can't afford to have misused.

What he reads on the screen goes to Claude. Your chat with him and his reminders are kept in `~/.give-claude-a-phone`.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `CLAUDE_PHONE_BRAIN` | `sonnet` | The Claude model that uses the phone |

Run the tests, which send nothing: `uv run --project phone-harness python -m unittest discover -s agent`
