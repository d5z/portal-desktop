import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve('scripts/portal-computer/linux.py');
const python = process.env.PORTAL_TEST_PYTHON || 'python3';

test('driver returns one status reply per request without probing a desktop', () => {
  const result = spawnSync(python, [script], {
    input: '{"id":1,"operation":"computer.status","input":{}}\n{"id":2,"operation":"computer.status","input":{}}\n',
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(replies.map((reply) => reply.id), [1, 2]);
  assert.equal(replies[0].result.platform, 'linux');
  assert.equal(typeof replies[0].result.available, 'boolean');
  assert.equal(typeof replies[0].result.supportsScreenshot, 'boolean');
  assert.equal(replies[0].result.supports.observation.screenshot, replies[0].result.supportsScreenshot);
  assert.equal(replies[0].result.supports.apps.launch, false);
  assert.equal(typeof replies[0].result.supports.actions.hotkey, 'boolean');
});

test('AT-SPI test double enforces window scope, secure fields, pagination and stale snapshots', () => {
  const source = String.raw`
import importlib.util
import sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('portal_linux', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
class Node:
    def __init__(self, name, role, pid=23456789, value=None, states=('ENABLED', 'SHOWING')):
        self.name, self.role, self.pid, self.value, self.states = name, role, pid, value, set(states)
        self.children, self.parent = [], None
    def add(self, node):
        node.parent = self
        self.children.append(node)
        return node
class Backend:
    def __init__(self):
        self.shift = 0
        self.can_activate = False
        self.force_foreground = False
        self.root = Node('desktop', 'desktop')
        self.app = self.root.add(Node('Fixture app', 'application'))
        self.window = self.app.add(Node('Fixture window', 'frame'))
        for i in range(260): self.window.add(Node('label ' + str(i), 'label'))
        self.field = self.window.add(Node('Fixture input', 'text', value='initial', states=('ENABLED', 'SHOWING', 'EDITABLE', 'FOCUSED')))
        self.secret = self.window.add(Node('Secret', 'password text', value='DO_NOT_RETURN'))
        self.button = self.window.add(Node('Apply', 'push button'))
        self.row = self.window.add(Node('Selectable fixture', 'table row'))
        self.code = self.window.add(Node('Verification code', 'text', value='PRIVATE_CODE'))
        self.pin = self.window.add(Node('Entry', 'text', value='PRIVATE_PIN'))
        self.pin.accessible_id = 'account_pin'
        self.root.add(Node('Being', 'application'))
    def status(self): return {'platform':'linux', 'available':True, 'supportsScreenshot':False}
    def desktop(self): return self.root
    def children(self,n): return n.children
    def name(self,n): return n.name
    def role(self,n): return n.role
    def accessible_id(self,n): return getattr(n, 'accessible_id', '')
    def pid(self,n): return n.pid
    def process_name(self,pid): return 'fixture'
    def state(self,n,s): return s in n.states
    def enabled(self,n): return bool({'ENABLED', 'SENSITIVE'} & n.states)
    def parent(self,n): return n.parent
    def bounds(self,n): return (0, 0, 400, 300) if n is self.window else (10 + self.shift, 10, 100, 30) if n is self.field else (130, 10, 80, 30) if n is self.button else None
    def text(self,n): return n.value
    def selected_text(self,n): return n.value[:2] if isinstance(n.value,str) else None
    def actions(self,n): return ['click'] if n is self.button else ['activate'] if n is self.field and self.can_activate else []
    def action(self,n,a):
        self.last_action = a
        if n is self.button: n.name = 'Applied'
        return True
    def set_value(self,n,v): n.value = v; return True
    def type_text(self,n,v): n.value += v; return True
    def may_activate(self,app,n,action): return self.force_foreground
    def select(self,app,n): n.states.add('SELECTED'); return True
    def scroll(self,node,window,direction,pages): self.scrolled = (direction,pages); return True
    def focus(self,node,window): node.states.add('FOCUSED'); return True
class Transport:
    def __init__(self): self.calls, self.closed, self.changed = [], False, False
    def target(self, pid, title):
        assert pid == 23456789 and title == 'Fixture window'
        self.calls.append(('target', pid, title))
        return 100, 101
    def window(self, pid, title):
        self.calls.append(('window', pid, title))
        return 100
    def geometry(self, window): return (400, 300)
    def restore(self, pid, title):
        self.calls.append(('restore', pid, title))
        b.window.states.discard('ICONIFIED')
        b.window.states.update(['ACTIVE','SHOWING'])
    def screenshot(self, window, options=None):
        self.calls.append(('screenshot', window))
        if self.changed: b.window.name = 'Changed during capture'
        return png, 2, 1
    def key(self, focused, key, state): self.calls.append(('key', focused, key, state))
    def paste(self, value, verify): self.calls.append(('paste', value, verify()))
    def type_text(self, value, verify): self.calls.append(('type', value, verify()))
    def click(self, window, x, y, button, count, state): self.calls.append(('click', window, x, y, button, count, state))
    def drag(self, window, sx, sy, ex, ey): self.calls.append(('drag', window, sx, sy, ex, ey))
    def close(self): self.closed = True
# Encode synthetic 32-bit BGRX image data without opening a display.
pixel_data = m.ctypes.create_string_buffer(bytes([0,0,255,0, 0,255,0,0]))
image = m.XImage()
image.width, image.height, image.format, image.data = 2, 1, 2, m.ctypes.addressof(pixel_data)
image.byte_order, image.bytes_per_line, image.bits_per_pixel = 0, 8, 32
image.red_mask, image.green_mask, image.blue_mask = 0xff0000, 0xff00, 0xff
png, png_width, png_height = m.encode_window(image)
assert (png_width, png_height) == (2, 1)
assert png.startswith(b'\x89PNG\r\n\x1a\n') and len(png) <= 135000
chunk_size = m.struct.unpack('!I', png[33:37])[0]
assert png[37:41] == b'IDAT' and m.zlib.decompress(png[41:41 + chunk_size]) == bytes([0,255,0,0, 0,255,0])
# XComposite reads only the pixmap named for the selected XID, with no root capture.
low_calls = []
class Function:
    def __init__(self, function): self.function = function
    def __call__(self, *args): return self.function(*args)
class FakeComposite:
    pixmap = 456
    XCompositeQueryExtension = Function(lambda display, event, error: 1)
    def name(self, display, window):
        low_calls.append(('name-window-pixmap', display, window))
        return self.pixmap
    @property
    def XCompositeNameWindowPixmap(self): return self._name
    def __init__(self): self._name = Function(self.name)
class FakeX:
    def XSync(self, display, discard): return 0
    def XGetWindowAttributes(self, display, window, attributes):
        assert display == 11 and window == 100
        attrs = m.ctypes.cast(attributes, m.ctypes.POINTER(m.XWindowAttributes)).contents
        attrs.depth = 24
        self.visual = m.XVisual(None, 9, 4, 0xff0000, 0xff00, 0xff, 8, 256)
        attrs.visual = m.ctypes.pointer(self.visual)
        return 1
    def XGetImage(self, display, pixmap, x, y, width, height, planes, fmt):
        low_calls.append(('image-from-pixmap', display, pixmap, width, height))
        return m.ctypes.pointer(image)
    def XFreePixmap(self, display, pixmap): low_calls.append(('free-pixmap', pixmap))
freed = []
destroy = m.ctypes.CFUNCTYPE(m.ctypes.c_int, m.ctypes.POINTER(m.XImage))(lambda _: freed.append(True) or 1)
image.functions.destroy_image = m.ctypes.cast(destroy, m.ctypes.c_void_p).value
native = m.X11Transport.__new__(m.X11Transport)
native.x, native.display, native.error = FakeX(), 11, 0
native.geometry = lambda pixmap: (2, 1) if pixmap == 456 else (_ for _ in ()).throw(AssertionError('wrong pixmap'))
old_find, old_cdll = m.ctypes.util.find_library, m.ctypes.CDLL
composite = FakeComposite()
try:
    m.ctypes.util.find_library = lambda name: 'fixture' if name == 'Xcomposite' else None
    m.ctypes.CDLL = lambda _: composite
    assert native.screenshot(100) == (png, 2, 1)
    assert low_calls == [('name-window-pixmap', 11, 100), ('image-from-pixmap', 11, 456, 2, 1), ('free-pixmap', 456)]
    assert freed == [True]
    image.depth = 24
    image.red_mask = image.green_mask = image.blue_mask = 0
    assert native.screenshot(100) == (png, 2, 1)
    assert freed == [True,True]
    composite.pixmap = 0
    try: native.screenshot(100)
    except m.ComputerError as e: assert e.code == 'unsupported_capability'
    else: raise AssertionError('non-composited window accepted')
finally:
    m.ctypes.util.find_library, m.ctypes.CDLL = old_find, old_cdll
# Incompressible window data is downscaled until it fits Portal's 135 kB limit.
noise = m.ctypes.create_string_buffer(m.os.urandom(400 * 400 * 4))
large_image = m.XImage()
large_image.width, large_image.height, large_image.format, large_image.data = 400, 400, 2, m.ctypes.addressof(noise)
large_image.byte_order, large_image.bytes_per_line, large_image.bits_per_pixel = 0, 1600, 32
large_image.red_mask, large_image.green_mask, large_image.blue_mask = 0xff0000, 0xff00, 0xff
large_png, _, _ = m.encode_window(large_image)
assert len(large_png) <= 135000 and m.struct.unpack('!I', large_png[16:20])[0] < 400
scaled_png, scaled_width, scaled_height = m.encode_window(large_image, m.screenshot_options({'screenshot_scale':0.5, 'screenshot_max_edge':100}))
assert max(scaled_width, scaled_height) <= 100 and len(scaled_png) <= 135000
full_png, full_width, full_height = m.encode_window(large_image, m.screenshot_options({'screenshot_max_edge':4096}))
assert (full_width, full_height) == (400, 400) and 135000 < len(full_png) <= 900000
assert m.screenshot_options({'screenshot_scale':1})['budget'] == 900000
assert m.screenshot_options({'screenshot_format':'jpeg'})['budget'] == 135000
original_encoder = m.jpeg_encoder
try:
    m.jpeg_encoder = lambda: lambda pixels,w,h: b'\xff\xd8\xff' + bytes(pixels)
    jpeg, _, _ = m.encode_window(image, m.screenshot_options({'screenshot_format':'jpeg'}))
    assert jpeg == b'\xff\xd8\xff' + bytes([255,0,0, 0,255,0])
finally: m.jpeg_encoder = original_encoder
for options in ({'screenshot_format':'gif'}, {'screenshot_scale':0}, {'screenshot_max_edge':1}):
    try: m.screenshot_options(options)
    except m.ComputerError: pass
    else: raise AssertionError('unsupported screenshot options accepted')
b = Backend(); x = Transport(); c = m.LinuxComputer(b, lambda: x)
assert len(c.handle('computer.apps', {})['apps']) == 1
window = c.handle('computer.windows', {'app':'Fixture app'})['windows'][0]['id']
base = {'app':'pid:23456789','window_id':window}
first = c.handle('computer.observe', dict(base, max_elements=100))['snapshot']
assert first['truncated'] and first['nextOffset'] == 100 and len(first['elements']) == 100
query = c.handle('computer.observe', dict(base, query='Fixture input'))['snapshot']
field = query['elements'][0]
assert field['index'] > 200 and query['allMatchesEnabled'] is True and 'DO_NOT_RETURN' not in str(query)
assert field['focused'] and query['focusedSummary'] == 'text Fixture input' and query['selectedText'] == 'in'
parent_read = c.handle('computer.observe', {'snapshot_id':query['id'], 'element':field['parent'], 'query':'Apply'})['snapshot']
assert parent_read['rootElement'] == field['parent'] and parent_read['elements'][0]['name'] == 'Apply'
button_read = c.handle('computer.observe', {'snapshot_id':parent_read['id'], 'element':parent_read['elements'][0]['index']})['snapshot']
assert [row['name'] for row in button_read['elements']] == ['Apply']
for term in ('Verification code', 'Entry', 'PRIVATE_CODE', 'PRIVATE_PIN'):
    hidden = c.handle('computer.observe', dict(base, query=term))['snapshot']
    assert hidden['elements'] == [], 'Sensitive name/id/value escaped: ' + term

page = c.handle('computer.observe', dict(base, offset=200, max_elements=100))['snapshot']
assert any(row['index'] == field['index'] for row in page['elements'])
result = c.handle('computer.type', {'snapshot_id':page['id'], 'element':field['index'], 'text':' more'})
assert b.field.value == 'initial more' and result['action']['delivery'] == 'background'
try: c.handle('computer.type', {'snapshot_id':page['id'], 'element':field['index'], 'text':'stale'})
except m.ComputerError as e: assert e.code == 'snapshot_stale'
else: raise AssertionError('stale snapshot accepted')
current = c.handle('computer.observe', dict(base, query='Fixture input'))['snapshot']
b.field.name = 'Different control'
try: c.handle('computer.set-value', {'snapshot_id':current['id'], 'element':field['index'], 'value':'wrong'})
except m.ComputerError as e: assert e.code == 'snapshot_stale'
else: raise AssertionError('changed control accepted')
key_snapshot = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
try: c.handle('computer.key', {'snapshot_id':key_snapshot['id'], 'key':'Enter'})
except m.ComputerError as e: assert e.code == 'foreground_required'
else: raise AssertionError('keyboard event accepted without foreground consent')
result = c.handle('computer.key', {'snapshot_id':key_snapshot['id'], 'key':'Enter', 'foreground':True})
assert x.calls[-1] == ('key', 101, 'Return', 0) and x.closed and not result['action']['verified']
page = c.handle('computer.observe', dict(base, offset=200, max_elements=100))['snapshot']
try: c.handle('computer.click', {'snapshot_id':page['id'], 'x':15, 'y':15})
except m.ComputerError as e: assert e.code == 'foreground_required'
else: raise AssertionError('pointer event accepted without foreground consent')
before = len(x.calls)
try: c.handle('computer.click', {'snapshot_id':page['id'], 'x':15, 'y':15, 'foreground':True, 'screenshot':True})
except m.ComputerError as e: assert e.code == 'unsupported_capability'
else: raise AssertionError('unsupported screenshot accepted')
assert len(x.calls) == before
b.shift = 10
try: c.handle('computer.click', {'snapshot_id':page['id'], 'x':15, 'y':15, 'foreground':True})
except m.ComputerError as e: assert e.code == 'snapshot_stale'
else: raise AssertionError('moved control accepted')
b.shift = 0
result = c.handle('computer.click', {'snapshot_id':page['id'], 'x':15, 'y':15, 'foreground':True, 'mouse_button':'right', 'count':1})
assert x.calls[-1] == ('click', 100, 15, 15, 3, 1, 0) and not result['action']['verified']
page = c.handle('computer.observe', dict(base, offset=200, max_elements=100))['snapshot']
result = c.handle('computer.drag', {'snapshot_id':page['id'], 'from_x':15, 'from_y':15, 'to_x':135, 'to_y':15, 'foreground':True})
assert x.calls[-1] == ('drag', 100, 15, 15, 135, 15) and not result['action']['verified']
# A coordinate scroll that falls back to X11 must keep its original point.
pointer_backend, pointer_transport = Backend(), Transport()
pointer = m.LinuxComputer(pointer_backend, lambda: pointer_transport)
pointer_backend.scroll = lambda *_: None
pointer_page = pointer.handle('computer.observe', dict(base, offset=200))['snapshot']
pointer.handle('computer.scroll', {'snapshot_id':pointer_page['id'], 'x':15, 'y':15, 'direction':'up', 'foreground':True})
assert pointer_transport.calls[-1] == ('click', 100, 15, 15, 4, 1, 0)
# A different control covering the old center cannot receive an element click or drag.
bounds = pointer_backend.bounds
pointer_backend.bounds = lambda node: (50, 16, 20, 20) if node is pointer_backend.button else bounds(node)
pointer_page = pointer.handle('computer.observe', dict(base, offset=200))['snapshot']
indexes = {row['name']:row['index'] for row in pointer_page['elements']}
pointer_backend.shift = 120
before = len(pointer_transport.calls)
for operation, target in [
    ('computer.click', {'element':indexes['Fixture input'], 'mouse_button':'right'}),
    ('computer.drag', {'from_element':indexes['Apply'], 'to_element':indexes['Fixture input']}),
]:
    try: pointer.handle(operation, dict(target, snapshot_id=pointer_page['id'], foreground=True))
    except m.ComputerError as error: assert error.code == 'snapshot_stale'
    else: raise AssertionError('the wrong control accepted a pointer event')
assert len(pointer_transport.calls) == before
# Exercise unique X11 identity and ancestry checks with no connection to a real display.
class XLib:
    focus = 77
    def XGetInputFocus(self, _display, focus, _revert):
        m.ctypes.cast(focus, m.ctypes.POINTER(m.ctypes.c_ulong))[0] = self.focus
transport = m.X11Transport.__new__(m.X11Transport)
transport.x, transport.display, transport.root = XLib(), 1, 1
props = {(1, '_NET_CLIENT_LIST'):[100, 200], (100, '_NET_WM_PID'):[23456789],
         (100, '_NET_WM_NAME'):'Fixture window', (200, '_NET_WM_PID'):[999],
         (200, '_NET_WM_NAME'):'Other'}
transport.property = lambda window, name: props.get((window, name), [])
transport.parent = lambda window: {77:100, 100:1, 99:1}.get(window, 0)
assert transport.target(23456789, 'Fixture window') == (100, 77)
props[(200, '_NET_WM_PID')] = [23456789]; props[(200, '_NET_WM_NAME')] = 'Fixture window'
try: transport.target(23456789, 'Fixture window')
except m.ComputerError as e: assert e.code == 'window_stale'
else: raise AssertionError('ambiguous X11 window accepted')
props[(200, '_NET_WM_PID')] = [999]; transport.x.focus = 99
try: transport.target(23456789, 'Fixture window')
except m.ComputerError as e: assert e.code == 'focus_changed'
else: raise AssertionError('unrelated X11 focus accepted')
# Synthetic event construction is tested without opening an X server.
events = []
transport.point = lambda _window, x, y: (77, x - 10, y - 10)
transport.root_point = lambda _window, x, y: (x + 500, y + 500)
transport.send = lambda destination, event, mask: events.append((destination, event.type, mask))
transport.click(100, 20, 20, 1, 1, 0)
assert events == [(77, 4, 4), (77, 5, 8)]
result = c.handle('computer.observe', dict(base, screenshot=True))
assert result['screenshot']['mimeType'] == 'image/png'
assert m.base64.b64decode(result['screenshot']['data']) == png
assert result['imageSize'] == {'width':2, 'height':1, 'pixelsPerPoint':2/400}
assert result['snapshot']['window']['width'] == 400 and result['snapshot']['window']['height'] == 300
assert x.calls[-3:] == [('window', 23456789, 'Fixture window'), ('screenshot', 100), ('window', 23456789, 'Fixture window')]
result = c.handle('computer.screenshot', base)
assert m.base64.b64decode(result['screenshot']['data']) == png
focus = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
c.handle('computer.type', {'snapshot_id':focus['id'], 'text':' via focus'})
assert b.field.value.endswith(' via focus')
focus = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
original_capture = m.capture_available
try:
    m.capture_available = lambda: True
    with_image = c.handle('computer.set-value', {'snapshot_id':focus['id'], 'element':field['index'], 'value':'value with image', 'screenshot':True})
    assert b.field.value == 'value with image' and m.base64.b64decode(with_image['screenshot']['data']) == png
finally:
    m.capture_available = original_capture
row = c.handle('computer.observe', dict(base, query='Selectable fixture'))['snapshot']
selected = c.handle('computer.click', {'snapshot_id':row['id'], 'element':row['elements'][0]['index']})
assert 'SELECTED' in b.row.states and selected['action']['verified']
row = c.handle('computer.observe', dict(base, query='Selectable fixture'))['snapshot']
c.handle('computer.scroll', {'snapshot_id':row['id'], 'element':row['elements'][0]['index'], 'direction':'down', 'pages':1.5})
assert b.scrolled == ('down', 1.5)
field_snapshot = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
assert c.handle('computer.focus', {'snapshot_id':field_snapshot['id'], 'element':field_snapshot['elements'][0]['index'], 'foreground':True})['action']['verified']
b.can_activate = True
field_snapshot = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
b.force_foreground = True
try: c.handle('computer.key', {'snapshot_id':field_snapshot['id'], 'key':'Enter'})
except m.ComputerError as e: assert e.code == 'foreground_required'
else: raise AssertionError('activation accepted without foreground permission')
b.force_foreground = False
entered = c.handle('computer.key', {'snapshot_id':field_snapshot['id'], 'key':'Enter'})
assert b.last_action == 'activate' and entered['action']['delivery'] == 'background'
# Focus is bound when observed, even when the focused field is outside the result page.
focus_page = c.handle('computer.observe', dict(base, max_elements=3))['snapshot']
assert focus_page['focusedSummary'] == 'text Different control'
b.field.states.remove('FOCUSED')
b.button.states.add('FOCUSED')
try: c.handle('computer.type', {'snapshot_id':focus_page['id'], 'text':'wrong field'})
except m.ComputerError as error: assert error.code == 'focus_changed'
else: raise AssertionError('unobserved focus change accepted')
b.button.states.remove('FOCUSED')
b.field.states.add('FOCUSED')
scroll_page = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
result = c.handle('computer.scroll', {'snapshot_id':scroll_page['id'], 'direction':'up', 'x':15, 'y':15})
assert result['action']['path'] == 'accessibility' and b.scrolled == ('up', 1)
saved_input = b.type_text
def missing_editable(*_): m.fail('unsupported_capability', 'No editable text interface')
def partial_write(*_): m.fail('action_unconfirmed', 'The text may have been inserted')
b.type_text = missing_editable
target = {'snapshot_id':result['snapshot']['id'], 'text':'Example', 'foreground':True}
try: c.handle('computer.type', dict(target, element=field['index']))
except m.ComputerError as error: assert error.code == 'invalid_argument'
else: raise AssertionError('off-page control number accepted')
target['snapshot_id'] = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']['id']
try: c.handle('computer.paste', target)
except m.ComputerError as error: assert error.code == 'clipboard_required'
else: raise AssertionError('clipboard used without opt-in')
try: c.handle('computer.type', dict(target, element=field['index']))
except m.ComputerError as error: assert error.code == 'unsupported_capability'
else: raise AssertionError('element-specific input fell through to focused typing')
result = c.handle('computer.paste', dict(target, clipboard=True))
assert result['action']['path'] == 'clipboard' and x.calls[-1] == ('paste', 'Example', 101)
result = c.handle('computer.type', dict(target, snapshot_id=result['snapshot']['id']))
assert result['action']['path'] == 'synthetic' and x.calls[-1] == ('type', 'Example', 101)
b.type_text = partial_write
count = len(x.calls)
try: c.handle('computer.paste', dict(target, snapshot_id=result['snapshot']['id'], clipboard=True))
except m.ComputerError as error: assert error.code == 'action_unconfirmed'
else: raise AssertionError('uncertain write was replayed')
assert len(x.calls) == count
b.type_text = saved_input
try: c.handle('computer.launch', {'app':'Other App', 'foreground':True})
except m.ComputerError as e: assert e.code == 'unsupported_capability'
else: raise AssertionError('Linux launch unexpectedly accepted')
# The ID returned by windows remains bound to the same window after reordering.
second = b.app.add(Node('Second window', 'frame'))
before = {row['title']: row['id'] for row in c.handle('computer.windows', {'app':'Fixture app'})['windows']}
b.app.children.reverse()
after = {row['title']: row['id'] for row in c.handle('computer.windows', {'app':'Fixture app'})['windows']}
assert before == after and before['Fixture window'] == window
ancestor = second
for i in range(7):
    ancestor = ancestor.add(Node(str(i) * 160, 'panel', states=('SHOWING',)))
ancestor.add(Node('deep target', 'button'))
other = dict(base, window_id=after['Second window'])
deep = c.handle('computer.observe', dict(other, query='deep target'))['snapshot']
path = deep['elements'][0]['ancestors']
assert [entry['name'] for entry in path] == [str(i)*80 for i in range(2,7)]
assert path[-1]['index'] == deep['elements'][0]['parent']
try: c.handle('computer.click', {'snapshot_id':deep['id'], 'element':path[0]['index']})
except m.ComputerError as error: assert error.code == 'invalid_argument'
else: raise AssertionError('filtered ancestor permitted an action')
within = c.handle('computer.observe', {'snapshot_id':deep['id'], 'element':path[0]['index']})['snapshot']
assert within['elements'][0]['name'] == '2'*150 and within['elements'][-1]['name'] == 'deep target'
old_limit = m.MAX_TREE
try:
    m.MAX_TREE = 5
    cut = c.handle('computer.observe', other)['snapshot']
    assert cut['scanTruncated'] and cut['subtreeRoots'] == [5] and cut['elements'][-1]['hasMoreChildren']
    sub = c.handle('computer.observe', {'snapshot_id':cut['id'], 'element':5})['snapshot']
    assert sub['elements'][-1]['name'] == 'deep target' and not sub['scanTruncated']
finally: m.MAX_TREE = old_limit
a1 = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
a2 = c.handle('computer.observe', dict(base, window_id=after['Second window']))['snapshot']
c.handle('computer.set-value', {'snapshot_id':a1['id'], 'element':field['index'], 'value':'retained'})
assert b.field.value == 'retained' and a2['id'] in c.snapshots and a1['id'] not in c.snapshots
old_session = m.wayland_session
try:
    m.wayland_session = lambda: False
    b.window.states.discard('SHOWING')
    b.window.states.add('ICONIFIED')
    hidden = c.handle('computer.observe', base)['snapshot']
    assert hidden['window']['isMinimized'] and hidden['window']['isOffscreen']
    assert not any(call[0] == 'restore' for call in x.calls)
    restored = c.handle('computer.observe', dict(base, foreground=True))['snapshot']
    assert restored['window']['active'] and not restored['window']['isMinimized']
    assert x.calls[-1] == ('restore', 23456789, 'Fixture window')
    assert c.handle('computer.observe', {'app':'Fixture window'})['snapshot']['window']['id'] == window
    assert c.handle('computer.observe', {'app':'23456789'})['snapshot']['window']['id'] == window
    def unsupported(): m.fail('unsupported_capability', 'No compositor')
    captured = m.LinuxComputer(b, unsupported).handle('computer.observe', {'app':'Fixture app','screenshot':True})
    assert captured['snapshot'] and 'screenshot' not in captured and captured['screenshotStatus']['state'] == 'unavailable'
finally:
    m.wayland_session = old_session
assert c.handle('computer.observe', dict(base, query='Different control'))['snapshot']['window']['title'] == 'Fixture window'
long_snapshot = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
c.handle('computer.set-value', {'snapshot_id':long_snapshot['id'], 'element':long_snapshot['elements'][0]['index'], 'value':'汉' * 32768})
assert b.field.value == '汉' * 32768
long_snapshot = c.handle('computer.observe', dict(base, query='Different control'))['snapshot']
try: c.handle('computer.set-value', {'snapshot_id':long_snapshot['id'], 'element':long_snapshot['elements'][0]['index'], 'value':'x' * 32769})
except m.ComputerError as e: assert e.code == 'invalid_argument'
else: raise AssertionError('oversized text accepted')
for i in range(220): b.window.add(Node('shared enabled', 'label', states=('SENSITIVE', 'SHOWING')))
b.window.add(Node('shared disabled', 'label', states=('SHOWING',)))
matches = c.handle('computer.observe', dict(base, query='shared', max_elements=10))['snapshot']
assert matches['matchedCount'] == 221 and matches['allMatchesEnabled'] is False
assert len(matches['elements']) == 10 and all(item['enabled'] for item in matches['elements'])
x.changed = True
try: c.handle('computer.observe', dict(base, screenshot=True))
except m.ComputerError as e: assert e.code == 'window_stale'
else: raise AssertionError('changed capture target accepted')
# Test the native adapter's selection replacement and partial-write recovery without AT-SPI.
class TextBuffer:
    def __init__(self): self.value, self.caret, self.selection = 'hello', 4, (1, 4)
    def get_editable_text_iface(self): return self
    def get_text_iface(self): return self
class TextAPI:
    @staticmethod
    def get_n_selections(t): return int(t.selection is not None)
    @staticmethod
    def get_caret_offset(t): return t.caret
    @staticmethod
    def get_character_count(t): return len(t.value)
    @staticmethod
    def get_selection(t, i):
        class Range: pass
        r = Range(); r.start_offset, r.end_offset = t.selection; return r
    @staticmethod
    def get_text(t, start, end): return t.value[start:end]
    @staticmethod
    def set_caret_offset(t, offset): t.caret = offset; return True
class EditAPI:
    @staticmethod
    def insert_text(t, offset, value, size):
        assert size == len(value.encode('utf8'))
        t.value = t.value[:offset] + value + t.value[offset:]
        return True
    @staticmethod
    def delete_text(t, start, end):
        t.value = t.value[:start] + t.value[end:]
        return True
class Atspi:
    Text, EditableText = TextAPI, EditAPI
adapter = m.AtspiBackend.__new__(m.AtspiBackend)
adapter.atspi = Atspi
adapter.state = lambda node, state: state == 'EDITABLE'
text = TextBuffer()
assert adapter.type_text(text, '中') and text.value == 'h中o' and text.caret == 2
text = TextBuffer()
EditAPI.delete_text = staticmethod(lambda *_: False)
try: adapter.type_text(text, 'Z')
except m.ComputerError as error: assert error.code == 'action_unconfirmed'
else: raise AssertionError('partial text replacement was accepted')
# Unknown toolkits may select a row only after proving its selection index space.
class Parent:
    def __init__(self): self.selected = []
    def get_selection_iface(self): return self
    def get_child_at_index(self, i): return child if i == 0 else None
    def get_child_count(self): return 1
class Child:
    def get_index_in_parent(self): return 0
class App:
    def get_toolkit_name(self): return 'gtk'
    def get_toolkit_version(self): return '4.0'
class SelectionAPI:
    invalid_at_last = True
    @staticmethod
    def is_child_selected(parent, index):
        if SelectionAPI.invalid_at_last or index >= 1: raise Exception('InvalidArgs')
        return False
    @staticmethod
    def select_child(parent, index): parent.selected.append(index); return True
class AtspiSelection:
    Selection = SelectionAPI
parent, child, app = Parent(), Child(), App()
adapter.atspi = AtspiSelection
adapter.parent = lambda _: parent
adapter.state = lambda *_: False
assert adapter.select(app, child) is None and not parent.selected
SelectionAPI.invalid_at_last = False
assert adapter.select(app, child) and parent.selected == [0]
# Scrollbar writes are bounded to the container and viewport-sized movement.
class ScrollNode:
    def get_child_count(self): return 1
class Scrollbar:
    def get_value_iface(self): return self
class ValueAPI:
    current = 50.0
    @staticmethod
    def get_minimum_value(value): return 0.0
    @staticmethod
    def get_maximum_value(value): return 200.0
    @staticmethod
    def get_current_value(value): return ValueAPI.current
    @staticmethod
    def set_current_value(value, target): ValueAPI.current = target; return True
class AtspiValue:
    Value = ValueAPI
container, bar = ScrollNode(), Scrollbar()
adapter.atspi = AtspiValue
adapter.enabled = lambda node: True
adapter.children = lambda node: [bar] if node is container else []
adapter.role = lambda node: 'scroll bar' if node is bar else 'panel'
adapter.state = lambda node, state: node is bar and state == 'VERTICAL'
adapter.bounds = lambda node: (0, 0, 100, 100)
adapter.parent = lambda node: None
assert adapter.scroll(container, container, 'down', 1.5)['verification']['state'] == 'verified' and ValueAPI.current == 200.0
assert adapter.scroll(container, container, 'down', 1)['verification']['reason'] == 'suspected_noop'
class Item:
    def __init__(self, y): self.y = y
    def get_component_iface(self): return self
class Document:
    rows = [Item(0), Item(110)]
    def get_child_count(self): return len(self.rows)
    def get_child_at_index(self, i): return self.rows[i]
class AtspiDocument:
    class ScrollType: TOP_EDGE = 1
    class Component:
        @staticmethod
        def scroll_to(item, placement):
            assert placement == 1
            item.y = 0
            return True
doc = Document()
adapter.atspi = AtspiDocument
adapter.role = lambda n: 'document web' if n == doc else 'paragraph'
adapter.bounds = lambda n: (0,0,200,100) if n == doc else (0,n.y,200,10)
assert adapter.scroll(doc, doc, 'down', 1)['verification']['property'] == 'scrollPosition'
assert doc.rows[1].y == 0
adapter.atspi = AtspiValue
class NumericNode:
    def get_editable_text_iface(self): return None
    def get_value_iface(self): return self
numeric = NumericNode()
assert adapter.set_value(numeric, '125') and ValueAPI.current == 125.0
try: adapter.set_value(numeric, 'NaN')
except m.ComputerError as error: assert error.code == 'invalid_argument'
else: raise AssertionError('non-finite numeric value accepted')
class FocusNode:
    def get_component_iface(self): return self
class ComponentAPI:
    @staticmethod
    def grab_focus(node): return True
class AtspiFocus:
    Component = ComponentAPI
adapter.atspi = AtspiFocus
focus_node = FocusNode()
adapter.state = lambda node, state: False
try: adapter.focus(focus_node, container)
except m.ComputerError as error: assert error.code == 'focus_changed'
else: raise AssertionError('inactive window focus accepted')
adapter.state = lambda node, state: state == 'ACTIVE'
assert adapter.focus(focus_node, container)
print('ok')
`;
  const result = spawnSync(python, ['-c', source, script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'ok');
});

test('X11 driver validates key chords, window desktops, focus and temporary clipboard ownership', () => {
  const source = String.raw`
import importlib.util, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('portal_linux', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
def expect(code, operation):
    try: operation()
    except m.ComputerError as error: assert error.code == code, error.code
    else: raise AssertionError('expected ' + code)
for value, expected in {
    'cmdorctrl + A': ('a', 4), 'ctrl++': ('plus', 4), 'cmd + c': ('c', 64),
    'ctrl+shift++': ('plus', 5), 'shift + +': ('plus', 1),
    'CmdOrCtrl+,': ('comma', 4), 'ctrl+shift+/': ('slash', 5),
    'option+Page_Up': ('Page_Up', 8), 'meta+F9': ('F9', 64),
}.items():
    assert m.keyboard_event(value, True) == expected
assert m.keyboard_event(' + ', False) == ('plus', 0)
assert m.keyboard_event('esc', False) == ('Escape', 0)
for invalid in ('', '++', '+++', '+ +', 'ctrl+', 'ctrl + ', '+a', 'ctrl++a', 'a+b', 'a++',
                'ctrl+shift', 'ctrl+control+a', 'ctrl+\u0085q', 'ctrl+XF86PowerOff'):
    expect('invalid_argument', lambda: m.keyboard_event(invalid, True))

driver = m.X11Transport.__new__(m.X11Transport)
driver.window = lambda pid, title: 42
driver.display, driver.root = 1, 2
events = []
driver.send = lambda to, event, mask: events.append((to, event.type, event.client.window, event.client.data[0]))
class X:
    def XInternAtom(self, display, name, exists): return 7 if name == b'CLIPBOARD_MANAGER' else 5
    def XGetSelectionOwner(self, display, atom): return 9 if atom == 7 else clipboard.owner
    def XKeysymToKeycode(self, display, symbol): return 15 if symbol in (ord('+'), ord('=')) else 0
    def XkbKeycodeToKeysym(self, display, code, group, level): return ord('+') if level == 1 else ord('=')
driver.x = X()
driver.property = lambda window, name: [3] if window == 2 else [4]
expect('background_unavailable', lambda: driver.restore(123,'Sample'))
assert not events
driver.property = lambda window, name: [3]
driver.restore(123, 'Sample')
assert events == [(2,33,42,1)]
driver.send_key = lambda target, code, state: events.append((target, code, state))
driver.type_text('+=', lambda: 42)
assert events[-2:] == [(42, 15, 1), (42, 15, 0)]
count = len(events)
for bad in ('=\n', '=☀'):
    expect('unsupported_action', lambda: driver.type_text(bad, lambda: 42))
assert len(events) == count

# A stand-in GTK selection exercises success, changed focus and third-party writes without a desktop.
class Selection:
    owner, value, stores, format = 10, 'existing', 0, 'UTF8_STRING'
    def get(self, atom): return self
    def wait_for_targets(self): return True, [types.SimpleNamespace(name=lambda: self.format)]
    def wait_for_text(self): return self.value
    def set_text(self, text, size): self.owner, self.value = 20, text
    def store(self): self.stores += 1
    def clear(self): self.owner, self.value = 0, None
clipboard = Selection()
gtk = types.SimpleNamespace(Clipboard=clipboard, main_iteration_do=lambda *_: None)
gdk = types.SimpleNamespace(SELECTION_CLIPBOARD=1,flush=lambda: None)
sys.modules['gi'] = types.SimpleNamespace(require_version=lambda *_: None)
sys.modules['gi.repository'] = types.SimpleNamespace(Gtk=gtk, Gdk=gdk)
driver.key = lambda target, key, state: events.append((target,key,state,clipboard.value))
driver.paste('你好', lambda: 42)
assert events[-1] == (42,'v',4,'你好') and clipboard.value == 'existing' and clipboard.stores == 1
clipboard.format = 'image/png'
expect('unsupported_capability', lambda: driver.paste('no', lambda: 42))
assert clipboard.value == 'existing'
clipboard.format = 'UTF8_STRING'
def lost_focus():
    if clipboard.value == 'no': m.fail('focus_changed', 'Focus changed')
    return 42
expect('focus_changed', lambda: driver.paste('no', lost_focus))
assert clipboard.value == 'existing' and clipboard.stores == 2
def new_owner():
    if clipboard.value == 'no': clipboard.owner, clipboard.value = 55, 'external'
    return 42
expect('target_changed', lambda: driver.paste('no', new_owner))
assert clipboard.value == 'external' and clipboard.stores == 2
`;
  const result = spawnSync(python, ['-c', source, script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
});
