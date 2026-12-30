import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SearchMatches } from '../../web/search-matches';

function results(names: string[], generatedMainTitle?: string) {
  const scenes = names.map((scene_label, index) => ({
    scene_id: 'chat-' + index,
    scene_meta: { client: 'town-web', scene_label },
  }));
  const onSelect = vi.fn();
  const buttons = SearchMatches({
    group: { active: 'chat-0', scenes, scope: 'current', generatedMainTitle },
    query: '开会',
    mainTitle: '主对话',
    entries: ['chat-1', 'chat-0', ''].map((sceneId, index) => ({
      sceneId,
      id: 'history-' + (81 - index),
      text: '明天开会',
    })),
    onSelect,
  });
  return { buttons, html: buttons.map((button) => renderToStaticMarkup(button)), onSelect };
}

it('shows the source of identical excerpts and opens each matching scene and sequence', () => {
  const { buttons, html, onSelect } = results(['产品', '开发']);
  expect(html[0]).toContain('<strong>开发</strong>');
  expect(html[1]).toContain('<strong>产品</strong>');
  expect(html[0]).toContain('明天<mark>开会</mark>');
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  expect(onSelect.mock.calls).toEqual([['chat-1', 81], ['chat-0', 80]]);
});

it('distinguishes duplicate titles after localizing the main chat', () => {
  const { html } = results(['Main chat', '主对话'], 'Main chat');
  expect(html[0]).toContain('主对话 · chat-1');
  expect(html[1]).toContain('主对话 · chat-0');
});

it('keeps legacy matches without a scene separate from the active chat', () => {
  const { buttons, html, onSelect } = results(['产品', '开发']);
  expect(html[2]).toContain('#79');
  buttons[2].props.onClick();
  expect(onSelect).toHaveBeenCalledWith('', 79);
});
