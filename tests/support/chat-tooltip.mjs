import assert from 'node:assert/strict';

// The desktop tooltip belongs to the shell document. Web owns it inside the chat frame.
export async function checkChatTooltip(root, button) {
  await button.hover();
  const label = await button.getAttribute('aria-label');
  const tooltip = root.getByRole('tooltip').filter({ hasText: label });
  await tooltip.waitFor();
  assert.equal(await button.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));
  const box = await tooltip.locator('.warm-tooltip__box').elementHandle();
  // Motion can reuse the previous viewport's position until the new tooltip fades in.
  const frame = await box.ownerFrame();
  await frame.waitForFunction((node) => getComputedStyle(node).opacity === '1', box);
  const paint = await box.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      base: style.backgroundColor,
      fill: style.backgroundImage,
      edge: style.borderTopWidth,
      ink: style.getPropertyValue('--wt-ink').trim(),
    };
  });
  assert.notEqual(paint.base, 'rgba(0, 0, 0, 0)', 'Tooltip needs an opaque backing');
  assert.notEqual(paint.fill, 'none', 'The theme surface must resolve outside the trigger scope');
  assert.notEqual(paint.edge, '0px');
  assert.ok(paint.ink);
  const anchor = await button.boundingBox();
  const tip = await tooltip.boundingBox();
  const center = anchor.x + anchor.width / 2;
  const gap = Math.max(anchor.y - tip.y - tip.height, tip.y - anchor.y - anchor.height);
  assert.ok(
    tip.x <= center && center <= tip.x + tip.width && gap >= 0 && gap <= 10,
    'The tooltip must stay directly above or below its button ' + JSON.stringify({ anchor, tip, gap }),
  );
}
