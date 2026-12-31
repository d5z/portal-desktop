"""Exercise the staged Town adapter against the pinned engine without a desktop or gateway."""

import asyncio
import base64
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, Mock, call, patch

from PySide6.QtCore import Qt
from PySide6.QtGui import QFontDatabase
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QLabel, QLineEdit, QPushButton

sys.path.insert(0, str(Path.cwd()))
from being_cu import voice
from being_cu.asr import Transcriber, _recent_context
from being_cu.brain import Run
from being_cu.config import UserError
from being_cu.desktop import Rejected
from being_cu.diagnostics import task_trace, trace
from being_cu.runtime import Conversation, Devices
from being_cu.wire import Wire
from parent import Channel, DesktopControl, TownBridge, pipes, read_login
# Include upstream's Pillow and Windows blocked-stdin regressions in this suite.
from tests.test_repetition import VisualDiffTests


def login_frame(**fields):
    frame = {"being": "fixture", "token": "fixture-session-token", "controlScope": "a" * 64, **fields}
    frame["theme"] = {"preset": "light", "surface": "#FAFAFA", "ink": "#191919", "accent": "#656AD9"}
    return (json.dumps(frame) + "\n").encode()


def probe_open_pipe():
    """Run in a fresh process so an earlier test cannot pre-load the native libraries."""
    from being_cu.repetition import images_visually_same
    from being_cu.vad import SileroVAD

    reader, sink = pipes()
    being, _, settings, theme = read_login(reader)
    app = QApplication([])
    bridge = TownBridge(being, None, settings, theme)
    app.aboutToQuit.connect(bridge.shutdown)
    bridge.panel.show()
    channel = Channel(app, bridge, reader, sink)
    waiting = threading.Event()
    read = reader.readline

    def readline(limit):
        waiting.set()
        return read(limit)

    reader.readline = readline
    channel.ready()
    assert waiting.wait(3)
    if sys.platform == "win32":
        assert "numpy" in sys.modules
    with ThreadPoolExecutor(1) as worker:
        before = VisualDiffTests._jpeg(quality=85)
        after = VisualDiffTests._jpeg(quality=80)
        assert before != after and worker.submit(images_visually_same, before, after).result()
        vad = worker.submit(SileroVAD).result()
        assert 0 <= vad.probability(bytes(1024)) < 0.1
    channel.send("checked")
    return app.exec()


class NativeSession(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Qt's Windows offscreen backend uses FreeType instead of the native font database.
        if sys.platform == "win32" and os.environ.get("QT_QPA_PLATFORM") == "offscreen":
            os.environ["QT_QPA_FONTDIR"] = str(Path(os.environ["WINDIR"]) / "Fonts")
        cls.app = QApplication([])
        cls.app.setQuitOnLastWindowClosed(False)

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.login = login_frame()
        self.being, scope, self.settings, self.theme = read_login(io.BytesIO(self.login))
        self.host = Mock() if sys.platform == "darwin" else None
        self.control = DesktopControl(directory, scope, self.host)
        self.enterContext(patch.object(Devices, "prepare_input"))
        self.enterContext(patch("being_cu.engine.validate_desktop_access"))
        self.listen = self.enterContext(patch("being_cu.voice.listen"))

    def test_first_capture_and_voice_with_open_session_pipe(self):
        # communicate() closes stdin, which would mask a Windows loader deadlock.
        with subprocess.Popen([sys.executable, "-I", __file__, "--probe-open-pipe"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            timeout = threading.Timer(30, child.kill)
            timeout.start()
            try:
                child.stdin.write(self.login)
                child.stdin.flush()
                self.assertEqual(child.stdout.readline(), b"ready\n")
                self.assertEqual(child.stdout.readline(), b"checked\n")
                child.stdin.close()
                self.assertEqual(child.wait(), 0)
            finally:
                timeout.cancel()

    @contextmanager
    def session(self, control):
        bridge = TownBridge(self.being, control, self.settings, self.theme)
        try:
            bridge.panel.show()
            yield bridge
        finally:
            bridge.shutdown()
            bridge.panel.hide()
            bridge.panel.deleteLater()
            self.app.processEvents()

    def test_permission_dialog_fits_at_screen_edges(self):
        self.assertTrue(QFontDatabase.families(), "Layout checks require installed fonts")
        with self.session(self.control) as bridge:
            panel = bridge.panel
            dialog = panel.settings_window
            self.assertEqual(panel.windowTitle(), "beingdive")
            self.assertEqual(panel.quit.accessibleName(), "退出 beingdive")
            self.assertEqual(dialog.windowTitle(), "beingdive · 连接与权限")
            area = panel.screen().availableGeometry()
            for width, y in ((408, area.top() + 8), (304, area.bottom() - panel.height() - 8)):
                panel.move(area.right() - panel.width() - 8, y)
                dialog.setFixedWidth(width)
                panel.gear.click()
                self.assertEqual(dialog.windowType(), Qt.Tool)
                self.assertTrue(dialog.isModal())
                for message in ("", "键盘初始化失败，请检查输入法和输入权限后重新保存设置。"):
                    panel.error.setText(message)
                    self.app.processEvents()
                    dialog.layout().activate()
                    self.assertTrue(area.contains(dialog.frameGeometry()))
                    self.assertFalse(dialog.frameGeometry().intersects(panel.frameGeometry()))
                    bounds = dialog.layout().contentsRect()
                    for label in dialog.findChildren(QLabel):
                        if label.text():
                            self.assertTrue(bounds.contains(label.geometry()))
                            self.assertGreaterEqual(label.height(), label.heightForWidth(label.width()))
                    for button in dialog.findChildren(QPushButton):
                        self.assertTrue(bounds.contains(button.geometry()))
                        self.assertGreaterEqual(button.height(), button.sizeHint().height())
                    for combo in panel.models.values():
                        self.assertTrue(bounds.contains(combo.geometry()))
                        self.assertGreaterEqual(combo.width(), combo.fontMetrics().horizontalAdvance("deepseek-v4.1-flash") + 24)
                dialog.reject()

    def test_terra_is_unavailable_and_only_affected_choices_fall_back(self):
        terra = "gpt-6.1-terra"
        grpo, qwen, deepseek = "qwen4-cua-grpo", "qwen4-35b-a3b", "deepseek-v4.1-flash"
        for model, plan, expected in (
            (terra, terra, {"model": grpo, "plan_model": qwen}),
            (terra, deepseek, {"model": grpo, "plan_model": deepseek}),
            (deepseek, terra, {"model": deepseek, "plan_model": qwen}),
        ):
            self.control.models.write_text(json.dumps({"model": model, "plan_model": plan}))
            with self.subTest(model=model, plan=plan), self.session(self.control) as bridge:
                bridge.panel.gear.click()
                for key, value in expected.items():
                    combo = bridge.panel.models[key]
                    self.assertEqual(combo.findText(terra), -1)
                    self.assertEqual(combo.currentText(), value)
                    with self.assertRaises(UserError):
                        bridge.engine.save_settings({key: terra})
                    self.assertEqual(bridge.settings[key], value)
                bridge.panel.settings_window.reject()

    def test_model_choices_are_scoped_and_do_not_authorize_control(self):
        self.assertEqual((self.settings["model"], self.settings["plan_model"]), ("qwen4-cua-grpo", "qwen4-35b-a3b"))
        # The previous defaults are still valid saved choices.
        changed = {"model": "qwen4-35b-a3b", "plan_model": "deepseek-v4.1-flash"}
        with self.session(self.control) as bridge:
            panel = bridge.panel
            panel.gear.click()
            for key, combo in panel.models.items():
                self.assertEqual(combo.currentText(), self.settings[key])
                self.assertGreaterEqual(combo.findText("qwen4-cua-grpo"), 0)
                combo.setCurrentText(changed[key])
            panel.settings_window.reject()
            panel.gear.click()
            self.assertEqual(panel.models["model"].currentText(), self.settings["model"])
            panel.models["plan_model"].setCurrentText(changed["plan_model"])
            save = panel.settings_window.findChild(QPushButton, "save")
            save.click()
            self.assertFalse(self.control.path.exists())
            self.assertEqual(bridge.settings["model"], self.settings["model"])
            self.assertEqual(bridge.settings["plan_model"], changed["plan_model"])
            if self.host:
                self.host.call.assert_not_called()
            panel.gear.click()
            panel.models["model"].setCurrentText(changed["model"])
            panel.allow.click()
            with patch.object(Path, "touch", side_effect=OSError):
                save.click()
            self.assertTrue(panel.settings_window.isVisible())
            self.assertEqual(self.control.load()["model"], self.settings["model"])
            self.assertFalse(self.control.path.exists())
            save.click()
            self.assertEqual(bridge.settings["fast_key"], self.settings["fast_key"])
            self.assertEqual(bridge.settings["heart_env"], self.settings["heart_env"])
            self.assertEqual(json.loads(self.control.models.read_text()), changed)
        with self.session(self.control) as bridge:
            self.assertTrue(bridge.settings["control_enabled"])
            for key, value in changed.items():
                self.assertEqual(bridge.settings[key], value)
        with self.session(DesktopControl(self.control.path.parent, "b" * 64)) as bridge:
            self.assertEqual(bridge.settings["model"], self.settings["model"])
        self.control.models.write_text('{"model":"invalid","fast_url":"https://example.org","fast_key":"x"}')
        with self.session(self.control) as bridge:
            self.assertEqual(bridge.settings["model"], self.settings["model"])
            self.assertEqual(bridge.settings["fast_key"], self.settings["fast_key"])
            self.assertEqual(bridge.settings["fast_url"], self.settings["fast_url"])

    def launch_bar(self, bridge):
        output = self.enterContext(tempfile.TemporaryFile())
        channel = Channel(self.app, bridge, None, output.fileno())
        channel.listen = Mock()
        channel.ready()
        self.app.processEvents()
        output.seek(0)
        self.assertEqual(output.read(), b"ready\n")
        return channel

    def test_permission_and_login(self):
        with self.session(self.control) as bridge:
            channel = self.launch_bar(bridge)
            self.assertFalse(bridge.engine.auto_voice)
            self.assertEqual(bridge.runtime.device.desktop.resolution, "high")
            self.listen.assert_not_called()
            panel = bridge.panel
            dialog = panel.settings_window
            self.assertTrue(dialog.isVisible())
            self.assertFalse(dialog.findChildren(QLineEdit))
            self.assertFalse(panel.allow.isChecked())
            QTest.mouseClick(panel.allow, Qt.LeftButton)
            self.assertTrue(panel.allow.isChecked())
            dialog.reject()
            self.app.processEvents()
            self.assertTrue(panel.entry.hasFocus())
            channel.focus()
            self.assertFalse(dialog.isVisible())
            self.assertFalse(self.control.path.exists())
            if self.host:
                self.host.call.assert_not_called()
            panel.gear.click()
            self.assertFalse(panel.allow.isChecked())
            panel.allow.click()
            save = dialog.findChild(QPushButton, "save")
            with patch.object(self.control, "save", side_effect=OSError):
                save.click()
            self.assertTrue(dialog.isVisible())
            self.assertTrue(panel.error.text())
            self.assertFalse(bridge.settings["control_enabled"])
            save.click()
            self.assertFalse(dialog.isVisible())
            self.app.processEvents()
            self.assertTrue(panel.entry.hasFocus())
            self.assertTrue(bridge.settings["control_enabled"])
            self.assertEqual(self.control.path.read_bytes(), b"")
            self.assertEqual(bridge.trace_dir, self.control.path.parent / "diagnostics")
            self.assertNotIn("fast_key", panel._settings)
            self.assertNotIn("asr_key", panel._settings)
            for service in ("fast", "asr"):
                self.assertEqual(bridge.settings[service + "_key"], "fixture-session-token")
                self.assertEqual(bridge.settings[service + "_url"], self.settings[service + "_url"])

        with self.session(DesktopControl(self.control.path.parent, "b" * 64)) as bridge:
            self.launch_bar(bridge)
            self.assertTrue(bridge.panel.settings_window.isVisible())
            self.assertFalse(bridge.settings["control_enabled"])
        with self.session(self.control) as bridge:
            self.launch_bar(bridge)
            self.assertFalse(bridge.panel.settings_window.isVisible())
            bridge.panel.gear.click()
            self.assertTrue(bridge.panel.allow.isChecked())
            bridge.panel.allow.click()
            bridge.panel.settings_window.findChild(QPushButton, "save").click()
            self.assertFalse(bridge.settings["control_enabled"])
            self.assertFalse(self.control.path.exists())

    @unittest.skipUnless(sys.platform == "darwin", "Being owns macOS device permissions")
    def test_missing_mac_permissions_open_settings_and_retry_on_save(self):
        self.control.path.touch()
        missing = "请在「系统设置 → 隐私与安全性」中为 Being 开启屏幕录制、输入监控，然后重新打开 Being。"
        self.host.call.side_effect = UserError(missing)
        with self.session(self.control) as bridge:
            self.launch_bar(bridge)
            panel = bridge.panel
            self.host.call.assert_called_once_with("check")
            self.assertTrue(panel.settings_window.isVisible())
            self.assertTrue(panel.allow.isChecked())
            self.assertEqual(panel.error.text(), missing)
            self.assertFalse(panel.notice.isVisible())
            save = panel.settings_window.findChild(QPushButton, "save")
            panel.settings_window.reject()
            panel.gear.click()
            self.assertEqual(panel.error.text(), missing)
            model = "deepseek-v4.1-flash"
            panel.models["model"].setCurrentText(model)
            save.click()
            self.host.call.assert_called_once_with("check")
            self.assertFalse(panel.settings_window.isVisible())
            self.assertEqual(self.control.load()["model"], model)
            self.assertEqual(bridge.settings["model"], model)
            panel.gear.click()
            self.assertTrue(panel.allow.isChecked())
            self.assertEqual(panel.error.text(), missing)
            save.click()
            self.host.call.assert_called_with("authorize")
            self.assertTrue(panel.settings_window.isVisible())
            self.assertTrue(self.control.path.is_file())
            self.host.call.side_effect = None
            save.click()
            self.assertFalse(panel.settings_window.isVisible())
            self.host.reset_mock()
            panel.gear.click()
            self.assertFalse(panel.error.text())
            save.click()
            self.host.call.assert_not_called()

    @unittest.skipUnless(sys.platform == "darwin", "Being owns macOS device permissions")
    def test_being_permission_requested_only_when_saving(self):
        with self.session(self.control) as bridge:
            self.host.call.assert_not_called()
            panel = bridge.panel
            panel.gear.click()
            panel.allow.click()
            save = panel.settings_window.findChild(QPushButton, "save")
            self.host.call.side_effect = UserError("请先为 Being 开启辅助功能。")
            save.click()
            self.host.call.assert_called_once_with("authorize")
            self.assertEqual(panel.error.text(), "请先为 Being 开启辅助功能。")
            self.assertFalse(self.control.path.exists())
            self.assertFalse(bridge.settings["control_enabled"])
            self.host.call.side_effect = None
            save.click()
        self.host.reset_mock()
        with self.session(self.control) as bridge:
            self.host.call.assert_called_once_with("check")
            self.assertTrue(bridge.settings["control_enabled"])

    def test_talk_and_type_are_separate_inputs(self):
        async def recognize(asr, emit, submit, **kwargs):
            context.extend(_recent_context(asr.context))
            emit("voice", True)
            emit("level", .6)
            submit("整理本月报表", True)
            await asyncio.Event().wait()

        def wait_for(condition):
            for _ in range(200):
                if condition():
                    return
                QTest.qWait(10)
            self.fail("Timed out waiting for beingdive input")

        context = []
        self.listen.side_effect = recognize
        self.enterContext(patch.object(Devices, "__call__"))
        request = self.enterContext(patch.object(Conversation, "_request"))
        with self.session(self.control) as bridge, tempfile.TemporaryFile() as output:
            panel = bridge.panel
            channel = Channel(self.app, bridge, None, output.fileno())
            channel.focus()
            self.app.processEvents()
            area = panel.screen().availableGeometry()
            self.assertLessEqual(abs(panel.frameGeometry().center().x() - area.center().x()), 1)
            self.assertLess(panel.y() - area.top(), 16)
            self.assertTrue(panel.quit.isVisible())
            self.assertTrue(panel.entry.isVisible())
            self.assertFalse(panel.transcript.isVisible())
            self.listen.assert_not_called()
            wait_for(lambda: bridge.runtime.chat is not None)
            bridge.runtime.chat.history.append({"role": "assistant", "text": "请确认报表月份"})
            panel.entry.setText("按地区分组")
            panel.entry.setCursorPosition(2)
            QTest.mouseClick(panel.mode, Qt.LeftButton)
            wait_for(lambda: panel.transcript.isVisible() and request.await_count == 1)
            self.assertEqual(context, ["请确认报表月份"])
            self.assertTrue(panel.entry.isVisible() and panel.send.isEnabled())
            self.assertEqual(panel.entry.text(), "按地区分组")
            self.assertEqual(panel.entry.cursorPosition(), 2)
            self.assertGreater(panel.transcript.y(), panel.entry.geometry().bottom())
            self.assertEqual(panel.transcript.toPlainText(), "整理本月报表")
            QTest.keyClick(panel.entry, Qt.Key_Return)
            wait_for(lambda: request.await_count == 2 and not panel.transcript.isVisible())
            self.assertTrue(panel._voice)
            self.assertEqual(panel.entry.text(), "")
            self.assertEqual(request.await_args_list, [call("整理本月报表", True), call("按地区分组", False)])
            self.assertEqual(output.tell(), 0)
            panel.entry.setText("未发送的草稿")
            panel.mode.click()
            wait_for(lambda: bridge.runtime.chat.mic is None)
            self.assertFalse(panel._voice)
            self.assertTrue(panel.gear.isVisible())
            self.assertEqual(panel.entry.text(), "未发送的草稿")

    def test_voice_error_leaves_draft_editable(self):
        with self.session(self.control) as bridge:
            panel = bridge.panel
            panel.entry.setText("继续编辑")
            panel.voice_state(True)
            panel.message("system", "无法打开麦克风。")
            panel.voice_state(False)
            self.assertTrue(panel.notice.isVisible())
            self.assertTrue(panel.entry.isVisible() and panel.entry.isEnabled())
            self.assertEqual(panel.entry.text(), "继续编辑")
            self.assertTrue(panel.send.isEnabled())
            self.assertTrue(panel.gear.isVisible())

    def test_theme_and_composer(self):
        dark = {"preset": "dark", "surface": "#1C1C1C", "ink": "#E8E8E8", "accent": "#8C8FE2"}
        with self.session(self.control) as bridge, tempfile.TemporaryFile() as output:
            panel = bridge.panel
            panel.entry.setText("整理报表")
            self.assertTrue(panel.send.isEnabled())
            panel.message("summary", "已整理。")
            def card_color():
                image = panel.grab().toImage()
                return image.pixelColor(image.width() // 3, image.height() // 3).name()

            self.assertEqual(card_color(), "#ffffff")
            reader = io.BytesIO((json.dumps({"theme": dark}) + "\nfocus\n").encode())
            channel = Channel(self.app, bridge, reader, output.fileno())
            channel.listen()
            self.app.processEvents()
            self.assertEqual(card_color(), "#232323")
            self.assertEqual(panel.entry.text(), "整理报表")
            self.assertTrue(panel.notice.isVisible())
            self.assertGreater(panel.notice.y(), panel.frameGeometry().bottom())
            self.assertLessEqual(abs(panel.notice.frameGeometry().center().x() - panel.frameGeometry().center().x()), 1)
            with patch.object(bridge.runtime, "send") as send:
                QTest.mouseClick(panel.send, Qt.LeftButton)
                send.assert_called_once_with("submit", "整理报表")
                self.assertFalse(panel.send.isEnabled())
                QTest.keyClick(panel, Qt.Key_Escape)
                send.assert_called_with("stop")

    def test_takeover_reflows_around_live_keys(self):
        with self.session(self.control) as bridge:
            panel = bridge.panel
            screen = self.app.primaryScreen().availableGeometry()
            panel.move(screen.center().x() - panel.width() // 2, screen.top() + 8)
            panel.begin_takeover("核对本周会议纪要" * 6)
            bar = panel.takeover
            self.app.processEvents()
            self.assertFalse(bar.frameGeometry().intersects(panel.frameGeometry()))
            panel.message("assistant", "正在处理。")
            self.assertGreater(panel.notice.y(), bar.frameGeometry().bottom())
            before = bar.label.text()
            bar.set_keys("Ctrl + Shift + S")
            self.app.processEvents()
            self.assertLess(len(bar.label.text()), len(before))
            self.assertLessEqual(bar.label.fontMetrics().horizontalAdvance(bar.label.text()), bar.label.width())
            bar.set_keys("")
            self.app.processEvents()
            self.assertEqual(bar.label.text(), before)
            panel.end_takeover()

    def test_takeover_elision_fits_narrow_labels(self):
        with self.session(self.control) as bridge:
            bar = bridge.panel.takeover
            for width in range(64, 96):
                bar.label.setFixedWidth(width)
                for text in ("核对本周会议纪要", "Review the weekly notes", "核对 RC6 更新内容"):
                    with self.subTest(width=width, text=text):
                        bar.activity(text)
                        visible = bar.label.text()
                        self.assertTrue(visible)
                        self.assertLessEqual(bar.label.fontMetrics().horizontalAdvance(visible), width)

    def test_overlay_keeps_input_and_feedback_aligned(self):
        with self.session(self.control) as bridge:
            panel = bridge.panel
            bar, reply = panel.takeover, panel.notice
            area = panel.screen().availableGeometry()
            self.app.processEvents()
            self.assertLess(panel.gear.x(), panel.entry.x())
            self.assertGreater(panel.quit.x(), panel.mode.geometry().right())
            self.assertEqual(panel.quit.geometry().center().y(), panel.mode.geometry().center().y())
            initial = panel.frameGeometry()
            panel.message("transcript", "往右滑。")
            panel.begin_takeover("往右滑。")
            panel.activity("观察画面")
            panel.message("assistant", "好的，我往右滑一次。")
            self.app.processEvents()
            self.assertEqual(bar.label.text(), "观察画面")
            self.assertTrue(bar.windowFlags() & Qt.WindowTransparentForInput)
            self.assertFalse(reply.windowFlags() & Qt.WindowTransparentForInput)
            self.assertEqual(bar.y(), panel.y() + panel.height())
            self.assertEqual(reply.y(), bar.y() + bar.height())
            for window in (bar, reply):
                self.assertEqual(window.x(), panel.x())
                self.assertEqual(window.width(), panel.width())
            QTest.mouseClick(reply.dismiss, Qt.LeftButton)
            self.assertFalse(reply.isVisible())
            self.assertTrue(bar.isVisible() and bar.running)
            self.assertEqual(panel.transcript.toPlainText(), "往右滑。")

            panel.move(panel.x(), area.bottom() - panel.height())
            panel.message("transcript", "从日历里查找本周的会议。" * 20)
            panel.message("assistant", "会议时间和地点。\n" * 40)
            self.app.processEvents()
            self.assertGreater(panel.transcript.verticalScrollBar().maximum(), 0)
            self.assertGreater(reply.body.verticalScrollBar().maximum(), 0)
            self.assertEqual(reply.y(), bar.y() + bar.height())
            self.assertLess(reply.frameGeometry().bottom(), panel.y())
            for window in (panel, bar, reply):
                self.assertTrue(area.contains(window.frameGeometry()))
            panel.message("summary", "已整理本周的会议。")
            panel.end_takeover()
            self.app.processEvents()
            self.assertTrue(reply.isVisible())
            self.assertEqual(reply.body.accessibleName(), "任务完成")
            self.assertEqual(reply.y() + reply.height(), panel.y())
            QTest.mouseClick(reply.body.viewport(), Qt.LeftButton)
            self.assertFalse(reply.isVisible())
            panel.message("user", "查看日程")
            self.assertEqual(panel.size(), initial.size())

    def test_avoiding_a_reply_keeps_the_bar_together_on_a_narrow_screen(self):
        with self.session(self.control) as bridge:
            panel = bridge.panel
            area = panel.screen().availableGeometry()
            panel.setFixedWidth(area.width() - 32)
            panel.move(area.left() + 16, area.top() + 12)
            panel.begin_takeover("检查报表")
            panel.message("assistant", "正在检查")
            self.app.processEvents()
            panel.entry.clearFocus()
            target = panel.notice.frameGeometry().center()
            panel.avoid_pointer(target.x(), target.y())
            for window in (panel, panel.takeover, panel.notice):
                self.assertFalse(window.frameGeometry().contains(target))
                self.assertTrue(area.contains(window.frameGeometry()))
                self.assertEqual(window.x(), panel.x())
            self.assertEqual(panel.takeover.y() + panel.takeover.height(), panel.notice.y())
            self.assertEqual(panel.notice.y() + panel.notice.height(), panel.y())

    def test_only_goals_and_verified_replies_cross_the_pipe(self):
        with self.session(self.control) as bridge, tempfile.TemporaryFile() as output:
            channel = Channel(self.app, bridge, None, output.fileno())
            emit = bridge.runtime.emit
            emit("message", "assistant", "普通对话")
            emit("takeover", "检查报表。操作步骤：打开文件")
            emit("activity", "操作过程")
            emit("message", "human", "请确认报表内容。")
            emit("takeover_end")
            panel = bridge.panel
            self.assertFalse(panel.takeover.running)
            self.assertFalse(panel.intervention.isVisible())
            self.assertTrue(panel.entry.isEnabled())
            self.assertTrue(panel.notice.isVisible())
            self.assertEqual(panel.notice.body.accessibleName(), "需要你处理")
            self.assertEqual(panel.notice.body.toPlainText(), "需要你处理\n请确认报表内容。")
            self.assertEqual(panel.notice.y(), panel.y() + panel.height())
            emit("takeover", "整理报表")
            emit("message", "summary", "已整理。\n屏幕证据")
            emit("takeover_end")
            output.seek(0)
            self.assertEqual([json.loads(line) for line in output], [
                {"type": "task", "goal": "检查报表。"},
                {"type": "task", "goal": "整理报表"},
                {"type": "done", "result": "已整理。"},
            ])

    def test_review_replans_until_verified_without_disclosing_screen_evidence(self):
        wire = AsyncMock()
        retry = {"decision": "replan", "directive": "继续核对"}
        wire.plan.side_effect = [retry] * 3 + [{"decision": "done", "evidence": "仅供验收的画面内容"}]
        task = Run(wire, AsyncMock(return_value=(b"frame",)), lambda *args: None, "检查报表", {})
        task.stream = AsyncMock(return_value=("done", "已完成"))
        with patch("being_cu.brain.asyncio.sleep", new=AsyncMock()):
            self.assertEqual(asyncio.run(task.execute()), "任务已完成。")
        self.assertEqual(task.stream.await_count, 4)


class EngineUpdates(unittest.IsolatedAsyncioTestCase):
    async def test_model_and_voice_proxy_handshakes_share_the_heart_environment(self):
        for fields, env in (({}, "pre"), ({"heartEnv": "pre"}, "pre"), ({"heartEnv": "cn"}, "cn")):
            with self.subTest(fields=fields):
                being = f"fixture-{env}"
                token = f"fixture-session-token-{env}"
                login = login_frame(being=being, token=token, **fields)
                _, _, settings, _ = read_login(io.BytesIO(login))
                http = Mock()
                http.ws_connect.side_effect = [ConnectionError, TimeoutError, ConnectionError]
                with self.assertRaises(UserError):
                    async with Wire(http, settings).connect():
                        self.fail("Unexpected connection")
                with self.assertRaises(UserError):
                    await Transcriber(http, settings).stream(None)
                calls = http.ws_connect.call_args_list
                query = "?env=cn" if env == "cn" else ""
                model_url = f"wss://101.132.86.87/skydive/{being}/cua/ws/cua{query}"
                voice_url = f"wss://101.132.86.87/voice/{being}/api/v3/sauc/bigmodel_async{query}"
                self.assertEqual([c.args for c in calls], [(model_url,), (voice_url,), (voice_url,)])
                for call in calls:
                    self.assertEqual(call.kwargs["headers"], {"Authorization": f"Bearer {token}"})

    async def test_custom_model_and_voice_handshakes_omit_the_heart_environment(self):
        http = Mock()
        http.ws_connect.side_effect = ConnectionError
        settings = dict(fast_url="wss://model.example.com/cua", fast_key="fixture-model-key",
                        asr_url="wss://asr.example.com/stream", asr_key="fixture-asr-key", heart_env="cn")
        with self.assertRaises(UserError):
            async with Wire(http, settings).connect():
                self.fail("Unexpected connection")
        with self.assertRaises(UserError):
            await Transcriber(http, settings).stream(None)
        calls = http.ws_connect.call_args_list
        self.assertEqual([c.args for c in calls], [(settings["fast_url"],), (settings["asr_url"],)])
        for call in calls:
            self.assertNotIn("X-Env", call.kwargs["headers"])

    def test_invalid_heart_environment_is_rejected(self):
        for value in ("", "prod", None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                read_login(io.BytesIO(login_frame(heartEnv=value)))

    async def test_planner_text_is_not_stored_in_diagnostics(self):
        with tempfile.TemporaryDirectory() as logs:
            with task_trace(logs, "text"):
                trace("planner_decision", decision="continue", directive="private", reply="private",
                      guidance="private", hint="private")
            log = next(Path(logs).glob("task-*.jsonl")).read_text(encoding="utf-8")
            self.assertIn("continue", log)
            self.assertNotIn("private", log)

    async def test_stop_marker_is_kept_for_intent_only(self):
        device = AsyncMock()
        device.cancelled = threading.Event()
        chat = Conversation(Mock(), device, Mock())
        chat.history.append({"role": "user", "text": "整理报表"})
        chat.turn = asyncio.create_task(asyncio.sleep(60))
        chat.submit("停止", spoken=True)
        await chat.release_task
        self.assertTrue(chat.turn.cancelled())
        self.assertEqual(chat.history[-1]["role"], "system")
        self.assertEqual(chat._asr_context(), ["整理报表"])

    async def test_single_action_limit_in_both_modes(self):
        step = dict(action="key_hold", keys="w", duration_ms=200)
        for mode in ("office", "game"):
            with self.subTest(mode=mode):
                ws = AsyncMock()
                ws.send_bytes.side_effect = StopAsyncIteration
                device = AsyncMock(return_value=(b"frame", 1440, 900))
                wire = Mock(model="qwen4-cua-grpo", plan_model="qwen4-35b-a3b")
                run = Run(wire, device, Mock(), "按住 W", {})
                run.scene.mode = mode
                with self.assertRaises(StopAsyncIteration):
                    await run._frames(ws)
                start = ws.send_json.await_args.args[0]
                self.assertEqual((start["type"], start["mode"], start["max_actions"]), ("start_task", mode, 1))
                self.assertEqual((start["fast_model"], start["plan_model"]), (wire.model, wire.plan_model))
                device.reset_mock()
                device.return_value = {"ok": True}
                event = dict(type="action", action=step, frame_seq=run.seq)
                for invalid in ([step, step], [None], [{}], "invalid"):
                    await run._action(ws, dict(event, actions=invalid), [])
                    self.assertEqual(ws.send_json.await_args.args[0]["error"], "invalid_action")
                device.assert_not_awaited()
                await run._action(ws, dict(event, actions=[step]), [])
                self.assertTrue(ws.send_json.await_args.args[0]["executed"])
                run.samples[run.seq] -= 2 if mode == "game" else 16
                await run._action(ws, event, [])
                self.assertEqual(ws.send_json.await_args.args[0]["effect"], "stale_frame")
                device.assert_awaited_once_with("execute", step)

    async def test_continue_with_a_new_directive_rejects_the_previous_frame(self):
        ws, device = AsyncMock(), AsyncMock()
        run = Run(Mock(), device, Mock(), "检查报表", {})
        run.directive = "打开报表"
        run.seq = 1
        run.samples[run.seq] = time.monotonic()
        await run._guidance(ws, dict(decision="continue", directive=run.directive))
        ws.send_json.assert_not_awaited()
        await run._guidance(ws, dict(decision="continue", directive="核对金额"))
        update = ws.send_json.await_args.args[0]
        self.assertEqual(update["type"], "interrupt")
        self.assertIn("核对金额", update["hint"])
        await run._action(ws, dict(type="action", action=dict(action="click", x=50, y=50), frame_seq=1), [])
        self.assertEqual(ws.send_json.await_args.args[0]["effect"], "stale_guidance")
        device.assert_not_awaited()

    async def test_mic_fallback_and_speech_buffer_during_connect_retry(self):
        # Queue 14 s of synthetic speech while the ASR socket is connecting.
        ready, connected, submitted = asyncio.Event(), asyncio.Event(), asyncio.Event()
        first, second = Mock(), Mock()
        first.start.side_effect = OSError
        second.start.side_effect = ready.set
        sd = Mock()
        sd.RawInputStream.side_effect = [first, second]
        sd.query_devices.return_value = {"default_samplerate": 48000}
        self.enterContext(patch.dict(sys.modules, sounddevice=sd))
        asr = Mock(streaming=True)
        received = []

        async def stream(packets):
            await connected.wait()
            async for pcm, last in packets:
                received.append((len(pcm), last))
            return "识别完成"

        asr.stream = stream
        submit = Mock(side_effect=lambda *_: submitted.set())
        # The listener emits one level update per three microphone blocks.
        levels = asyncio.Queue()
        def emit(event, *_):
            if event == "level":
                levels.put_nowait(None)
        listener = asyncio.create_task(voice.listen(asr, emit, submit, vad=None))
        try:
            await asyncio.wait_for(ready.wait(), 2)
            first.close.assert_called_once()
            options = sd.RawInputStream.call_args.kwargs
            self.assertEqual(options["samplerate"], 48000)
            tone = b"\x00\x04" * 960
            async with asyncio.timeout(8):
                for i in range(735):
                    options["callback"](tone if i < 700 else bytes(1920), 960, None, None)
                    if i % 3 == 2:
                        await levels.get()
            connected.set()
            await asyncio.wait_for(submitted.wait(), 2)
            submit.assert_called_once_with("识别完成", True)
            self.assertEqual(sum(size for size, _ in received), 735 * 640)
            self.assertTrue(received[-1][1])
        finally:
            listener.cancel()
            await asyncio.gather(listener, return_exceptions=True)
        second.close.assert_called_once()


@unittest.skipUnless(sys.platform == "darwin", "Being owns macOS devices")
class MacDevices(unittest.TestCase):
    def setUp(self):
        from mac_desktop import MacHost
        client, peer = socket.socketpair()
        self.peer = peer
        self.host = MacHost(client)
        self.stopped, self.closed = threading.Event(), threading.Event()
        self.host.start(self.stopped.set, self.closed.set)
        self.device = Devices(self.stopped.set)
        self.desktop = self.device.desktop
        self.desktop.connect(self.host)
        self.device.prepare_input()
        self.requests = []
        self.delay = False
        self.capturing = threading.Event()
        threading.Thread(target=self.respond, daemon=True).start()

    def respond(self):
        with self.peer.makefile("rb") as stream:
            for line in stream:
                req = json.loads(line)
                self.requests.append(req)
                if self.delay and req["op"] == "capture":
                    self.capture_id = req["id"]
                    self.capturing.set()
                    continue
                results = {"arm": 3, "display": [1440, 900], "capture": base64.b64encode(b"mock").decode()}
                self.send(id=req["id"], result=results.get(req["op"]))

    def send(self, **message):
        self.peer.sendall((json.dumps(message) + "\n").encode())

    def tearDown(self):
        asyncio.run(self.device.close())
        self.host.close()
        self.assertTrue(self.closed.wait(2))
        self.peer.close()

    def test_turn_can_observe_before_takeover_and_disarms_afterwards(self):
        wire = MagicMock()
        wire.config = {"control_enabled": True}
        chat = Conversation(wire, self.device, Mock())

        async def resolve(link, device, prior, source, text, enabled):
            await device("capture")
            return {"intent": "task"}

        async def execute(runner):
            await runner.device("execute", {"action": "type", "text": "测试"})
            return "已完成。"

        with patch("being_cu.runtime.resolve", resolve), patch.object(Run, "execute", execute):
            asyncio.run(chat._turn("输入测试", False, 0))
        self.assertEqual([r["op"] for r in self.requests],
                         ["arm", "display", "capture", "takeover", "paste", "disarm"])

    def test_host_capture_and_input(self):
        asyncio.run(self.device.arm())
        result = self.desktop.capture(960, (250, 200, 750, 900))
        self.assertEqual(result, (b"mock", 1440, 900))
        self.assertEqual(self.requests[-1], dict(id=3, op="capture", turn=3, left=360, top=180,
                                                 width=720, height=630, maxWidth=1280, quality=85))
        self.host.device("takeover")
        run = self.desktop.execute
        self.assertTrue(run(dict(action="double_click", x=500, y=500))["ok"])
        self.assertTrue(run(dict(action="right_click", x=500, y=500))["ok"])
        self.assertTrue(run(dict(action="drag", x=500, y=500, x2=700, y2=700, duration_ms=1))["ok"])
        self.assertTrue(run(dict(action="scroll", delta_y=-5))["ok"])
        pointers = [r for r in self.requests if r["op"] == "pointer"]
        self.assertEqual([r["kind"] for r in pointers],
                         ["move", "down", "up", "second_down", "up", "move", "right_down", "up",
                          "move", "down", "drag", "drag", "up", "move", "scroll"])
        self.assertEqual((pointers[0]["x"], pointers[0]["y"]), (720, 450))
        self.assertEqual((pointers[-1]["dx"], pointers[-1]["dy"]), (0, -5))
        self.assertTrue(run(dict(action="hotkey", keys="cmd+s"))["ok"])
        self.assertEqual([(r["key"], r["down"]) for r in self.requests if r["op"] == "key"],
                         [("cmd", True), ("s", True), ("s", False), ("cmd", False)])
        self.assertTrue(run(dict(action="type", text="中文内容"))["ok"])
        self.assertEqual(self.requests[-1]["op"], "paste")
        self.assertEqual(self.requests[-1]["text"], "中文内容")
        self.desktop.blocked_rect = (700, 400, 60, 60)
        self.assertEqual(run(dict(action="click", x=500, y=500))["error"], "overlay_blocked")
        for shortcut in ("cmd+q", "cmd+delete", "cmd+backspace", "cmd+shift+backspace"):
            self.assertEqual(run(dict(action="hotkey", keys=shortcut))["error"], "protected_shortcut")
        for shortcut in ("esc", "escape"):
            self.assertEqual(run(dict(action="hotkey", keys=shortcut))["error"], "unsupported_key")
        self.assertEqual(self.requests[-1]["op"], "display")
        self.device.disarm()
        self.assertEqual(self.requests[-1]["op"], "disarm")
        self.assertTrue(all(r["turn"] == 3 for r in self.requests[1:]))

    def test_held_keys_reach_host_on_renewal_and_refocus(self):
        asyncio.run(self.device.arm())
        self.host.device("takeover")
        run = self.desktop.execute
        hold = dict(action="key_hold", keys="right+j", duration_ms=3000)
        self.assertTrue(run(hold)["ok"])
        self.assertTrue(run(hold)["ok"])
        self.assertTrue(run(dict(action="click", x=500, y=500))["ok"])
        self.assertTrue(run(hold)["ok"])
        self.desktop.release()
        self.assertEqual([(r["key"], r["down"]) for r in self.requests if r["op"] == "key"],
                         [("right", True), ("j", True), ("right", True), ("right", True), ("j", True),
                          ("j", False), ("right", False)])

    def test_escape_cancels_delayed_frames_without_stalling_input(self):
        asyncio.run(self.device.arm())
        self.delay = True
        with ThreadPoolExecutor() as pool:
            frame = pool.submit(self.desktop.capture)
            self.assertTrue(self.capturing.wait(2))
            self.send(escape=2)
            self.host.device("takeover")
            self.assertFalse(self.stopped.is_set())
            self.send(escape=3)
            self.assertTrue(self.stopped.wait(2))
            self.send(id=self.capture_id, result=base64.b64encode(b"stale").decode())
            with self.assertRaises(Rejected):
                frame.result(2)
        self.assertFalse(self.desktop.execute(dict(action="key_down", key="a"))["ok"])
        self.assertNotIn("key", [r["op"] for r in self.requests])


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe-open-pipe"]:
        raise SystemExit(probe_open_pipe())
    unittest.main()
