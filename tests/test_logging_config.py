import importlib

import structlog

import core.logging as log_config


def test_get_logger_returns_bound_logger():
    log_config.configure_logging()
    logger = log_config.get_logger("test")
    assert hasattr(logger, "info")
    # structlog bound logger renders without raising
    logger.info("hello", key="value")


def test_configure_is_idempotent():
    log_config.configure_logging()
    log_config.configure_logging()
    assert structlog.is_configured()


def test_sentry_not_initialized_without_dsn(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    import sentry_sdk

    sentry_sdk.init(dsn="")
    importlib.reload(log_config)
    log_config.configure_logging()
    # No DSN => Sentry client has no DSN configured
    assert sentry_sdk.get_client().dsn is None


def test_sentry_initialized_with_dsn(monkeypatch):
    monkeypatch.setenv("SENTRY_DSN", "https://public@example.glitchtip.test/1")
    import sentry_sdk

    importlib.reload(log_config)
    log_config.configure_logging()

    assert sentry_sdk.get_client().dsn is not None
    # cleanup for other tests
    sentry_sdk.init(dsn="")
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    importlib.reload(log_config)
