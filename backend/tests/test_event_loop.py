"""Event-loop error handling: Windows socket resets are not reported as errors, everything else still is."""

from __future__ import annotations

import asyncio

from app.main import quiet_connection_resets


def test_connection_reset_in_connection_lost_is_quiet_but_other_errors_pass_through() -> None:
    loop = asyncio.new_event_loop()
    seen: list[dict[str, object]] = []
    loop.set_exception_handler(lambda _lp, ctx: seen.append(ctx))
    try:
        quiet_connection_resets(loop)
        handler = loop.get_exception_handler()
        assert handler is not None
        handler(
            loop,
            {
                "message": "Exception in callback _ProactorBasePipeTransport._call_connection_lost(None)",
                "exception": ConnectionResetError(10054, "forcibly closed"),
            },
        )
        assert seen == []  # swallowed (debug log only)

        other = {"message": "Task exception was never retrieved", "exception": RuntimeError("real bug")}
        handler(loop, other)
        reset_elsewhere = {
            "message": "Exception in callback something_else",
            "exception": ConnectionResetError(),
        }
        handler(loop, reset_elsewhere)
        assert seen == [other, reset_elsewhere]  # real problems still reach the previous handler
    finally:
        loop.close()
