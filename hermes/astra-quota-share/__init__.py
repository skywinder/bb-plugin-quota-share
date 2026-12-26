"""Hermes Agent plugin entry point."""

from functools import partial
from threading import Thread

from .telemetry import Reporter


def register(ctx):
    from hermes_cli.plugins import VALID_HOOKS
    from hermes_constants import get_hermes_home

    if "post_api_request" not in VALID_HOOKS:
        raise RuntimeError("Quota Share requires a Hermes Agent build with the post_api_request hook.")
    reporter = Reporter(home=get_hermes_home())
    ctx.register_hook("post_api_request", partial(reporter.capture, "main"))
    if "post_auxiliary_call" in VALID_HOOKS:
        ctx.register_hook("post_auxiliary_call", partial(reporter.capture, "auxiliary"))
    Thread(target=reporter.run, name="quota-share-upload", daemon=True).start()
