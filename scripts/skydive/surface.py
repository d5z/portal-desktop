"""Town styling and desktop permission editor for the upstream Qt bar."""

import re
from pathlib import Path

from PySide6.QtCore import QEvent, QPointF, QRectF, QSize, Qt, Slot
from PySide6.QtGui import QColor, QPainter, QPen, QPixmap, QTextBlockFormat, QTextCursor
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QComboBox, QDialog, QFrame, QHBoxLayout, QLabel, QLineEdit, QPushButton, QSizePolicy, QVBoxLayout,
)

from being_cu.diagnostics import KEEP_TASKS
from being_cu.notices import TakeoverBar, _Body, _Surface
from being_cu.ui import Overlay, _button, _icon


def mix(base, tint, weight):
    a, b = QColor(base).getRgbF(), QColor(tint).getRgbF()
    return QColor.fromRgbF(*(x + (y - x) * weight for x, y in zip(a, b))).name()


class Theme:
    """Match the floating composer and the card roles in shared/styles/_dialogue-palette.scss."""

    def __init__(self, data):
        if not isinstance(data, dict) or data.keys() != {"preset", "ink", "surface", "accent"}:
            raise ValueError
        preset = data["preset"]
        if preset not in ("light", "dark", "mist", "sea", "glow", "gold", "custom"):
            raise ValueError
        ink, surface, accent = data["ink"], data["surface"], data["accent"]
        for color in (ink, surface, accent):
            if not isinstance(color, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", color):
                raise ValueError
        dark = QColor(surface).lightnessF() < .5
        cards = {"sea": "#192126", "gold": "#1f1c26", "glow": "#fffefa"}
        self.card = cards.get(preset, "#232323" if dark else "#ffffff")
        if preset == "custom":
            self.card = mix(surface, ink, .07) if dark else mix(surface, "#ffffff", .68)
        self.ink = ink
        neutral = "#ffffff" if dark else "#000000"
        self.secondary = "#656ad9" if preset == "glow" else mix(self.card, ink, .64)
        self.muted = "#8c8fe2" if preset == "glow" else mix(self.card, ink, .5)
        self.line = mix(self.card, ink, .10)
        self.hover = mix(self.card, ink, .07)
        self.action = neutral if preset in ("light", "dark") else accent
        self.on_action = {"dark": "#000000", "sea": "#06201d"}.get(preset, "#ffffff")
        if preset == "custom":
            # Same contrast threshold as applyDesktopTheme in the renderer.
            channels = QColor(accent).getRgbF()[:3]
            linear = (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in channels)
            if sum(v * w for v, w in zip(linear, (.2126, .7152, .0722))) > .179:
                self.on_action = "#000000"
        self.accent = accent
        self.error = "#ffaaa1" if dark else "#b83232"
        self.done = "#66d8a1" if dark else "#18754f"


def paint_card(widget, theme, radius, *, join_top=False, join_bottom=False, active=False):
    p = QPainter(widget)
    p.setRenderHint(QPainter.Antialiasing)
    rect = QRectF(widget.rect()).adjusted(8.5, 4.5, -8.5, -4.5)
    # Activity passes clicks through to the desktop. Its reply is a separate, interactive window.
    if join_top:
        rect.setTop(-radius)
    if join_bottom:
        rect.setBottom(widget.height() + radius)
    p.setPen(Qt.NoPen)
    for i in range(4, 0, -1):
        p.setBrush(QColor(0, 0, 0, (5 - i) * 2))
        p.drawRoundedRect(rect.adjusted(-i, -i, i, i), radius + i, radius + i)
    p.setBrush(QColor(theme.card))
    edge = mix(theme.line, theme.accent, .46) if active else theme.line
    p.setPen(QPen(QColor(edge), 1))
    p.drawRoundedRect(rect, radius, radius)
    if join_top:
        p.setPen(QColor(theme.line))
        p.drawLine(QPointF(22, .5), QPointF(widget.width() - 22, .5))


def glyph(role, theme):
    # The activity mark matches the launch button in being-glyphs.tsx.
    color, shape = {
        "activity": (theme.accent, '<path d="M9 14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3M8.5 14v5M5.5 19H11.5"/>'
                     '<path stroke-width="1.75" d="M10.6 8.4l10 3.9-4.4 1.7-1.7 4.5Z M16.2 14l4.3 4.3"/>'),
        "summary": (theme.done, '<circle cx="11" cy="11" r="8.5"/><path d="m7 11 3 3 5-6"/>'),
        "human": (theme.accent, '<circle cx="11" cy="7" r="3.5"/><path d="M4 19v-1a7 5 0 0 1 14 0v1"/>'),
        "error": (theme.error, '<circle cx="11" cy="11" r="8.5"/><path d="M11 7v5m0 3v.1"/>'),
        "system": (theme.secondary, '<circle cx="11" cy="11" r="8.5"/><path d="M11 7v.1m0 3v5"/>'),
    }.get(role, (theme.secondary, '<path d="M3 19V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H8Z M7 8h8m-8 4h5"/>'))
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22" fill="none" stroke="{color}" '
           f'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{shape}</svg>')
    symbol = QPixmap(32, 32)
    symbol.fill(Qt.transparent)
    painter = QPainter(symbol)
    QSvgRenderer(svg.encode()).render(painter)
    painter.end()
    symbol.setDevicePixelRatio(2)
    return symbol


class Body(_Body):
    # Use the composer's 20px line height before upstream measures the plain text.
    def setPlainText(self, text):
        super().setPlainText(text)
        cursor = self.textCursor()
        cursor.select(QTextCursor.Document)
        block = QTextBlockFormat()
        block.setLineHeight(20, QTextBlockFormat.MinimumHeight.value)
        cursor.mergeBlockFormat(block)


class Activity(TakeoverBar):
    def __init__(self, parent):
        super().__init__(parent)
        self.timer.setTimerType(Qt.PreciseTimer)
        self.timer.setInterval(1000)
        row = self.layout()
        row.setContentsMargins(22, 6, 22, 2)
        row.setSpacing(8)
        self.symbol = QLabel()
        row.insertWidget(0, self.symbol)
        hint = row.itemAt(row.count() - 1).widget()
        hint.setText("Esc")
        for label, name in ((hint, "escape"), (self.keys_badge, "keys"), (self.clock, "meta")):
            label.setObjectName(name)
            label.setStyleSheet("")
        stop = QLabel("停止")
        stop.setObjectName("meta")
        row.addWidget(stop)

    def start(self, goal):
        self.finish()
        self.setFixedSize(self.parentWidget().width(), 48)
        self.layout().activate()
        self.activity(goal)
        self.running = True
        self.resume()

    def activity(self, text):
        line = " ".join(text.split()) or "正在接管"
        metrics = self.label.fontMetrics()
        width = budget = self.label.contentsRect().width()
        # Font fallback can make the final ellipsis wider than Qt estimated.
        while budget > 0:
            visible = metrics.elidedText(line, Qt.ElideRight, budget)
            overflow = metrics.horizontalAdvance(visible) - width
            if overflow <= 0:
                self.label.setText(visible)
                return
            budget -= overflow
        self.label.clear()

    def paintEvent(self, event):
        bar = self.parentWidget()
        paint_card(self, bar.theme, 16, join_bottom=bar.notice.isVisible())


class Reply(_Surface):
    def __init__(self, parent):
        super().__init__(parent)
        row = QHBoxLayout(self)
        row.setContentsMargins(22, 12, 16, 12)
        row.setSpacing(8)
        self.role = "assistant"
        self.symbol = QLabel()
        self.symbol.setFixedSize(16, 24)
        row.addWidget(self.symbol, 0, Qt.AlignTop)
        self.body = Body()
        self.body.setTextInteractionFlags(Qt.NoTextInteraction)
        row.addWidget(self.body, 1)
        self.dismiss = _button("close", "收起回复", self.hide, size=16)
        self.dismiss.setFixedSize(24, 24)
        self.dismiss.setObjectName("dismiss")
        row.addWidget(self.dismiss, 0, Qt.AlignTop)
        self.setCursor(Qt.PointingHandCursor)
        self.body.viewport().setCursor(Qt.PointingHandCursor)
        self.body.viewport().installEventFilter(self)

    def present(self, role, text):
        if not text.strip():
            return
        self.role = role
        self.symbol.setPixmap(glyph(role, self.parentWidget().theme))
        label = {"summary": "任务完成", "human": "需要你处理", "error": "错误", "system": "提示"}.get(role, "回复")
        self.body.setAccessibleName(label)
        if role == "human":
            text = f"{label}\n{text}"
        width = self.parentWidget().width()
        row = self.layout()
        space = width - row.contentsMargins().left() - row.contentsMargins().right()
        space -= self.symbol.width() + self.dismiss.width() + row.spacing() * 2
        self.body.fit(text, space, min(202, self._area().height() // 3))
        self.setFixedSize(width, max(24, self.body.height()) + 24)
        self.show()

    def eventFilter(self, watched, event):
        if event.type() == QEvent.MouseButtonRelease:
            self.hide()
            return True
        return False

    def mouseReleaseEvent(self, event):
        self.hide()

    def hideEvent(self, event):
        self.parentWidget()._place_cards()

    def paintEvent(self, event):
        bar = self.parentWidget()
        paint_card(self, bar.theme, 16, join_top=bar.takeover.isVisible())


class PermissionDialog(QDialog):
    def place(self):
        bar = self.parentWidget()
        area = bar.screen().availableGeometry()
        width = self.width()
        inset = 24 if width < 340 else 32
        self.layout().setContentsMargins(inset, 30, inset, 28)
        height = self.layout().totalHeightForWidth(width)
        x = bar.x() + (bar.width() - width) // 2
        y = bar.y() + bar.height()
        if y + height > area.y() + area.height():
            y = bar.y() - height
        x = max(area.x(), min(x, area.x() + area.width() - width))
        self.setGeometry(x, max(area.y(), y), width, height)

    def event(self, event):
        result = super().event(event)
        if event.type() == QEvent.LayoutRequest and self.isVisible():
            self.place()
        return result

    def paintEvent(self, event):
        paint_card(self, self.parentWidget().theme, 20)


class ModelSelector(QComboBox):
    def paintEvent(self, event):
        super().paintEvent(event)
        theme = self.window().parentWidget().theme
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setPen(QPen(QColor(theme.secondary), 1.5, Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin))
        p.translate(self.width() - 14, self.height() / 2)
        p.drawPolyline([QPointF(-4, -2), QPointF(0, 2), QPointF(4, -2)])


class ControlSwitch(QCheckBox):
    def hitButton(self, point):
        return self.rect().contains(point)

    def paintEvent(self, event):
        theme = self.window().parentWidget().theme
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setPen(Qt.NoPen)
        p.setBrush(QColor(theme.accent if self.isChecked() else theme.secondary))
        p.drawRoundedRect(QRectF(3, 4, 34, 20), 10, 10)
        p.setBrush(Qt.white)
        p.drawEllipse(QPointF(27 if self.isChecked() else 13, 14), 8, 8)
        if self.hasFocus():
            p.setBrush(Qt.NoBrush)
            p.setPen(QPen(QColor(theme.accent), 1.5))
            p.drawRoundedRect(QRectF(1, 2, 38, 24), 12, 12)


class SendButton(QPushButton):
    def paintEvent(self, event):
        theme = self.parentWidget().theme
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setPen(Qt.NoPen)
        primary = self.isEnabled() and not self.parentWidget()._voice
        p.setBrush(QColor(theme.action if primary else theme.hover))
        if self.isEnabled() and self.underMouse():
            p.setOpacity(.8 if self.isDown() else .9)
        p.drawEllipse(self.rect())
        p.setPen(QPen(QColor(theme.on_action if primary else theme.ink),
                      1.7, Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin))
        p.drawLine(15, 22, 15, 8)
        p.drawPolyline([QPointF(9, 14), QPointF(15, 8), QPointF(21, 14)])


class VoiceButton(QPushButton):
    def __init__(self):
        super().__init__()
        self.samples = [0.0] * 5
        self.setFocusPolicy(Qt.NoFocus)

    def paintEvent(self, event):
        panel = self.parentWidget()
        if not panel._voice:
            super().paintEvent(event)
            return
        theme = panel.theme
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        if not self.isEnabled():
            p.setOpacity(.45)
        p.setPen(Qt.NoPen)
        p.setBrush(QColor(theme.action))
        p.drawEllipse(self.width() - 30, 0, 30, 30)
        p.setBrush(QColor(theme.on_action))
        p.drawRoundedRect(QRectF(self.width() - 20, 10, 10, 10), 2.5, 2.5)
        p.setPen(QPen(QColor(theme.accent), 2, Qt.SolidLine, Qt.RoundCap))
        for i, sample in enumerate(self.samples):
            h = 0.6 + 7 * sample ** .5
            p.drawLine(QPointF(4 + i * 5, 15 - h), QPointF(4 + i * 5, 15 + h))


class TownOverlay(Overlay):
    # Match the desktop floating composer, plus transparent space for the shadow.
    WIDTH, HEIGHT = 352 + 16, 44 + 8

    def __init__(self, being, options, theme, model_choices, get_permission_error):
        self.theme = theme
        self.model_choices = model_choices
        self.get_permission_error = get_permission_error
        super().__init__(options)
        area = self.screen().availableGeometry()
        self.setFixedWidth(min(self.WIDTH, area.width() - 16))
        self.move(area.x() + (area.width() - self.width()) // 2, area.top() + 2)
        self.intervention.stop_button.setObjectName("stop")
        self.intervention.findChild(QLabel).setStyleSheet("font-size:16px; font-weight:600")
        self.takeover.label.installEventFilter(self)
        self.apply_theme(theme)
        title = "当前 Being · " + being
        self.identity.setToolTip(title)
        self.identity.setAccessibleName(title)
        self.identity.installEventFilter(self)

    def _build_feedback(self):
        self.notice = Reply(self)
        self.takeover = Activity(self)

    def _build_bar(self):
        layout = QVBoxLayout(self)
        layout.setContentsMargins(15, 11, 15, 11)
        layout.setSpacing(0)
        row = QHBoxLayout()
        row.setSpacing(4)
        layout.addLayout(row)
        self.gear = _button("settings", "连接与权限", self.show_settings, size=17)
        self.gear.setObjectName("gear")
        self.gear.setFixedSize(30, 30)
        row.addWidget(self.gear)
        self.entry = QLineEdit()
        self.entry.setFocusPolicy(Qt.ClickFocus)
        self.entry.setAccessibleName("文字指令")
        self.entry.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Preferred)
        self.entry.setMaxLength(6000)
        self.entry.returnPressed.connect(self._submit)
        row.addWidget(self.entry, 1)
        self.send = SendButton()
        self.send.setFixedSize(30, 30)
        self.send.setToolTip("发送")
        self.send.setAccessibleName("发送")
        self.send.setFocusPolicy(Qt.NoFocus)
        self.send.clicked.connect(self._submit)
        row.addWidget(self.send)
        self.entry.textChanged.connect(self._update_send)
        self.input_focus_changed.connect(self._update_send)
        self._update_send()
        self.mode = VoiceButton()
        self.mode.setIconSize(self.gear.iconSize())
        self.mode.clicked.connect(self._toggle_voice)
        row.addWidget(self.mode)
        divider = QFrame()
        divider.setObjectName("divider")
        divider.setFixedSize(1, 16)
        row.addWidget(divider)
        self.quit = _button("close", "退出 beingdive", self.quit_requested.emit, size=18)
        self.quit.setFixedSize(30, 30)
        row.addWidget(self.quit)
        for button in (self.gear, self.mode, self.send, self.quit):
            button.setCursor(Qt.PointingHandCursor)

        self.transcript_row = QHBoxLayout()
        self.transcript_row.setContentsMargins(7, 0, 7, 0)
        self.transcript_row.setSpacing(8)
        self.transcript_icon = QLabel()
        self.transcript_icon.setFixedSize(16, 22)
        self.transcript_icon.hide()
        self.transcript_row.addWidget(self.transcript_icon, 0, Qt.AlignTop)
        self.transcript = Body()
        self.transcript.setAccessibleName("语音识别")
        self.transcript.setObjectName("secondary")
        self.transcript.hide()
        self.transcript_row.addWidget(self.transcript)
        layout.addLayout(self.transcript_row)
        self.voice_state(False)

    def _update_input(self):
        self.entry.setPlaceholderText("说话或打字" if self._voice else "输入指令或提问")
        self.entry.setAccessibleDescription(self._status)

    def _update_send(self):
        has_text = bool(self.entry.text().strip())
        self.send.setVisible(has_text)
        self.send.setEnabled(self.entry.isEnabled() and has_text)

    def _place_cards(self):
        area = self.screen().availableGeometry()
        cards = [card for card in (self.takeover, self.notice) if card.isVisible()]
        height = sum(card.height() for card in cards)
        y = self.y() + self.height()
        if y + height > area.y() + area.height():
            y = max(area.y(), self.y() - height)
        x = max(area.x(), min(self.x(), area.x() + area.width() - self.width()))
        for card in cards:
            card.move(x, y)
            card.update()
            y += card.height()

    def avoid_pointer(self, x, y):
        # The input and reply move together. Recheck the original target after reflow.
        def blocked():
            return any(w.isVisible() and w.frameGeometry().contains(x, y) for w in (self, self.notice))

        if self.is_editing() or self._drag is not None or not blocked():
            return
        area = self.screen().availableGeometry()
        left = x > area.center().x()
        self.move(area.left() + 12 if left else area.right() - self.width() - 11, self.y())
        if blocked():
            top = y > area.center().y()
            self.move(self.x(), area.top() + 12 if top else area.bottom() - self.height() - 11)

    def moveEvent(self, event):
        self._place_cards()

    def begin_takeover(self, goal):
        if self.entry.hasFocus() and not self.entry.text():
            self._handoff()
        self._activity = ""
        super().begin_takeover(goal)
        self._place_cards()

    def resume(self):
        super().resume()
        self._place_cards()

    def end_takeover(self):
        super().end_takeover()
        self._place_cards()

    def activity(self, text):
        if self.takeover.running and self._pending is None:
            self._activity = text if self.transcript.isVisible() else f"{text}  ·  {self._goal}"
            self.takeover.activity(self._activity)

    def eventFilter(self, watched, event):
        if event.type() == QEvent.Resize and watched is self.identity:
            metrics = self.identity.fontMetrics()
            self.identity.setText(metrics.elidedText(self.identity.toolTip(), Qt.ElideMiddle, event.size().width()))
        # The upstream label elides at assignment time, before the live key badge takes space.
        if event.type() == QEvent.Resize and watched is self.takeover.label and self.takeover.running:
            self.takeover.activity(self._activity or self._goal)
        return False

    def _toggle_voice(self):
        # Keep the draft and its keyboard focus when the user toggles the microphone.
        self.voice_state(not self._voice)
        self.voice_changed.emit(self._voice)

    def voice_state(self, active):
        self._voice = active
        self.gear.setVisible(not active)
        self.entry.setTextMargins(7 if active else 2, 0, 0, 0)
        self.gear.setEnabled(not active and not self._busy and not self._configuring)
        self.mode.setFixedSize(60 if active else 30, 30)
        tip = "停止语音输入" if active else "开启语音输入"
        self.mode.setToolTip(tip if active else "开启语音输入，转写时会附带本次悬浮栏的近期对话")
        self.mode.setAccessibleName(tip)
        if not active:
            self.mode.samples = [0.0] * 5
        self.mode.update()
        self.send.update()
        self._update_input()
        self.update()

    def level(self, value):
        if self._voice:
            self.mode.samples = self.mode.samples[1:] + [min(1.0, max(0.0, value))]
            self.mode.update()

    def _build_settings(self):
        dialog = self.settings_window = PermissionDialog(
            self, Qt.Tool | Qt.WindowStaysOnTopHint | Qt.FramelessWindowHint | Qt.NoDropShadowWindowHint)
        dialog.setWindowTitle("beingdive · 连接与权限")
        dialog.setAttribute(Qt.WA_TranslucentBackground)
        dialog.setModal(True)
        dialog.setFixedWidth(min(408, self.screen().availableGeometry().width() - 16))
        dialog.finished.connect(self._settings_closed)
        form = QVBoxLayout(dialog)
        form.setSpacing(12)
        header = QHBoxLayout()
        header.setSpacing(12)
        logo = QLabel()
        logo.setPixmap(QPixmap(str(Path(__file__).parent / "docs/being.png")))
        logo.setScaledContents(True)
        logo.setFixedSize(38, 38)
        header.addWidget(logo)
        labels = QVBoxLayout()
        labels.setSpacing(3)
        title = QLabel("连接与权限")
        title.setObjectName("heading")
        labels.addWidget(title)
        self.identity = QLabel()
        self.identity.setTextFormat(Qt.PlainText)
        self.identity.setObjectName("secondary")
        labels.addWidget(self.identity)
        header.addLayout(labels, 1)
        form.addLayout(header)
        line = QFrame()
        line.setObjectName("divider")
        line.setFixedHeight(1)
        form.addWidget(line)
        row = QHBoxLayout()
        permission = QLabel("允许查看屏幕并控制鼠标和键盘")
        permission.setWordWrap(True)
        row.addWidget(permission, 1)
        self.allow = ControlSwitch()
        self.allow.setAccessibleName("允许查看屏幕并控制鼠标和键盘")
        self.allow.setCursor(Qt.PointingHandCursor)
        self.allow.setFixedSize(40, 28)
        row.addWidget(self.allow)
        form.addLayout(row)
        note = QLabel("开启后，普通提问也可能发送屏幕画面。使用语音时，转写服务会收到音频和本次悬浮栏的近期对话。")
        note.setWordWrap(True)
        note.setObjectName("secondary")
        form.addWidget(note)
        self.models = {}
        for key, label in (("model", "执行模型"), ("plan_model", "规划模型")):
            row = QHBoxLayout()
            row.addWidget(QLabel(label), 1)
            combo = self.models[key] = ModelSelector()
            combo.setAccessibleName(label)
            combo.addItems(self.model_choices[key])
            combo.setMinimumHeight(32)
            row.addWidget(combo)
            form.addLayout(row)
        self.error = QLabel()
        self.error.setObjectName("error")
        self.error.setTextFormat(Qt.PlainText)
        self.error.setWordWrap(True)
        self.error.setMinimumHeight(self.error.fontMetrics().height())
        form.addWidget(self.error)
        actions = QHBoxLayout()
        actions.setSpacing(8)
        form.addLayout(actions)
        logs = QPushButton("任务日志")
        logs.setObjectName("logs")
        logs.setToolTip(f"查看最近 {KEEP_TASKS} 次任务的本地日志")
        logs.setAutoDefault(False)
        logs.clicked.connect(self.logs_requested.emit)
        actions.addWidget(logs)
        actions.addStretch()
        cancel = QPushButton("取消")
        cancel.clicked.connect(dialog.reject)
        save = QPushButton("保存")
        save.setObjectName("save")
        save.setDefault(True)
        save.clicked.connect(lambda: self.settings_saved.emit({
            "control_enabled": self.allow.isChecked(),
            **{key: combo.currentText() for key, combo in self.models.items()},
        }))
        for button in (cancel, save):
            button.setFixedSize(72, 36)
            actions.addWidget(button)

    def show_settings(self):
        if self._busy or self._voice or self._configuring:
            return
        self._configuring = True
        self.entry.clearFocus()
        self.error.setText(self.get_permission_error())
        self.allow.setChecked(self._settings["control_enabled"])
        for key, combo in self.models.items():
            combo.setCurrentText(self._settings[key])
        # Position before showing. On macOS open() turns the tool into a native sheet.
        dialog = self.settings_window
        dialog.ensurePolished()
        dialog.place()
        dialog.show()
        self.input_focus_changed.emit(True)

    def _settings_closed(self):
        self._configuring = False
        self.input_focus_changed.emit(False)

    @Slot()
    def finish_session(self):
        # End the AppKit modal session on the GUI thread before Qt tears down its event loop.
        self.settings_window.hide()
        QApplication.exit(0)

    @Slot(object)
    def apply_theme(self, theme):
        self.theme = t = theme
        self.setStyleSheet(f"""
            QWidget {{ color:{t.ink}; font-size:13px; }}
            QDialog QWidget {{ font-size:14px; }}
            QLineEdit, QPushButton, QLabel, QTextEdit, QFrame {{ border:none; background:transparent; }}
            QLineEdit {{ placeholder-text-color:{t.muted}; selection-background-color:{t.accent}; }}
            QDialog, QCheckBox {{ background:transparent; }}
            #heading {{ font-size:18px; font-weight:600; }}
            #secondary, #logs {{ color:{t.secondary}; font-size:13px; }}
            #meta {{ color:{t.secondary}; font-size:12px; }}
            #keys, #escape {{ color:{t.secondary}; font-size:11px; border:1px solid {t.line};
                              border-radius:5px; padding:1px 4px; }}
            #error {{ color:{t.error}; font-size:12px; }}
            #divider {{ background:{t.line}; }}
            QComboBox {{ padding:0 8px; font-size:13px; background:{t.hover};
                         border:1px solid {t.line}; border-radius:8px; }}
            QComboBox:focus {{ border-color:{t.accent}; }}
            QComboBox::drop-down {{ border:none; width:24px; }}
            QComboBox QAbstractItemView {{ background:{t.card}; color:{t.ink}; border:1px solid {t.line};
                                            selection-background-color:{t.hover}; selection-color:{t.ink}; }}
            QPushButton {{ border-radius:15px; }}
            #gear {{ background:{t.hover}; }}
            #gear:hover {{ background:{t.line}; }}
            #dismiss {{ border-radius:12px; }}
            QDialog QPushButton, #handled, #stop {{ border:1px solid {t.line}; border-radius:8px; }}
            #logs {{ border:none; padding:8px; }}
            QPushButton:hover {{ background:{t.hover}; }}
            QPushButton:pressed {{ background:{t.line}; }}
            #save, #handled {{ background:{t.action}; color:{t.on_action}; border:none; }}
            #save:hover, #handled:hover {{ background:{mix(t.action, t.card, .12)}; }}
            QPushButton:focus {{ border:2px solid {t.accent}; }}
            QScrollBar:vertical {{ background:transparent; width:5px; }}
            QScrollBar::handle:vertical {{ background:{t.line}; border-radius:2px; min-height:22px; }}
            QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height:0; }}
            QToolTip {{ color:{t.ink}; background:{t.card}; border:1px solid {t.line}; padding:4px; }}
        """)
        self.mode.setIcon(_icon("mic", t.secondary))
        self.gear.setIcon(_icon("settings", t.secondary))
        self.quit.setIcon(_icon("close", t.secondary))
        self.notice.dismiss.setIcon(_icon("close", t.secondary))
        self.transcript_icon.setPixmap(_icon("mic", t.muted).pixmap(QSize(16, 16), self.devicePixelRatioF()))
        self.takeover.symbol.setPixmap(glyph("activity", t))
        self.notice.symbol.setPixmap(glyph(self.notice.role, t))
        for window in (self.notice, self.takeover, self.intervention):
            window.setStyleSheet("")
            window.update()
        self.intervention._palette = (t.card, t.card, t.card, t.line)
        self.settings_window.update()
        self.update()

    def message(self, role, text):
        if role in ("transcript", "user"):
            self.notice.hide()
            if role == "transcript":
                self.transcript.fit(text, self.width() - 68, 3 * 20 + 2)
                self.transcript_icon.show()
                self.transcript_row.setContentsMargins(7, 12, 7, 0)
                self.transcript.show()
                self.setFixedHeight(self.HEIGHT + self.transcript.height() + 12)
                area = self.screen().availableGeometry()
                if self.frameGeometry().bottom() > area.bottom():
                    self.move(self.x(), area.bottom() - self.height() + 1)
            else:
                self.transcript_icon.hide()
                self.transcript_row.setContentsMargins(7, 0, 7, 0)
                self.transcript.hide()
                self.transcript.clear()
                self.setFixedHeight(self.HEIGHT)
            self._place_cards()
            return
        self.notice.present(role, text)
        self._place_cards()

    def paintEvent(self, event):
        paint_card(self, self.theme, 22, active=self._voice)
        if self.transcript.isVisible():
            p = QPainter(self)
            p.setPen(QColor(self.theme.line))
            p.drawLine(22, 47, self.width() - 22, 47)
