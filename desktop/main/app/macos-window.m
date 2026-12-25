#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <node_api.h>
#include <string.h>

static NSWindow *windowFromHandle(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value handle;
  void *bytes;
  size_t length;
  if (napi_get_cb_info(env, info, &argc, &handle, NULL, NULL) != napi_ok ||
      argc != 1 || napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok ||
      length != sizeof(void *)) {
    napi_throw_type_error(env, NULL, "Expected an Electron native view handle");
    return nil;
  }

  void *pointer;
  memcpy(&pointer, bytes, sizeof(pointer));
  return [(__bridge NSView *)pointer window];
}

static napi_value layoutWindowButtons(napi_env env, napi_callback_info info) {
  NSWindow *window = windowFromHandle(env, info);
  const NSWindowButton buttons[] = {NSWindowCloseButton, NSWindowMiniaturizeButton, NSWindowZoomButton};
  for (int i = 0; i < 3; ++i) {
    NSButton *button = [window standardWindowButton:buttons[i]];
    NSRect frame = button.frame;
    // Center three 12 pt circles with 6 pt gaps in the 66 pt navigation rail.
    frame.origin.x = 33 + (i - 1) * 18 - NSWidth(frame) / 2;
    [button setFrameOrigin:frame.origin];
    // Scale the artwork inside its original hit area. Always derive from the unscaled frame.
    CGFloat inset = (NSWidth(frame) / 12 - 1) * NSWidth(frame) / 2;
    button.bounds = NSInsetRect((NSRect){NSZeroPoint, frame.size}, -inset, -inset);
  }
  return NULL;
}

static napi_value configureFloatingWindow(napi_env env, napi_callback_info info) {
  if (@available(macOS 13.0, *)) {
    NSWindow *window = windowFromHandle(env, info);
    window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllApplications |
                                NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorIgnoresCycle;
  }
  return NULL;
}

// Only Being requests screen access. The Portal child performs a passive preflight.
static napi_value requestScreenCaptureAccess(napi_env env, napi_callback_info info) {
  CGRequestScreenCaptureAccess();
  return NULL;
}

extern napi_value skydiveCapture(napi_env, napi_callback_info);
extern napi_value skydiveDisplay(napi_env, napi_callback_info);
extern napi_value skydiveCanType(napi_env, napi_callback_info);
extern napi_value skydiveKey(napi_env, napi_callback_info);
extern napi_value skydivePointer(napi_env, napi_callback_info);
extern napi_value skydivePasteboard(napi_env, napi_callback_info);
extern napi_value skydiveEscape(napi_env, napi_callback_info);
extern napi_value skydiveInputMonitoring(napi_env, napi_callback_info);

NAPI_MODULE_INIT() {
  const napi_property_descriptor functions[] = {
    { .utf8name = "configureFloatingWindow", .method = configureFloatingWindow },
    { .utf8name = "layoutWindowButtons", .method = layoutWindowButtons },
    { .utf8name = "requestScreenCaptureAccess", .method = requestScreenCaptureAccess },
    { .utf8name = "skydiveCapture", .method = skydiveCapture },
    { .utf8name = "skydiveDisplay", .method = skydiveDisplay },
    { .utf8name = "skydiveCanType", .method = skydiveCanType },
    { .utf8name = "skydiveKey", .method = skydiveKey },
    { .utf8name = "skydivePointer", .method = skydivePointer },
    { .utf8name = "skydivePasteboard", .method = skydivePasteboard },
    { .utf8name = "skydiveEscape", .method = skydiveEscape },
    { .utf8name = "skydiveInputMonitoring", .method = skydiveInputMonitoring },
  };
  napi_define_properties(env, exports, sizeof(functions) / sizeof(functions[0]), functions);
  return exports;
}
