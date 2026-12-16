"""Shared pieces: settings, the phone, and the rules that hold no matter what anyone says."""
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOME = Path(os.environ.get("CLAUDE_PHONE_HOME", Path.home() / ".give-claude-a-phone"))
MASTER, REMINDERS, HISTORY = HOME / "master.json", HOME / "reminders.json", HOME / "history.json"
REPEATS, NOTES = HOME / "repeats.json", HOME / "notes.json"

# Claude never touches these apps: money, passwords, sign-in codes.
OFF_LIMITS = re.compile(
    r"paisa|phonepe|paytm|npci|upi|cred\b|dreamplug|mobikwik|freecharge|razorpay|paypal|venmo|cashapp|squareup\.cash|revolut|wise\b"
    r"|bank|wallet|zerodha|groww|upstox|coinbase|binance|coindcx|wazirx|crypto|broker|trading"
    r"|authenticator|lastpass|bitwarden|1password|onepassword|dashlane|keepass|samsungpass|samsung\.android\.spay", re.I)


AGREEMENT = 1  # the same number as in calling/lib.mjs


class NotAllowed(RuntimeError):
    pass


def load(path, default):
    try:
        return json.loads(path.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return default


def save(path, data):
    HOME.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    part.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8")
    part.replace(path)


DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def which_days(days):
    d = days.lower().strip()
    if d in ("every day", "daily"):
        return DAYS
    if d in ("weekdays", "weekends"):
        return DAYS[:5] if d == "weekdays" else DAYS[5:]
    picked = [x.strip()[:3] for x in d.split(",") if x.strip()]
    if not picked or any(x not in DAYS for x in picked):
        raise ValueError("days must be 'every day', 'weekdays', 'weekends', or names such as 'mon, thu'")
    return picked


def next_time(times, days, after):
    """The first of these times that comes after a moment. A plain YYYY-MM-DD HH:MM."""
    clocks = sorted(datetime.strptime(t.strip(), "%H:%M").time() for t in times.split(",") if t.strip())
    if not 1 <= len(clocks) <= 24:
        raise ValueError("give 1 to 24 times, such as '08:00' or '09:00, 18:00'")
    picked = which_days(days)
    for n in range(8):
        day = after.date() + timedelta(days=n)
        for c in clocks:
            if DAYS[day.weekday()] in picked and datetime.combine(day, c) > after:
                return f"{datetime.combine(day, c):%Y-%m-%d %H:%M}"


def settings():
    """What the owner chose in setup.mjs."""
    return load(HOME / "config.json", {})


def must_have_agreed():
    if (settings().get("agreed") or {}).get("version") != AGREEMENT:
        sys.exit("Finish the setup first, it takes two minutes: node setup.mjs")


def helpers():
    """phone-harness, loaded late so tests can stand in for it."""
    os.environ.setdefault("PHONE_HARNESS_PLATFORM", "android")
    from phone_harness import helpers as h
    return h


def sh(cmd, **kw):
    return helpers().shell(cmd, **kw)


def quote(text):
    return "'" + str(text).replace("'", "'\\''") + "'"


def check_app(package):
    squash = lambda s: re.sub(r"[\W_]", "", (s or "").lower())
    for app in settings().get("block", []):  # closed by the owner in the setup
        if len(squash(app)) >= 3 and squash(app) in squash(package):
            raise NotAllowed(f"your master closed {app} to you. Tell them so.")
    if package and OFF_LIMITS.search(package):
        raise NotAllowed(f"{package} is off limits. Payment, bank, password and sign-in code apps are for your master only. Tell them so.")


_awake = 0.0


def wake():
    global _awake
    if time.time() - _awake < 8:
        return
    state = "dumpsys power | grep -m1 mWakefulness=; dumpsys window | grep -m1 isKeyguardShowing"
    now = sh(state)
    if "Awake" not in now or "isKeyguardShowing=true" in now:
        sh("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard")
        time.sleep(0.8)
        now = sh(state)
    if "isKeyguardShowing=true" in now:
        raise RuntimeError("the phone is locked with a PIN, so Claude can't use it. Unlock it, or turn the screen lock off on this phone")
    _awake = time.time()


def place_call(number, name, owner, reason, opening=None, even_so=False):
    """One call through calling/call.mjs. Returns what was said."""
    if not re.fullmatch(r"\+?\d{7,15}", number):
        raise NotAllowed("that is not a phone number Claude may call")
    cmd = ["node", str(ROOT / "calling" / "call.mjs"), "call", "--number", number, "--name", name, "--owner", owner, "--reason", reason, "--yes"]
    if even_so:
        cmd.append("--even-so")
    if opening:
        cmd += ["--opening", opening]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf8", errors="replace", timeout=300)
    lines = [l for l in (r.stdout + r.stderr).splitlines() if re.search(r"CLAUDE:|THEM:|RESULT|NOTE|Stopped", l)]
    return re.sub(r"^\[ *[\d.]+s\] ?", "", "\n".join(lines), flags=re.M) or "the call did not start"


def said_no(number):
    """What this person said last time, if they asked not to be called."""
    return (load(HOME / "calls.json", {}).get("saidNo") or {}).get(re.sub(r"\D", "", number))


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, file=sys.stderr, flush=True)
