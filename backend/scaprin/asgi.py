import asyncio
import base64
import hmac
import itertools
import logging
import os
import secrets
import time
from collections import Counter as Counts
from hashlib import sha1
from http.cookies import SimpleCookie

import socketio
from asgiref.sync import sync_to_async
from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "scaprin.settings")
django_app = get_asgi_application()

from django.conf import settings
from django.contrib.auth import get_user
from django.contrib.sessions.backends.db import SessionStore
from django.db import close_old_connections
from django.http import HttpRequest
from django.utils import timezone

from .http import ApiError
from .models import Job
from .queue import ACTIVE, JOB_ID, job_role, purge_expired, station_receives

logger = logging.getLogger(__name__)
sio = socketio.AsyncServer(
    async_mode="asgi", async_handlers=False, cors_allowed_origins=settings.ORIGINS,
    transports=["websocket"], max_http_buffer_size=48_000,
)
connections = {}
pairs = {}
attempts = itertools.count(1)
limits = Counts()
limit_minute = 0


def authorize(session_key, job_id, secret):
    close_old_connections()
    try:
        job = Job.objects.select_related("counter").filter(pk=job_id).first()
        if job is None or job.status not in ACTIVE or not job.counter.is_open or job.expires <= timezone.now():
            raise ApiError(410, "Print request closed or expired.")
        request = HttpRequest()
        request.session = SessionStore(session_key=session_key)
        role = job_role(job, get_user(request), secret)
        if role == "shop" and station_receives(job.counter):
            raise ApiError(409, "Scaprin Print is receiving this file.")
        return "shop" if role == "station" else role
    finally:
        close_old_connections()


def ice_config():
    servers = [{"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]}]
    host, secret = os.getenv("TURN_HOST"), os.getenv("TURN_SECRET")
    if host and secret:
        username = f"{int(time.time()) + 7200}:{secrets.token_hex(8)}"
        credential = base64.b64encode(hmac.new(secret.encode(), username.encode(), sha1).digest()).decode()
        servers.append({
            "urls": [f"turn:{host}:3478?transport=udp", f"turn:{host}:3478?transport=tcp"],
            "username": username, "credential": credential,
        })
    return {"iceServers": servers, "iceTransportPolicy": "relay" if os.getenv("FORCE_TURN") == "true" else "all"}


@sio.event
async def connect(sid, environ, auth):
    if len(connections) >= 2000:
        return False
    cookies = SimpleCookie()
    cookies.load(environ.get("HTTP_COOKIE", ""))
    session = cookies.get(settings.SESSION_COOKIE_NAME)
    address = environ.get("REMOTE_ADDR", "")
    if settings.TRUST_PROXY:
        address = environ.get("HTTP_X_REAL_IP") or environ.get("HTTP_X_FORWARDED_FOR", address).split(",")[-1].strip()
    connections[sid] = (session.value if session else None, {}, address[:80])


def limited(address, kind, maximum):
    global limit_minute
    minute = int(time.monotonic() // 60)
    if minute != limit_minute:
        limits.clear()
        limit_minute = minute
    key = (address, kind)
    limits[key] += 1
    return limits[key] > maximum


async def leave(sid, job_id):
    connection = connections.get(sid)
    if connection is None:
        return
    binding = connection[1].pop(job_id, None)
    pair = pairs.get(job_id)
    if not binding or not pair:
        return
    role = binding[0]
    if pair.get(role) != sid:
        return
    del pair[role]
    pair.pop("attempt", None)
    other = pair.get("shop" if role == "customer" else "customer")
    if other:
        await sio.emit("print:peer-left", {"id": job_id}, to=other)
    else:
        pairs.pop(job_id, None)


@sio.on("print:join")
async def join(sid, data):
    session, jobs, address = connections[sid]
    if not isinstance(data, dict):
        return {"error": "Invalid print connection."}
    job_id, secret = data.get("id"), data.get("token", "")
    if not isinstance(job_id, str) or not JOB_ID.fullmatch(job_id) or not isinstance(secret, str) or len(secret) > 64:
        return {"error": "Invalid print connection."}
    if len(jobs) >= 20 and job_id not in jobs or limited(address, "join", 240):
        return {"error": "Too many active connections. Try again shortly."}
    try:
        role = await sync_to_async(authorize)(session, job_id, secret)
    except ApiError as error:
        return {"error": str(error)}
    if sid not in connections:
        return {"error": "Connection closed."}
    binding = jobs.get(job_id)
    if binding and binding[0] != role:
        return {"error": "This tab is already connected to this print request."}
    pair = pairs.setdefault(job_id, {})
    if role in pair:
        previous = pair[role]
        if previous == sid:
            return {"ok": True}
        previous_connection = connections.get(previous)
        if previous_connection and job_id in previous_connection[1]:
            previous_key, previous_jobs, _ = previous_connection
            try:
                await sync_to_async(authorize)(previous_key, job_id, previous_jobs[job_id][1])
            except ApiError:
                await leave(previous, job_id)
            else:
                return {"error": "This request is already connected in another tab."}
        pair = pairs.setdefault(job_id, {})
        if sid not in connections or role in pair:
            return {"error": "This request is already connected in another tab."}
    pair[role] = sid
    jobs[job_id] = (role, secret)
    if "shop" in pair and "customer" in pair:
        pair["attempt"] = next(attempts)
        config = ice_config()
        peers = [(side, pair[side]) for side in ("shop", "customer")]
        attempt = pair["attempt"]
        for side, peer in peers:
            await sio.emit("print:ready", {"id": job_id, "config": config, "attempt": attempt, "initiator": side == "customer"}, to=peer)
    return {"ok": True}


@sio.on("print:signal")
async def signal(sid, data):
    session, jobs, address = connections[sid]
    if not isinstance(data, dict) or not isinstance(data.get("id"), str) or limited(address, "signal", 1500):
        return
    job_id, kind, value = data["id"], data.get("kind"), data.get("value")
    binding, pair = jobs.get(job_id), pairs.get(job_id)
    if not binding or not pair or "attempt" not in pair or data.get("attempt") != pair["attempt"] or not isinstance(value, dict):
        return
    role, secret = binding
    if pair.get(role) != sid:
        return
    if kind == "candidate":
        candidate = value.get("candidate")
        if not isinstance(candidate, str) or len(candidate) > 4096:
            return
        value = {key: value[key] for key in ("candidate", "sdpMid", "sdpMLineIndex", "usernameFragment") if key in value}
    elif kind in ("offer", "answer"):
        if kind != ("offer" if role == "customer" else "answer") or value.get("type") != kind or not isinstance(value.get("sdp"), str) or not value["sdp"].startswith("v=0"):
            return
        value = {"type": kind, "sdp": value["sdp"]}
    else:
        return
    try:
        if await sync_to_async(authorize)(session, job_id, secret) != role:
            raise ApiError(403, "Permission changed.")
    except ApiError:
        await leave(sid, job_id)
        return
    other = pair.get("shop" if role == "customer" else "customer")
    if other and pair.get("attempt") == data["attempt"]:
        await sio.emit("print:signal", {"id": job_id, "attempt": data["attempt"], "kind": kind, "value": value}, to=other)


@sio.on("print:leave")
async def leave_event(sid, data):
    if isinstance(data, dict) and isinstance(data.get("id"), str):
        await leave(sid, data["id"])


@sio.event
async def disconnect(sid, reason):
    connection = connections.get(sid)
    if connection:
        for job_id in list(connection[1]):
            await leave(sid, job_id)
        connections.pop(sid, None)


async def cleanup():
    next_session_cleanup = 0
    while True:
        try:
            await sync_to_async(purge_expired)()
            if time.monotonic() >= next_session_cleanup:
                await sync_to_async(SessionStore.clear_expired)()
                next_session_cleanup = time.monotonic() + 3600
        except Exception:
            logger.exception("Queue cleanup failed")
        await asyncio.sleep(30)


async def startup():
    global cleanup_task
    cleanup_task = asyncio.create_task(cleanup())


async def shutdown():
    cleanup_task.cancel()
    await asyncio.gather(cleanup_task, return_exceptions=True)
    await sio.shutdown()


application = socketio.ASGIApp(sio, django_app, on_startup=startup, on_shutdown=shutdown)
