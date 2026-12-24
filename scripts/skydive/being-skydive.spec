# Adapted from being-computer-use/Being.spec for the Town-only launcher.
import plistlib
import sys

bundle_id, identity = sys.argv[1:]
mac = sys.platform == "darwin"
hidden = [] if mac else ["pynput.mouse._win32", "pynput.keyboard._win32", "pynput._util.win32", "mss.windows"]
excluded = ["keyring", "PySide6.QtWebEngineCore", "PySide6.QtQml", "PySide6.QtQuick"]
if mac:
    excluded.extend(["pynput", "pyperclip", "mss"])
name = "being-skydive"
icon = "docs/being.png"
entitlements = None
if mac:
    entitlements = "audio-input.plist"
    with open(entitlements, "wb") as f:
        plistlib.dump({"com.apple.security.device.audio-input": True}, f)

datas = [("notices", "notices"), ("docs/being.png", "docs"),
         ("being_cu/assets/silero_vad.onnx", "being_cu/assets")]
a = Analysis(["parent.py"], hiddenimports=hidden, datas=datas, excludes=excluded)
exe = EXE(PYZ(a.pure), a.scripts, [], exclude_binaries=True, name=name,
          console=False, upx=False, icon=icon, codesign_identity=identity or None,
          entitlements_file=entitlements)
dist = COLLECT(exe, a.binaries, a.datas, upx=False, name=name)
if mac:
    app = BUNDLE(dist, name=name + ".app", icon=icon, bundle_identifier=bundle_id,
                 info_plist={"NSMicrophoneUsageDescription": "语音输入时，将语音和本次悬浮栏的近期对话发送至当前 Being 的转写服务，以便识别上下文。",
                             "NSHighResolutionCapable": True, "LSUIElement": True})
