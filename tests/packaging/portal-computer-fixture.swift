import AppKit

final class PointerFixture: NSView {
    private var dragged = false
    private var movedSystemCursor = false
    private(set) var rightClicks = 0

    // Sample at delivery. A driver that warps the cursor back on return could
    // pass a before/after check while still interrupting a user's gesture.
    private func checkCursor(_ event: NSEvent) {
        guard let point = window?.convertPoint(toScreen: event.locationInWindow) else { return }
        let cursor = NSEvent.mouseLocation
        if hypot(point.x - cursor.x, point.y - cursor.y) <= 2 {
            movedSystemCursor = true
            window?.title = "Fixture moved the system cursor"
        }
    }

    private func report(_ action: String, _ event: NSEvent) {
        checkCursor(event)
        if !movedSystemCursor { window?.title = "Fixture " + action }
    }

    override func scrollWheel(with event: NSEvent) { report("scrolled", event) }
    override func mouseDown(with event: NSEvent) {
        dragged = false
        checkCursor(event)
    }
    override func mouseDragged(with event: NSEvent) {
        dragged = true
        checkCursor(event)
    }
    override func mouseUp(with event: NSEvent) {
        report(dragged ? "dragged" : "clicked", event)
    }
    override func rightMouseDown(with event: NSEvent) {
        rightClicks += 1
        report("right clicked", event)
    }
    override func otherMouseDown(with event: NSEvent) { report("middle clicked", event) }
}

final class Fixture: NSObject, NSApplicationDelegate {
    let second = NSWindow(contentRect:NSRect(x:550, y:100, width:190, height:90),styleMask:[.titled,.closable],backing:.buffered,defer:false)
    let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 420, height: 220), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let field = NSTextField(frame: NSRect(x: 25, y: 135, width: 360, height: 30))
    let pointer = PointerFixture(frame: NSRect(x: 215, y: 20, width: 180, height: 38))
    private var delayed: NSWindow?
    private var reopenCount = 0
    private var waitingForReopen = false
    private var backgroundSurface: NSWindow?

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        reopenCount += 1
        if waitingForReopen {
            waitingForReopen = false
            backgroundSurface?.close()
            backgroundSurface = nil
            window.makeKeyAndOrderFront(nil)
        }
        return false
    }

    override init() {
        super.init()
        second.title = "Portal Computer other fixture"
        second.isReleasedWhenClosed = false
        second.animationBehavior = .none
        let dismiss = NSButton(title: "Dismiss fixture", target: self, action: #selector(dismissSecond))
        dismiss.frame = NSRect(x: 10, y: 25, width: 170, height: 32)
        second.contentView!.addSubview(dismiss)
        window.title = "Portal Computer isolated fixture"
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        field.stringValue = "initial-value"
        field.setAccessibilityLabel("Fixture input")
        window.contentView!.addSubview(field)
        let button = NSButton(title: "Apply fixture", target: self, action: #selector(apply))
        button.frame = NSRect(x: 25, y: 75, width: 180, height: 32)
        window.contentView!.addSubview(button)
        let secure = NSSecureTextField(frame: NSRect(x: 230, y: 75, width: 150, height: 30))
        secure.stringValue = "DO_NOT_EXPOSE_FIXTURE_PASSWORD"
        secure.setAccessibilityLabel("Fixture password")
        window.contentView!.addSubview(secure)
        let large = NSButton(title: "Show large fixture", target: self, action: #selector(showLarge))
        large.frame = NSRect(x: 25, y: 25, width: 180, height: 32)
        window.contentView!.addSubview(large)
        window.contentView!.addSubview(pointer)
    }

    @objc func dismissSecond() { second.close() }

    @objc func showLarge() {
        let content = window.contentView!
        for child in content.subviews { child.removeFromSuperview() }
        for index in 0..<260 {
            let label = NSTextField(labelWithString: "Fixture item \(index)")
            label.font = .systemFont(ofSize: 6)
            label.frame = NSRect(x: 5 + (index % 10) * 41, y: 45 + (index / 10) * 6, width: 40, height: 6)
            content.addSubview(label)
        }
        let target = NSTextField(frame: NSRect(x: 5, y: 10, width: 220, height: 24))
        target.stringValue = "large-initial-value"
        target.setAccessibilityLabel("Fixture input")
        content.addSubview(target)
        let button = NSButton(title: "Apply large fixture", target: self, action: #selector(applyLarge))
        button.frame = NSRect(x: 235, y: 10, width: 175, height: 24)
        content.addSubview(button)
        window.displayIfNeeded()
    }

    @objc func applyLarge() {
        window.title = "Portal Computer large fixture applied"
        let content = window.contentView!
        for index in 260..<1250 {
            let label = NSTextField(labelWithString: "Extra item \(index)")
            label.frame = NSRect(x: 5 + index % 400, y: 50 + index % 150, width: 10, height: 6)
            content.addSubview(label)
        }
        let tail = NSTextField(frame: NSRect(x: 5, y: 180, width: 220, height: 24))
        tail.setAccessibilityLabel("Last draft")
        content.addSubview(tail)
        window.displayIfNeeded()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        second.orderBack(nil)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(field)
        NSApp.activate(ignoringOtherApps: true)
        // The test process starts from a terminal. AppKit may decline activation
        // while another app is active. Keep pointer tests on this fixture only.
        window.orderFrontRegardless()
        DispatchQueue.main.async {
            self.window.displayIfNeeded()
            print("{\"pid\":\(ProcessInfo.processInfo.processIdentifier),\"window_id\":\(self.window.windowNumber)}")
            fflush(stdout)
            DispatchQueue.global().async {
                while let command = readLine() {
                    DispatchQueue.main.sync { self.handle(command) }
                }
            }
        }
    }

    private func handle(_ command: String) {
        switch command {
        case "pointerState":
            print("{\"focused\":\(NSApp.isActive && window.isKeyWindow),\"rightClicks\":\(pointer.rightClicks)}")
            fflush(stdout)
            return
        case let query where query.hasPrefix("marker "):
            // Only inspect the test driver's panel. No desktop pixels or titles.
            let pid = pid_t(query.dropFirst(7))
            let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, 0) as? [[String: Any]] ?? []
            let frame = windows.compactMap { row -> CGRect? in
                guard row[kCGWindowOwnerPID as String] as? pid_t == pid,
                      let dict = row[kCGWindowBounds as String] as? NSDictionary,
                      let bounds = CGRect(dictionaryRepresentation: dict),
                      bounds.size == CGSize(width: 40, height: 40) else { return nil }
                return bounds
            }.first
            let x = (frame?.midX ?? 0) - window.frame.minX
            let y = (frame?.midY ?? 0) - (CGDisplayBounds(CGMainDisplayID()).height - window.frame.maxY)
            print("{\"visible\":\(frame != nil),\"active\":\(NSApp.isActive),\"x\":\(x / window.frame.width),\"y\":\(y / window.frame.height)}")
            fflush(stdout)
            return
        case "hide": NSApp.hide(nil)
        case "focusSecond": second.makeKeyAndOrderFront(nil)
        case "dismissToTray":
            waitingForReopen = true
            window.close()
            second.close()
            // A tray app can retain a normal-layer surface that is not an AX window.
            let surface = NSWindow(contentRect: window.frame, styleMask: .borderless, backing: .buffered, defer: false)
            surface.isReleasedWhenClosed = false
            surface.setAccessibilityRole(.group)
            surface.orderFront(nil)
            surface.orderOut(nil)
            backgroundSurface = surface
        case "close":
            window.close()
            second.close()
        case "showLater":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                let newWindow = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 420, height: 320),
                                         styleMask: [.titled, .closable], backing: .buffered, defer: false)
                newWindow.title = "Portal Computer delayed fixture"
                let input = NSTextField(frame: NSRect(x: 25, y: 275, width: 360, height: 30))
                input.setAccessibilityLabel("Delayed fixture input")
                newWindow.contentView!.addSubview(input)
                // A dense image forces the compact PNG downscale even at 1x.
                let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 400, pixelsHigh: 250,
                    bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false, isPlanar: false,
                    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
                arc4random_buf(bitmap.bitmapData!, bitmap.bytesPerPlane)
                let image = NSImage(size: bitmap.size)
                image.addRepresentation(bitmap)
                let sample = NSImageView(frame: NSRect(x: 10, y: 10, width: 400, height: 250))
                sample.image = image
                newWindow.contentView!.addSubview(sample)
                self.delayed = newWindow
                newWindow.makeKeyAndOrderFront(nil)
                newWindow.displayIfNeeded()
            }
        case "state": break
        default: return
        }
        print("{\"hidden\":\(NSApp.isHidden),\"visible\":\(window.isVisible || second.isVisible),\"reopenCount\":\(reopenCount),\"delayedId\":\(delayed?.windowNumber ?? -1)}")
        fflush(stdout)
    }

    @objc func apply() { field.stringValue = "clicked-value" }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
app.delegate = fixture
app.run()
