"""Opt-in provider runners for isolated acceptance. Never installed by the app factory."""

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from hashlib import sha256
from typing import Protocol
from uuid import UUID

import httpx

from .config import ProviderSettings
from .controls import OPERATION_ID
from .reliability import ProviderExecutor, ProviderFailure, ProviderObservation, ProviderResult


class Cursor(Protocol):
    async def fetchone(self) -> tuple[object, ...] | None: ...


class Connection(Protocol):
    async def execute(self, query: str, params: tuple[object, ...], /) -> Cursor: ...


class _ReservedExecutor(ProviderExecutor):
    """One committed reservation per server-issued operation across all worker instances."""

    def __init__(
        self,
        connect: Callable[[], AbstractAsyncContextManager[Connection]],
        current: Callable[[str], Awaitable[bool]],
    ) -> None:
        super().__init__()
        self._connect = connect
        self._current = current

    def _target(self, settings: ProviderSettings) -> str | None:
        raise NotImplementedError

    async def _query(self, statement: str, *params: object) -> object:
        # The factory must commit on context exit, before dispatch, never around HTTP.
        async with asyncio.timeout(2):
            async with self._connect() as connection:
                row = await (await connection.execute(statement, params)).fetchone()
            return row[0] if row else None

    async def _allowed(self, operation: str) -> bool:
        async with asyncio.timeout(2):
            return await self._current(operation) is True

    async def execute[T](
        self,
        settings: ProviderSettings,
        request: Callable[[], Awaitable[httpx.Response]],
        validate: Callable[[httpx.Response], T],
        *,
        replay_safe: bool = False,
        billable_operation_id: str | None = None,
    ) -> ProviderResult[T]:
        denied = ProviderResult(None, ProviderObservation(
            "unavailable", failure=ProviderFailure("request_rejected"),
        ))
        operation = billable_operation_id
        target = self._target(settings)
        if (not target or not settings.model_id
                or replay_safe or not operation or not OPERATION_ID.fullmatch(operation)):
            return denied

        ticket = None
        responded = False

        async def admitted() -> httpx.Response:
            nonlocal ticket, responded
            if not await self._allowed(operation):
                raise _Denied
            ticket = await self._query(
                "select safemove_provider.reserve(%s,%s,%s,%s)",
                sha256(operation.encode()).digest(), settings.provider, target, settings.model_id,
            )
            if not isinstance(ticket, UUID):
                raise _Denied
            if (not await self._allowed(operation) or
                    await self._query("select safemove_provider.permitted(%s)", ticket) is not True):
                await self._query("select safemove_provider.finish(%s)", ticket)
                raise _Denied
            response = await request()
            responded = True
            return response

        try:
            result = await super().execute(settings, admitted, validate, billable_operation_id=operation)
            if responded:
                current = await self._allowed(operation)
                if await self._query("select safemove_provider.finish(%s)", ticket) is not True or not current:
                    return denied
            return result
        except Exception:
            # No database or authority diagnostics in operator logs or browser fallbacks.
            # CancelledError propagates. Unknown outcomes require manual reconciliation.
            return denied


class ReservedAdaptionExecutor(_ReservedExecutor):
    def _target(self, settings: ProviderSettings) -> str | None:
        return settings.organization_id if settings.provider == "adaption" else None


class ReservedVoiceExecutor(_ReservedExecutor):
    """Require both the current assessment and the operation's explicit voice grant."""

    requires_voice_revision = True

    def __init__(
        self,
        connect: Callable[[], AbstractAsyncContextManager[Connection]],
        current: Callable[[str], Awaitable[bool]],
        voice_consent: Callable[[str], Awaitable[bool]],
    ) -> None:
        super().__init__(connect, current)
        self._voice_consent = voice_consent

    def _target(self, settings: ProviderSettings) -> str | None:
        return settings.voice_id if settings.provider == "elevenlabs" else None

    async def _allowed(self, operation: str) -> bool:
        async with asyncio.timeout(2):
            return await self._current(operation) is True and await self._voice_consent(operation) is True


class _Denied(Exception):
    pass
