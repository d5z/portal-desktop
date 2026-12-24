#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <node_api.h>

// Run inside the signed desktop app so the process that requests access also
// performs the scoped read. A write-only grant is insufficient.
static NSString *Access(EKEntityType type) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:type];
  if (status == EKAuthorizationStatusRestricted) return @"restricted";
  if (status == EKAuthorizationStatusNotDetermined) return @"unknown";
  if (@available(macOS 14.0, *)) {
    return status == EKAuthorizationStatusFullAccess ? @"granted" : @"denied";
  }
  return status == EKAuthorizationStatusAuthorized ? @"granted" : @"denied";
}

extern id ExecuteSelection(NSDictionary *request);
static id Execute(NSDictionary *request) {
  if ([request[@"source"] isEqual:@"mail"] || [request[@"source"] isEqual:@"notes"])
    return ExecuteSelection(request);
  NSString *kind = request[@"kind"];
  BOOL reminders = [request[@"source"] isEqual:@"reminders"];
  EKEntityType type = reminders ? EKEntityTypeReminder : EKEntityTypeEvent;
  if ([kind isEqual:@"access"] && ![request[@"prompt"] boolValue]) return Access(type);
  EKEventStore *store = [[EKEventStore alloc] init];
  if ([kind isEqual:@"access"]) {
    if ([request[@"prompt"] boolValue] && [Access(type) isEqual:@"unknown"]) {
      dispatch_semaphore_t completed = dispatch_semaphore_create(0);
      void (^done)(BOOL, NSError *) = ^(BOOL granted, NSError *error) {
        dispatch_semaphore_signal(completed);
      };
      if (@available(macOS 14.0, *)) {
        if (reminders) [store requestFullAccessToRemindersWithCompletion:done];
        else [store requestFullAccessToEventsWithCompletion:done];
      } else {
        [store requestAccessToEntityType:type completion:done];
      }
      if (dispatch_semaphore_wait(completed, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC)))
        return @"unknown";
    }
    return Access(type);
  }
  if (![Access(type) isEqual:@"granted"]) return nil;
  NSTimeZone *zone = [NSTimeZone systemTimeZone];
  NSMutableArray *items = [NSMutableArray array];
  EKCalendar *selected = nil;
  for (EKCalendar *calendar in [store calendarsForEntityType:type]) {
    EKSource *source = calendar.source;
    if (!source.title.length || !source.sourceIdentifier.length ||
        !calendar.title.length || !calendar.calendarIdentifier.length) continue;
    NSString *key = [NSString stringWithFormat:@"%lu:%@%@", (unsigned long)source.sourceIdentifier.length,
                     source.sourceIdentifier, calendar.calendarIdentifier];
    NSString *label = [NSString stringWithFormat:@"%@ · %@", source.title, calendar.title];
    [items addObject:@{@"id": key, @"label": label}];
    if ([key isEqual:request[@"id"]] && [label isEqual:request[@"label"]]) selected = calendar;
  }
  if ([kind isEqual:@"calendars"]) return @{@"zone": zone.name, @"items": items};
  if (![kind isEqual:@"read"] || !selected || ![zone.name isEqual:request[@"zone"]]) return nil;

  NSCalendar *local = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  local.timeZone = zone;
  NSDateFormatter *format = [[NSDateFormatter alloc] init];
  format.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
  format.calendar = local;
  format.timeZone = zone;
  format.dateFormat = @"yyyy-MM-dd";
  NSDate *start = [format dateFromString:request[@"day"]];
  if (!start || ![[format stringFromDate:start] isEqual:request[@"day"]]) return nil;
  NSDate *end = [local dateByAddingUnit:NSCalendarUnitDay value:1 toDate:start options:0];
  if (reminders) {
    NSPredicate *due = [store predicateForIncompleteRemindersWithDueDateStarting:start ending:end calendars:@[selected]];
    dispatch_semaphore_t complete = dispatch_semaphore_create(0);
    __block NSArray<EKReminder *> *found;
    id token = [store fetchRemindersMatchingPredicate:due completion:^(NSArray<EKReminder *> *items) {
      found = items;
      dispatch_semaphore_signal(complete);
    }];
    if (dispatch_semaphore_wait(complete, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC))) {
      [store cancelFetchRequest:token];
      return nil;
    }
    if (![Access(type) isEqual:@"granted"] || !found) return nil;
    NSMutableArray *lines = [NSMutableArray array];
    for (EKReminder *item in found) {
      if (item.completed || ![item.calendar.calendarIdentifier isEqual:selected.calendarIdentifier]) continue;
      NSDateComponents *components = item.dueDateComponents;
      if (!components) continue;
      NSDate *date = [local dateFromComponents:components];
      if (!date || [date compare:start] == NSOrderedAscending || [date compare:end] != NSOrderedAscending) continue;
      format.dateFormat = components.hour == NSDateComponentUndefined ? @"yyyy-MM-dd" : @"yyyy-MM-dd HH:mm Z";
      [lines addObject:[NSString stringWithFormat:@"%@  %@", [format stringFromDate:date], item.title ?: @""]];
    }
    return [lines componentsJoinedByString:@"\n"];
  }
  NSPredicate *filter = [store predicateForEventsWithStartDate:start endDate:end calendars:@[selected]];
  NSArray *events = [[store eventsMatchingPredicate:filter] sortedArrayUsingSelector:@selector(compareStartDateWithEvent:)];
  if (![Access(type) isEqual:@"granted"] || !events) return nil;
  NSMutableArray *lines = [NSMutableArray array];
  for (EKEvent *event in events) {
    if (![event.calendar.calendarIdentifier isEqual:selected.calendarIdentifier] ||
        [event.startDate compare:end] != NSOrderedAscending ||
        [event.endDate compare:start] == NSOrderedAscending) continue;
    format.dateFormat = event.allDay ? @"yyyy-MM-dd" : @"yyyy-MM-dd HH:mm Z";
    [lines addObject:[NSString stringWithFormat:@"%@ – %@  %@",
      [format stringFromDate:event.startDate], [format stringFromDate:event.endDate], event.title ?: @""]];
  }
  return [lines componentsJoinedByString:@"\n"];
}

@interface CalendarWork : NSObject
@property(nonatomic) napi_async_work work;
@property(nonatomic) napi_deferred deferred;
@property(nonatomic, strong) NSData *input;
@property(nonatomic, strong) NSData *output;
@end
@implementation CalendarWork
@end

static void Run(napi_env env, void *data) {
  @autoreleasepool {
    CalendarWork *task = (__bridge CalendarWork *)data;
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:task.input options:0 error:nil];
    if (![request isKindOfClass:NSDictionary.class]) return;
    id value = Execute(request);
    if (value) task.output = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingFragmentsAllowed error:nil];
  }
}
static void Finish(napi_env env, napi_status status, void *data) {
  CalendarWork *task = (__bridge_transfer CalendarWork *)data;
  napi_value value;
  if (status == napi_ok && task.output &&
      napi_create_string_utf8(env, task.output.bytes, task.output.length, &value) == napi_ok) {
    napi_resolve_deferred(env, task.deferred, value);
  } else {
    napi_get_undefined(env, &value);
    napi_reject_deferred(env, task.deferred, value);
  }
  napi_delete_async_work(env, task.work);
}
static napi_value Calendar(napi_env env, napi_callback_info info) {
  size_t count = 1, size;
  napi_value arg, name, promise;
  if (napi_get_cb_info(env,info,&count,&arg,NULL,NULL) != napi_ok || count != 1 ||
      napi_get_value_string_utf8(env,arg,NULL,0,&size) != napi_ok) {
    napi_throw_type_error(env,NULL,"Invalid calendar request");
    return NULL;
  }
  NSMutableData *input = [NSMutableData dataWithLength:size+1];
  napi_get_value_string_utf8(env,arg,input.mutableBytes,input.length,&size);
  input.length = size;
  CalendarWork *task = [[CalendarWork alloc] init];
  task.input = input;
  napi_deferred deferred;
  napi_async_work work;
  napi_create_promise(env,&deferred,&promise);
  task.deferred = deferred;
  napi_create_string_utf8(env,"calendar",NAPI_AUTO_LENGTH,&name);
  void *context = (__bridge_retained void *)task;
  if (napi_create_async_work(env,NULL,name,Run,Finish,context,&work) != napi_ok) {
    CFBridgingRelease(context);
    napi_throw_error(env,NULL,"Calendar unavailable");
    return NULL;
  }
  task.work = work;
  if (napi_queue_async_work(env,work) != napi_ok) Finish(env,napi_cancelled,context);
  return promise;
}
NAPI_MODULE_INIT() {
  napi_value function;
  napi_create_function(env,"calendar",NAPI_AUTO_LENGTH,Calendar,NULL,&function);
  return function;
}
