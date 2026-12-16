"""Hearing from the master, and answering in the same chat.

Messages are read from the phone's own notifications, so chats don't have to be
opened. A chat is recognised by its notification ID, never by a name, because
anyone can call themselves anything.
"""
import re
import time
from urllib.parse import quote as urlquote

from common import NotAllowed, check_app, helpers, quote, sh, wake

APPS = {"whatsapp": "com.whatsapp", "instagram": "com.instagram.android"}


def chat_id(key):
    """The part of a notification key that stays the same for one chat, or None."""
    p = key.split("|")
    if len(p) < 4:
        return None
    if p[1] == APPS["whatsapp"] and re.fullmatch(r"[A-Za-z0-9+/]{40,}={0,2}", p[3]):
        return "whatsapp:" + p[3]
    m = re.search(r"(\d+);direct_v2:(\d+)", key)
    if p[1] == APPS["instagram"] and m:
        return f"instagram:{m[1]}:{m[2]}"
    return None


def keys():
    return [k.strip() for k in sh("cmd notification list").splitlines() if chat_id(k.strip())]


def read(key):
    """[(time, text)] of what the other person wrote. Group chats give nothing."""
    out = sh(f"cmd notification get {quote(key)}")
    if "android.isGroupConversation=Boolean (true" in out:
        return []
    start = out.find("android.messages=")
    if start < 0:
        return []
    block = re.split(r"\n\s+android\.\w", out[start + 10:], maxsplit=1)[0]
    found = []
    for part in re.split(r"\n\s+\[\d+\] Bundle\[\{", block)[1:]:
        when = re.findall(r"(?:^|, )time=(\d{13})", part)
        who = re.search(r"(?:^|, )sender=(?!null)([^,}]+)", part)  # your own replies have no sender
        what = re.search(r"(?:^|, )text=(.*?)(?=, (?:time|type|uri|extras|sender|sender_person)=|\}\]\s*$)", part, re.S)
        if when and who and what:
            found.append((int(when[-1]), what[1].strip()))
    return sorted(found)


def title(key):
    """The name this phone shows for the chat. Only used to double-check before sending."""
    out = sh(f"cmd notification get {quote(key)}")
    m = re.search(r"android\.title=String \((.*)\)", out)
    return re.sub(r" \(\d+ messages?\)$", "", m[1].strip()) if m else ""


def new_from(master, since):
    """Messages from the master's chat that are newer than `since`."""
    out = []
    for k in keys():
        if chat_id(k) == master.get("chat"):
            out += [m for m in read(k) if m[0] > since]
    return sorted(set(out))


def others(master):
    """Everything else that came in, for Claude to know about. Codes for signing in are hidden."""
    rows = []
    for k in [k.strip() for k in sh("cmd notification list").splitlines() if k.count("|") >= 3][:40]:
        app = k.split("|")[1]
        if app in ("android", "com.android.systemui") or (master.get("chat") and chat_id(k) == master["chat"]):
            continue
        try:
            check_app(app)
        except NotAllowed:
            continue
        out = sh(f"cmd notification get {quote(k)}")
        head, body = (re.search(rf"android\.{w}=\w+ \((.*?)\)(?=\n\s+(?:android\.|\S+=)|\n|$)", out) for w in ("title", "text"))
        line = " - ".join(" ".join(m[1].split())[:300] for m in (head, body) if m and m[1].strip())
        if not line:
            continue
        if re.search(r"\b(otp|code|pin|password|passcode|verif\w*|one.time)\b", line, re.I):
            line = re.sub(r"\d(?:[ -]?\d){3,7}", "[hidden]", line)
        rows.append(f"{app}: {line}")
    return list(dict.fromkeys(rows))


# ---- answering ---------------------------------------------------------------

def _find(resource, tries=12):
    for _ in range(tries):
        try:
            hit = next((n for n in helpers().ui() if n["id"].endswith(resource)), None)
        except RuntimeError:
            hit = None
        if hit:
            return hit
        time.sleep(0.5)
    return None


def _label(nodes, *words):
    return next((n for n in nodes if (n["text"] or n["desc"]).strip().lower() in words), None)


def _whatsapp_open(master, extra):
    wake()
    sh(extra)
    title = _find(":id/conversation_contact_name")
    if not title or title["text"].strip() != master["title"]:
        home()
        raise RuntimeError("WhatsApp opened a different chat than your master's, so nothing was sent")


def reply(master, words):
    app = master["chat"].split(":")[0]
    if app == "whatsapp":
        _whatsapp_open(master, "am start -a android.intent.action.VIEW -p com.whatsapp -d "
                       + quote(f"https://wa.me/{master['number'].lstrip('+')}?text={urlquote(words)}"))
        send = _find(":id/send")
        if not send:
            raise RuntimeError("WhatsApp's send button didn't appear")
        helpers().tap(send["x"], send["y"])
    else:
        wake()
        sh("am start -a android.intent.action.VIEW -p com.instagram.android -d " + quote("https://ig.me/m/" + master["username"]))
        box = _find(":id/row_thread_composer_edittext")
        if not box or not any(master["username"].lower() in (n["text"] + n["desc"]).lower() or n["text"].strip() == master["title"] for n in helpers().ui()):
            home()
            raise RuntimeError("Instagram opened a different chat than your master's, so nothing was sent")
        helpers().tap(box["x"], box["y"])
        time.sleep(0.6)
        helpers().type_text(words.encode("ascii", "ignore").decode())
        send = _label(helpers().ui(), "send")
        if not send:
            raise RuntimeError("Instagram's send button didn't appear")
        helpers().tap(send["x"], send["y"])
    time.sleep(1.2)


def home():
    helpers().home()


def _newest_photo():
    rows = sh("content query --uri content://media/external/images/media --projection _id --where \"relative_path LIKE 'DCIM/%'\" --sort '_id DESC'")
    m = re.search(r"_id=(\d+)", rows)
    return int(m[1]) if m else 0


def take_photo(camera="back"):
    """Takes one photo and returns its address on the phone."""
    wake()
    before = _newest_photo()
    apps = re.findall(r"[\w.]+/[\w.$]+", sh("cmd package query-activities --brief -a android.media.action.STILL_IMAGE_CAMERA"))
    if not apps:
        raise RuntimeError("no camera app found")
    # with several camera apps Android asks which one, so pick the phone's own
    own = set(sh("pm list packages -s").replace("package:", "").split())
    sh("am start -W -a android.media.action.STILL_IMAGE_CAMERA -n " + quote(next((c for c in apps if c.split("/")[0] in own), apps[0])))
    time.sleep(1.5)

    def button(pattern):
        return next((n for n in helpers().ui() if re.search(pattern, f'{n["desc"]} {n["id"]}', re.I)), None)

    switch = button(r"(switch|change) to (the )?" + ("front|(switch|change) to (the )?selfie" if camera == "front" else "(rear|back|main)"))
    if switch:
        helpers().tap(switch["x"], switch["y"])
        time.sleep(1.5)
    shutter = button(r"take (a )?(picture|photo)|shutter_button\b|capture button")
    if shutter:
        helpers().tap(shutter["x"], shutter["y"])
    else:
        sh("input keyevent KEYCODE_VOLUME_UP")  # most camera apps take a photo with the volume key
    for _ in range(16):
        time.sleep(0.5)
        now = _newest_photo()
        if now and now != before:
            return f"content://media/external/images/media/{now}"
    raise RuntimeError("the camera didn't save a photo")


def take_screenshot():
    """Returns the picture's address on the phone. Each one replaces the last."""
    name = "claude-screen.png"
    sh(f"mkdir -p /sdcard/Pictures && screencap -p /sdcard/Pictures/{name}")
    sh(f"content call --uri content://media --method scan_file --arg /sdcard/Pictures/{name}")
    m = re.search(r"_id=(\d+)", sh(f"content query --uri content://media/external/images/media --projection _id --where \"_display_name='{name}'\""))
    if not m:
        raise RuntimeError("the screenshot wasn't saved")
    return f"content://media/external/images/media/{m[1]}"


def send_photo(master, photo, caption=""):
    if not master["chat"].startswith("whatsapp"):
        raise RuntimeError("photos can only be sent by themselves on WhatsApp. On Instagram, use the app")
    sh("am start -a android.intent.action.SEND -t image/jpeg -p com.whatsapp --grant-read-uri-permission "
       f"--eu android.intent.extra.STREAM {quote(photo)} --es jid {quote(master['number'].lstrip('+') + '@s.whatsapp.net')}"
       + (f" --es android.intent.extra.TEXT {quote(caption)}" if caption else ""))
    send = _find(":id/send")
    if not send:
        home()
        raise RuntimeError("WhatsApp's send button didn't appear")
    helpers().tap(send["x"], send["y"])
    time.sleep(2)
    home()
    return "photo sent"
