#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#include <node_api.h>

// These synchronous entry points run on Being's main thread, including TIS and AppKit.
static napi_value inputError(napi_env env, const char *reason) {
  napi_throw_error(env, NULL, reason);
  return NULL;
}

static NSString *inputName(napi_env env, napi_value value) {
  char buffer[16];
  size_t length;
  if (napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &length) != napi_ok ||
      !length || length >= sizeof(buffer) - 1 || memchr(buffer, 0, length)) return nil;
  return [NSString stringWithUTF8String:buffer];
}

static bool inputInteger(napi_env env, napi_value value, int min, int max, int *result) {
  double number;
  if (napi_get_value_double(env, value, &number) != napi_ok ||
      !(number >= min && number <= max) || trunc(number) != number) return false;
  *result = (int)number;
  return true;
}

static CGEventFlags inputFlags(int flags) {
  return ((flags & 1) ? kCGEventFlagMaskShift : 0) |
         ((flags & 2) ? kCGEventFlagMaskControl : 0) |
         ((flags & 4) ? kCGEventFlagMaskAlternate : 0) |
         ((flags & 8) ? kCGEventFlagMaskCommand : 0);
}

static void postEvent(CGEventRef event, CGEventFlags flags) {
  CGEventSetFlags(event, flags);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

napi_value skydiveDisplay(napi_env env, napi_callback_info info) {
  CGSize size = CGDisplayBounds(CGMainDisplayID()).size;
  if (size.width <= 0 || size.height <= 0) return inputError(env, "display_unavailable");
  napi_value result, width, height;
  napi_create_array_with_length(env, 2, &result);
  napi_create_double(env, size.width, &width);
  napi_create_double(env, size.height, &height);
  napi_set_element(env, result, 0, width);
  napi_set_element(env, result, 1, height);
  return result;
}

napi_value skydiveInputMonitoring(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, result;
  bool request;
  if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok || count != 1 ||
      napi_get_value_bool(env, arg, &request) != napi_ok) return inputError(env, "invalid_request");
  bool allowed = CGPreflightListenEventAccess();
  if (!allowed && request) allowed = CGRequestListenEventAccess();
  napi_get_boolean(env, allowed, &result);
  return result;
}

napi_value skydiveEscape(napi_env env, napi_callback_info info) {
  napi_value result;
  napi_get_boolean(env, CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, kVK_Escape), &result);
  return result;
}

napi_value skydiveCanType(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, result;
  int childPid;
  if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok || count != 1 ||
      !inputInteger(env, arg, 1, INT_MAX, &childPid)) return inputError(env, "invalid_child");
  pid_t front = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  napi_get_boolean(env, front > 0 && front != getpid() && front != childPid, &result);
  return result;
}

static NSNumber *layoutKey(NSString *key, int flags) {
  if (key.length != 1) {
    return @{
      @"shift": @(kVK_Shift), @"ctrl": @(kVK_Control), @"alt": @(kVK_Option), @"cmd": @(kVK_Command),
      @"enter": @(kVK_Return), @"space": @(kVK_Space), @"tab": @(kVK_Tab),
      @"left": @(kVK_LeftArrow), @"right": @(kVK_RightArrow), @"up": @(kVK_UpArrow), @"down": @(kVK_DownArrow),
      @"backspace": @(kVK_Delete), @"delete": @(kVK_ForwardDelete), @"home": @(kVK_Home),
      @"end": @(kVK_End), @"page_up": @(kVK_PageUp), @"page_down": @(kVK_PageDown)
    }[key];
  }
  if (![@"abcdefghijklmnopqrstuvwxyz0123456789-=[];',./" containsString:key]) return nil;
  // Some layouts (e.g. Dvorak-QWERTY) have a separate map while Command is held.
  // An IME can lack Latin keys, in which case use its ASCII-capable layout.
  UInt32 modifiers = (flags & 8) ? cmdKey >> 8 : 0;
  UInt32 keyboard = LMGetKbdType();
  for (int pass = 0; pass < 2; ++pass) {
    TISInputSourceRef source = pass ? TISCopyCurrentASCIICapableKeyboardLayoutInputSource()
                                    : TISCopyCurrentKeyboardLayoutInputSource();
    if (!source) continue;
    CFDataRef data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    const UCKeyboardLayout *layout = data ? (const UCKeyboardLayout *)CFDataGetBytePtr(data) : NULL;
    for (UInt16 code = 0; layout && code < 128; ++code) {
      UInt32 state = 0;
      UniCharCount length;
      UniChar characters[4];
      if (UCKeyTranslate(layout, code, kUCKeyActionDisplay, modifiers, keyboard, kUCKeyTranslateNoDeadKeysMask,
                         &state, 4, &length, characters) == noErr &&
          length == 1 && characters[0] == [key characterAtIndex:0]) {
        CFRelease(source);
        return @(code);
      }
    }
    CFRelease(source);
  }
  return nil;
}

napi_value skydiveKey(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3];
  bool down;
  int flags;
  if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 3 ||
      napi_get_value_bool(env, args[1], &down) != napi_ok || !inputInteger(env, args[2], 0, 15, &flags))
    return inputError(env, "invalid_key");
  NSString *key = inputName(env, args[0]);
  if (!key) return inputError(env, "invalid_key");
  if (down && !AXIsProcessTrusted()) return inputError(env, "accessibility_required");

  // A layout switch while a key is held must still release the original virtual key.
  static NSMutableDictionary<NSString *, NSNumber *> *pressed;
  if (!pressed) pressed = [NSMutableDictionary dictionary];
  NSNumber *code = pressed[key] ?: layoutKey(key, flags);
  if (!code) return inputError(env, "unsupported_key");
  CGEventRef event = CGEventCreateKeyboardEvent(NULL, code.unsignedShortValue, down);
  if (!event) return inputError(env, "key_event_failed");
  // Match the flags macOS emits for physical arrows and navigation keys.
  CGEventFlags mask = inputFlags(flags);
  switch (code.unsignedShortValue) {
    case kVK_LeftArrow: case kVK_RightArrow: case kVK_UpArrow: case kVK_DownArrow:
      mask |= kCGEventFlagMaskSecondaryFn | kCGEventFlagMaskNumericPad;
      break;
    case kVK_Home: case kVK_PageUp: case kVK_ForwardDelete: case kVK_End: case kVK_PageDown:
      mask |= kCGEventFlagMaskSecondaryFn;
      break;
  }
  postEvent(event, mask);
  if (down) pressed[key] = code;
  else [pressed removeObjectForKey:key];
  return NULL;
}

napi_value skydivePointer(napi_env env, napi_callback_info info) {
  size_t count = 6;
  napi_value args[6];
  int x, y, dx, dy, flags;
  if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 6 ||
      !inputInteger(env, args[1], 0, INT_MAX, &x) || !inputInteger(env, args[2], 0, INT_MAX, &y) ||
      !inputInteger(env, args[3], -30, 30, &dx) || !inputInteger(env, args[4], -30, 30, &dy) ||
      !inputInteger(env, args[5], 0, 15, &flags)) return inputError(env, "invalid_pointer");
  NSString *kind = inputName(env, args[0]);
  CGPoint point = CGPointMake(x, y);
  bool up = [kind isEqualToString:@"up"] || [kind isEqualToString:@"right_up"] || [kind isEqualToString:@"second_up"];
  // A held button must be releasable even after a display or privilege change.
  if (!up) {
    if (x < 50 && y < 34) return inputError(env, "protected_system_menu");
    if (!CGRectContainsPoint(CGDisplayBounds(CGMainDisplayID()), point)) return inputError(env, "out_of_range");
    if (!AXIsProcessTrusted()) return inputError(env, "accessibility_required");
  }
  CGEventRef event;
  if ([kind isEqualToString:@"scroll"]) {
    // pynput's Darwin controller maps each wheel step to ten pixels.
    event = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2, dy * 10, dx * 10, 0);
    if (event) CGEventSetLocation(event, point);
  } else {
    bool right = [kind isEqualToString:@"right_down"] || [kind isEqualToString:@"right_up"];
    bool second = [kind isEqualToString:@"second_down"] || [kind isEqualToString:@"second_up"];
    CGEventType type;
    if ([kind isEqualToString:@"move"]) type = kCGEventMouseMoved;
    else if ([kind isEqualToString:@"drag"]) type = kCGEventLeftMouseDragged;
    else if (up) type = right ? kCGEventRightMouseUp : kCGEventLeftMouseUp;
    else if (right || second || [kind isEqualToString:@"down"]) type = right ? kCGEventRightMouseDown : kCGEventLeftMouseDown;
    else return inputError(env, "unsupported_pointer");
    event = CGEventCreateMouseEvent(NULL, type, point, right ? kCGMouseButtonRight : kCGMouseButtonLeft);
    if (event && type != kCGEventMouseMoved && type != kCGEventLeftMouseDragged)
      CGEventSetIntegerValueField(event, kCGMouseEventClickState, second ? 2 : 1);
  }
  if (!event) return inputError(env, "mouse_event_failed");
  postEvent(event, inputFlags(flags));
  return NULL;
}

// Never return clipboard data to JavaScript or the helper. The owner can restore
// on paste completion, cancellation, session change or application shutdown.
static NSArray<NSPasteboardItem *> *savedItems;
static NSInteger pasteChange;

static bool restorePasteboard(void) {
  if (!savedItems) return true;
  NSArray<NSPasteboardItem *> *items = savedItems;
  savedItems = nil;
  NSPasteboard *board = NSPasteboard.generalPasteboard;
  if (board.changeCount != pasteChange) return true;
  [board clearContents];
  return !items.count || [board writeObjects:items];
}

napi_value skydivePasteboard(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg;
  napi_valuetype type;
  if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok || count != 1 ||
      napi_typeof(env, arg, &type) != napi_ok) return inputError(env, "invalid_text");
  if (!restorePasteboard()) return inputError(env, "pasteboard_restore_failed");
  if (type == napi_null) return NULL;
  char buffer[4000 * 4 + 1];
  size_t length;
  if (napi_get_value_string_utf8(env, arg, NULL, 0, &length) != napi_ok || !length || length >= sizeof(buffer) ||
      napi_get_value_string_utf8(env, arg, buffer, sizeof(buffer), &length) != napi_ok ||
      memchr(buffer, 0, length)) return inputError(env, "invalid_text");
  NSString *text = [NSString stringWithUTF8String:buffer];
  if (!text || [text lengthOfBytesUsingEncoding:NSUTF32LittleEndianStringEncoding] > 4000 * 4)
    return inputError(env, "invalid_text");
  if (!AXIsProcessTrusted()) return inputError(env, "accessibility_required");
  NSPasteboard *board = NSPasteboard.generalPasteboard;
  NSInteger before = board.changeCount;
  NSArray<NSPasteboardItem *> *items = board.pasteboardItems;
  if (!items) return inputError(env, "pasteboard_unavailable");
  NSMutableArray *snapshot = [NSMutableArray array];
  for (NSPasteboardItem *item in items) {
    NSPasteboardItem *copy = [NSPasteboardItem new];
    for (NSPasteboardType format in item.types) {
      NSData *data = [item dataForType:format];
      if (!data || ![copy setData:data forType:format]) return inputError(env, "pasteboard_unavailable");
    }
    [snapshot addObject:copy];
  }
  if (before != board.changeCount) return inputError(env, "pasteboard_changed");
  savedItems = snapshot;
  [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
  bool written = [board setString:text forType:NSPasteboardTypeString];
  pasteChange = board.changeCount;
  if (!written) {
    restorePasteboard();
    return inputError(env, "pasteboard_write_failed");
  }
  return NULL;
}
