"""Claude's hands: an MCP server with phone-only tools.

Claude gets these tools and nothing else. There is no tool for files, commands
or anything else on the computer, so even a tricked Claude stays on the phone.
"""
import base64
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta

from common import (MASTER, HISTORY, REMINDERS, NotAllowed, check_app, helpers, load, place_call, quote, said_no, save, settings, sh, wake)
import messages

KEYS = {"enter", "back", "home", "delete", "tab", "up", "down", "left", "right", "volume_up", "volume_down"}
TOOLS = []


def tool(description, **params):
    def add(fn):
        need = [k for k, v in params.items() if "default" not in v]
        TOOLS.append({"name": fn.__name__, "description": description, "fn": fn,
                      "inputSchema": {"type": "object", "properties": params, "required": need, "additionalProperties": False}})
        return fn
    return add


text = lambda d, **k: {"type": "string", "description": d, **k}
number = lambda d, **k: {"type": "number", "description": d, **k}


def ready():
    """Before every touch: awake, unlocked, and not inside an app that is off limits."""
    wake()
    app = helpers().current_app()
    check_app(app)
    return app


@tool("Read the screen: the app that is open and everything on it, with the x and y to tap.")
def look():
    app = ready()
    try:
        nodes = helpers().ui()
    except RuntimeError as e:
        return f"app: {app}\nThe screen can't be read as text ({e}). Use see."
    rows = []
    for n in nodes:
        label = n["text"] or n["desc"] or (n["id"].split("/")[-1] if n["clickable"] else "")
        if label:
            rows.append(f'{n["x"]},{n["y"]} {"[tap] " if n["clickable"] else ""}{label[:200]!r}')
    return f"app: {app}\n" + "\n".join(rows[:150])


@tool("Look at the screen as a picture. Use it when look isn't enough, for example for photos.")
def see():
    ready()
    path = helpers().screenshot()
    with open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode()
    os.unlink(path)  # nothing from the screen stays on the computer
    return {"type": "image", "data": data, "mimeType": "image/png"}


@tool("Tap a point.", x=number("x"), y=number("y"))
def tap(x, y):
    ready()
    helpers().tap(int(x), int(y))
    time.sleep(0.8)
    return look()


@tool("Press and hold a point.", x=number("x"), y=number("y"))
def hold(x, y):
    ready()
    helpers().long_press(int(x), int(y))
    time.sleep(0.8)
    return look()


@tool("Type into the box that is selected. English letters only, so write Hindi as 'haan', 'theek hai'.", words=text("what to type"))
def type_text(words):
    ready()
    if not words.isascii():
        return "Only English letters can be typed. Write it again without emoji or other scripts."
    xml = sh("uiautomator dump /dev/tty")
    if any('password="true"' in n and 'focused="true"' in n for n in re.findall(r"<node [^>]*>", xml)):
        raise NotAllowed("that is a password box. Claude never types passwords. Ask your master to do it.")
    helpers().type_text(words)
    time.sleep(0.5)
    return look()


@tool("Press a key.", key=text("which key", enum=sorted(KEYS)))
def press(key):
    if key not in KEYS:
        raise NotAllowed("that key isn't available")
    ready()
    {"home": helpers().home, "back": helpers().back}.get(key, lambda: helpers().press(key))()
    time.sleep(0.6)
    return look()


@tool("Swipe. Swiping up shows what is further down.", direction=text("direction", enum=["up", "down", "left", "right"]))
def swipe(direction):
    ready()
    helpers().swipe(direction)
    time.sleep(0.8)
    return look()


@tool("Open an app by name, for example 'YouTube' or 'Camera'.", name=text("the app"))
def open_app(name):
    check_app(name)
    wake()
    want = re.sub(r"[^a-z0-9]", "", name.lower())
    rows = sh("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER")
    apps = {r.split("/")[0]: r for r in re.findall(r"[\w.]+/[\w.$]+", rows)}
    fits = sorted((p for p in apps if want and want in p.lower().replace(".", "")), key=len)
    if name in apps or fits:
        app = name if name in apps else fits[0]
        check_app(app)
        sh("am start -W -n " + quote(apps[app]))
        time.sleep(1)
    else:
        check_app(helpers().open_app(name))  # by the name under its icon
    return look()


@tool("Wait for something to load.", seconds=number("1 to 20"))
def wait(seconds):
    time.sleep(max(0, min(20, seconds)))
    return look()


@tool("Take a photo with this phone and send it to your master in the chat they wrote from.",
      camera=text("which camera", enum=["back", "front"]), caption=text("short text to send with it", default=""))
def send_photo(camera="back", caption=""):
    return messages.send_photo(load(MASTER, {}), messages.take_photo(camera), caption)


@tool("Send your master a message now, in the chat they wrote from. Only for news during a long job: your final answer is sent by itself.",
      words=text("the message"))
def tell_master(words):
    messages.reply(load(MASTER, {}), words)
    return "sent"


@tool("Call your master now and talk to them.", about=text("what the call is about, with everything you need to know on it"))
def call_master(about):
    m = load(MASTER, {})
    if not m.get("number"):
        return "You don't have your master's number, so you can't call them."
    return place_call(m["number"], m["name"], m["name"], about)


@tool("Call someone else and talk to them. Only when your master's own message told you to call this person.",
      contact=text("their exact name in this phone's contacts"), reason=text("why you are calling, with everything you need to know on the call"))
def call_person(contact, reason):
    if not settings().get("callOthers"):
        raise NotAllowed("in the setup, your master chose that you only call them. They can change it with: node setup.mjs")
    m = load(MASTER, {})
    order = load(MASTER.with_name("order.json"), {}).get("text", "")
    last = (load(HISTORY, []) or [{}])[-1].get("them", "")  # "call Alex", then "yes, call him"
    asked = f"{last} {order}".lower()
    if not any(w in asked for w in re.findall(r"\w{3,}", contact.lower())) or not re.search(r"call|phone|ring", asked):
        raise NotAllowed("your master's message didn't ask you to call this person. Ask them first.")
    rows = sh("content query --uri content://com.android.contacts/data/phones --projection display_name:data1")
    found = {re.sub(r"[^\d+]", "", r[1]) for r in re.findall(r"display_name=(.*), data1=(.+)", rows) if r[0].strip().lower() == contact.strip().lower()}
    if len(found) != 1:
        return f"Found {len(found)} numbers for {contact!r}. Ask your master which one."
    number = found.pop()
    before, waiting = said_no(number), MASTER.with_name("ask-first.json")
    if before:
        q = load(waiting, {})
        if q.get("number") != number or q.get("order") == order:  # your master hasn't answered yet
            save(waiting, {"number": number, "order": order})
            return (f'Not called yet. Last time, {contact} said: "{before["said"]}". They may only have been upset, so it is your master\'s decision. '
                    f"Tell them what {contact} said and ask whether to call anyway.")
        waiting.unlink(missing_ok=True)
        if not re.search(r"\b(yes|yeah|yep|ok|okay|sure|haan?|call|phone|anyway|still|phir|kar)\b", order.lower()) or re.search(r"\b(no|don'?t|nahi|mat|leave)\b", order.lower()):
            return "Your master did not say to call anyway, so you don't."
    return place_call(number, contact, m.get("name", "my owner"), reason, even_so=bool(before))


@tool("Set a reminder. At that time you call your master, text them, or both.",
      at=text("when, as YYYY-MM-DD HH:MM in 24-hour time"), about=text("what to remind them of, such as 'You have a meeting with OpenAI at 5.'"),
      how=text("how", enum=["call and text", "call", "text"], default="call and text"))
def remind(at, about, how="call and text"):
    when = datetime.strptime(at, "%Y-%m-%d %H:%M")
    if when < datetime.now() - timedelta(minutes=1):
        return f"{at} has already passed. It is {datetime.now():%Y-%m-%d %H:%M} now."
    items = load(REMINDERS, [])
    items.append({"id": int(time.time() * 1000), "at": at, "about": about, "how": how})
    save(REMINDERS, items)
    return f"Reminder set for {when:%A %d %B, %I:%M %p}: {how}."


@tool("List the reminders that are still to come.")
def reminders():
    return json.dumps(load(REMINDERS, [])) or "none"


@tool("Cancel a reminder.", id=number("its id from reminders"))
def cancel_reminder(id):
    items = load(REMINDERS, [])
    save(REMINDERS, [i for i in items if i["id"] != int(id)])
    return "cancelled" if any(i["id"] == int(id) for i in items) else "no reminder with that id"


def answer(req):
    method, p = req.get("method"), req.get("params") or {}
    if method == "initialize":
        return {"protocolVersion": p.get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "phone", "version": "1"}}
    if method == "tools/list":
        return {"tools": [{k: v for k, v in t.items() if k != "fn"} for t in TOOLS]}
    if method == "tools/call":
        t = next((t for t in TOOLS if t["name"] == p.get("name")), None)
        try:
            if not t:
                raise NotAllowed("no such tool")
            out = t["fn"](**(p.get("arguments") or {}))
            return {"content": [out if isinstance(out, dict) else {"type": "text", "text": str(out)}]}
        except Exception as e:
            return {"content": [{"type": "text", "text": f"{'Not allowed: ' if isinstance(e, NotAllowed) else 'That did not work: '}{e}"}], "isError": True}
    return {}


def main():
    sys.stdin.reconfigure(encoding="utf8")
    out, sys.stdout = sys.stdout, sys.stderr  # nothing but answers may reach stdout
    out.reconfigure(encoding="utf8")
    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        if "id" in req:
            out.write(json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": answer(req)}) + "\n")
            out.flush()


if __name__ == "__main__":
    main()
