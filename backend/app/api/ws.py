"""Live event stream. Authenticated by the session cookie; origin-checked; fed by Redis pub/sub."""
import asyncio
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..core.config import get_settings
from ..core.db import session_scope
from ..core.events import CHANNEL
from ..core.logging import get_logger
from ..core.redis import get_redis
from .deps import SESSION_COOKIE, lookup_session

router = APIRouter()
log = get_logger("ws")


@router.websocket("/ws")
async def events_socket(ws: WebSocket) -> None:
    origin = ws.headers.get("origin")
    allowed = {get_settings().frontend_origin, get_settings().frontend_origin.replace("localhost", "127.0.0.1")}
    if origin and origin not in allowed:
        await ws.close(code=4403)
        return
    async with session_scope() as db:
        if await lookup_session(db, ws.cookies.get(SESSION_COOKIE)) is None:
            await ws.close(code=4401)
            return
    await ws.accept()
    project_filter = ws.query_params.get("project_id")
    pubsub = get_redis().pubsub()
    await pubsub.subscribe(CHANNEL)

    async def pump() -> None:
        async for msg in pubsub.listen():
            if msg.get("type") != "message":
                continue
            if project_filter:
                try:
                    if json.loads(msg["data"]).get("project_id") != project_filter:
                        continue
                except json.JSONDecodeError:
                    continue
            await ws.send_text(msg["data"])

    sender = asyncio.create_task(pump())
    try:
        while True:
            await ws.receive_text()  # client pings; also detects disconnects
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.info("ws_closed", error=repr(exc))
    finally:
        sender.cancel()
        try:
            await pubsub.unsubscribe(CHANNEL)
            await pubsub.aclose()
        except Exception:
            pass
