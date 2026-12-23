#!/usr/bin/env python3
"""Portal Computer's task-scoped AT-SPI adapter. JSON requests and replies use stdin/stdout."""
import base64
import collections
import ctypes
import ctypes.util
import importlib.util
import json
import math
import os
import re
import signal
import struct
import sys
import time
import uuid
import zlib

MAX_TREE = 5000
MAX_IMAGE_BYTES = 135000
MAX_CAPTURE_PIXELS = 10_000_000


def wayland_session():
    return bool(os.environ.get('XDG_SESSION_TYPE', '').lower() == 'wayland' or
                os.environ.get('WAYLAND_DISPLAY') or os.environ.get('SWAYSOCK') or
                os.environ.get('HYPRLAND_INSTANCE_SIGNATURE'))


def capture_available():
    return bool(sys.platform.startswith('linux') and os.environ.get('DISPLAY') and
                not wayland_session() and
                ctypes.util.find_library('X11') and ctypes.util.find_library('Xcomposite'))

BLOCKED = ('portal-desktop', 'portal computer', 'portal-computer', 'heart-portal',
           'being', 'electron', '1password', 'bitwarden', 'keepass', 'lastpass',
           'dashlane', 'nordpass', 'proton pass')


def screenshot_options(request):
    image_format = request.get('screenshot_format', 'png')
    if image_format not in ('png', 'jpeg'):
        fail('unsupported_capability', 'Choose PNG or JPEG for a window image.')
    scale = request.get('screenshot_scale', 1.0)
    edge = request.get('screenshot_max_edge', 1280)
    if (not isinstance(scale, (int, float)) or isinstance(scale, bool) or not math.isfinite(scale) or not 0 < scale <= 4 or
            not isinstance(edge, int) or isinstance(edge, bool) or not 64 <= edge <= 4096):
        fail('invalid_argument', 'Invalid screenshot scale or maximum edge.')
    explicit = 'screenshot_scale' in request or 'screenshot_max_edge' in request
    return {'scale': min(1.0, scale), 'max_edge': min(4096 if explicit else 1280, edge),
            'format': image_format, 'budget': 900_000 if explicit else MAX_IMAGE_BYTES}


class ComputerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def fail(code, message):
    raise ComputerError(code, message)


def safe(fn, default=None):
    try:
        value = fn()
        return default if value is None else value
    except Exception:
        return default


class AtspiBackend:
    def __init__(self):
        self.atspi = None
        self.problem = self.check_environment()

    @staticmethod
    def check_environment():
        if not sys.platform.startswith('linux'):
            return 'AT-SPI requires Linux.'
        if not os.environ.get('DBUS_SESSION_BUS_ADDRESS') or not os.environ.get('XDG_RUNTIME_DIR'):
            return 'An active desktop session and session bus are required.'
        if importlib.util.find_spec('gi') is None:
            return 'The selected Python interpreter does not provide PyGObject.'
        try:
            import gi
            gi.require_version('Atspi', '2.0')
            from gi.repository import Atspi  # noqa: F401
        except (ImportError, ValueError):
            return 'AT-SPI 2 introspection is unavailable to this interpreter.'
        return None

    def status(self):
        available = self.problem is None
        capture = available and capture_available()
        x11 = available and not wayland_session() and bool(os.environ.get('DISPLAY') and ctypes.util.find_library('X11'))
        formats = ['png'] if capture else []
        if capture and jpeg_encoder():
            formats.append('jpeg')
        return {'platform': 'linux', 'protocolVersion': 1, 'available': self.problem is None,
                'backend': 'at-spi', 'supportsScreenshot': capture, 'screenshotFormats': formats,
                'supports': {
                    'apps': {'list': available, 'pids': available, 'bundleIds': False, 'launch': False},
                    'windows': {'list': available, 'targetById': available, 'targetByIndex': available,
                                'focus': available, 'moveResize': False},
                    'observation': {'screenshot': capture, 'elementFrames': available, 'disabledState': available,
                                    'annotatedScreenshot': False, 'ocr': False},
                    'actions': {'click': available, 'typeText': available, 'typeTextElement': available,
                                'pressKey': available, 'hotkey': x11, 'pasteText': available, 'scroll': available,
                                'drag': x11, 'setValue': available, 'performAction': available},
                }, **({'reason': self.problem} if self.problem else {})}

    def require(self):
        if self.problem:
            fail('unsupported_capability', self.problem)
        if self.atspi is None:
            try:
                import gi
                gi.require_version('Atspi', '2.0')
                from gi.repository import Atspi
                if Atspi.init() > 1:
                    fail('unsupported_capability', 'The AT-SPI accessibility bus is unavailable.')
                Atspi.set_timeout(800, 15000)
                self.atspi = Atspi
            except ComputerError:
                raise
            except Exception:
                fail('unsupported_capability', 'AT-SPI 2 could not be loaded or initialized.')

    def desktop(self):
        self.require()
        desktop = self.atspi.get_desktop(0)
        if desktop is None:
            fail('unsupported_capability', 'No AT-SPI desktop is available.')
        return desktop

    def children(self, node):
        count = safe(node.get_child_count, 0)
        return [item for i in range(min(max(int(count), 0), MAX_TREE))
                if (item := safe(lambda: node.get_child_at_index(i))) is not None]

    def name(self, node):
        return str(safe(node.get_name, '') or '')

    def role(self, node):
        return str(safe(node.get_role_name, '') or '')

    def accessible_id(self, node):
        return str(safe(lambda: node.get_accessible_id(), '') or '')

    def pid(self, node):
        return int(safe(node.get_process_id, 0) or 0)

    def process_name(self, pid):
        try:
            with open('/proc/%d/comm' % pid, encoding='utf-8') as stream:
                return stream.read(256).strip()
        except OSError:
            return None

    def state(self, node, name):
        state = getattr(self.atspi.StateType, name, None)
        return bool(state is not None and safe(lambda: node.get_state_set().contains(state), False))

    def enabled(self, node):
        states = safe(node.get_state_set)
        supported = [getattr(self.atspi.StateType, name, None) for name in ('ENABLED', 'SENSITIVE')]
        if states is None or any(state is None for state in supported):
            return True
        return any(safe(lambda: states.contains(state), True) for state in supported)

    def parent(self, node):
        return safe(node.get_parent)

    def text(self, node):
        text = safe(node.get_text_iface)
        if text:
            return safe(lambda: self.atspi.Text.get_text(text, 0, min(self.atspi.Text.get_character_count(text), 32768)))
        value = safe(node.get_value_iface)
        return safe(lambda: str(self.atspi.Value.get_current_value(value))) if value else None

    def bounds(self, node):
        component = safe(node.get_component_iface)
        rect = safe(lambda: self.atspi.Component.get_extents(component, self.atspi.CoordType.WINDOW)) if component else None
        if rect is None or rect.width <= 0 or rect.height <= 0:
            return None
        return (int(rect.x), int(rect.y), int(rect.width), int(rect.height))

    def selected_text(self, node):
        text = safe(node.get_text_iface)
        if text and safe(lambda: self.atspi.Text.get_n_selections(text)) == 1:
            selection = safe(lambda: self.atspi.Text.get_selection(text, 0))
            if selection and 0 <= selection.start_offset < selection.end_offset:
                return safe(lambda: self.atspi.Text.get_text(
                    text, selection.start_offset, min(selection.end_offset, selection.start_offset + 500)))

    def action_names(self, node):
        count = int(safe(node.get_n_actions, 0) or 0)
        for i in range(min(count, 64)):
            name = safe(lambda: node.get_action_name(i)) or safe(lambda: node.get_action_description(i))
            if name and len(name) <= 120:
                yield i, str(name)

    def actions(self, node):
        return list(dict.fromkeys(name for _, name in self.action_names(node)))

    def action(self, node, name):
        for i, label in self.action_names(node):
            if label == name:
                return bool(node.do_action(i))
        fail('unsupported_action', 'The selected action is no longer available.')

    def set_value(self, node, value):
        editable = safe(node.get_editable_text_iface)
        if editable and self.state(node, 'EDITABLE'):
            return bool(self.atspi.EditableText.set_text_contents(editable, value))
        numeric = safe(node.get_value_iface)
        if not numeric:
            fail('unsupported_capability', 'This control does not expose an editable value.')
        try:
            target = float(value)
        except ValueError:
            fail('invalid_argument', 'The selected control requires a numeric value.')
        if not math.isfinite(target):
            fail('invalid_argument', 'The selected control requires a finite value.')
        low = safe(lambda: self.atspi.Value.get_minimum_value(numeric))
        high = safe(lambda: self.atspi.Value.get_maximum_value(numeric))
        if low is None or high is None or not float(low) <= target <= float(high):
            fail('invalid_argument', 'The value is outside the control range.')
        return bool(self.atspi.Value.set_current_value(numeric, target))

    def type_text(self, node, value):
        editable, text = safe(node.get_editable_text_iface), safe(node.get_text_iface)
        if not editable or not text or not self.state(node, 'EDITABLE'):
            fail('unsupported_capability', 'This control does not expose editable text.')
        selections = self.atspi.Text.get_n_selections(text)
        if selections not in (0, 1):
            fail('unsupported_capability', 'This control has an unsupported text selection.')
        caret = self.atspi.Text.get_caret_offset(text)
        length = self.atspi.Text.get_character_count(text)
        if selections:
            selection = self.atspi.Text.get_selection(text, 0)
            start, end = selection.start_offset, selection.end_offset
        else:
            start = end = caret
        if not 0 <= start <= end <= length:
            fail('unsupported_capability', 'The caret or selection is unavailable.')
        if start != end:
            before = self.atspi.Text.get_text(text, 0, length)
            if before is None or len(before) != length:
                fail('unsupported_capability', 'Cannot verify a replacement in this control.')
        if not self.atspi.EditableText.insert_text(editable, end, value, len(value.encode('utf-8'))):
            fail('action_unconfirmed', 'Text insertion was not confirmed. Check the control before retrying.')
        if (self.atspi.Text.get_character_count(text) != length + len(value) or
                self.atspi.Text.get_text(text, end, end + len(value)) != value):
            fail('action_unconfirmed', 'The inserted text could not be verified. Check before retrying.')
        if start != end:
            if (not self.atspi.EditableText.delete_text(editable, start, end) or
                    self.atspi.Text.get_character_count(text) != length + len(value) - (end - start) or
                    self.atspi.Text.get_text(text, 0, length + len(value) - (end - start)) !=
                    before[:start] + value + before[end:]):
                fail('action_unconfirmed', 'Text was inserted but the selection could not be replaced. Check before retrying.')
        target = start + len(value)
        if self.atspi.Text.get_caret_offset(text) != target and (
                not self.atspi.Text.set_caret_offset(text, target) or self.atspi.Text.get_caret_offset(text) != target):
            fail('action_unconfirmed', 'Text was inserted but the caret could not be restored. Check before retrying.')
        return True

    def select(self, app, node):
        parent = self.parent(node)
        selection = safe(parent.get_selection_iface) if parent else None
        index = safe(node.get_index_in_parent, -1) if selection else -1
        if not selection or index < 0 or safe(lambda: parent.get_child_at_index(index)) != node:
            return None
        toolkit = str(safe(app.get_toolkit_name, '')).lower()
        version = str(safe(app.get_toolkit_version, ''))
        proven = toolkit in ('qt', 'chromium', 'gecko') or (toolkit == 'gtk' and version.split('.')[0] == '3')
        if not proven:
            count = safe(parent.get_child_count, 0)
            if count <= 0:
                return None
            try:
                self.atspi.Selection.is_child_selected(selection, count - 1)
            except Exception:
                return None
            try:
                self.atspi.Selection.is_child_selected(selection, count)
            except Exception as error:
                if 'InvalidArgs' not in str(error):
                    return None
            else:
                return None
        if self.state(parent, 'MULTISELECTABLE') and not self.atspi.Selection.clear_selection(selection):
            fail('action_unconfirmed', 'Selection may have changed. Check before retrying.')
        if not self.atspi.Selection.select_child(selection, index):
            fail('action_unconfirmed', 'Selection was not confirmed. Check before retrying.')
        return True

    def scroll(self, node, window, direction, pages):
        axis = 'VERTICAL' if direction in ('up', 'down') else 'HORIZONTAL'
        sign = -1 if direction in ('up', 'left') else 1
        at_limit = None
        container = node
        for _ in range(64):
            if container is None:
                break
            count = safe(container.get_child_count, 0)
            has_bar = False
            if count <= 8:
                for child in self.children(container):
                    if self.role(child).casefold() != 'scroll bar':
                        continue
                    if not self.state(child, axis):
                        rect = self.bounds(child)
                        other = 'VERTICAL' if axis == 'HORIZONTAL' else 'HORIZONTAL'
                        if self.state(child, other) or not rect or (rect[3] > rect[2]) != (axis == 'VERTICAL'):
                            continue
                    if not self.enabled(child):
                        continue
                    value = safe(child.get_value_iface)
                    viewport = self.bounds(container)
                    if not value or not viewport:
                        continue
                    low = safe(lambda: self.atspi.Value.get_minimum_value(value))
                    high = safe(lambda: self.atspi.Value.get_maximum_value(value))
                    current = safe(lambda: self.atspi.Value.get_current_value(value))
                    if None in (low, high, current) or not all(math.isfinite(float(v)) for v in (low, high, current)) or high <= low:
                        continue
                    has_bar = True
                    distance = viewport[3] if axis == 'VERTICAL' else viewport[2]
                    target = min(high, max(low, current + sign * pages * distance))
                    if abs(target - current) < 0.5:
                        at_limit = {'actionName': 'scrollBarValue',
                                    'verification': {'state': 'unverified', 'reason': 'suspected_noop'}}
                        continue
                    if not self.atspi.Value.set_current_value(value, target):
                        fail('action_unconfirmed', 'Scrolling was not confirmed. Check before retrying.')
                    actual = safe(lambda: self.atspi.Value.get_current_value(value))
                    verification = {'state': 'verified', 'property': 'value'} if (
                        actual is not None and abs(actual - target) < 0.5
                    ) else {'state': 'unverified', 'reason': 'value_mismatch'}
                    return {'actionName': 'scrollBarValue', 'verification': verification}
            if (not has_bar and float(pages).is_integer() and
                    self.role(container).casefold() in ('scroll pane', 'document web', 'document frame')):
                receipt = self.scroll_pages(container, direction, int(pages))
                if receipt:
                    return receipt
            if container == window:
                break
            container = self.parent(container)
        return at_limit

    def scroll_pages(self, container, direction, pages):
        edge = {'up': 'BOTTOM_EDGE', 'down': 'TOP_EDGE', 'left': 'RIGHT_EDGE', 'right': 'LEFT_EDGE'}[direction]
        placement = getattr(getattr(self.atspi, 'ScrollType', None), edge, None)
        if placement is None:
            return None
        axis = int(direction in ('up', 'down'))
        forward = direction in ('right', 'down')
        budget = MAX_TREE

        def next_item(node, depth):
            nonlocal budget
            if not depth:
                return None
            count = safe(node.get_child_count, 0)
            for i in range(count) if forward else reversed(range(count)):
                if budget <= 0:
                    break
                budget -= 1
                item = safe(lambda: node.get_child_at_index(i))
                frame = self.bounds(item) if item is not None else None
                if not frame:
                    continue
                start, end = frame[axis], frame[axis] + frame[axis + 2]
                if (forward and start >= boundary - 1) or (not forward and end <= boundary + 1):
                    return item
                if start < boundary < end:
                    nested = next_item(item, depth - 1)
                    if nested is not None:
                        return nested
                    if (forward and start > low + 1) or (not forward and end < high - 1):
                        return item
            return None

        receipt = None
        for _ in range(min(pages, 10)):
            viewport = self.bounds(container)
            if not viewport:
                break
            low, high = viewport[axis], viewport[axis] + viewport[axis + 2]
            boundary = high if forward else low
            item = next_item(container, 64)
            if item is None:
                break
            component = safe(item.get_component_iface)
            before = self.bounds(item)
            if not component or not before or not self.atspi.Component.scroll_to(component, placement):
                break
            # An accepted ScrollTo must never be followed by a second, synthetic scroll.
            deadline = time.monotonic() + 1
            while time.monotonic() < deadline:
                after = self.bounds(item)
                if after and abs(after[axis] - before[axis]) > 1:
                    receipt = {'actionName': 'scrollTo', 'verification': {'state': 'verified', 'property': 'scrollPosition'}}
                    break
                time.sleep(0.05)
            else:
                return {'actionName': 'scrollTo', 'verification': {'state': 'unverified', 'reason': 'suspected_noop'}}
        return receipt

    def may_activate(self, app, node, action):
        compact = lambda value: re.sub(r'[\s_-]', '', value.casefold())
        if compact(action) in ('setfocus', 'grabfocus') or any(compact(a) == 'showmenu' for a in self.actions(node)):
            return True
        toolkit = str(safe(app.get_toolkit_name, '')).lower()
        version = str(safe(app.get_toolkit_version, ''))
        if toolkit == 'gtk' and version.split('.')[0] == '3':
            return False
        if compact(action) in ('click', 'press', 'activate', 'toggle', 'open') and self.name(node).rstrip().endswith(('…', '...')):
            return True
        current = node
        for _ in range(24):
            if current is None:
                break
            if self.state(current, 'HAS_POPUP') and not safe(current.get_selection_iface):
                return True
            current = self.parent(current)
        return False

    def focus(self, node, window):
        if not self.state(window, 'ACTIVE'):
            fail('focus_changed', 'The selected window must already be active.')
        component = safe(node.get_component_iface)
        if not component:
            fail('unsupported_capability', 'This control cannot receive accessibility focus.')
        return bool(self.atspi.Component.grab_focus(component))



class XKeyEvent(ctypes.Structure):
    _fields_ = [('type', ctypes.c_int), ('serial', ctypes.c_ulong), ('send_event', ctypes.c_int),
                ('display', ctypes.c_void_p), ('window', ctypes.c_ulong), ('root', ctypes.c_ulong),
                ('subwindow', ctypes.c_ulong), ('time', ctypes.c_ulong), ('x', ctypes.c_int),
                ('y', ctypes.c_int), ('x_root', ctypes.c_int), ('y_root', ctypes.c_int),
                ('state', ctypes.c_uint), ('keycode', ctypes.c_uint), ('same_screen', ctypes.c_int)]


class XButtonEvent(ctypes.Structure):
    _fields_ = XKeyEvent._fields_[:-2] + [('button', ctypes.c_uint), ('same_screen', ctypes.c_int)]


class XMotionEvent(ctypes.Structure):
    _fields_ = XKeyEvent._fields_[:-2] + [('is_hint', ctypes.c_char), ('same_screen', ctypes.c_int)]


class XClientMessage(ctypes.Structure):
    _fields_ = XKeyEvent._fields_[:5] + [('message_type', ctypes.c_ulong), ('format', ctypes.c_int),
                                        ('data', ctypes.c_long * 5)]


class XEvent(ctypes.Union):
    _fields_ = [('type', ctypes.c_int), ('key', XKeyEvent), ('button', XButtonEvent),
                ('motion', XMotionEvent), ('client', XClientMessage), ('padding', ctypes.c_long * 24)]


class XImageFunctions(ctypes.Structure):
    _fields_ = [('create_image', ctypes.c_void_p), ('destroy_image', ctypes.c_void_p),
                ('get_pixel', ctypes.c_void_p), ('put_pixel', ctypes.c_void_p),
                ('sub_image', ctypes.c_void_p), ('add_pixel', ctypes.c_void_p)]


class XImage(ctypes.Structure):
    _fields_ = [('width', ctypes.c_int), ('height', ctypes.c_int), ('xoffset', ctypes.c_int),
                ('format', ctypes.c_int), ('data', ctypes.c_void_p), ('byte_order', ctypes.c_int),
                ('bitmap_unit', ctypes.c_int), ('bitmap_bit_order', ctypes.c_int),
                ('bitmap_pad', ctypes.c_int), ('depth', ctypes.c_int), ('bytes_per_line', ctypes.c_int),
                ('bits_per_pixel', ctypes.c_int), ('red_mask', ctypes.c_ulong),
                ('green_mask', ctypes.c_ulong), ('blue_mask', ctypes.c_ulong),
                ('obdata', ctypes.c_void_p), ('functions', XImageFunctions)]


class XVisual(ctypes.Structure):
    _fields_ = [('extension', ctypes.c_void_p), ('id', ctypes.c_ulong), ('kind', ctypes.c_int),
                ('red_mask', ctypes.c_ulong), ('green_mask', ctypes.c_ulong), ('blue_mask', ctypes.c_ulong),
                ('bits_per_rgb', ctypes.c_int), ('map_entries', ctypes.c_int)]


class XWindowAttributes(ctypes.Structure):
    _fields_ = [('geometry', ctypes.c_int * 5), ('depth', ctypes.c_int), ('visual', ctypes.POINTER(XVisual)),
                ('root', ctypes.c_ulong), ('class_and_gravity', ctypes.c_int * 4),
                ('backing', ctypes.c_ulong * 2), ('save_under', ctypes.c_int), ('colormap', ctypes.c_ulong),
                ('map', ctypes.c_int * 2), ('events', ctypes.c_long * 3),
                ('override_redirect', ctypes.c_int), ('screen', ctypes.c_void_p)]


def png_chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data) & 0xffffffff)


def jpeg_encoder():
    try:
        import gi
        gi.require_version('GdkPixbuf', '2.0')
        from gi.repository import GdkPixbuf, GLib
    except (ImportError, ValueError):
        return None
    if not any(f.get_name() == 'jpeg' and f.is_writable() for f in GdkPixbuf.Pixbuf.get_formats()):
        return None

    def encode(data, width, height):
        buf = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(bytes(data)), GdkPixbuf.Colorspace.RGB,
                                             False, 8, width, height, width * 3)
        success, encoded = buf.save_to_bufferv('jpeg', ['quality'], ['80'])
        if not success:
            fail('capture_unavailable', 'Cannot encode the window as JPEG.')
        return bytes(encoded)

    return encode


def encode_window(image, options=None):
    width, height, bpp = image.width, image.height, image.bits_per_pixel
    if (not image.data or width < 1 or height < 1 or width * height > MAX_CAPTURE_PIXELS or
            bpp not in (24, 32) or image.format != 2 or image.byte_order not in (0, 1) or
            image.xoffset != 0 or image.bytes_per_line < width * (bpp // 8) or
            image.bytes_per_line * height > 40_000_000):
        fail('unsupported_capability', 'The X11 window pixel format or size is unsupported.')
    masks = (image.red_mask, image.green_mask, image.blue_mask)
    channels = []
    if any(not mask or mask >= (1 << bpp) for mask in masks) or masks[0] & masks[1] or masks[0] & masks[2] or masks[1] & masks[2]:
        fail('unsupported_capability', 'The X11 window color format is unsupported.')
    for mask in masks:
        shift = (mask & -mask).bit_length() - 1
        maximum = mask >> shift
        if maximum & (maximum + 1):
            fail('unsupported_capability', 'The X11 window color format is unsupported.')
        channels.append((mask, shift, maximum))
    raw = ctypes.string_at(image.data, image.bytes_per_line * height)
    order = 'little' if image.byte_order == 0 else 'big'
    byte_width = bpp // 8
    options = options or {'scale': 1.0, 'max_edge': 1280}
    jpeg = options.get('format') == 'jpeg'
    encoder = jpeg_encoder() if jpeg else None
    if jpeg and not encoder:
        fail('unsupported_capability', 'JPEG encoding is unavailable. Choose PNG.')
    scale = min(options['scale'], options['max_edge'] / max(width, height))
    while True:
        out_width, out_height = max(1, int(width * scale)), max(1, int(height * scale))
        pixels = bytearray()
        for row in range(out_height):
            if not jpeg:
                pixels.append(0)
            source_y = row * height // out_height
            for column in range(out_width):
                source_x = column * width // out_width
                start = source_y * image.bytes_per_line + source_x * byte_width
                pixel = int.from_bytes(raw[start:start + byte_width], order)
                for mask, shift, maximum in channels:
                    pixels.append((((pixel & mask) >> shift) * 255 + maximum // 2) // maximum)
        if jpeg:
            encoded = encoder(pixels, out_width, out_height)
        else:
            header = struct.pack('!IIBBBBB', out_width, out_height, 8, 2, 0, 0, 0)
            encoded = b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', header) + png_chunk(b'IDAT', zlib.compress(pixels, 6)) + png_chunk(b'IEND', b'')
        if len(encoded) <= options.get('budget', MAX_IMAGE_BYTES):
            return encoded, out_width, out_height
        if out_width == 1 and out_height == 1:
            fail('capture_too_large', 'The selected window image exceeds the image budget.')
        scale *= 0.65


class XErrorEvent(ctypes.Structure):
    _fields_ = [('type', ctypes.c_int), ('display', ctypes.c_void_p), ('resourceid', ctypes.c_ulong),
                ('serial', ctypes.c_ulong), ('error_code', ctypes.c_ubyte),
                ('request_code', ctypes.c_ubyte), ('minor_code', ctypes.c_ubyte)]


MODIFIERS = {
    'shift': 1, 'ctrl': 4, 'control': 4, 'cmdorctrl': 4, 'commandorcontrol': 4, 'alt': 8, 'option': 8,
    'super': 64, 'win': 64, 'meta': 64, 'cmd': 64, 'command': 64,
}


def modifier_mask(parts):
    state = 0
    for part in parts:
        mask = MODIFIERS.get(part.strip(' \t\r\n').lower())
        if not mask or state & mask:
            fail('invalid_argument', 'Choose distinct supported modifiers.')
        state |= mask
    return state


def keyboard_event(raw, shortcut):
    raw = raw.strip(' \t\r\n')
    parts = raw.split('+')
    if raw == '+':
        parts = ['+']
    elif len(parts) >= 3 and not parts[-1] and not parts[-2].strip(' \t\r\n'):
        parts[-2:] = ['+']
    if shortcut != (len(parts) > 1):
        fail('invalid_argument', 'Use one key for key and a combination for hotkey.')
    state = modifier_mask(parts[:-1])
    value = parts[-1].strip(' \t\r\n').lower()
    names = {
        'enter': 'Return', 'return': 'Return', 'kp_enter': 'KP_Enter', 'esc': 'Escape', 'escape': 'Escape',
        'tab': 'Tab', 'backspace': 'BackSpace', 'space': 'space', 'insert': 'Insert', 'delete': 'Delete',
        'page_down': 'Page_Down', 'pagedown': 'Page_Down', 'page_up': 'Page_Up', 'pageup': 'Page_Up',
        'home': 'Home', 'end': 'End', '+': 'plus', ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon',
        "'": 'apostrophe', '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '-': 'minus',
        '=': 'equal', chr(96): 'grave',
    }
    if re.fullmatch(r'(arrow)?(left|right|up|down)', value):
        return value.replace('arrow', '').title(), state
    if re.fullmatch(r'f([1-9]|1[0-2])', value):
        return value.upper(), state
    if value in names:
        return names[value], state
    if re.fullmatch('[a-z0-9]', value):
        return value, state
    fail('invalid_argument', 'Choose a supported key.')


class X11Transport:
    """Send synthetic events only to a uniquely identified, currently focused X11 client."""
    def __init__(self):
        if wayland_session() or not os.environ.get('DISPLAY'):
            fail('unsupported_capability', 'Targeted X11 input requires an X11 desktop session.')
        library = ctypes.util.find_library('X11')
        if not library:
            fail('unsupported_capability', 'The system X11 library is unavailable.')
        self.x = ctypes.CDLL(library)
        x, pointer, xid = self.x, ctypes.c_void_p, ctypes.c_ulong
        x.XOpenDisplay.argtypes, x.XOpenDisplay.restype = [ctypes.c_char_p], pointer
        x.XCloseDisplay.argtypes = [pointer]
        x.XDefaultRootWindow.argtypes, x.XDefaultRootWindow.restype = [pointer], xid
        x.XInternAtom.argtypes, x.XInternAtom.restype = [pointer, ctypes.c_char_p, ctypes.c_int], xid
        x.XGetWindowProperty.argtypes = [pointer, xid, xid, ctypes.c_long, ctypes.c_long, ctypes.c_int, xid,
                                       ctypes.POINTER(xid), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(xid),
                                       ctypes.POINTER(xid), ctypes.POINTER(ctypes.POINTER(ctypes.c_ubyte))]
        x.XQueryTree.argtypes = [pointer, xid, ctypes.POINTER(xid), ctypes.POINTER(xid), ctypes.POINTER(ctypes.POINTER(xid)), ctypes.POINTER(ctypes.c_uint)]
        x.XGetInputFocus.argtypes = [pointer, ctypes.POINTER(xid), ctypes.POINTER(ctypes.c_int)]
        x.XGetWindowAttributes.argtypes = [pointer, xid, ctypes.POINTER(XWindowAttributes)]
        x.XGetSelectionOwner.argtypes, x.XGetSelectionOwner.restype = [pointer, xid], xid
        x.XGetGeometry.argtypes = [pointer, xid, ctypes.POINTER(xid), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint)]
        x.XTranslateCoordinates.argtypes = [pointer, xid, xid, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(xid)]
        x.XStringToKeysym.argtypes, x.XStringToKeysym.restype = [ctypes.c_char_p], xid
        x.XKeysymToKeycode.argtypes, x.XKeysymToKeycode.restype = [pointer, xid], ctypes.c_ubyte
        x.XkbKeycodeToKeysym.argtypes, x.XkbKeycodeToKeysym.restype = [pointer, ctypes.c_ubyte, ctypes.c_int, ctypes.c_int], xid
        x.XSendEvent.argtypes = [pointer, xid, ctypes.c_int, ctypes.c_long, ctypes.POINTER(XEvent)]
        x.XFlush.argtypes = [pointer]
        x.XSync.argtypes = [pointer, ctypes.c_int]
        x.XFree.argtypes = [pointer]
        x.XGetImage.argtypes = [pointer, xid, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, xid, ctypes.c_int]
        x.XGetImage.restype = ctypes.POINTER(XImage)
        x.XFreePixmap.argtypes = [pointer, xid]
        x.XSetErrorHandler.argtypes, x.XSetErrorHandler.restype = [pointer], pointer
        self.error = 0
        callback = ctypes.CFUNCTYPE(ctypes.c_int, pointer, ctypes.POINTER(XErrorEvent))
        def record_error(_display, event):
            self.error = event.contents.error_code
            return 0
        self.error_handler = callback(record_error)
        self.previous_handler = x.XSetErrorHandler(ctypes.cast(self.error_handler, pointer))
        self.display = x.XOpenDisplay(None)
        if not self.display:
            x.XSetErrorHandler(self.previous_handler)
            fail('unsupported_capability', 'The X11 display could not be opened.')
        self.root = x.XDefaultRootWindow(self.display)

    def close(self):
        if self.display:
            self.x.XCloseDisplay(self.display)
            self.display = None
            self.x.XSetErrorHandler(self.previous_handler)

    def property(self, window, name):
        atom = self.x.XInternAtom(self.display, name.encode('ascii'), 1)
        if not atom:
            return []
        actual, fmt, count, remaining = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_ulong(), ctypes.c_ulong()
        data = ctypes.POINTER(ctypes.c_ubyte)()
        result = self.x.XGetWindowProperty(self.display, window, atom, 0, 4096, 0, 0,
                                          ctypes.byref(actual), ctypes.byref(fmt), ctypes.byref(count),
                                          ctypes.byref(remaining), ctypes.byref(data))
        if result or not data:
            return []
        try:
            if remaining.value or count.value > 4096:
                return []
            if fmt.value == 32:
                values = ctypes.cast(data, ctypes.POINTER(ctypes.c_ulong))
                return [values[i] for i in range(count.value)]
            if fmt.value == 8:
                return bytes(data[:count.value]).decode('utf-8', 'replace')
            return []
        finally:
            self.x.XFree(data)

    def parent(self, window):
        root, parent = ctypes.c_ulong(), ctypes.c_ulong()
        children, count = ctypes.POINTER(ctypes.c_ulong)(), ctypes.c_uint()
        ok = self.x.XQueryTree(self.display, window, ctypes.byref(root), ctypes.byref(parent), ctypes.byref(children), ctypes.byref(count))
        if children:
            self.x.XFree(children)
        return parent.value if ok else 0

    def window(self, pid, title):
        clients = self.property(self.root, '_NET_CLIENT_LIST')
        matches = [window for window in clients if self.property(window, '_NET_WM_PID') == [pid]
                   and self.property(window, '_NET_WM_NAME') == title]
        if len(matches) != 1:
            fail('window_stale', 'The selected window cannot be uniquely identified in X11.')
        return matches[0]

    def target(self, pid, title):
        window = self.window(pid, title)
        focused, revert = ctypes.c_ulong(), ctypes.c_int()
        self.x.XGetInputFocus(self.display, ctypes.byref(focused), ctypes.byref(revert))
        current = focused.value
        for _ in range(64):
            if current == window:
                return window, focused.value
            if current in (0, 1, self.root):
                break
            current = self.parent(current)
        fail('focus_changed', 'The selected window must already have focus.')

    def restore(self, pid, title):
        window = self.window(pid, title)
        desktop = self.property(self.root, '_NET_CURRENT_DESKTOP')
        assigned = self.property(window, '_NET_WM_DESKTOP')
        if desktop and assigned != desktop and assigned != [0xffffffff]:
            fail('background_unavailable', 'Cannot show this window on the current workspace without switching desktops.')
        atom = self.x.XInternAtom(self.display, b'_NET_ACTIVE_WINDOW', 1)
        if not atom:
            fail('unsupported_capability', 'This window manager does not support window activation.')
        event = XEvent()
        event.client = XClientMessage(33, 0, 1, self.display, window, atom, 32, (ctypes.c_long * 5)(1))
        self.send(self.root, event, (1 << 19) | (1 << 20))

    def geometry(self, window):
        root, x, y = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_int()
        width, height, border, depth = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint()
        if not self.x.XGetGeometry(self.display, window, ctypes.byref(root), ctypes.byref(x), ctypes.byref(y),
                                   ctypes.byref(width), ctypes.byref(height), ctypes.byref(border), ctypes.byref(depth)):
            fail('window_stale', 'The selected X11 window is unavailable.')
        return width.value, height.value

    def screenshot(self, window, options=None):
        library = ctypes.util.find_library('Xcomposite')
        if not library:
            fail('unsupported_capability', 'The XComposite system library is unavailable.')
        composite = ctypes.CDLL(library)
        composite.XCompositeQueryExtension.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
        composite.XCompositeNameWindowPixmap.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        composite.XCompositeNameWindowPixmap.restype = ctypes.c_ulong
        event_base, error_base = ctypes.c_int(), ctypes.c_int()
        if not composite.XCompositeQueryExtension(self.display, ctypes.byref(event_base), ctypes.byref(error_base)):
            fail('unsupported_capability', 'The XComposite extension is unavailable.')
        self.error = 0
        pixmap = composite.XCompositeNameWindowPixmap(self.display, window)
        self.x.XSync(self.display, 0)
        if not pixmap or self.error:
            fail('unsupported_capability', 'This window has no independent composited image.')
        image = None
        try:
            width, height = self.geometry(pixmap)
            if width < 1 or height < 1 or width * height > MAX_CAPTURE_PIXELS:
                fail('unsupported_capability', 'The selected window image is too large.')
            self.error = 0
            image = self.x.XGetImage(self.display, pixmap, 0, 0, width, height, ctypes.c_ulong(-1).value, 2)
            self.x.XSync(self.display, 0)
            if self.error or not image:
                fail('unsupported_capability', 'The selected window image could not be read.')
            # XGetImage of a pixmap can omit the Visual. Resolve its RGB masks
            # from the owning window instead of assuming the default display format.
            pixels = image.contents
            if not (pixels.red_mask or pixels.green_mask or pixels.blue_mask):
                attributes = XWindowAttributes()
                if (not self.x.XGetWindowAttributes(self.display, window, ctypes.byref(attributes)) or
                        not attributes.visual or attributes.depth != pixels.depth):
                    fail('capture_unavailable', 'Cannot determine the selected window color format.')
                visual = attributes.visual.contents
                pixels.red_mask, pixels.green_mask, pixels.blue_mask = visual.red_mask, visual.green_mask, visual.blue_mask
            return encode_window(image.contents, options)
        finally:
            if image:
                destroy = image.contents.functions.destroy_image
                if destroy:
                    ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(XImage))(destroy)(image)
            self.x.XFreePixmap(self.display, pixmap)

    def point(self, window, x, y):
        width, height = self.geometry(window)
        if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool) or not (0 <= x < width and 0 <= y < height):
            fail('invalid_argument', 'Coordinates must lie within the selected window.')
        current, px, py = window, x, y
        for _ in range(64):
            tx, ty, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
            if not self.x.XTranslateCoordinates(self.display, current, current, px, py, ctypes.byref(tx), ctypes.byref(ty), ctypes.byref(child)):
                fail('window_stale', 'The selected window changed.')
            if not child.value:
                return current, px, py
            next_child = child.value
            if not self.x.XTranslateCoordinates(self.display, current, next_child, px, py, ctypes.byref(tx), ctypes.byref(ty), ctypes.byref(child)):
                fail('window_stale', 'The selected control changed.')
            current, px, py = next_child, tx.value, ty.value
        fail('window_stale', 'The selected control hierarchy is too deep.')

    def send(self, destination, event, mask):
        if not self.x.XSendEvent(self.display, destination, 0, mask, ctypes.byref(event)):
            fail('action_unconfirmed', 'X11 did not accept the event. Check the target before retrying.')
        self.x.XSync(self.display, 0)
        if self.error:
            fail('action_unconfirmed', 'X11 reported an error. Check the target before retrying.')

    def resolve_key(self, keysym, state):
        code = self.x.XKeysymToKeycode(self.display, keysym) if keysym else 0
        if not code:
            fail('unsupported_action', 'This keyboard key is unavailable in the current layout.')
        if self.x.XkbKeycodeToKeysym(self.display, code, 0, 0) != keysym:
            if self.x.XkbKeycodeToKeysym(self.display, code, 0, 1) != keysym:
                fail('unsupported_action', 'This key requires a different keyboard layout.')
            state |= 1
        return code, state

    def send_key(self, focused, code, state):
        for kind, mask in ((2, 1), (3, 2)):
            event = XEvent()
            event.key = XKeyEvent(kind, 0, 1, self.display, focused, self.root, 0, 0, 0, 0, 0, 0, state, code, 1)
            self.send(focused, event, mask)

    def key(self, focused, key, state):
        keysym = self.x.XStringToKeysym(key.encode('ascii'))
        self.send_key(focused, *self.resolve_key(keysym, state))

    def type_text(self, value, verify_focus):
        # Resolve every character before the first event. Never remap global keys
        # or turn a line break in a draft into an Enter key.
        if not value.isprintable():
            fail('unsupported_action', 'Use paste for text with line breaks or tabs.')
        layout = {c: self.resolve_key(ord(c) if ord(c) <= 255 else 0x01000000 | ord(c), 0)
                  for c in set(value)}
        for char in value:
            self.send_key(verify_focus(), *layout[char])

    def paste(self, value, verify_focus):
        try:
            import gi
            gi.require_version('Gtk', '3.0')
            from gi.repository import Gdk, Gtk
        except (ImportError, ValueError):
            fail('unsupported_capability', 'GTK clipboard access is unavailable.')
        clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        atom = self.x.XInternAtom(self.display, b'CLIPBOARD', 0)

        def owner():
            return self.x.XGetSelectionOwner(self.display, atom)

        previous = owner()
        old_text = None
        if previous:
            manager = self.x.XInternAtom(self.display, b'CLIPBOARD_MANAGER', 1)
            if not manager or not self.x.XGetSelectionOwner(self.display, manager):
                fail('unsupported_capability', 'Cannot retain existing text after the clipboard owner exits.')
            readable, targets = clipboard.wait_for_targets()
            text_formats = {'TARGETS', 'MULTIPLE', 'TIMESTAMP', 'SAVE_TARGETS', 'UTF8_STRING',
                            'COMPOUND_TEXT', 'TEXT', 'STRING', 'text/plain', 'text/plain;charset=utf-8'}
            if not readable or any(item.name() not in text_formats for item in targets):
                fail('unsupported_capability', 'Clipboard contains non-text data. It was left unchanged.')
            old_text = clipboard.wait_for_text()
            if old_text is None:
                fail('unsupported_capability', 'Cannot preserve clipboard text. Nothing was pasted.')
        verify_focus()
        if owner() != previous:
            fail('target_changed', 'Clipboard changed. Nothing was pasted.')
        temporary = None
        try:
            clipboard.set_text(value, -1)
            Gdk.flush()
            temporary = owner()
            if not temporary or clipboard.wait_for_text() != value:
                fail('action_unconfirmed', 'Cannot verify temporary clipboard contents. Nothing was pasted.')
            focused = verify_focus()
            if owner() != temporary:
                fail('target_changed', 'Clipboard changed. Nothing was pasted.')
            self.key(focused, 'v', MODIFIERS['ctrl'])
            # The receiving X11 client asks the clipboard owner for data asynchronously.
            until = time.monotonic() + 0.2
            while time.monotonic() < until:
                Gtk.main_iteration_do(False)
                time.sleep(0.005)
        finally:
            if temporary and owner() == temporary:
                if old_text is None:
                    clipboard.clear()
                else:
                    clipboard.set_text(old_text, -1)
                    clipboard.store()
                Gdk.flush()

    def click(self, window, x, y, button, count, state):
        target, px, py = self.point(window, x, y)
        rx, ry = self.root_point(window, x, y)
        for _ in range(count):
            for kind, mask in ((4, 4), (5, 8)):
                event = XEvent()
                event.button = XButtonEvent(kind, 0, 1, self.display, target, self.root, 0, 0, px, py, rx, ry, state | ((1 << (7 + button)) if kind == 5 else 0), button, 1)
                self.send(target, event, mask)

    def root_point(self, window, x, y):
        rx, ry, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
        if not self.x.XTranslateCoordinates(self.display, window, self.root, x, y, ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(child)):
            fail('window_stale', 'The selected window moved.')
        return rx.value, ry.value

    def drag(self, window, start_x, start_y, end_x, end_y):
        target, px, py = self.point(window, start_x, start_y)
        self.point(window, end_x, end_y)
        ex, ey, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
        if not self.x.XTranslateCoordinates(self.display, window, target, end_x, end_y, ctypes.byref(ex), ctypes.byref(ey), ctypes.byref(child)):
            fail('window_stale', 'The selected drag target changed.')
        sxr, syr = self.root_point(window, start_x, start_y)
        exr, eyr = self.root_point(window, end_x, end_y)
        down = XEvent()
        down.button = XButtonEvent(4, 0, 1, self.display, target, self.root, 0, 0, px, py, sxr, syr, 0, 1, 1)
        self.send(target, down, 4)
        move = XEvent()
        move.motion = XMotionEvent(6, 0, 1, self.display, target, self.root, 0, 0, ex.value, ey.value, exr, eyr, 1 << 8, b'\0', 1)
        self.send(target, move, 64)
        up = XEvent()
        up.button = XButtonEvent(5, 0, 1, self.display, target, self.root, 0, 0, ex.value, ey.value, exr, eyr, 1 << 8, 1, 1)
        self.send(target, up, 8)

class LinuxComputer:
    def __init__(self, backend, x11_factory=X11Transport):
        self.backend = backend
        self.x11_factory = x11_factory
        self.windows = []
        self.next_window_id = 1
        self.snapshots = {}

    def blocked(self, app):
        pid = self.backend.pid(app)
        process = self.backend.process_name(pid)
        name = (self.backend.name(app) + ' ' + (process or '')).casefold()
        return pid <= 0 or pid in (os.getpid(), os.getppid()) or not process or any(part in name for part in BLOCKED)

    def apps(self):
        return [app for app in self.backend.children(self.backend.desktop()) if not self.blocked(app)]

    def select_app(self, query):
        if not isinstance(query, str) or not query or len(query) > 160:
            fail('invalid_argument', 'Select an application by name or pid:<number>.')
        apps = self.apps()
        term = query.strip().casefold()
        if not term:
            fail('invalid_argument', 'Select an application by name or pid:<number>.')
        if term.startswith('pid:') or term.isdecimal():
            pid = term[4:] if term.startswith('pid:') else term
            matches = [app for app in apps if str(self.backend.pid(app)) == pid]
        else:
            matches = [app for app in apps if self.backend.name(app).casefold() == term]
            if not matches:
                matches = [app for app in apps if term in self.backend.name(app).casefold() or
                           any(term in self.backend.name(window['node']).casefold() for window in self.select_windows(app))]
        if not matches:
            fail('app_not_found', 'The selected application is unavailable or protected.')
        if len(matches) != 1:
            fail('app_ambiguous', 'Select the application using pid:<number>.')
        return matches[0]

    def select_windows(self, app):
        result = []
        for node in self.backend.children(app):
            if self.backend.role(node).casefold() not in ('frame', 'window', 'dialog', 'alert') and not self.backend.bounds(node):
                continue
            if self.backend.state(node, 'DEFUNCT'):
                continue
            existing = next((entry for entry in self.windows if entry['node'] == node and entry['app'] == app), None)
            if existing is None:
                existing = {'id': self.next_window_id, 'node': node, 'app': app}
                self.next_window_id += 1
                self.windows.append(existing)
            result.append(existing)
        self.windows = [entry for entry in self.windows if entry['app'] != app or entry in result]
        return result

    def window_info(self, entry):
        node = entry['node']
        info = {'id': entry['id'], 'title': self.backend.name(node),
                'isOffscreen': not self.backend.state(node, 'SHOWING'),
                'isMinimized': self.backend.state(node, 'ICONIFIED'),
                'active': self.backend.state(node, 'ACTIVE')}
        rect = self.backend.bounds(node)
        if rect:
            info.update(width=rect[2], height=rect[3])
        return info

    def choose_window(self, app, requested):
        windows = self.select_windows(app)
        if requested is not None:
            windows = [entry for entry in windows if entry['id'] == requested]
        elif len(windows) > 1:
            active = [w for w in windows if self.backend.state(w['node'], 'ACTIVE')]
            visible = [w for w in windows if self.backend.state(w['node'], 'SHOWING')]
            windows = active or visible or windows
        if not windows:
            fail('window_not_found', 'No matching window was found. Check computer.windows.')
        if len(windows) != 1:
            fail('window_required', 'Select a window_id from computer.windows.')
        return windows[0]

    def restore(self, app, window):
        node = window['node']
        if self.backend.state(node, 'ACTIVE'):
            return
        if wayland_session():
            component = safe(node.get_component_iface)
            if not component or not safe(lambda: self.backend.atspi.Component.grab_focus(component)):
                fail('background_unavailable', 'This compositor does not support focusing the selected window.')
        else:
            transport = self.x11_factory()
            try:
                transport.restore(self.backend.pid(app), self.backend.name(node))
            finally:
                transport.close()
        until = time.monotonic() + 0.5
        while not self.backend.state(node, 'ACTIVE') and time.monotonic() < until:
            time.sleep(0.05)
        if not self.backend.state(node, 'ACTIVE') or window not in self.select_windows(app):
            fail('focus_changed', 'Could not confirm activation of the requested window.')

    def protected_node(self, node):
        label = ' '.join((self.backend.role(node), self.backend.name(node), self.backend.accessible_id(node))).casefold()
        sensitive = ('password', 'passcode', 'secret', 'one-time code', 'verification code')
        return (any(term in label for term in sensitive) or bool(re.search(r'(^|[^a-z0-9])pin([^a-z0-9]|$)', label))
                or self.backend.state(node, 'PROTECTED'))

    def observe(self, request):
        if 'snapshot_id' in request:
            previous, root = self.validate(request, subtree=True)
            app, window = previous['app'], previous['window']
        else:
            app = self.select_app(request.get('app'))
            window = self.choose_window(app, request.get('window_id'))
            root = window['node']
        if request.get('foreground') is True:
            self.restore(app, window)
            if 'snapshot_id' in request:
                self.validate(request, subtree=True)
        offset, limit, query = request.get('offset', 0), request.get('max_elements', 200), request.get('query', '')
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0 or not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 200 or not isinstance(query, str) or len(query) > 200:
            fail('invalid_argument', 'Invalid query or pagination arguments.')
        queue = collections.deque([(root, None)])
        rows, refs = [], {}
        parent_by_index, cutoff = {}, set()
        needle = query.casefold()
        focused = []
        visited = 0
        while queue and visited < MAX_TREE:
            node, parent = queue.popleft()
            visited += 1
            if self.protected_node(node):
                continue
            index = len(refs) + 1
            name, role = self.backend.name(node), self.backend.role(node)
            signature = (name, role)
            refs[index] = (node, signature)
            row = {'index': index, 'role': role, 'name': name[:150],
                   'enabled': self.backend.enabled(node), 'actions': self.backend.actions(node)}
            if parent is not None:
                parent_by_index[index] = parent
                row['parent'] = parent
            if self.backend.state(node, 'SELECTED'):
                row['selected'] = True
            if self.backend.state(node, 'FOCUSED'):
                row['focused'] = True
                focused.append(index)
            value = self.backend.text(node)
            if value is not None:
                row['value'] = str(value)[:500]
            if not needle or any(needle in str(item or '').casefold() for item in (name, role, value, *row['actions'])):
                rows.append(row)
            children = self.backend.children(node)
            remaining = MAX_TREE - visited - len(queue)
            if len(children) > remaining:
                cutoff.add(index)
            queue.extend((child, index) for child in children[:remaining])
        page = rows[offset:offset + limit]
        next_offset = offset + len(page)
        more = next_offset < len(rows)
        snapshot_id = str(uuid.uuid4())
        origin = self.backend.bounds(window['node'])
        frames = {}
        if origin is not None:
            for row in page:
                rect = self.backend.bounds(refs[row['index']][0])
                if rect is not None:
                    frame = (rect[0] - origin[0], rect[1] - origin[1], rect[2], rect[3])
                    frames[row['index']] = frame
                    row['frame'] = dict(zip(('x', 'y', 'width', 'height'), frame))
        parents = {row['parent'] for row in page if 'parent' in row}
        for row in page:
            if row['index'] in cutoff:
                row['hasMoreChildren'] = True
            if query:
                # Show the same five named ancestors as macOS. Their identifiers
                # permit a subtree read, not actions on a filtered-out control.
                path = []
                parent = row.get('parent')
                while parent is not None and len(path) < 5:
                    title = refs[parent][1][0]
                    if title:
                        parents.add(parent)
                        path.append({'index': parent, 'name': title[:80]})
                    parent = parent_by_index.get(parent)
                row['ancestors'] = list(reversed(path))
        parents.update(cutoff)
        focus = focused[0] if len(focused) == 1 else None
        visible = {row['index'] for row in page}
        retained = visible | parents
        if focus:
            retained.add(focus)
        snapshot = {'id': snapshot_id, 'app': app, 'window': window, 'refs': {i: refs[i] for i in retained},
                    'focus': focus, 'visible': visible, 'parents': parents,
                    'frames': frames, 'origin': origin, 'window_name': self.backend.name(window['node'])}
        result = {'id': snapshot_id, 'app': {'name': self.backend.name(app), 'pid': self.backend.pid(app)},
                  'window': self.window_info(window), 'coordinateSpace': 'window',
                  'elements': page, 'elementCount': len(refs), 'matchedCount': len(rows),
                  'truncated': more or bool(cutoff), 'scanTruncated': bool(cutoff), 'offset': offset}
        if cutoff:
            result['subtreeRoots'] = sorted(cutoff)
            result['scanLimit'] = MAX_TREE
        if 'element' in request:
            result['rootElement'] = request['element']
        if focus:
            node, (name, role) = refs[focus]
            result['focusedElementId'] = focus
            result['focusedSummary'] = (role + ' ' + name[:150]).strip()
            selected = safe(lambda: self.backend.selected_text(node))
            if selected:
                result['selectedText'] = selected
        if query:
            result['allMatchesEnabled'] = not cutoff and all(row['enabled'] for row in rows)
        if more:
            result['nextOffset'] = next_offset
        response = {'snapshot': result}
        if request.get('screenshot') is True:
            try:
                response.update(self.capture(snapshot, screenshot_options(request)))
            except ComputerError as error:
                if error.code not in ('unsupported_capability', 'capture_unavailable', 'capture_too_large'):
                    raise
                response['screenshotStatus'] = {'state': 'unavailable', 'message': str(error)}
        for key, item in list(self.snapshots.items()):
            if item['window']['id'] == window['id']:
                del self.snapshots[key]
        if len(self.snapshots) >= 32:
            del self.snapshots[next(iter(self.snapshots))]
        self.snapshots[snapshot_id] = snapshot
        return response

    def capture(self, snapshot, options):
        app, window, origin = snapshot['app'], snapshot['window'], snapshot['origin']
        if not origin:
            fail('capture_unavailable', 'The selected window dimensions are unavailable.')
        transport = self.x11_factory()
        try:
            native_id = transport.window(self.backend.pid(app), snapshot['window_name'])
            size = transport.geometry(native_id)
            image, width, height = transport.screenshot(native_id, options)
            if (transport.window(self.backend.pid(app), snapshot['window_name']) != native_id or
                    transport.geometry(native_id) != size or self.backend.bounds(window['node']) != origin or
                    self.blocked(app) or app not in self.apps() or window not in self.select_windows(app) or
                    self.backend.name(window['node']) != snapshot['window_name']):
                fail('window_stale', 'The selected window changed during capture.')
        finally:
            transport.close()
        magic = b'\xff\xd8\xff' if options['format'] == 'jpeg' else b'\x89PNG\r\n\x1a\n'
        if not isinstance(image, bytes) or len(image) > options['budget'] or not image.startswith(magic):
            fail('capture_unavailable', 'The selected window image is invalid.')
        width_ratio, height_ratio = size[0] / origin[2], size[1] / origin[3]
        if abs(width_ratio - height_ratio) > 0.02 * max(width_ratio, height_ratio):
            fail('capture_unavailable', 'The window image and accessibility dimensions do not match.')
        return {'imageSize': {'width': width, 'height': height, 'pixelsPerPoint': width / origin[2]},
                'screenshot': {'mimeType': 'image/' + options['format'], 'data': base64.b64encode(image).decode('ascii')}}

    def validate(self, request, require_element=True, subtree=False, by_focus=False):
        snapshot = self.snapshots.get(request.get('snapshot_id'))
        if not snapshot:
            fail('snapshot_stale', 'Observe the window before acting.')
        app, window = snapshot['app'], snapshot['window']
        if self.blocked(app) or app not in self.apps() or window not in self.select_windows(app) or self.backend.name(window['node']) != snapshot['window_name']:
            fail('window_stale', 'The selected application or window changed.')
        if not require_element:
            return snapshot, None
        index = request.get('element')
        if not isinstance(index, int) or isinstance(index, bool) or not (
                index in snapshot['visible'] or (subtree and index in snapshot['parents']) or
                (by_focus and snapshot['focus'] == index)):
            fail('invalid_argument', 'Select an element from the current snapshot.')
        node, signature = snapshot['refs'][index]
        if (self.backend.name(node), self.backend.role(node)) != signature or (not subtree and not self.backend.enabled(node)):
            fail('snapshot_stale', 'The selected element changed or is disabled.')
        ancestor = node
        for _ in range(100):
            if ancestor is None or self.protected_node(ancestor):
                fail('permission_denied', 'Protected controls cannot be operated.')
            if ancestor == window['node']:
                return snapshot, node
            ancestor = self.backend.parent(ancestor)
        fail('snapshot_stale', 'The selected element is no longer in the window.')

    def observed_point(self, snapshot, x, y, expected=None):
        if (not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool) or x < 0 or y < 0):
            fail('invalid_argument', 'Coordinates must be non-negative integers.')
        matches = [(frame[2] * frame[3], index, frame) for index, frame in snapshot['frames'].items()
                   if frame[0] <= x < frame[0] + frame[2] and frame[1] <= y < frame[1] + frame[3]
                   and snapshot['refs'][index][0] != snapshot['window']['node']]
        matches.sort()
        if not matches or (len(matches) > 1 and matches[0][0] == matches[1][0]):
            fail('snapshot_stale', 'The point does not identify one observed control.')
        _, index, frame = matches[0]
        if expected is not None and index != expected:
            fail('snapshot_stale', 'The selected point belongs to a different observed control.')
        _, node = self.validate({'snapshot_id': snapshot['id'], 'element': index})
        origin, current = self.backend.bounds(snapshot['window']['node']), self.backend.bounds(node)
        if not origin or not current or origin != snapshot['origin'] or (current[0] - origin[0], current[1] - origin[1], current[2], current[3]) != frame:
            fail('snapshot_stale', 'The selected control moved. Observe it again.')
        return node

    def point_for(self, snapshot, request, element_key, x_key, y_key):
        element = request.get(element_key)
        if element is not None:
            _, node = self.validate({'snapshot_id': snapshot['id'], 'element': element})
            frame = snapshot['frames'].get(element)
            if not frame:
                fail('unsupported_capability', 'The observed control has no reliable window-relative geometry.')
            x, y = frame[0] + frame[2] // 2, frame[1] + frame[3] // 2
        else:
            x, y = request.get(x_key), request.get(y_key)
        self.observed_point(snapshot, x, y, element)
        return x, y

    def pointer(self, operation, request):
        snapshot, _ = self.validate(request, False)
        if request.get('foreground') is not True:
            fail('foreground_required', 'Explicit foreground permission is required for X11 input.')
        if operation == 'computer.drag':
            start = self.point_for(snapshot, request, 'from_element', 'from_x', 'from_y')
            end = self.point_for(snapshot, request, 'to_element', 'to_x', 'to_y')
        else:
            start = self.point_for(snapshot, request, 'element', 'x', 'y')
            end = None
        modifiers = request.get('modifiers') or ''
        if not isinstance(modifiers, str):
            fail('invalid_argument', 'Invalid pointer modifiers.')
        state = modifier_mask(modifiers.split('+')) if modifiers else 0
        if operation == 'computer.click':
            button = {'left': 1, 'middle': 2, 'right': 3}.get(request.get('mouse_button', 'left'))
            count = request.get('count', 1)
            if button is None or not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= 3:
                fail('invalid_argument', 'Invalid mouse button or click count.')
        elif operation == 'computer.scroll':
            button = {'up': 4, 'down': 5, 'left': 6, 'right': 7}.get(request.get('direction'))
            pages = request.get('pages', 1)
            if button is None or not isinstance(pages, (int, float)) or isinstance(pages, bool) or not 0 < pages <= 20:
                fail('invalid_argument', 'Invalid scroll direction or page count.')
            count = math.ceil(pages)
        transport = self.x11_factory()
        try:
            window, _ = transport.target(self.backend.pid(snapshot['app']), snapshot['window_name'])
            native_size = transport.geometry(window)
            if not snapshot['origin'] or native_size != snapshot['origin'][2:]:
                fail('unsupported_capability', 'Window pixel coordinates differ from accessibility coordinates.')
            self.observed_point(snapshot, *start, request.get('from_element' if end else 'element'))
            if end:
                self.observed_point(snapshot, *end, request.get('to_element'))
            if transport.target(self.backend.pid(snapshot['app']), snapshot['window_name'])[0] != window:
                fail('window_stale', 'Window identity changed before pointer input.')
            del self.snapshots[snapshot['id']]
            if operation == 'computer.drag':
                transport.drag(window, *start, *end)
            else:
                transport.click(window, *start, button, count, state)
        finally:
            transport.close()
        return self.after_action(snapshot, request, 'synthetic', operation.split('.')[1])

    def after_action(self, snapshot, request, path, action, verification=None):
        target = {'app': 'pid:' + str(self.backend.pid(snapshot['app'])), 'window_id': snapshot['window']['id']}
        for key in ('screenshot', 'screenshot_format', 'screenshot_scale', 'screenshot_max_edge'):
            if key in request:
                target[key] = request[key]
        try:
            result = self.observe(target)
        except Exception:
            fail('action_unconfirmed', 'The action was sent but its window could not be read. Check before retrying.')
        foreground = path != 'accessibility' or (not snapshot['active'] and result['snapshot']['window']['active'])
        if not verification:
            reason = {'synthetic': 'synthetic_input', 'clipboard': 'clipboard_paste'}.get(path, 'accessibility_action_unasserted')
            verification = {'state': 'unverified', 'reason': reason}
        result['action'] = {'path': path, 'actionName': action, 'delivery': 'foreground' if foreground else 'background',
                            'verification': verification, 'verified': verification['state'] == 'verified'}
        return result

    def keyboard(self, operation, request, snapshot, node):
        if request.get('foreground') is not True:
            fail('foreground_required', 'Explicit foreground permission is required for X11 input.')
        if operation == 'computer.paste' and request.get('clipboard') is not True:
            fail('clipboard_required', 'This field requires explicit temporary clipboard access for paste.')
        transport = self.x11_factory()
        try:
            pid, title = self.backend.pid(snapshot['app']), snapshot['window_name']
            window, focused = transport.target(pid, title)

            def verify_focus():
                if (transport.target(pid, title) != (window, focused) or
                        not self.backend.state(node, 'FOCUSED') or self.protected_node(node)):
                    fail('focus_changed', 'Focus changed. Check the target before continuing.')
                return focused

            del self.snapshots[snapshot['id']]
            if operation == 'computer.type':
                transport.type_text(request['text'], verify_focus)
            elif operation == 'computer.paste':
                transport.paste(request['text'], verify_focus)
            else:
                key, state = keyboard_event(request['key'], operation == 'computer.hotkey')
                transport.key(verify_focus(), key, state)
        finally:
            transport.close()
        path = 'clipboard' if operation == 'computer.paste' else 'synthetic'
        return self.after_action(snapshot, request, path, operation.split('.')[1])

    def handle(self, operation, request):
        if not isinstance(request, dict):
            fail('invalid_argument', 'Input must be an object.')
        if request.get('screenshot') is True or operation == 'computer.screenshot':
            screenshot_options(request)
        if operation == 'computer.status':
            return self.backend.status()
        if operation == 'computer.apps':
            return {'apps': [{'name': self.backend.name(app), 'pid': self.backend.pid(app)} for app in self.apps()]}
        if operation == 'computer.windows':
            app = self.select_app(request.get('app'))
            return {'windows': [self.window_info(window) for window in self.select_windows(app)]}
        if operation in ('computer.observe', 'computer.screenshot'):
            return self.observe(dict(request, screenshot=True) if operation == 'computer.screenshot' else request)
        if operation not in ('computer.key', 'computer.hotkey', 'computer.drag', 'computer.click', 'computer.action',
                             'computer.type', 'computer.paste', 'computer.set-value', 'computer.scroll', 'computer.focus'):
            fail('unsupported_capability', 'Unknown computer operation.')
        if request.get('screenshot') is True and not capture_available():
            fail('unsupported_capability', 'Independent X11 window capture is unavailable. No action was sent.')
        snapshot, _ = self.validate(request, False)
        window = snapshot['window']['node']
        snapshot['active'] = self.backend.state(window, 'ACTIVE')
        if operation == 'computer.drag' or (operation == 'computer.click' and
                (request.get('x') is not None or request.get('y') is not None or
                 request.get('mouse_button', 'left') != 'left' or request.get('count', 1) != 1 or request.get('modifiers'))):
            return self.pointer(operation, request)

        by_focus = operation in ('computer.key', 'computer.hotkey', 'computer.paste') or (
            operation == 'computer.type' and request.get('element') is None)
        if by_focus:
            if not snapshot['focus']:
                fail('focus_changed', 'Observe one focused control in the selected window first.')
            request = dict(request, element=snapshot['focus'])
        if operation == 'computer.scroll' and 'x' in request:
            node = self.observed_point(snapshot, request['x'], request.get('y'))
        else:
            _, node = self.validate(request, by_focus=by_focus)
        if by_focus and not self.backend.state(node, 'FOCUSED'):
            fail('focus_changed', 'The observed control is no longer focused.')

        name = None
        if operation in ('computer.key', 'computer.hotkey'):
            if operation == 'computer.key' and request['key'].casefold() in ('enter', 'return', 'kp_enter'):
                if self.backend.state(node, 'EDITABLE') and not self.backend.state(node, 'MULTI_LINE'):
                    name = next((a for a in self.backend.actions(node) if a.casefold() == 'activate'), None)
            if name is None:
                return self.keyboard(operation, request, snapshot, node)
        elif operation == 'computer.click':
            names = self.backend.actions(node)
            priority = ('click', 'press', 'activate', 'select', 'toggle', 'open', 'invoke')
            name = next((a for a in names if a.casefold() in priority), None)
            if name is None:
                name = next((a for a in names if any(t in a.casefold() for t in ('click', 'press', 'activate'))), None)
        elif operation == 'computer.action':
            name = request.get('action')
            if name not in self.backend.actions(node):
                fail('unsupported_action', 'Choose an action from the observed element.')
        elif operation == 'computer.scroll':
            direction, pages = request.get('direction'), request.get('pages', 1)
            if direction not in ('up', 'down', 'left', 'right') or not isinstance(pages, (int, float)) or isinstance(pages, bool) or not math.isfinite(pages) or not 0 < pages <= 20:
                fail('invalid_argument', 'Choose a direction and a positive page count.')
        elif operation == 'computer.focus':
            if request.get('foreground') is not True:
                fail('foreground_required', 'Explicit foreground permission is required to move focus.')
        else:
            value = request.get('value' if operation == 'computer.set-value' else 'text')
            if not isinstance(value, str) or len(value) > 32768:
                fail('invalid_argument', 'Text must be at most 32768 characters.')

        if name and request.get('foreground') is not True and self.backend.may_activate(snapshot['app'], node, name):
            fail('foreground_required', 'This action may open a foreground menu or dialog.')
        verified = None
        try:
            if operation == 'computer.set-value':
                success = self.backend.set_value(node, value)
                actual = self.backend.text(node)
                if actual == value or (actual is not None and not self.backend.state(node, 'EDITABLE') and
                                       safe(lambda: float(actual) == float(value), False)):
                    verified = {'state': 'verified', 'property': 'value'}
                elif actual is not None:
                    verified = {'state': 'unverified', 'reason': 'value_mismatch'}
            elif operation in ('computer.type', 'computer.paste'):
                try:
                    success = self.backend.type_text(node, value)
                except ComputerError as error:
                    # Only a preflight failure permits fallback. Partial writes must never be replayed.
                    if error.code != 'unsupported_capability' or not by_focus:
                        raise
                    return self.keyboard(operation, request, snapshot, node)
                verified = {'state': 'verified', 'property': 'focusedText' if by_focus else 'elementText'}
            elif operation == 'computer.focus':
                success = self.backend.focus(node, window)
                if self.backend.state(node, 'FOCUSED'):
                    verified = {'state': 'verified', 'property': 'focus'}
            elif operation == 'computer.click' and name is None:
                success = self.backend.select(snapshot['app'], node)
                if self.backend.state(node, 'SELECTED'):
                    verified = {'state': 'verified', 'property': 'selection'}
            elif operation == 'computer.scroll':
                success = self.backend.scroll(node, window, direction, pages)
                if isinstance(success, dict):
                    name, verified = success['actionName'], success['verification']
                if success is None and pages == 1:
                    name = next((a for a in self.backend.actions(node) if a.casefold().replace('_', ' ') == 'scroll ' + direction), None)
                    if name:
                        success = self.backend.action(node, name)
            else:
                success = self.backend.action(node, name)
            if success is None:
                if operation in ('computer.scroll', 'computer.click'):
                    return self.pointer(operation, request)
                fail('unsupported_action', 'No suitable accessibility action is available for this control.')
            if not success:
                fail('action_unconfirmed', 'The application did not confirm the action. Check the window before retrying.')
        except ComputerError:
            raise
        except Exception:
            fail('action_unconfirmed', 'The action may have been sent. Check the window before retrying.')
        del self.snapshots[snapshot['id']]
        return self.after_action(snapshot, request, 'accessibility', name or operation.split('.')[1], verified)


def main():
    # Unwind any pending clipboard transaction when the task is cancelled.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    computer = LinuxComputer(AtspiBackend())
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or not isinstance(request.get('id'), int) or isinstance(request.get('id'), bool) or request['id'] < 1 or not isinstance(request.get('operation'), str):
                fail('invalid_request', 'Expected id, operation and input.')
            request_id = request['id']
            result = computer.handle(request['operation'], request.get('input'))
            response = {'id': request_id, 'result': result}
        except ComputerError as error:
            response = {'id': request_id, 'error': {'code': error.code, 'message': str(error)}}
        except Exception:
            response = {'id': request_id, 'error': {'code': 'computer_unavailable', 'message': 'The AT-SPI request failed.'}}
        print(json.dumps(response, ensure_ascii=False, separators=(',', ':')), flush=True)


if __name__ == '__main__':
    main()
