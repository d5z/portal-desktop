"""macOS device adapter. Only Being's main process may capture or post input."""

import base64
import json
import socket
import threading
import time
from concurrent.futures import Future

from being_cu.config import UserError
from being_cu.desktop import Desktop, Rejected


class MacHost:
    """One private duplex socket per Being session, independent of the summary pipe."""

    def __init__(self, pipe):
        self.pipe = pipe
        self.lock = threading.Lock()
        self.serial = 0
        self.pending = {}
        self.turn = None

    def start(self, stop, quit_app):
        self.reader = threading.Thread(target=self._listen, args=(stop, quit_app), daemon=True)
        self.reader.start()

    def _listen(self, stop, quit_app):
        try:
            with self.pipe.makefile("rb") as reader:
                for line in reader:
                    frame = json.loads(line)
                    if not isinstance(frame, dict):
                        break
                    if frame.keys() == {"escape"} and type(frame["escape"]) is int:
                        if self.turn is not None and self.turn == frame["escape"]:
                            # The host has already released all keys and the drag button.
                            self.turn = None
                            stop()
                        continue
                    if frame.keys() not in ({"id", "result"}, {"id", "error"}) or type(frame["id"]) is not int:
                        break
                    with self.lock:
                        op, reply = self.pending[frame["id"]]
                        result = frame.get("result")
                        if "error" in frame:
                            if not isinstance(frame["error"], str):
                                break
                        elif op == "arm":
                            if type(result) is not int or result <= 0:
                                break
                            # An Esc notification can arrive before the worker wakes up.
                            self.turn = result
                        elif op == "display":
                            if (not isinstance(result, list) or len(result) != 2
                                    or any(type(v) is not int or v <= 0 for v in result)):
                                break
                        elif op == "capture":
                            if not isinstance(result, str):
                                break
                        elif result is not None:
                            break
                        del self.pending[frame["id"]]
                    if "error" in frame:
                        reply.set_exception(UserError(frame["error"]))
                    else:
                        reply.set_result(result)
        except (OSError, ValueError, KeyError):
            pass
        finally:
            self.turn = None
            with self.lock:
                self.pipe.close()
                for _, reply in self.pending.values():
                    reply.set_exception(UserError("与 Being 的桌面控制连接已断开。"))
                self.pending.clear()
            stop()
            quit_app()

    def call(self, op, **data):
        reply = Future()
        with self.lock:
            self.serial += 1
            line = json.dumps(dict(id=self.serial, op=op, **data), ensure_ascii=False) + "\n"
            try:
                self.pipe.sendall(line.encode("utf-8"))
            except OSError:
                raise UserError("与 Being 的桌面控制连接已断开。") from None
            self.pending[self.serial] = op, reply
        return reply.result()

    def device(self, op, **data):
        turn = self.turn
        if turn is None:
            raise Rejected("cancelled")
        return self.call(op, turn=turn, **data)

    def disarm(self):
        turn, self.turn = self.turn, None
        if turn is not None:
            self.call("disarm", turn=turn)

    def close(self):
        with self.lock:
            if self.pipe.fileno() >= 0:
                self.pipe.shutdown(socket.SHUT_RDWR)
        self.reader.join()


class Keyboard:
    def __init__(self, host):
        self.host = host

    def press(self, key):
        self.host.device("key", key=key, down=True)

    def release(self, key):
        if self.host.turn is not None:
            self.host.device("key", key=key, down=False)


class Mouse:
    def __init__(self, host):
        self.host = host
        self.dragging = False

    def _post(self, kind, **fields):
        self.host.device("pointer", kind=kind, x=self.position[0], y=self.position[1], **fields)

    @property
    def position(self):
        return self._position

    @position.setter
    def position(self, point):
        self._position = point
        self._post("drag" if self.dragging else "move")

    def press(self, button):
        self._post("right_down" if button == "right" else "down")
        self.dragging = button == "left"

    def release(self, button):
        self.dragging = False
        if self.host.turn is not None:
            self._post("up")

    def click(self, button, count):
        # Upstream uses click() only for a double-click. Sleep on the input worker,
        # leaving the host free to release the button on Escape or disconnect.
        for index in range(count):
            if index:
                time.sleep(0.04)
                self._post("second_down")
            else:
                self.press(button)
            try:
                time.sleep(0.025)
            finally:
                self.release(button)

    def scroll(self, dx, dy):
        self._post("scroll", dx=dx, dy=dy)


class MacDesktop(Desktop):
    """Keep upstream action validation, occlusion checks, timing and key state."""

    host = None

    def connect(self, host):
        self.host = host
        self._keyboard = Keyboard(host)
        self._mouse = Mouse(host)
        self._buttons = {"left": "left", "right": "right"}

    def _monitor(self):
        turn = self.host.turn
        width, height = self.host.device("display")
        return dict(left=0, top=0, width=width, height=height, turn=turn)

    def capture_jpeg(self, monitor, region, width, quality):
        turn = monitor["turn"]
        data = self.host.call("capture", turn=turn, **region, maxWidth=width, quality=quality)
        if turn != self.host.turn:
            raise Rejected("cancelled")
        return base64.b64decode(data, validate=True)

    def _type(self, text):
        if not isinstance(text, str) or not text or len(text) > 4000 or "\0" in text:
            raise Rejected("invalid_text")
        self.release()
        self._check_keyboard()
        self.host.device("paste", text=text)
        self._emit_keys(["cmd", "v"], flash=True)
