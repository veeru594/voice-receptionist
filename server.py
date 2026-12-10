#!/usr/bin/env python3
"""Tiny backend for the receptionist demo.

It does four things:
  1. POST /api/token   -> mints a short-lived, single-use Gemini token, so your
                          real API key never reaches the browser.
  2. POST /api/summary -> writes an after-call summary.
  3. /api/shared       -> bookings, calls and owner settings shared between the
                          dashboard and phones that scanned a QR code.
  4. Serves the files in ./frontend

Adapted from Google's official example:
https://github.com/google-gemini/gemini-live-api-examples
"""

import asyncio
import collections
import datetime
import hmac
import json
import mimetypes
import os
import socket
import ssl
import time

from aiohttp import web
from dotenv import load_dotenv
from google import genai

load_dotenv()

# Local only by default. HOST=0.0.0.0 in .env lets phones on your Wi-Fi reach it.
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))  # Render sets PORT
# The https address phones should open, e.g. from a tunnel. Phones block the
# microphone on plain http, so QR codes need this to work from a phone.
PUBLIC_URL = (os.environ.get("PUBLIC_URL") or os.environ.get("RENDER_EXTERNAL_URL", "")).rstrip("/")
API_KEY = os.environ.get("GEMINI_API_KEY")
HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.join(HERE, "frontend")
# DATA_DIR: where bookings and calls are kept. On Render, a persistent disk.
DATA_DIR = os.environ.get("DATA_DIR", HERE)
os.makedirs(DATA_DIR, exist_ok=True)
SHARED_FILE = os.path.join(DATA_DIR, "shared.json")
# OWNER_KEY: opening the page once as ?owner=<key> makes that browser the owner.
OWNER_KEY = os.environ.get("OWNER_KEY", "")
# LAN=1 also serves https on your Wi-Fi (port 8443) so phones can use the mic.
# It needs certs/lan-cert.pem + certs/lan-key.pem made for this laptop's Wi-Fi address (see README).
LAN = os.environ.get("LAN") == "1"
LAN_PORT = 8443
CERT_FILE = os.path.join(HERE, "certs", "lan-cert.pem")
KEY_FILE = os.path.join(HERE, "certs", "lan-key.pem")

# Demo guard rails: at most this many tokens per minute, so a stuck page
# can't burn through your free quota.
MAX_TOKENS_PER_MINUTE = 6
_recent_requests: list[float] = []
# And at most this many calls (and summaries) a day, so a leaked link can't run up the bill.
# ponytail: in-memory count, resets on restart; fine for UAT.
MAX_CALLS_PER_DAY = int(os.environ.get("MAX_CALLS_PER_DAY", "200"))
_daily = collections.Counter()


def _daily_cap_hit(kind: str) -> bool:
    key = (datetime.date.today(), kind)
    if _daily[key] >= MAX_CALLS_PER_DAY:
        return True
    _daily[key] += 1
    return False

if not API_KEY:
    raise SystemExit(
        "GEMINI_API_KEY is missing. Copy .env.example to .env and paste your key "
        "(free from https://aistudio.google.com/apikey)."
    )

client = genai.Client(api_key=API_KEY, http_options={"api_version": "v1beta"})


async def get_token(request: web.Request) -> web.Response:
    now_ts = time.time()
    _recent_requests[:] = [t for t in _recent_requests if now_ts - t < 60]
    if len(_recent_requests) >= MAX_TOKENS_PER_MINUTE:
        return web.json_response(
            {"error": "Too many calls started in the last minute. Wait a bit."},
            status=429,
        )
    if _daily_cap_hit("token"):
        return web.json_response({"error": "Daily call limit reached. Try again tomorrow."}, status=429)
    _recent_requests.append(now_ts)

    try:
        now = datetime.datetime.now(tz=datetime.timezone.utc)
        token = client.auth_tokens.create(
            config={
                "uses": 1,
                "expire_time": (now + datetime.timedelta(minutes=10)).isoformat(),
                "new_session_expire_time": (now + datetime.timedelta(minutes=1)).isoformat(),
                "http_options": {"api_version": "v1beta"},
            }
        )
        return web.json_response({"token": token.name})
    except Exception as exc:  # noqa: BLE001 - show the reason in the page
        print(f"Could not create token: {exc}")
        return web.json_response({"error": str(exc)}, status=500)


# Lite first: a short summary doesn't need the bigger model, and it is faster and less often overloaded.
# Pinned versions, not -latest aliases, so Google can't swap the model under us.
SUMMARY_MODEL = os.environ.get("SUMMARY_MODEL", "gemini-3.5-flash-lite")
SUMMARY_FALLBACK_MODEL = os.environ.get("SUMMARY_FALLBACK_MODEL", "gemini-3.8-flash")
SUMMARY_PROMPT = """You summarise phone calls handled by an AI receptionist for {business}.
Return only JSON with these keys:
  caller_name: the caller's name, or "Unknown caller"
  intent: what the caller wanted, under 12 words
  outcome: exactly one of Booked, Rescheduled, Cancelled, Enquiry, Unresolved
  sentiment: exactly one of Positive, Neutral, Negative
  summary: one or two sentences for the business owner
  follow_ups: list of short actions staff should take (empty list if none)
Write in English even if the call was in another language.

Bookings made: {bookings}
Cancellations: {cancellations}

Transcript:
{transcript}"""


async def summarize(request: web.Request) -> web.Response:
    body = await request.json()
    transcript = str(body.get("transcript", ""))[-12000:]  # cap what we send
    if not transcript.strip():
        return web.json_response({"error": "Empty transcript."}, status=400)
    if _daily_cap_hit("summary"):
        return web.json_response({"error": "Daily summary limit reached."}, status=429)
    prompt = SUMMARY_PROMPT.format(
        business=str(body.get("business", "a business"))[:200],
        bookings="; ".join(map(str, body.get("bookings") or [])) or "none",
        cancellations="; ".join(map(str, body.get("cancellations") or [])) or "none",
        transcript=transcript,
    )
    # Try the lite model, then the bigger fallback; each gets 15 s so the page never hangs.
    last_error = "unknown"
    for model in (SUMMARY_MODEL, SUMMARY_FALLBACK_MODEL):
        try:
            resp = await asyncio.wait_for(
                client.aio.models.generate_content(
                    model=model,
                    contents=prompt,
                    config={"response_mime_type": "application/json", "temperature": 0.2},
                ),
                timeout=15,
            )
            return web.json_response({"summary": json.loads(resp.text), "model": model})
        except Exception as exc:  # noqa: BLE001 - the page falls back to a simple summary
            last_error = f"{model}: {type(exc).__name__} {exc}"[:300]
            print(f"Could not summarise call with {last_error}")
    return web.json_response({"error": last_error}, status=502)


# ---- shared state: what phones and the dashboard both need to see ----
# ponytail: one JSON file, last write wins; a real product uses a database.

def _load_shared() -> dict:
    try:
        with open(SHARED_FILE, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {"rev": 0, "bookings": {}, "calls": [], "overrides": {}}


shared = _load_shared()


def _save_shared() -> None:
    shared["rev"] += 1
    # Write a copy, then swap it in: a crash mid-write never leaves a half file.
    tmp = SHARED_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(shared, fh)
    os.replace(tmp, SHARED_FILE)


# Headers a tunnel or proxy adds: such a request only looks local.
_PROXY_HEADERS = ("X-Forwarded-For", "Forwarded", "CF-Connecting-IP", "X-Real-IP")


def _is_owner(request: web.Request) -> bool:
    # The owner is a browser that holds OWNER_KEY, or one on this laptop.
    key = request.headers.get("X-Owner-Key", "")
    if OWNER_KEY and key and hmac.compare_digest(key.encode(), OWNER_KEY.encode()):
        return True
    return request.remote in ("127.0.0.1", "::1") and not any(h in request.headers for h in _PROXY_HEADERS)


def _caller_view() -> dict:
    # Phones need to know which slots are taken, never who took them.
    return {
        "rev": shared["rev"],
        "overrides": shared["overrides"],
        "bookings": {
            biz: [{k: e.get(k) for k in ("date", "slots", "code", "service")} for e in entries]
            for biz, entries in shared["bookings"].items()
        },
        "calls": [],
    }


async def get_shared(request: web.Request) -> web.Response:
    return web.json_response(shared if _is_owner(request) else _caller_view())


async def post_shared(request: web.Request) -> web.Response:
    body = await request.json()
    kind = body.get("kind")
    biz = str(body.get("bizId", ""))[:40]
    if not biz:
        return web.json_response({"error": "bizId is required"}, status=400)
    if kind in ("clear", "overrides") and not _is_owner(request):
        return web.json_response({"error": "Only the owner's dashboard can do that."}, status=403)
    if kind == "book" and isinstance(body.get("entry"), dict):
        entries = shared["bookings"].setdefault(biz, [])
        if not any(e.get("code") == body["entry"].get("code") for e in entries):
            entries.append(body["entry"])
        del entries[:-500]  # keep the file small
    elif kind == "cancel":
        shared["bookings"][biz] = [e for e in shared["bookings"].get(biz, []) if e.get("code") != body.get("code")]
    elif kind == "clear":
        shared["bookings"].pop(biz, None)
        shared["calls"] = [c for c in shared["calls"] if c.get("bizId") != biz]
    elif kind == "call" and isinstance(body.get("record"), dict):
        rec = body["record"]
        shared["calls"] = [c for c in shared["calls"] if c.get("id") != rec.get("id")]
        shared["calls"].insert(0, rec)
        del shared["calls"][100:]
    elif kind == "overrides":
        if body.get("overrides"):
            shared["overrides"][biz] = body["overrides"]
        else:
            shared["overrides"].pop(biz, None)
    else:
        return web.json_response({"error": "Unknown kind."}, status=400)
    _save_shared()
    return web.json_response({"rev": shared["rev"]})


def _lan_ip() -> str:
    # Asks the OS which interface would route outward; no packet is sent.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


async def get_config(request: web.Request) -> web.Response:
    if LAN:
        lan = f"https://{_lan_ip()}:{LAN_PORT}"
    elif HOST != "127.0.0.1":
        lan = f"http://{_lan_ip()}:{PORT}"
    else:
        lan = ""
    return web.json_response({"public_url": PUBLIC_URL, "lan_url": lan})


async def serve_file(request: web.Request) -> web.Response:
    rel = request.match_info.get("path", "") or "index.html"
    full = os.path.normpath(os.path.join(FRONTEND, rel))
    if not full.startswith(FRONTEND + os.sep) or not os.path.isfile(full):
        return web.Response(text="Not found", status=404)
    ctype, _ = mimetypes.guess_type(full)
    with open(full, "rb") as fh:
        return web.Response(body=fh.read(), content_type=ctype or "application/octet-stream")


async def main() -> None:
    app = web.Application()
    app.router.add_post("/api/token", get_token)
    app.router.add_post("/api/summary", summarize)
    app.router.add_get("/api/shared", get_shared)
    app.router.add_post("/api/shared", post_shared)
    app.router.add_get("/api/config", get_config)
    app.router.add_get("/", serve_file)
    app.router.add_get("/{path:.*}", serve_file)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, HOST, PORT).start()
    print(f"Receptionist demo running at http://localhost:{PORT}  (Ctrl+C to stop)")
    if LAN:
        ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ctx.load_cert_chain(CERT_FILE, KEY_FILE)
        await web.TCPSite(runner, "0.0.0.0", LAN_PORT, ssl_context=ctx).start()
        print(f"Phones on your Wi-Fi: https://{_lan_ip()}:{LAN_PORT}  (tap Advanced > Proceed on the certificate warning)")
    if PUBLIC_URL:
        print(f"Phones (QR codes) will open {PUBLIC_URL}")
    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nStopped.")
