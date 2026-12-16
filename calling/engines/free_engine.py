# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["faster-whisper==1.2.1", "kokoro-onnx==0.6.1", "numpy>=2,<3"]
# ///
"""Free voice engine: Whisper listens, Claude Code answers, Kokoro speaks.

stdin : one JSON line {prompt, opening}, then packets. 1 + length (2 bytes) +
        16 kHz mono 16-bit audio, or 2 = the call was answered, say hello.
stdout: packets. Type byte (1 audio, 2 JSON), length (4 bytes), payload.
"""
import hashlib, json, os, queue, re, shutil, struct, subprocess, sys, tempfile, threading, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

HOME = Path.home() / ".give-claude-a-phone" / "models"
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
MODELS = {  # saved as: (file to download, the SHA-256 it must have)
    "kokoro.onnx": ("kokoro-v1.0.onnx", "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5"),
    "voices.bin": ("voices-v1.0.bin", "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"),
}
WHISPER = os.environ.get("CLAUDE_PHONE_WHISPER", "base")
WHISPER_VERSION = {"base": "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66"}  # the exact copy that was tested
VOICES = {"american": "am_michael", "british": "bm_george", "indian": "hm_omega"}
VOICE = os.environ.get("CLAUDE_PHONE_VOICE", "american")  # one of these, or any Kokoro voice
MODEL = os.environ.get("CLAUDE_PHONE_MODEL", "haiku")
PAUSE = 0.55  # seconds of quiet that mean the other person has finished
EARLY = 0.25  # start working out what they said after this much quiet

out, lock = sys.stdout.buffer, threading.Lock()


def indian(sounds):
    """British pronunciation to Indian English: steady vowels in "go" and "day", "th" as t/d,
    a harder t, a tapped r, and v and w that meet in the middle."""
    for a, b in (("\u0259\u028a", "o\u02d0"), ("e\u026a", "e\u02d0"), ("\u03b8", "t\u02b0"), ("\u00f0", "d"), ("w", "\u028b"), ("v", "\u028b"), ("\u0279", "\u027e")):
        sounds = sounds.replace(a, b)
    return re.sub("t(?![\u0283\u02b0])", "\u0288", sounds)


def packet(kind, body):
    with lock:
        out.write(struct.pack("<BI", kind, len(body)) + body)
        out.flush()


def tell(**event):
    packet(2, json.dumps(event, ensure_ascii=False).encode("utf8"))


class Claude:
    """Claude Code, kept open for the whole call with every tool switched off."""

    def __init__(self, prompt):
        exe = shutil.which("claude")
        if not exe:
            raise RuntimeError("Claude Code is not installed: https://claude.com/claude-code")
        self.dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        system = Path(self.dir.name) / "system.txt"
        system.write_text(prompt + "\n\nOutput only the words you say out loud. When you want to hang up, "
                          "say goodbye and add [END] at the very end.", encoding="utf8")
        self.p = subprocess.Popen(
            [exe, "-p", "--model", MODEL, "--input-format", "stream-json", "--output-format", "stream-json",
             "--include-partial-messages", "--verbose", "--tools", "", "--strict-mcp-config",
             "--setting-sources", "", "--no-session-persistence", "--system-prompt-file", str(system)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=self.dir.name,
            env={**os.environ, "MAX_THINKING_TOKENS": "0"}, text=True, encoding="utf8")
        # Find out now, before anyone is called, whether Claude Code can answer.
        for _ in self.say("(The phone is still ringing. Reply with only: ok)"):
            pass

    def say(self, text):
        self.p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
        self.p.stdin.flush()
        for line in self.p.stdout:
            try:
                m = json.loads(line)
            except ValueError:
                continue
            if m.get("type") == "system" and m.get("tools"):  # a caller must never be able to reach a tool
                self.p.kill()
                raise RuntimeError("Claude Code started with tools switched on, so the call was stopped")
            if m.get("type") == "stream_event":
                piece = m["event"].get("delta", {}).get("text")
                if piece:
                    yield piece
            elif m.get("type") == "result":
                if m.get("is_error"):
                    why = str(m.get("result"))
                    if "logged in" in why or "/login" in why:
                        why = "not signed in. Run: claude auth login"
                    raise RuntimeError(f"Claude Code: {why}")
                return
        raise RuntimeError("Claude Code stopped")


class Scripted:
    """Stands in for Claude in tests: CLAUDE_PHONE_SCRIPT='first reply|second reply [END]'."""

    def __init__(self, _):
        self.lines = os.environ["CLAUDE_PHONE_SCRIPT"].split("|")

    def say(self, _):
        yield self.lines.pop(0) if self.lines else "Okay, bye. [END]"


def models():
    HOME.mkdir(parents=True, exist_ok=True)
    for name, (remote, expected) in MODELS.items():
        if not (HOME / name).exists():
            tell(note=f"downloading the free voice ({remote}), only needed once")
            part = HOME / (name + ".part")
            urllib.request.urlretrieve(RELEASE + remote, part)
            with open(part, "rb") as f:
                actual = hashlib.file_digest(f, "sha256").hexdigest()
            if actual != expected:
                part.unlink()
                raise RuntimeError(f"{remote} is not the file that was expected, so it was deleted. Please report this")
            part.replace(HOME / name)


class Call:
    def __init__(self, setup):
        from faster_whisper import WhisperModel
        from kokoro_onnx import Kokoro
        models()
        self.stt = WhisperModel(WHISPER, revision=WHISPER_VERSION.get(WHISPER), device="cpu", compute_type="int8", cpu_threads=min(8, os.cpu_count() or 4))
        self.tts = Kokoro(str(HOME / "kokoro.onnx"), str(HOME / "voices.bin"))
        self.brain = (Scripted if os.environ.get("CLAUDE_PHONE_SCRIPT") else Claude)(setup["prompt"])
        self.opening = setup["opening"]
        self.turns, self.turn, self.play_end = queue.Queue(), 0, 0.0
        self.hello = self.speech(self.opening)  # ready before the call is answered
        self.ears = ThreadPoolExecutor(1)
        self.understand(np.zeros(16000, "<i2"))  # warm up
        self.cut = ""
        self.first = f"(You opened the call with: {self.opening!r}) They said: "
        threading.Thread(target=self.think, daemon=True).start()

    def speech(self, text):
        voice = VOICES.get(VOICE, VOICE)
        sounds = self.tts.tokenizer.phonemize(text, "en-us" if voice[0] == "a" else "en-gb")
        x, rate = self.tts.create(indian(sounds) if voice[0] == "h" else sounds, voice=voice, speed=1.0, is_phonemes=True)
        loud = np.flatnonzero(np.abs(x) > 0.01)  # trim silence so replies start at once
        if len(loud):
            x = x[max(0, loud[0] - 480): loud[-1] + 2400]
        kernel = np.hanning(9) / np.hanning(9).sum()  # soften before 24 kHz -> 16 kHz
        x = np.convolve(x, kernel, "same")
        x = np.interp(np.arange(0, len(x), rate / 16000), np.arange(len(x)), x)
        return (np.clip(x, -1, 1) * 32000).astype("<i2").tobytes()

    def play(self, pcm):
        packet(1, pcm)
        self.play_end = max(self.play_end, time.time()) + len(pcm) / 32000

    def greet(self):
        tell(spoke=self.opening)
        self.play(self.hello)

    def understand(self, audio):
        x = audio.astype(np.float32) / 32768
        parts, _ = self.stt.transcribe(x, language="en", beam_size=1, temperature=0, without_timestamps=True,
                                       condition_on_previous_text=False)
        return " ".join(p.text.strip() for p in parts if p.no_speech_prob < 0.7).strip()

    def think(self):
        try:
            while True:
                turn, words = self.turns.get()
                text = words.result()
                if not text:
                    continue
                tell(heard=text)
                said, rest, end = [], "", False
                note, self.first = self.first, ""
                if self.cut:
                    note, self.cut = "(They interrupted you.) ", ""
                for piece in self.brain.say(note + text):
                    rest += piece
                    while turn == self.turn and (m := re.search(r"(.+?[.?!।])(\s|$)", rest, re.S)) and m.end() < len(rest):
                        said.append(m[1].strip())
                        self.play(self.speech(said[-1]))
                        rest = rest[m.end():]
                end = "[END]" in rest or any("[END]" in s for s in said)
                rest = rest.replace("[END]", "").strip()
                if turn != self.turn:
                    continue  # talked over: drop the rest of this reply
                if rest:
                    said.append(rest)
                    self.play(self.speech(rest))
                if said:
                    tell(spoke=" ".join(said).replace("[END]", "").strip())
                if end:
                    time.sleep(max(0, self.play_end - time.time()) + 0.6)
                    if turn == self.turn:
                        tell(end=True)
                        return
        except Exception as e:
            tell(error=str(e))
            tell(end=True)

    def listen(self, read):
        frames, quiet, speech, floor, talking = [], 0, 0, 120.0, False
        recent, early = [], None
        while True:
            kind = read(1)
            if not kind:
                return
            if kind == b"\x02":
                self.greet()
                continue
            data = read(struct.unpack("<H", read(2))[0])
            x = np.frombuffer(data, "<i2")
            level, secs = float(np.sqrt(np.mean(x.astype(np.float32) ** 2))), len(x) / 16000
            loud = level > max(300, floor * 3)
            if not loud and level > 0:
                floor = 0.97 * floor + 0.03 * level
            if not talking:
                recent = (recent + [x])[-12:]
                speech = speech + secs if loud else max(0, speech - secs / 2)
                if speech >= 0.12:
                    talking, quiet, frames, early = True, 0, list(recent), None
                    if time.time() < self.play_end:  # they are talking over Claude
                        self.turn += 1
                        self.play_end, self.cut = 0, "yes"
                        tell(interrupted=True)
                continue
            frames.append(x)
            quiet = 0 if loud else quiet + secs
            if loud:
                early = None
            elif early is None and quiet >= EARLY:
                early = self.ears.submit(self.understand, np.concatenate(frames))
            if quiet >= PAUSE or sum(map(len, frames)) > 16000 * 25:
                talking, speech, recent = False, 0, []
                self.turn += 1
                self.turns.put((self.turn, early or self.ears.submit(self.understand, np.concatenate(frames))))


def main():
    stdin = sys.stdin.buffer
    try:
        call = Call(json.loads(stdin.readline()))
    except Exception as e:
        tell(error=f"{e}")
        sys.exit(1)
    tell(ready=True)

    def read(n):
        data = b""
        while len(data) < n:
            more = stdin.read(n - len(data))
            if not more:
                return b""
            data += more
        return data

    call.listen(read)


if __name__ == "__main__":
    main()
