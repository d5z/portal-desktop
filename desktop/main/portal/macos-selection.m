#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <ScriptingBridge/ScriptingBridge.h>

// Resolve a running system handler by the URL protocols in its bundle.
// Do not open a URL, launch a default third-party handler or accept a PID from JS.
static NSRunningApplication *Handler(BOOL mail) {
  NSArray *protocols = mail ? @[@"mailto:"] : @[@"applenotes:", @"x-apple-notes:", @"notes:"];
  NSRunningApplication *found = nil;
  for (NSString *scheme in protocols) {
    NSURL *request = [NSURL URLWithString:scheme];
    for (NSURL *url in [NSWorkspace.sharedWorkspace URLsForApplicationsToOpenURL:request]) {
      NSURLRelationship relationship;
      if (![NSFileManager.defaultManager getRelationship:&relationship ofDirectory:NSApplicationDirectory
          inDomain:NSSystemDomainMask toItemAtURL:url error:nil] ||
          relationship != NSURLRelationshipContains) continue;
      NSString *identifier = [NSBundle bundleWithURL:url].bundleIdentifier;
      if (!identifier.length) continue;
      for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier]) {
        if (![app.bundleURL isEqual:url]) continue;
        if (found && found.processIdentifier != app.processIdentifier) return nil;
        found = app;
      }
    }
  }
  return found;
}

static NSString *Permission(NSRunningApplication *target, BOOL prompt) {
  if (!target || target.terminated) return @"unknown";
  NSAppleEventDescriptor *address = [NSAppleEventDescriptor descriptorWithProcessIdentifier:target.processIdentifier];
  OSStatus status = AEDeterminePermissionToAutomateTarget(address.aeDesc, typeWildCard, typeWildCard, prompt);
  if (status == noErr) return @"granted";
  if (status == errAEEventNotPermitted) return @"denied";
  return @"unknown";
}

// Scripting Bridge exposes the target's dictionary as properties. Never request
// the complete properties record, which can include the body or attachments.
static NSDictionary *Snapshot(SBApplication *app, BOOL mail, SBObject **reference) {
  NSArray *selection = [app valueForKey:@"selection"];
  if (![selection isKindOfClass:NSArray.class] || selection.count != 1) return nil;
  SBObject *item = selection.firstObject;
  if (![item isKindOfClass:[app classForScriptingClass:mail ? @"message" : @"note"]]) return nil;
  if (!mail && ![[item valueForKey:@"passwordProtected"] isEqual:@NO]) return nil;
  id identifier = [item valueForKey:@"id"];
  NSString *title = [item valueForKey:mail ? @"subject" : @"name"];
  NSDate *date = [item valueForKey:mail ? @"dateReceived" : @"modificationDate"];
  SBObject *folder = [item valueForKey:mail ? @"mailbox" : @"container"];
  NSString *collection = [folder valueForKey:@"name"];
  SBObject *account = [folder valueForKey:mail ? @"account" : @"container"];
  if (!mail) {
    while ([account isKindOfClass:[app classForScriptingClass:@"folder"]]) {
      NSString *parent = [account valueForKey:@"name"];
      if (!parent.length) return nil;
      collection = [NSString stringWithFormat:@"%@ / %@", parent, collection];
      account = [account valueForKey:@"container"];
    }
  }
  if (![account isKindOfClass:[app classForScriptingClass:@"account"]]) return nil;
  NSString *accountID = [account valueForKey:@"id"];
  NSString *name = [account valueForKey:@"name"];
  NSString *folderID = mail ? collection : [folder valueForKey:@"id"];
  if (!identifier || !accountID.length || !name.length || !collection.length ||
      !folderID.length || !title.length || ![date isKindOfClass:NSDate.class]) return nil;
  NSTimeZone *zone = [NSTimeZone systemTimeZone];
  NSDateFormatter *formatter = [NSDateFormatter new];
  formatter.dateStyle = NSDateFormatterMediumStyle;
  formatter.timeStyle = NSDateFormatterShortStyle;
  formatter.timeZone = zone;
  NSString *label = [NSString stringWithFormat:@"%@ · %@\n%@ · %@\n%@", name, collection,
                     [formatter stringFromDate:date], zone.name, title];
  NSArray *key = @[accountID, folderID, identifier, @(date.timeIntervalSinceReferenceDate), zone.name];
  NSData *data = [NSJSONSerialization dataWithJSONObject:key options:0 error:nil];
  if (!data) return nil;
  if (reference) *reference = item;
  return @{@"id": [data base64EncodedStringWithOptions:0], @"label": label};
}

id ExecuteSelection(NSDictionary *request) {
  @try {
    BOOL mail = [request[@"source"] isEqual:@"mail"];
    NSString *kind = request[@"kind"];
    NSRunningApplication *target = Handler(mail);
    if ([kind isEqual:@"access"]) {
      BOOL prompt = [request[@"prompt"] boolValue];
      if (!target && prompt) return nil;
      return Permission(target, prompt);
    }
    if (![Permission(target, NO) isEqual:@"granted"]) return nil;
    SBApplication *app = [SBApplication applicationWithProcessIdentifier:target.processIdentifier];
    app.sendMode = kAEWaitReply | kAENeverInteract | kAEDontReconnect;
    SBObject *item = nil;
    NSDictionary *before = Snapshot(app, mail, &item);
    if ([kind isEqual:@"selected"]) return before;
    if (![kind isEqual:@"read"] || ![before[@"id"] isEqual:request[@"id"]] ||
        ![before[@"label"] isEqual:request[@"label"]] || target.terminated) return nil;
    id text = [item valueForKey:mail ? @"content" : @"plaintext"];
    if ([text isKindOfClass:SBObject.class]) text = [(SBObject *)text get];
    if (![text isKindOfClass:NSString.class] || ![Permission(target, NO) isEqual:@"granted"] ||
        ![before isEqual:Snapshot(app, mail, NULL)]) return nil;
    return text;
  } @catch (NSException *error) {
    // Unsupported dictionaries and objects that disappear mid-request fail closed.
    return nil;
  }
}
