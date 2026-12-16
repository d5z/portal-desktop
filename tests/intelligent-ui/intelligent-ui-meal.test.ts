import { expect, it } from 'vitest';
import {
  applyUIChanges,
  evaluate,
  reconcileState,
} from '../../desktop/renderer/shared/intelligent-ui/runtime';
import { UIStream } from '../../desktop/renderer/shared/intelligent-ui/stream';
import { meal, toUIStream } from '../../desktop/renderer/shared/intelligent-ui/templates';
import { t } from '../../desktop/renderer/shared/locales/examples';

function dinner() {
  const { doc, error } = new UIStream().update(toUIStream(meal), false);
  expect(error).toBe('');
  return doc!;
}

it('starts with the guest controls and scales one shopping list for the whole party', () => {
  const doc = dinner();
  expect(doc.body[0].children?.map((node) => node.bind)).toEqual(['guests', 'appetite']);
  const shopping = doc.body.find((node) => node.type === 'checklist')!;
  expect(shopping.copyable).toBe(true);
  expect(shopping.items).toHaveLength(5);
  const chicken = shopping.items![0];
  expect(evaluate(chicken.value, doc.state)).toBe('1500' + t('grams'));
  const edited = reconcileState(doc, { guests: 4, appetite: t('hearty'), [chicken.bind!]: true });
  expect(evaluate(chicken.value, edited)).toBe('1250' + t('grams'));
  expect(edited[chicken.bind!]).toBe(true);
  expect(doc.body.find((node) => node.type === 'timeline')?.items).toHaveLength(4);
  expect(doc.body.filter((node) => node.action === 'continue')).toHaveLength(1);
});

it('rotates sides locally and clears only the purchase that changed', () => {
  const doc = dinner();
  const menu = doc.body.find((node) => node.id === 'menu')!;
  const swap = menu.children!.find((node) => node.action === 'set');
  expect(swap?.changes).toBeDefined();
  const shopping = doc.body.find((node) => node.type === 'checklist')!;
  const [chicken, side, greens] = shopping.items!;
  let values = reconcileState(doc, {
    guests: 4,
    appetite: t('hearty'),
    [chicken.bind!]: true,
    [greens.bind!]: true,
  });
  for (const [dish, ingredient, grams] of [
    [t('garlicMushrooms'), t('kingOysterMushrooms'), 750],
    [t('herbRoastPumpkin'), t('pumpkin'), 900],
    [t('rosemaryRoastPotatoes'), t('potatoes'), 1000],
  ] as const) {
    values = applyUIChanges(doc, { ...values, [side.bind!]: true }, swap!.changes!);
    expect(values).toMatchObject({
      guests: 4,
      appetite: t('hearty'),
      [chicken.bind!]: true,
      [greens.bind!]: true,
      [side.bind!]: false,
    });
    expect(evaluate(menu.children!.find((node) => node.id === 'side')!.value, values)).toBe(dish);
    expect(evaluate(side.value, values)).toBe(ingredient + ' · ' + grams + t('grams'));
    expect(evaluate(chicken.value, values)).toBe('1250' + t('grams'));
  }
});
