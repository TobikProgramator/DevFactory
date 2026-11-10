"""Activity events: persisted to Postgres and fanned out over Redis pub/sub to WebSockets.

Events are only ever emitted from code paths that performed the activity they describe.
"""
import json
import uuid
from typing import Any

from ..models import Event
from .db import session_scope
from .logging import get_logger
from .redis import get_redis

CHANNEL = "devfactory:events"
log = get_logger("events")


async def emit(type: str, message: str = "", *, project_id: uuid.UUID | str | None = None,
               agent_role: str | None = None, task_id: uuid.UUID | str | None = None,
               payload: dict[str, Any] | None = None, persist: bool = True) -> None:
    pid = uuid.UUID(str(project_id)) if project_id else None
    tid = uuid.UUID(str(task_id)) if task_id else None
    event = Event(id=uuid.uuid4(), project_id=pid, type=type, agent_role=agent_role, task_id=tid,
                  message=message[:2000], payload=payload or {})
    created = None
    if persist:
        try:
            async with session_scope() as db:
                db.add(event)
                await db.flush()
                await db.refresh(event)
                created = event.created_at.isoformat() if event.created_at else None
        except Exception as exc:  # the feed must never break the work it describes
            log.warning("event_persist_failed", type=type, error=str(exc))
    body = {"id": str(event.id), "type": type, "message": event.message, "project_id": str(pid) if pid else None,
            "agent_role": agent_role, "task_id": str(tid) if tid else None, "payload": payload or {},
            "created_at": created}
    try:
        await get_redis().publish(CHANNEL, json.dumps(body, default=str))
    except Exception as exc:
        log.warning("event_publish_failed", type=type, error=str(exc))
