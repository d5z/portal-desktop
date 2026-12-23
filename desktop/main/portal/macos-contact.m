#import <Contacts/Contacts.h>
#import <ContactsUI/ContactsUI.h>
#import <PhotosUI/PhotosUI.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <ImageIO/ImageIO.h>
#include <node_api.h>
#include <string.h>
#include <math.h>

// Pick a single system-provided value without opening the address book or photo library.
@interface SystemChoice : NSObject <CNContactPickerDelegate, PHPickerViewControllerDelegate, NSWindowDelegate>
@property(nonatomic, strong) CNContactPicker *contact;
@property(nonatomic, strong) NSWindow *sheet;
@property(nonatomic, strong) NSProgress *loading;
@property(nonatomic) uint32_t limit;
@property(nonatomic) napi_threadsafe_function reply;
- (void)finish:(id)value;
@end
static SystemChoice *active;

static void Deliver(napi_env env, napi_value callback, void *context, void *data) {
  id result = (__bridge_transfer id)data;
  if (!env) return;
  napi_value value;
  napi_get_undefined(env, &value);
  if (result == NSNull.null) {
    napi_reject_deferred(env, (napi_deferred)context, value);
    return;
  }
  if ([result isKindOfClass:NSString.class]) {
    NSData *address = [result dataUsingEncoding:NSUTF8StringEncoding];
    napi_create_string_utf8(env, address.bytes, address.length, &value);
  } else if ([result isKindOfClass:NSData.class]) {
    NSData *image = result;
    napi_create_buffer_copy(env, image.length, image.bytes, NULL, &value);
  }
  napi_resolve_deferred(env, (napi_deferred)context, value);
}

// The provider owns this temporary URL. Encode the oriented pixels only,
// without filename, original metadata, location or a Live Photo's video.
static NSData *StillImage(NSURL *url, uint32_t limit) {
  if (!url.isFileURL) return nil;
  CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
  if (!source) return nil;
  NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
  double width = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
  double height = [info[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
  CGImageRef pixels = NULL;
  if (width > 0 && height > 0) {
    double scale = MIN(1, sqrt(limit / (width * height * 4)));
    NSDictionary *options = @{
      (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
      (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
      (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(floor(MAX(width, height) * scale))
    };
    pixels = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
  }
  CFRelease(source);
  if (!pixels) return nil;
  NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:pixels];
  CGImageRelease(pixels);
  NSData *jpeg = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG properties:@{}];
  return jpeg.length && jpeg.length <= limit ? jpeg : nil;
}

@implementation SystemChoice
- (void)finish:(id)value {
  if (active != self) return;
  self.contact.delegate = nil;
  [self.contact close];
  self.sheet.delegate = nil;
  [self.sheet.sheetParent endSheet:self.sheet];
  [self.loading cancel];
  void *data = (__bridge_retained void *)value;
  if (napi_call_threadsafe_function(self.reply, data, napi_tsfn_nonblocking) != napi_ok)
    CFBridgingRelease(data);
  napi_release_threadsafe_function(self.reply, napi_tsfn_release);
  active = nil;
}
- (void)contactPicker:(CNContactPicker *)picker didSelectContactProperty:(CNContactProperty *)property {
  if ([property.key isEqual:CNContactEmailAddressesKey] && [property.value isKindOfClass:NSString.class])
    [self finish:property.value];
}
- (void)contactPickerDidClose:(CNContactPicker *)picker {
  [self finish:nil];
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
  [self finish:nil];
  return NO;
}
- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results API_AVAILABLE(macos(13.0)) {
  if (active != self || self.loading) return;
  picker.delegate = nil;
  if (results.count != 1) {
    [self finish:nil];
    return;
  }
  [self.sheet.sheetParent endSheet:self.sheet];
  uint32_t limit = self.limit;
  __weak SystemChoice *choice = self;
  self.loading = [results.firstObject.itemProvider loadFileRepresentationForTypeIdentifier:UTTypeImage.identifier
    completionHandler:^(NSURL *url, NSError *error) {
      @autoreleasepool {
        if (!choice || choice.loading.cancelled) return;
        NSData *image = error ? nil : StillImage(url, limit);
        dispatch_async(dispatch_get_main_queue(), ^{
          [choice finish:(id)image ?: NSNull.null];
        });
      }
    }];
}
@end

static napi_value Pick(napi_env env, napi_callback_info info) {
  size_t count = 2, length;
  napi_value args[2], name, promise;
  uint32_t limit = 0;
  void *bytes, *pointer, *photo;
  if (active || ![NSThread isMainThread] ||
      napi_get_cb_info(env, info, &count, args, NULL, &photo) != napi_ok ||
      count != (photo ? 2 : 1) ||
      (photo && (napi_get_value_uint32(env, args[1], &limit) != napi_ok || !limit)) ||
      napi_get_buffer_info(env, args[0], &bytes, &length) != napi_ok || length != sizeof(pointer)) {
    napi_throw_error(env, NULL, "Picker unavailable");
    return NULL;
  }
  memcpy(&pointer, bytes, sizeof(pointer));
  NSView *view = (__bridge NSView *)pointer;
  napi_deferred deferred;
  napi_threadsafe_function reply;
  if (!view.window.isKeyWindow ||
      napi_create_promise(env, &deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, photo ? "pickPhoto" : "contactEmail", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, deferred, Deliver, &reply) != napi_ok) {
    napi_throw_error(env, NULL, "Picker unavailable");
    return NULL;
  }
  active = [SystemChoice new];
  active.reply = reply;
  if (photo) {
    if (@available(macOS 13.0, *)) {
      PHPickerConfiguration *config = [PHPickerConfiguration new];
      config.filter = PHPickerFilter.imagesFilter;
      config.selectionLimit = 1;
      PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:config];
      picker.delegate = active;
      active.limit = limit;
      active.sheet = [NSWindow windowWithContentViewController:picker];
      active.sheet.delegate = active;
      [view.window beginSheet:active.sheet completionHandler:nil];
    } else {
      [active finish:NSNull.null];
    }
  } else {
    active.contact = [CNContactPicker new];
    active.contact.displayedKeys = @[CNContactEmailAddressesKey];
    active.contact.delegate = active;
    NSRect anchor = NSMakeRect(NSMidX(view.bounds), NSMidY(view.bounds), 1, 1);
    [active.contact showRelativeToRect:anchor ofView:view preferredEdge:NSMaxYEdge];
  }
  return promise;
}

static napi_value Close(napi_env env, napi_callback_info info) {
  [active finish:nil];
  return NULL;
}

NAPI_MODULE_INIT() {
  static char photo;
  napi_property_descriptor methods[] = {
    {"pick", NULL, Pick, NULL, NULL, NULL, napi_default, NULL},
    {"photo", NULL, Pick, NULL, NULL, NULL, napi_default, &photo},
    {"close", NULL, Close, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
