import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { session } from 'electron';
import { t } from '../../desktop/main/locales/browser';
import { browserPartition, ClientBrowser } from '../../desktop/main/browser/browser';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const partition = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
  });
  class Contents extends EventEmitter {
    getURL() { return 'https://example.com/read'; }
    getTitle() { return 'Read'; }
    destroyed = false;
    navigationHistory = { getActiveIndex: () => 0, getAllEntries: () => [{}], goToIndex: vi.fn() };
    isDestroyed() { return this.destroyed; }
    setWindowOpenHandler() {}
    async loadURL() {}
    close() {
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  return {
    BrowserWindow: class {},
    session: { fromPartition: () => partition },
    shell: { openExternal: vi.fn() },
    WebContentsView: class {
      webContents = new Contents();
      setVisible = vi.fn();
      setBounds = vi.fn();
    },
  };
});

const partition = session.fromPartition(browserPartition) as unknown as EventEmitter;

function download(contents: EventEmitter) {
  const item = Object.assign(new EventEmitter(), { getSavePath: vi.fn(() => '/saved/renamed.txt') });
  partition.emit('will-download', {}, item, contents);
  return item;
}

function fixture() {
  const win = Object.assign(new EventEmitter(), { destroyed: false, isDestroyed() { return this.destroyed; }, getContentSize: () => [1000, 800], contentView: { addChildView: vi.fn(), removeChildView: vi.fn() } });
  const shell = Object.assign(new EventEmitter(), { getZoomFactor: () => 1 });
  Object.defineProperty(win, 'webContents', { get() { if (win.destroyed) throw new Error('Object has been destroyed'); return shell; } });
  const publish = vi.fn();
  const browser = new ClientBrowser(win as unknown as Electron.BrowserWindow, publish);
  return { win, browser, publish };
}

describe('browser lifecycle without starting Electron', () => {
  it('closes native contents when its window is gone and does not publish to a destroyed shell', () => {
    const { win, browser, publish } = fixture();
    browser.open('https://example.com/?token=fixture-secret');
    const view = win.contentView.addChildView.mock.calls[0][0];
    const calls = publish.mock.calls.length;
    win.destroyed = true;
    expect(() => win.emit('closed')).not.toThrow();
    expect(view.webContents.isDestroyed()).toBe(true);
    expect(publish).toHaveBeenCalledTimes(calls);
    expect(() => browser.close()).not.toThrow();
  });
  it('detaches a closed view once and ignores its late loading events', () => {
    const { win, browser } = fixture();
    browser.open('https://example.com/');
    const view = win.contentView.addChildView.mock.calls[0][0];
    browser.close(); browser.close();
    view.webContents.emit('did-start-loading');
    expect(browser.state.open).toBe(false);
    expect(browser.state.loading).toBe(false);
    expect(win.contentView.removeChildView).toHaveBeenCalledTimes(1);
  });

  it.each(['completed', 'cancelled', 'interrupted'] as const)(
    'shows %s and returns to the page without skipping a history entry',
    async (status) => {
      const { browser, win } = fixture();
      browser.open('https://example.com/read');
      const view = win.contentView.addChildView.mock.calls[0][0];
      const contents = view.webContents;
      browser.setBounds({ x: 0, y: 0, width: 320, height: 480, visible: true });
      browser.open('https://example.com/file');
      const item = download(contents);
      expect(browser.state.download?.status).toBe('progressing');
      expect(view.setVisible).toHaveBeenLastCalledWith(false);
      item.emit('done', {}, status);
      contents.emit('did-stop-loading');
      contents.emit('page-title-updated', {}, 'Late title');
      expect(browser.state.title).toBe(t(status));
      expect(browser.state.loading).toBe(false);
      expect(browser.state.download).toEqual(
        status === 'completed' ? { status, path: '/saved/renamed.txt' } : { status },
      );
      expect(item.getSavePath).toHaveBeenCalledTimes(status === 'completed' ? 1 : 0);
      expect(browser.state.canGoBack).toBe(true);
      await browser.action('back');
      expect(browser.state.download).toBeUndefined();
      expect(browser.state.address).toBe('https://example.com/read');
      expect(browser.state.title).toBe('Read');
      expect(contents.navigationHistory.goToIndex).not.toHaveBeenCalled();
      expect(view.setVisible).toHaveBeenLastCalledWith(true);
      browser.close();
      expect(partition.listenerCount('will-download')).toBe(0);
    },
  );

  it('ignores foreign downloads and late results after navigation or close', () => {
    const { browser, win, publish } = fixture();
    browser.open('https://example.com/file');
    const contents = win.contentView.addChildView.mock.calls[0][0].webContents;
    expect(download(new EventEmitter()).listenerCount('done')).toBe(0);
    const previous = download(contents);
    browser.open('https://example.com/read');
    previous.emit('done', {}, 'completed');
    expect(browser.state.download).toBeUndefined();
    const pending = download(contents);
    browser.close();
    const calls = publish.mock.calls.length;
    pending.emit('done', {}, 'completed');
    expect(publish).toHaveBeenCalledTimes(calls);
    expect(partition.listenerCount('will-download')).toBe(0);
  });
});
