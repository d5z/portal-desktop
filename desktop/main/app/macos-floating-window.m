#import <AppKit/AppKit.h>
#include <node_api.h>
#include <string.h>

static napi_value configureFloatingWindow(napi_env env, napi_callback_info info) {
  if (@available(macOS 13.0, *)) {
    size_t argc = 1;
    napi_value handle;
    void *bytes;
    size_t length;
    if (napi_get_cb_info(env, info, &argc, &handle, NULL, NULL) != napi_ok ||
        argc != 1 || napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok ||
        length != sizeof(void *)) {
      napi_throw_type_error(env, NULL, "Expected an Electron native view handle");
      return NULL;
    }

    void *pointer;
    memcpy(&pointer, bytes, sizeof(pointer));
    NSWindow *window = [(__bridge NSView *)pointer window];
    window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllApplications |
                                NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorIgnoresCycle;
  }
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value configure;
  napi_create_function(env, "configureFloatingWindow", NAPI_AUTO_LENGTH,
                       configureFloatingWindow, NULL, &configure);
  return configure;
}
