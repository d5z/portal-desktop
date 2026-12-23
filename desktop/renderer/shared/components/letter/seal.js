// Being-Letter-15 uses the same paper, perforations and printed tab at both sizes.
const teeth = 62;
let stock;

function gradient(ctx, x1, y1, x2, y2, stops) {
  const paint = ctx.createLinearGradient(x1, y1, x2, y2);
  for (const [where, col] of stops) paint.addColorStop(where, col);
  return paint;
}

function printStock(mail) {
  // A very fine, almost invisible tooth prevents the light bands from stepping.
  let seed = 1304;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 192;
  const g = tile.getContext('2d');
  const pixels = g.createImageData(tile.width, tile.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const v = seed >>> 24;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = v;
    pixels.data[i + 3] = v < 128 ? seed % 5 : seed % 12;
  }
  g.putImageData(pixels, 0, 0);
  const surface = (w, h) => {
    const el = document.createElement('canvas');
    el.width = w;
    el.height = h;
    return el.getContext('2d');
  };
  function grain(ctx, w, h, k = 1) {
    ctx.save();
    ctx.globalAlpha = k;
    ctx.fillStyle = ctx.createPattern(tile, 'repeat');
    ctx.fillRect(-1, -1, w + 2, h + 2);
    ctx.restore();
  }
  // A narrow piece of printed stock. Only its free end casts a long shadow.
  function makeTab(ink) {
    const t = surface(420, 252);
    t.scale(2, 2);
    t.translate(26, 12);
    const die = new Path2D('M8 17Q8 6 19 6H120C140 6 151 15 151 36S140 66 120 66H19Q8 66 8 55Z');
    t.save();
    t.shadowColor = '#28222042';
    t.shadowOffsetY = 6;
    t.shadowBlur = 9;
    t.fillStyle = gradient(t, 10, 0, 145, 0, [
      [0, '#832f2530'],
      [0.48, '#842d20a0'],
      [1, '#903629'],
    ]);
    t.translate(0, 1.6);
    t.fill(die);
    t.restore();
    t.save();
    t.clip(die);
    t.fillStyle = gradient(t, 53, 5, 64, 67, [
      [0, '#e06a52'],
      [0.19, '#d65840'],
      [0.9, ink],
      [1, '#bc4935'],
    ]);
    t.fillRect(0, 0, 154, 72);
    t.fillStyle = gradient(t, 4, 0, 151, 0, [
      [0, '#8e2e1012'],
      [0.45, '#ff927800'],
      [0.58, '#8e250e12'],
      [0.72, '#ffb19520'],
      [1, '#ffa79408'],
    ]);
    t.fillRect(0, 0, 154, 72);
    grain(t, 154, 72, 0.64);
    t.strokeStyle = gradient(t, 0, 5, 0, 67, [
      [0, '#ffece28a'],
      [0.55, '#ffe0cb16'],
      [1, '#8c200b35'],
    ]);
    t.lineWidth = 2.4;
    t.stroke(die);
    t.restore();
    t.lineCap = t.lineJoin = 'round';
    for (const x of [108, 116.5, 125]) {
      const y = x === 116.5 ? 22 : 25;
      const edge = new Path2D();
      edge.moveTo(x, y);
      edge.lineTo(x, 72 - y);
      t.strokeStyle = '#78271d50';
      t.lineWidth = 3.1;
      t.stroke(edge);
      t.save();
      t.translate(1.7, 1.05);
      t.strokeStyle = '#ffe1d975';
      t.lineWidth = 1.6;
      t.stroke(edge);
      t.restore();
    }
    const arrow = new Path2D('M81 36H37M50.2 23L37 36L50.2 49');
    t.strokeStyle = '#fff';
    t.lineWidth = 4;
    t.stroke(arrow);
    return t.canvas;
  }
  function makeStrip(flap, ink) {
    const s = surface(2000, 200);
    s.scale(2, 2);
    s.beginPath();
    s.roundRect(0, 0, 1000, 100, [22, 22, 0, 0]);
    s.clip();
    s.fillStyle = gradient(s, 500, 0, 500, 88, [
      [0, '#fffef9'],
      [0.08, '#fffdf7'],
      [0.66, flap],
      [0.96, '#f8f4eb'],
      [1, '#f5f1e8'],
    ]);
    s.fillRect(0, 0, 1000, 100);
    s.fillStyle = gradient(s, 0, 0, 1000, 0, [
      [0, '#ffffff73'],
      [0.24, '#ffffff00'],
      [0.94, '#20202003'],
      [1, '#20202007'],
    ]);
    s.fillRect(0, 0, 1000, 100);
    s.strokeStyle = '#ffffffcc';
    s.lineWidth = 3;
    s.stroke();
    grain(s, 1000, 100);
    s.lineCap = 'round';
    s.setLineDash([6.3, 1000 / teeth - 6.3]);
    s.strokeStyle = '#b7b4ad';
    s.lineWidth = 2;
    s.beginPath();
    s.moveTo(3, 87.5);
    s.lineTo(1000, 87.5);
    s.stroke();
    s.strokeStyle = '#ffffff';
    s.lineWidth = 1.65;
    s.beginPath();
    s.moveTo(3, 89.6);
    s.lineTo(1000, 89.6);
    s.stroke();
    return { flap, ink, strip: s.canvas, tab: makeTab(ink) };
  }
  const paperStyle = getComputedStyle(mail);
  const color = (name) => paperStyle.getPropertyValue(name).trim();
  return {
    ...makeStrip(color('--flap'), color('--rip')),
    tile,
    grain: 'url(' + tile.toDataURL() + ')',
  };
}
export function createSeal(canvas) {
  const mail = canvas.parentElement;
  const paper = (stock ??= printStock(mail));
  mail.style.setProperty('--grain', paper.grain);
  const c = canvas.getContext('2d');
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ramp = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
  const stamp = (ctx, x, y, angle, k = 1) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(k, k);
    ctx.drawImage(paper.tab, -102, -48, 210, 126);
    ctx.restore();
  };
  const grip = 991;
  const n = 54;
  const ox = new Float32Array(n + 1),
    oy = new Float32Array(n + 1);
  const tx = new Float32Array(n + 1),
    ty = new Float32Array(n + 1);

  function drawArc(fold, length, ride, load, release) {
    // An overturned end curls out of plane at the last intact tooth.
    // Keep its two edges paired, including through the roll at the root.
    const grown = ramp(length / 170);
    const lead = ramp(length / 74);
    const crest = grown * (1 - release);
    // As the last bridges let go, the grip and the roll converge to the
    // same horizontal velocity. Keep the approved silhouette at mid-pull.
    const end = clamp((length - 495) / 505);
    const pullX = grip - 1.79 * length + 177 * ramp(end) + 0.79 * 505 * end * end * (end - 1);
    const pullY =
      44 - ride * lead - 9 * grown - 41 * ramp((length - 460) / 540) - (1 - lead) * 10 * load;
    const turn = Math.min(1, length / 300);
    const wave = crest * (11 + turn * 14);
    const dx = fold - pullX;
    const roll = Math.min(0.92, 156 / Math.max(114, dx));
    const turnAngle =
      (0.07 * load + 0.046 + 0.061 * turn - 0.1 * release) * lead - (1 - lead) * 0.105 * load;
    for (let j = 0; j <= n; j++) {
      const t = j / n;
      const a = Math.min(t / roll, 1);
      const bend = Math.sin(a * Math.PI) * (1 - ramp((a - 0.48) / 0.52));
      const arch = Math.sin(t * Math.PI);
      const swing = 0.35 * Math.sin(t * 6.28 + 0.3) * arch;
      const x = fold - dx * t + lead * bend * (6 + crest * 5) * (1 - release);
      const curve = 1 - (1 - a) ** 2;
      // Keep the tab on its existing trajectory. The severed edge lifts
      // fastest, relaxing the bend toward the tab along the paper.
      const root = 44 - 78 * release;
      const y =
        root +
        (pullY - root) * (t + 0.43 * (curve - t) * (1 - release)) -
        wave * arch -
        crest * (bend * 4 + swing * (2 + turn * 5)) +
        release * arch * 8;
      const half =
        44 *
        (1 + (-0.087 * bend * lead - 0.058 * swing * turn + 0.028 * arch * grown) * (1 - release));
      const tilt =
        turnAngle * t +
        0.106 * arch * crest +
        0.128 * bend * lead * (1 - release) +
        0.05 * release * (1 - t);
      const side = Math.sin(tilt) * half;
      const cross = Math.cos(tilt) * half;
      ox[j] = x + side;
      oy[j] = y - cross;
      tx[j] = x - side;
      ty[j] = y + cross;
    }
    const strip = new Path2D();
    strip.moveTo(ox[0], oy[0]);
    for (let j = 1; j <= n; j++) strip.lineTo(ox[j], oy[j]);
    for (let j = n; j >= 0; j--) strip.lineTo(tx[j], ty[j]);
    strip.closePath();

    // One soft cast under the lifted strip. Fade it out toward the free end.
    const haze = lead * (1 - release);
    if (haze > 0 && !release) {
      c.save();
      c.beginPath();
      c.rect(-760, -280, 1760, 530);
      c.clip();
      c.fillStyle = gradient(c, fold, 0, pullX - 1, 0, [
        [0, '#000a'],
        [0.28, '#0009'],
        [0.72, '#0002'],
        [1, '#0000'],
      ]);
      c.globalAlpha = haze;
      c.shadowColor = '#20202040';
      c.shadowBlur = (5 + 27 * grown) * density;
      c.shadowOffsetY = (9 + 43 * grown) * density;
      c.fill(strip);
      c.restore();
    }
    c.fillStyle = paper.flap;
    c.fill(strip);
    c.save();
    c.clip(strip);
    c.globalAlpha = lead;
    c.fillStyle = gradient(c, fold, 0, pullX - 1, 0, [
      [0, '#20202021'],
      [0.38, '#5050500c'],
      [0.67, '#fffef954'],
      [1, '#2020200f'],
    ]);
    c.fill(strip);
    if (haze > 0) {
      const join = Math.max(48, Math.min(132, dx * 0.68));
      c.globalAlpha = haze;
      c.fillStyle = gradient(c, fold + lead * 10, 0, fold - join, -join * 0.14, [
        [0, '#28282850'],
        [0.07, '#46464636'],
        [0.19, '#55555519'],
        [0.36, '#ffffff44'],
        [0.48, '#fffef7ad'],
        [0.62, '#fffdf663'],
        [0.88, '#bfbfbe12'],
        [1, '#99999907'],
      ]);
      c.fill(strip);
    }
    c.globalAlpha = 0.88;
    c.fillStyle = texture;
    c.fill(strip);
    // A narrow line of the tab's ink is printed on the hidden side of the strip.
    c.lineJoin = 'round';
    const seam = new Path2D();
    for (let j = 0; j <= n; j++)
      seam.lineTo(tx[j] * 0.83 + ox[j] * 0.17, ty[j] * 0.83 + oy[j] * 0.17);
    c.globalAlpha = 0.48 * lead;
    c.strokeStyle = paper.ink;
    c.lineWidth = 2.1;
    c.stroke(seam);
    c.strokeStyle = '#ffffff';
    c.lineWidth = 3.6;
    c.stroke(strip);
    c.restore();
    c.strokeStyle = '#20202017';
    c.lineWidth = 1.1;
    c.stroke(strip);
    stamp(c, pullX, pullY, turnAngle, 1 + 0.026 * load);
  }
  const texture = c.createPattern(paper.tile, 'repeat');
  let density;
  return function renderTear(progress, w, rise = 0, load = 0, release = 0) {
    const k = (Math.min(2, Math.max(1.25, devicePixelRatio)) * w) / 1000;
    if (k !== density) {
      density = k;
      canvas.width = Math.ceil(1960 * k);
      canvas.height = Math.ceil((850 / 1.59) * k);
    }
    c.resetTransform();
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.setTransform(k, 0, 0, k, k * 760, (k * 450) / 1.59);
    // Slightly resist each bridge between cuts, without ever reversing it.
    const p = progress - (0.18 * Math.sin(progress * teeth * 2 * Math.PI)) / (teeth * 2 * Math.PI);
    const length = p * 1000,
      fold = 1000 - length;
    if (fold > 0.01) c.drawImage(paper.strip, 0, 0, fold * 2, 184, 0, 0, fold, 92);
    if (length < 1) stamp(c, grip - 2 * load, 44 - 10 * load, -0.105 * load, 1 + 0.025 * load);
    else drawArc(fold, length, rise * 1000, load, release);
  };
}
