#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <node_api.h>
#include <unistd.h>

typedef struct {
  pid_t childPID;
  CGRect region;
  int maxWidth;
  int quality;
  napi_async_work work;
  napi_deferred deferred;
  CFDataRef jpeg;
} Capture;

static bool otherProcess(pid_t pid, pid_t childPID) {
  return pid > 0 && pid != getpid() && pid != childPID;
}

// Called on a Node worker. Late framework callbacks never touch the released request.
static CGImageRef copyFilteredFrame(const Capture *request, CGDirectDisplayID displayID)
    API_AVAILABLE(macos(14.0)) {
  dispatch_semaphore_t ready = dispatch_semaphore_create(0);
  dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC);
  __block SCShareableContent *content;
  [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *result, NSError *error) {
    if (!error) content = result;
    dispatch_semaphore_signal(ready);
  }];
  if (dispatch_semaphore_wait(ready, deadline) || !content) return NULL;
  SCDisplay *display = nil;
  for (SCDisplay *candidate in content.displays) {
    if (candidate.displayID == displayID) display = candidate;
  }
  if (!display || !CGRectContainsRect(display.frame, request->region)) return NULL;

  SCRunningApplication *host = nil, *child = nil;
  for (SCRunningApplication *app in content.applications) {
    if (app.processID == getpid()) host = app;
    if (app.processID == request->childPID) child = app;
  }
  SCContentFilter *filter;
  if (host && child) {
    filter = [[SCContentFilter alloc] initWithDisplay:display excludingApplications:@[host, child]
                                    exceptingWindows:@[]];
  } else {
    // Hidden apps may be absent. In that case only include known third-party windows.
    NSMutableArray *windows = [NSMutableArray array];
    for (SCWindow *window in content.windows) {
      if (window.isOnScreen && otherProcess(window.owningApplication.processID, request->childPID)) {
        [windows addObject:window];
      }
    }
    if (!windows.count) return NULL;
    filter = [[SCContentFilter alloc] initWithDisplay:display includingWindows:windows];
  }
  if (!filter) return NULL;

  // sourceRect is in display points. Output resolution and the JPEG limit are in pixels.
  SCStreamConfiguration *config = [SCStreamConfiguration new];
  config.sourceRect = request->region;
  CGSize size = request->region.size;
  config.width = MIN(request->maxWidth, lround(size.width * filter.pointPixelScale));
  config.height = MAX(1, lround(config.width * size.height / size.width));
  config.showsCursor = NO;
  config.colorSpaceName = kCGColorSpaceSRGB;
  __block id frame;
  [SCScreenshotManager captureImageWithFilter:filter configuration:config
      completionHandler:^(CGImageRef image, NSError *error) {
        if (!error) frame = (__bridge id)image;
        dispatch_semaphore_signal(ready);
      }];
  if (dispatch_semaphore_wait(ready, deadline) || !frame) return NULL;
  return CGImageRetain((__bridge CGImageRef)frame);
}

// macOS 12–13: keep WindowServer's front-to-back order and unboxed window IDs.
static CGImageRef copyLegacyFrame(const Capture *request) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
  CFMutableArrayRef ids = CFArrayCreateMutable(NULL, 0, NULL);
  for (NSDictionary *window in windows) {
    pid_t owner = [window[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    CGWindowID number = [window[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    if (number && otherProcess(owner, request->childPID)) {
      CFArrayAppendValue(ids, (const void *)(uintptr_t)number);
    }
  }
  CGImageRef image = NULL;
  if (CFArrayGetCount(ids)) {
    image = CGWindowListCreateImageFromArray(request->region, ids,
        kCGWindowImageShouldBeOpaque | kCGWindowImageBestResolution);
  }
  CFRelease(ids);
  return image;
}

static void capture(napi_env env, void *data) {
  @autoreleasepool {
    Capture *request = data;
    CGDirectDisplayID display = CGMainDisplayID();
    if (!CGRectContainsRect(CGDisplayBounds(display), request->region) || !CGPreflightScreenCaptureAccess()) return;
    CGImageRef frame;
    if (@available(macOS 14.0, *)) frame = copyFilteredFrame(request, display);
    else frame = copyLegacyFrame(request);
    if (!frame) return;

    NSMutableData *jpeg = [NSMutableData data];
    CGImageDestinationRef out = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg,
                                                                CFSTR("public.jpeg"), 1, NULL);
    if (out) {
      // ImageIO constrains the longer edge, while the model specifies a width.
      double width = CGImageGetWidth(frame), height = CGImageGetHeight(frame);
      double scale = MIN(1, request->maxWidth / width);
      NSDictionary *options = @{
        (__bridge NSString *)kCGImageDestinationImageMaxPixelSize: @(lround(MAX(width, height) * scale)),
        (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(request->quality / 100.0),
      };
      CGImageDestinationAddImage(out, frame, (__bridge CFDictionaryRef)options);
      if (CGImageDestinationFinalize(out)) request->jpeg = CFBridgingRetain(jpeg);
      CFRelease(out);
    }
    CGImageRelease(frame);
  }
}

static void completeCapture(napi_env env, napi_status status, void *data) {
  Capture *request = data;
  napi_value result;
  if (status == napi_ok && request->jpeg &&
      napi_create_buffer_copy(env, CFDataGetLength(request->jpeg), CFDataGetBytePtr(request->jpeg),
                              NULL, &result) == napi_ok) {
    napi_resolve_deferred(env, request->deferred, result);
  } else {
    napi_value message;
    napi_create_string_utf8(env, "Filtered screen capture unavailable", NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, NULL, message, &result);
    napi_reject_deferred(env, request->deferred, result);
  }
  if (request->jpeg) CFRelease(request->jpeg);
  if (request->work) napi_delete_async_work(env, request->work);
  free(request);
}

napi_value skydiveCapture(napi_env env, napi_callback_info info) {
  size_t argc = 8;
  napi_value args[8], promise, name;
  double v[7];
  bool valid = napi_get_cb_info(env, info, &argc, args, NULL, NULL) == napi_ok && argc == 7;
  for (size_t i = 0; valid && i < 7; ++i) {
    valid = napi_get_value_double(env, args[i], &v[i]) == napi_ok &&
            v[i] >= 0 && v[i] <= INT32_MAX && v[i] == trunc(v[i]);
  }
  if (!valid || v[0] < 1 || v[0] == getpid() || v[3] < 1 || v[4] < 1 ||
      v[5] < 1 || v[5] > 4096 || v[6] < 1 || v[6] > 100) {
    napi_throw_range_error(env, NULL, "Invalid screen capture arguments");
    return NULL;
  }
  Capture *request = calloc(1, sizeof(*request));
  request->childPID = (pid_t)v[0];
  request->region = CGRectMake(v[1], v[2], v[3], v[4]);
  request->maxWidth = (int)v[5];
  request->quality = (int)v[6];
  napi_create_promise(env, &request->deferred, &promise);
  napi_create_string_utf8(env, "SkydiveCapture", NAPI_AUTO_LENGTH, &name);
  if (napi_create_async_work(env, NULL, name, capture, completeCapture, request, &request->work) != napi_ok ||
      napi_queue_async_work(env, request->work) != napi_ok) {
    completeCapture(env, napi_generic_failure, request);
  }
  return promise;
}
