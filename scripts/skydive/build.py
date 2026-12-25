"""Stage the pinned engine and package Town's own entry point in a temporary directory."""

import os
import shutil
import subprocess
import sys
import tarfile
from importlib.metadata import distributions
from pathlib import Path

archive, bundle_id, identity, *flags = sys.argv[1:]
commit = Path(archive).name.split(".")[0]
recipe = Path(__file__).resolve().parent
with tarfile.open(archive) as source:
    source.extractall(filter="data")
os.chdir("being-computer-use-" + commit)
for name in ("parent.py", "surface.py", "mac_desktop.py", "being-skydive.spec"):
    shutil.copyfile(recipe / name, name)


def replace(module, before, after, *, until=None):
    path = Path("being_cu") / (module + ".py")
    text = path.read_text(encoding="utf-8")
    if before not in text:
        raise ValueError(f"Unexpected upstream layout in {path}: {before}")
    if until:
        start = text.index(before)
        before = text[start:text.index(until, start)]
    path.write_text(text.replace(before, after), encoding="utf-8")


# Town owns the connection and starts in text mode. Esc and spoken stop also end listening.
for module in ("ui", "notices", "runtime", "diagnostics"):
    replace(module, "Being", "being-skydive")
replace("ui", "self.notice = Notice(self)\n        self.takeover = TakeoverBar(self)", "self._build_feedback()")
for module in ("asr", "wire"):
    replace(module, "请检查 Being 链接中的 ID 和 Token", "请在客户端重新登录或更新 Being 链接")
replace("runtime", "self.chat.stop(keep_voice=True)", "self.chat.stop()")
replace("runtime", "self.stop(keep_voice=spoken and cleaned not in EXIT_VOICE)", "self.stop()")
# Keep the source of the final utterance for the bar. The engine already submits it.
replace("runtime", 'self.emit("message", "user", utterance)',
        'self.emit("message", "transcript" if spoken and not stopping else "user", utterance)')

# Keep diagnostic files metadata-only even when upstream traces planner output.
replace("diagnostics", '_TEXT_FIELDS = {"directive", "reply", "guidance", "hint"}',
        '_TEXT_FIELDS = frozenset()')

# Buffer 200 ms packets through both ASR connection attempts (5 + 8 s) and socket cleanup.
replace("voice", "maxsize=24 if streaming", "maxsize=80 if streaming")
replace("voice", '    active_vad = create_vad() if vad == "auto" else vad', '')
replace("voice", "    asr.check()", '''    asr.check()
    active_vad = await asyncio.to_thread(create_vad) if vad == "auto" else vad''')
replace("voice", "    try:\n        # Prefer native 16 kHz", '''    def start_input(rate):
        stream = sd.RawInputStream(
            dtype="int16", samplerate=rate, channels=1, blocksize=rate // 50, callback=callback
        )
        try:
            stream.start()
        except Exception:
            stream.close()
            raise
        return stream

    try:
        rate = 16000
        try:
            stream = start_input(rate)
        except Exception:
            rate = max(16000, int(sd.query_devices(kind="input")["default_samplerate"]))
            stream = start_input(rate)
''', until='    except Exception:\n        raise UserError("无法打开麦克风')

# Enforce the negotiated action limit locally. Never execute a partial malformed batch.
replace("brain", '        batch = [a for a in raw_actions', '''        batch = [] if raw_actions is None else raw_actions
        if (not isinstance(batch, list) or len(batch) > (3 if self.scene.mode == "game" else 1)
                or any(not isinstance(step, dict) or not (text(step, "action") or text(step, "type"))
                       for step in batch)):
            await ws.send_json(dict(ack, ok=False, executed=False, effect="rejected", error="invalid_action"))
            return
''', until="        if len(batch) > 1:")
# Recheck queued game inputs after each delay. A replan can arrive between key presses.
replace("brain", "self._run_tail(ws, event, batch[1:], before)",
        "self._run_tail(ws, event, batch[1:], before, self.revision)")
replace("brain", 'async def _run_tail(self, ws, event, tail, before):',
        '''async def _run_tail(self, ws, event, tail, before, revision):
        frame = event.get("frame_seq")''')
replace("brain", "                await asyncio.sleep(0.12)\n                step_out, terminal",
        '''                await asyncio.sleep(0.12)
                if revision != self.revision or self.scene.mode != "game":
                    return
                if frame is not None and (frame not in self.samples or self.samples[frame] < self.resume_after
                                           or time.monotonic() - self.samples[frame] > self._max_frame_age):
                    return
                step_out, terminal''')

# Keep the pinned action interpreter, but bind its macOS devices to Being's private pipe.
if sys.platform == "darwin":
    # The key labelled Delete on a Mac keyboard is Backspace in the wire protocol.
    replace("desktop", '{"cmd", "delete"},', '{"cmd", "delete"},\n            {"cmd", "backspace"},')
    replace("engine", "from .capture_filter import mac_capture\n", "")
    replace("engine", '        if sys.platform == "darwin":\n            self.runtime.device.desktop.filtered_capture = mac_capture\n', "")
    replace("engine", "validate_desktop_access()", 'self.runtime.device.desktop.host.call("check")')
    replace("runtime", "from .desktop import Desktop, ",
            "from mac_desktop import MacDesktop as Desktop\nfrom .desktop import ")
    replace("runtime", "    async def arm(self):", '''    async def arm(self):
        self.desktop.host.call("arm")

    def disarm(self):
        if host := getattr(self.desktop, "host", None):
            host.disarm()

''', until="    async def watch(self):")
    replace("runtime", 'self.emit("takeover", runner.goal)',
            'self.device.desktop.host.device("takeover")\n            self.emit("takeover", runner.goal)')
    # Keep crop calculations common. Only the device implementation encodes the JPEG.
    replace("desktop", "        image = self._grab(region)", '''        return self.capture_jpeg(monitor, region, width, quality), w, h

    def capture_jpeg(self, monitor, region, width, quality):
        image = self._grab(region)''')
    replace("desktop", "return data.getvalue(), w, h", "return data.getvalue()")

# Upstream returns screen evidence when a verified task lacks a user-facing reply.
# Never allow that fallback to become a result in the Town confirmation dialog.
replace("brain", "goal(独立完整的新目标，不扩大范围)",
        "goal(用一句话概括独立完整的新目标，不扩大范围，不列操作步骤)")
replace("brain", "reply(用户可读的简短结论)",
        "reply(用户可读的简短结论，done 时用一句话说明最终结果，省略操作过程、画面证据和敏感信息)")
replace("brain", 'return text(result, "reply") or evidence',
        'return text(result, "reply") or "任务已完成。"')

if flags != ["--development"]:
    subprocess.run([sys.executable, "-I", recipe.parents[1] / "tests/app/skydive-native.py"],
                   env={**os.environ, "QT_QPA_PLATFORM": "offscreen"}, check=True)

# Retain upstream attribution and the notices shipped with the installed wheels.
notices = Path("notices")
notices.mkdir()
shutil.copyfile(recipe / "Silero-VAD-LICENSE.txt", notices / "Silero-VAD-LICENSE.txt")
(notices / "UPSTREAM.txt").write_text(
    f"Being Computer Use · https://github.com/wpyNJU/being-computer-use/tree/{commit}\n"
    "Adapted for Town as being-skydive. Local changes cover naming, credential isolation, "
    "task summaries, desktop control, speech input and shutting down with the desktop client.\n"
    "Silero VAD · https://github.com/snakers4/silero-vad/tree/v6.3 · see Silero-VAD-LICENSE.txt\n",
    encoding="utf-8")
for dist in distributions():
    if dist.name == "pip":
        continue
    if dist.name.lower().replace("_", "-") in ("pyside6-essentials", "shiboken6"):
        (notices / f"{dist.name}.txt").write_text(dist.read_text("METADATA"), encoding="utf-8")
    for file in dist.files or ():
        if any(term in file.name.upper() for term in ("LICENSE", "COPYING", "NOTICE")):
            dest = notices / dist.name / Path(*file.parts[1:])
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file.locate(), dest)
subprocess.run([sys.executable, "-I", "-m", "PyInstaller", "--noconfirm", "--log-level=WARN",
                "--distpath", "../dist", "being-skydive.spec", "--", bundle_id, identity], check=True)
