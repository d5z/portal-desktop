// Standalone native test. No AX connection, application or input events.
// swiftc -parse-as-library heart-portal/portal/src/computer/macos/*.swift tests/packaging/portal-computer-focus.swift -o /tmp/portal-focus && /tmp/portal-focus
import Foundation
import ScreenCaptureKit

@main
struct FocusChecks {
    static func main() throws {
        typealias Focus = KeyboardInputSafety.TextFocus
        func check(_ probes: [Focus], restored: Bool = true, attempts: Int, ready: Bool) {
            var reads = 0
            var restores = 0
            var waits = 0
            let result = KeyboardInputSafety.settleTextFocus(
                read: {
                    defer { reads += 1 }
                    return probes[reads]
                },
                restore: {
                    restores += 1
                    return restored
                },
                sleep: { _ in waits += 1 }
            )
            precondition(result == ready && restores == attempts)
            precondition(reads == probes.count && waits == reads - 1)
        }
        check([.original], attempts: 0, ready: true)
        check([.absent, .unavailable, .original], attempts: 0, ready: true)
        check([.absent, .changed], attempts: 0, ready: false)
        check([.absent, .absent, .absent, .original], attempts: 1, ready: true)
        check([.absent, .absent, .absent, .changed], attempts: 1, ready: false)
        check([.absent, .absent, .absent], restored: false, attempts: 1, ready: false)
        check(Array(repeating: .absent, count: 5), attempts: 1, ready: false)
        check(Array(repeating: .unavailable, count: 5), attempts: 0, ready: false)

        enum Stop: Error { case locked }
        do {
            _ = try KeyboardInputSafety.settleTextFocus(
                read: { throw Stop.locked },
                restore: { fatalError("Must not restore after screen lock") }
            )
            fatalError("Must propagate screen lock")
        } catch Stop.locked {}
        print("Portal keyboard preflight passed")
        if #available(macOS 13, *) {
            typealias Failure = WindowPreview.Failure
            func streamError(_ code: SCStreamError.Code) -> Failure {
                Failure.from(NSError(domain: SCStreamErrorDomain, code: code.rawValue))
            }
            precondition(streamError(.userStopped) == .userStopped)
            precondition(streamError(.userDeclined) == .permission)
            precondition(streamError(.failedApplicationConnectionInterrupted).canRetry)
            precondition(Failure.timeout.canRetry)
            for terminal in [Failure.locked, .permission, .protected, .window, .userStopped] {
                precondition(!terminal.canRetry)
            }
            print("Portal preview recovery policy passed")
        }
    }
}
