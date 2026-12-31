"""One in-memory Being session, bound to the launching Town client's pipes."""

import json
import os
import re
import sys
import threading
from contextlib import suppress
from pathlib import Path

from PySide6.QtCore import QIODevice, QMetaObject, QObject, QSaveFile, QStandardPaths, Qt, QTimer, Signal, Slot
from PySide6.QtWidgets import QApplication

from being_cu.config import (
    DEFAULTS, MODEL_CHOICES, PLAN_MODEL_CHOICES, UserError, being_asr_url, being_cua_url, validate_being_token,
)
from being_cu.engine import Engine
from being_cu.shells.bar import BarBridge
from surface import Theme, TownOverlay


def pipes():
    source, sink = 0, 1
    if sys.platform == "win32":
        # OpenBLAS inspects stdin during DLL initialization. Load it before the
        # blocking listener starts, keeping the volume fallback if NumPy is unavailable.
        with suppress(ImportError, OSError):
            import numpy

        # Windowed PyInstaller may have no Python stdio, even with inherited pipes.
        import _winapi
        import msvcrt

        if sys.stdin is None:
            source = msvcrt.open_osfhandle(_winapi.GetStdHandle(_winapi.STD_INPUT_HANDLE), os.O_BINARY)
        if sys.stdout is None:
            sink = msvcrt.open_osfhandle(_winapi.GetStdHandle(_winapi.STD_OUTPUT_HANDLE), os.O_BINARY | os.O_WRONLY)
        else:
            msvcrt.setmode(sink, os.O_BINARY)
    return os.fdopen(source, "rb", closefd=False), sink


def read_login(reader):
    line = reader.readline(4096)
    if not line.endswith(b"\n"):
        raise ValueError
    data = json.loads(line)
    if not isinstance(data, dict):
        raise ValueError
    heart_env = data.pop("heartEnv", "pre")
    if heart_env not in ("pre", "cn") or data.keys() != {"being", "token", "controlScope", "theme"}:
        raise ValueError
    being, scope = data["being"], data["controlScope"]
    if not isinstance(being, str) or being != being.strip():
        raise ValueError
    if not isinstance(scope, str) or not re.fullmatch(r"[0-9a-f]{64}", scope):
        raise ValueError
    token = validate_being_token(data["token"])
    settings = dict(DEFAULTS, heart_env=heart_env, fast_url=being_cua_url(being), fast_key=token,
                    asr_url=being_asr_url(being), asr_key=token)
    return being, scope, settings, Theme(data["theme"])


MODELS = {"model": MODEL_CHOICES, "plan_model": PLAN_MODEL_CHOICES}


class DesktopControl:
    """Keep scoped model choices separate from the host's empty permission marker."""

    def __init__(self, directory, scope, host=None):
        self.path = Path(directory) / f"control-{scope}.enabled"
        self.models = Path(directory) / f"models-{scope}.json"
        self.host = host
        self.permission_error = ""

    def check_access(self):
        # Engine.start runs before the bar is visible. Show any missing grants in the dialog.
        self.permission_error = ""
        try:
            self.host.call("check")
        except UserError as exc:
            self.permission_error = str(exc)

    def load(self):
        try:
            saved = json.loads(self.models.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            saved = {}
        return dict(control_enabled=self.path.is_file(), **{
            key: saved[key] if isinstance(saved, dict) and saved.get(key) in choices else DEFAULTS[key]
            for key, choices in MODELS.items()
        })

    def _write_models(self, models):
        file = QSaveFile(str(self.models))
        body = json.dumps(models).encode()
        if not file.open(QIODevice.WriteOnly) or file.write(body) != len(body) or not file.commit():
            raise OSError(file.errorString())

    def save(self, data, previous):
        enabled = data["control_enabled"]
        models = {key: data[key] for key in MODELS}
        if any(models[key] not in choices for key, choices in MODELS.items()):
            raise UserError("请选择可用的模型。")
        prior = {key: previous[key] for key in MODELS}
        toggle = enabled != previous["control_enabled"]
        # Saving unchanged settings retries a missing grant. A model-only edit must not prompt.
        retry = enabled and models == prior and bool(self.permission_error)
        if self.host and (toggle or retry):
            if enabled:
                self.host.call("authorize")
            else:
                self.host.disarm()
        if enabled or models != prior:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if models != prior:
            self._write_models(models)
        if toggle:
            try:
                if enabled:
                    self.path.touch(mode=0o600)
                else:
                    self.path.unlink(missing_ok=True)
            except OSError:
                if models != prior:
                    self._write_models(prior)
                raise
        if toggle or retry:
            self.permission_error = ""
        return dict(previous, control_enabled=enabled, **models)


class TownBridge(BarBridge):
    def __init__(self, being, control, settings, theme):
        options = control.load() if control else {k: DEFAULTS[k] for k in ("control_enabled", *MODELS)}
        engine = Engine(control, dict(settings, **options), auto_voice=False)
        panel = TownOverlay(being, options, theme, MODELS, lambda: control.permission_error if control else "")
        if control and control.host:
            engine.runtime.device.desktop.connect(control.host)
            control.host.start(engine.stop, lambda: QMetaObject.invokeMethod(panel, "finish_session", Qt.QueuedConnection))
        super().__init__(panel, control, engine.settings, engine=engine)

    @Slot(dict)
    def save(self, data):
        # Only publish the switch after input preparation and persistence both succeeded.
        try:
            self.engine.save_settings(data)
        except OSError:
            self.panel.error.setText("保存失败，请重试")
        except UserError as exc:
            self.panel.error.setText(str(exc))
        else:
            self.panel.set_settings({k: self.engine.settings[k] for k in ("control_enabled", *MODELS)})
            self.panel.settings_window.accept()


def summary(text, limit, fallback):
    # Use just the opening sentence. Never concatenate later lines or step lists.
    line = text.strip().splitlines()
    first = " ".join(line[0].split()) if line else ""
    first = re.split(r"(?<=[。！？!?])|(?<=\.)\s|[；;]|(?:执行|操作)?(?:步骤|过程|日志|思考)[:：]"
                     r"|<think|```", first, maxsplit=1, flags=re.I)[0].strip()
    if not first or re.match(r"[-*•#]|\d+[.、)]|第[一二三四五六七八九十\d]+步|step\s*\d", first, re.I):
        return fallback
    return first if len(first) <= limit else first[:limit - 1].rstrip() + "…"


class Channel(QObject):
    focus_requested = Signal()
    theme_changed = Signal(object)
    disconnected = Signal()

    def __init__(self, app, bridge, reader, sink):
        panel = bridge.panel
        super().__init__(panel)
        self.panel = panel
        self.engine = bridge.engine
        self.reader = reader
        self.sink = sink
        self.focus_requested.connect(self.focus)
        panel.settings_window.finished.connect(self.focus)
        self.theme_changed.connect(panel.apply_theme)
        self.disconnected.connect(panel.finish_session if sys.platform == "darwin" else app.quit)
        bridge.engine_event.connect(self.record)

    @Slot()
    def focus(self):
        panel = self.panel
        window = next(w for w in (panel.settings_window, panel.intervention, panel) if w.isVisible())
        window.raise_()
        window.activateWindow()
        if window is panel and panel.entry.isVisible():
            panel.entry.setFocus()

    def send(self, line):
        try:
            os.write(self.sink, (line + "\n").encode("utf-8", "replace"))
        except OSError:
            self.disconnected.emit()

    @Slot(dict)
    def record(self, message):
        if message["type"] == "takeover":
            event = {"type": "task", "goal": summary(message["goal"], 160, "桌面任务")}
        elif message["type"] == "message" and message["role"] == "summary":
            event = {"type": "done", "result": summary(message["text"], 240, "任务已完成。")}
        else:
            return
        self.send(json.dumps(event, ensure_ascii=False))

    def ready(self):
        if not self.engine.settings["control_enabled"] or self.engine.preferences.permission_error:
            self.panel.show_settings()
        self.focus()
        self.send("ready")
        threading.Thread(target=self.listen, daemon=True).start()

    def listen(self):
        try:
            while line := self.reader.readline(512):
                if line == b"focus\n":
                    self.focus_requested.emit()
                else:
                    message = json.loads(line)
                    if not isinstance(message, dict) or message.keys() != {"theme"}:
                        break
                    self.theme_changed.emit(Theme(message["theme"]))
        except (OSError, ValueError):
            pass
        self.engine.stop()
        self.disconnected.emit()


def main():
    smoke = sys.argv[1:] == ["--smoke-test"]
    if not smoke and sys.argv[1:] != ["--town-session"]:
        return 2
    host = None
    if smoke and sys.platform == "darwin":
        from being_cu.__main__ import _macos_smoke_preflight
        _macos_smoke_preflight()
    if not smoke and sys.platform == "darwin":
        import socket
        from mac_desktop import MacHost
        try:
            host = MacHost(socket.socket(fileno=3))
        except OSError:
            return 2
    if not smoke:
        try:
            reader, sink = pipes()
            being, scope, settings, theme = read_login(reader)
            os.write(sink, b"starting-qt\n")
        except (OSError, ValueError, UserError):
            return 2
    app = QApplication([])
    app.setApplicationName("beingdive")
    app.setQuitOnLastWindowClosed(False)
    if smoke:
        # The runtime falls back to volume detection on missing assets. Catch packaging errors here.
        from being_cu.vad import SileroVAD
        if not 0 <= SileroVAD().probability(bytes(1024)) < 0.1:
            return 1
        being, control, settings = "demo", None, DEFAULTS.copy()
        theme = Theme({"preset": "light", "ink": "#191919", "surface": "#fafafa", "accent": "#656ad9"})
    else:
        os.write(sink, b"starting-engine\n")
        # Keep the original profile directory for grants, model choices and diagnostics.
        preferences = (Path.home() / "Library/Preferences" if host else
                       Path(QStandardPaths.writableLocation(QStandardPaths.AppConfigLocation)).parent)
        control = DesktopControl(preferences / "being-skydive", scope, host)

    bridge = TownBridge(being, control, settings, theme)
    app.aboutToQuit.connect(bridge.shutdown)
    if host:
        app.aboutToQuit.connect(host.close)
    if not smoke:
        os.write(sink, b"showing-window\n")
    bridge.panel.show()
    if smoke:
        bridge.panel.show_settings()
        QTimer.singleShot(250, bridge.panel.finish_session)
    else:
        channel = Channel(app, bridge, reader, sink)
        QTimer.singleShot(0, channel.ready)
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
