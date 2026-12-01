#import <Cocoa/Cocoa.h>
#include <node_api.h>

// NSOpenPanel has no dismiss method on the Electron dialog object. cancel: is what the
// Cancel button calls, so the completion handler receives NSModalResponseCancel instead of
// the current folder (endSheet: reports the folder as chosen).
static napi_value CancelOpenPanels(napi_env env, napi_callback_info info) {
  int cancelled = 0;
  NSMutableSet *seen = [NSMutableSet set];
  for (NSWindow *window in [[NSApp windows] copy]) {
    NSMutableArray<NSSavePanel *> *panels = [NSMutableArray array];
    if ([window.attachedSheet isKindOfClass:[NSSavePanel class]]) [panels addObject:(NSSavePanel *)window.attachedSheet];
    if ([window isKindOfClass:[NSSavePanel class]]) [panels addObject:(NSSavePanel *)window];
    for (NSSavePanel *panel in panels) {
      if ([seen containsObject:panel]) continue;
      [seen addObject:panel];
      [NSAnimationContext beginGrouping];
      NSAnimationContext.currentContext.duration = 0;
      [panel cancel:nil];
      [NSAnimationContext endGrouping];
      cancelled++;
    }
  }
  napi_value result;
  napi_create_int32(env, cancelled, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value cancel_fn;
  napi_create_function(env, "cancelOpenPanels", NAPI_AUTO_LENGTH, CancelOpenPanels, NULL, &cancel_fn);
  napi_set_named_property(env, exports, "cancelOpenPanels", cancel_fn);
  return exports;
}
