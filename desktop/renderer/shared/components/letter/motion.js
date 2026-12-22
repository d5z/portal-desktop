import { localeRuntime, subscribeLocale } from '../../../../shared/i18n';
import { t as commonText } from '../../locales/common';
import { t as letterText } from '../../locales/home-access';
import chineseLetter from './Being-Letter-09.zh.txt?raw';

// Being-Letter-09. Canvas textures and all motion state belong to this mount.
function paper(root) {
  let seed = 1304;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 320;
  const g = tile.getContext('2d');
  const pixels = g.createImageData(320, 320);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const light = random() < 0.55;
    pixels.data.set(light ? [255, 255, 255, random() * 28] : [96, 71, 42, random() ** 2 * 16], i);
  }
  g.putImageData(pixels, 0, 0);
  for (let i = 0; i < 2500; i++) {
    const x = random() * 320,
      y = random() * 320;
    g.strokeStyle = i % 2 ? '#6147220a' : '#ffffff42';
    g.lineWidth = random() * 0.9;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + 2, y + 2, x + random() * 7 - 2, y + random() * 7 - 4);
    g.stroke();
  }
  root.host.style.setProperty('--grain', 'url(' + tile.toDataURL() + ')');

  // Coordinates are in thousandths of the envelope width. One perforation
  // separates the entire top binding from the pocket. Its teeth never slide.
  const canvas = root.getElementById('curl');
  const c = canvas.getContext('2d');
  const mail = root.getElementById('mail');
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ramp = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
  const teeth = 72;
  const base = 88;
  const edge = new Float32Array(1001);
  const cut = [];
  const fringe = document.createElement('canvas');
  fringe.width = 1000;
  fringe.height = 22;
  const f = fringe.getContext('2d');
  for (let x = 0; x <= 1000; x++) {
    const tooth = ((x * teeth) / 1000) % 1;
    const burr = tooth > 0.57 ? (random() - 0.58) * 6 : (random() - 0.42) * 1.6;
    edge[x] = base + burr + 0.72 * Math.sin(x * 0.1);
    if (x % 2 === 0) cut.push(x / 10 + '% ' + (edge[x] * 0.159).toFixed(3) + '%');
    const y = edge[x] - 78.6;
    f.fillStyle = x % 2 ? '#fffdf3da' : '#fff9ef98';
    f.fillRect(x, y - 1, 1, 2.5 + random() * 2.8);
    f.fillStyle = '#37190425';
    f.fillRect(x, y + 3, 1, random() * 1.4);
  }
  mail.style.setProperty('--cut', 'polygon(' + cut.join(',') + ',100% 100%,0 100%)');
  mail.style.setProperty('--fibres', 'url(' + fringe.toDataURL() + ')');
  const surface = (w, h) => {
    const el = document.createElement('canvas');
    el.width = w;
    el.height = h;
    return el.getContext('2d');
  };
  function gradient(ctx, x1, y1, x2, y2, stops) {
    const paint = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const [where, col] of stops) paint.addColorStop(where, col);
    return paint;
  }
  function grain(ctx, w, h, k = 1) {
    ctx.save();
    ctx.globalAlpha = k;
    ctx.fillStyle = ctx.createPattern(tile, 'repeat');
    ctx.fillRect(-1, -1, w + 2, h + 2);
    ctx.restore();
  }
  // One die-cut, two pigment passes, and three blind-embossed grip lines.
  function makeTab(ink) {
    const t = surface(420, 252);
    t.scale(2, 2);
    t.translate(26, 12);
    const die = new Path2D(
      'M 0 11 Q 3 11 6 8 L 11 3 Q 14 0 19 0 L 121 0 C 144 0 153 14 153 36 C 153 58 144 72 121 72 L 19 72 Q 14 72 11 69 L 6 64 Q 3 61 0 61 Z',
    );
    t.shadowColor = '#31170050';
    t.shadowOffsetY = 8;
    t.shadowBlur = 10;
    t.fillStyle = ink;
    t.fill(die);
    t.shadowColor = 'transparent';
    t.save();
    t.clip(die);
    t.fillStyle = gradient(t, 0, 0, 145, 0, [
      [0, '#34120762'],
      [0.11, '#35100115'],
      [0.19, '#fff7db21'],
      [0.33, '#fff3d604'],
      [0.77, '#fff2db0c'],
      [1, '#3b0c0122'],
    ]);
    t.fillRect(0, 0, 154, 72);
    t.fillStyle = gradient(t, 0, 0, 0, 72, [
      [0, '#fff9e45c'],
      [0.04, '#fff7ec12'],
      [0.55, '#44190003'],
      [0.974, '#2705000b'],
      [1, '#20150475'],
    ]);
    t.fillRect(0, 0, 154, 72);
    grain(t, 155, 73, 1);
    t.strokeStyle = '#ffedd15e';
    t.lineWidth = 1.5;
    t.stroke(die);
    t.restore();
    t.lineCap = t.lineJoin = 'round';
    for (const x of [110, 118, 126]) {
      const b = x === 118 ? 17 : 20;
      t.beginPath();
      t.moveTo(x, b);
      t.lineTo(x, 72 - b);
      t.strokeStyle = '#2d0e064d';
      t.lineWidth = 3;
      t.stroke();
      t.translate(1.7, 0.8);
      t.strokeStyle = '#ffe9ce62';
      t.lineWidth = 1.8;
      t.stroke();
      t.translate(-1.7, -0.8);
    }
    const arrow = new Path2D('M 85 36 H 37 M 51 23 L 37 36 L 51 49');
    t.strokeStyle = '#fff8e9';
    t.lineWidth = 3.25;
    t.stroke(arrow);
    return t.canvas;
  }
  function makeStrip(flap, ink) {
    const s = surface(1000, 100);
    s.beginPath();
    s.roundRect(0, 0, 1000, 98, 8);
    s.clip();
    s.fillStyle = flap;
    s.fillRect(0, 0, 1000, 100);
    s.fillStyle = gradient(s, 400, 0, 404, 100, [
      [0, '#fffcf1a6'],
      [0.04, '#fff7dc31'],
      [0.3, '#ffeedb0a'],
      [0.76, '#4a280703'],
      [0.88, '#49230012'],
      [0.93, '#fff7e653'],
      [1, '#fff1'],
    ]);
    s.fillRect(0, 0, 1000, 100);
    grain(s, 1000, 100);
    s.strokeStyle = '#79533414';
    s.lineWidth = 0.7;
    for (let i = 3; i < 93; i += 5.4) {
      s.beginPath();
      s.moveTo(0, i);
      s.lineTo(1000, i);
      s.stroke();
    }
    for (let i = 0; i < teeth; i++) {
      const x = (i * 1000) / teeth;
      s.save();
      s.translate(x, base);
      s.rotate(-0.17);
      s.fillStyle = '#fffdf0af';
      s.fillRect(0, 0, 8.5, 2.8);
      s.fillStyle = '#4c341d77';
      s.fillRect(0, -1.4, 8.5, 1.75);
      s.restore();
    }
    return { flap, ink, strip: s.canvas, tab: makeTab(ink) };
  }
  const paperStyle = getComputedStyle(mail);
  const color = (name) => paperStyle.getPropertyValue(name).trim();
  const stock = makeStrip(color('--flap'), color('--rip'));
  const stamp = (ctx, x, y, angle, k = 1) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(k, k);
    ctx.drawImage(stock.tab, -102, -48, 210, 126);
    ctx.restore();
  };
  const grip = 991;
  const n = 96;
  const ox = new Float32Array(n + 1),
    oy = new Float32Array(n + 1);
  const tx = new Float32Array(n + 1),
    ty = new Float32Array(n + 1);
  const toothAt = (x) => edge[Math.max(0, Math.min(1000, x | 0))] - base;
  function drawArc(fold, length, ride, load, slack, release) {
    // An overturned end curls out of plane at the last intact tooth.
    // Keep its two edges paired, including through the roll at the root.
    const grown = ramp(length / 170);
    const lead = ramp(length / 74);
    const crest = grown * (1 - release);
    const pullX = grip - 1.79 * length + slack + 237 * ramp((length - 495) / 505);
    const pullY =
      44 -
      ride * lead -
      9 * grown -
      41 * ramp((length - 460) / 540) +
      release * 86 -
      (1 - lead) * 10 * load;
    const turn = Math.min(1, length / 300);
    const wave = crest * (13 + turn * 13 + (1 - load) * 15) + slack * 0.38;
    const dx = fold - pullX;
    const roll = Math.min(0.92, 156 / Math.max(114, dx));
    const turnAngle =
      (0.07 * load + 0.046 + 0.061 * turn - 0.37 * release) * lead - (1 - lead) * 0.105 * load;
    for (let j = 0; j <= n; j++) {
      const t = j / n;
      const a = Math.min(t / roll, 1);
      const bend = Math.sin(a * Math.PI);
      const arch = Math.sin(t * Math.PI);
      const swing = Math.sin(t * 6.28 + 0.3) * arch;
      const x = fold - dx * t + lead * bend * (5 + crest * 6);
      const curve = 1 - (1 - a) ** 2;
      const y =
        44 +
        (pullY - 44) * (t * 0.57 + curve * 0.43) -
        wave * arch -
        crest * (bend * 12 + swing * (4 + turn * 12)) +
        release * arch * 83;
      const half = 44 * (1 - 0.087 * bend * lead - 0.058 * swing * turn + 0.028 * arch * grown);
      const tilt = turnAngle * t + 0.106 * arch * grown + 0.194 * bend * lead;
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
    for (let j = n; j >= 0; j--)
      strip.lineTo(tx[j], ty[j] + toothAt(fold + (length * j) / n) * lead * 0.74);
    strip.closePath();

    // The free end casts a broad shadow. At the join it tightens into a crease.
    const haze = lead * (1 - release);
    if (haze > 0) {
      // A contact shadow shares the fixed edge, spreading only where paper lifts.
      const shadow = new Path2D();
      for (let j = 0; j <= n; j++) {
        const u = j / n,
          off = clamp(4 * u);
        shadow.lineTo(ox[j] - off * 3, oy[j] + off * (31 + 37 * grown));
      }
      for (let j = n; j >= 0; j--) {
        const u = j / n,
          off = clamp(4 * u);
        shadow.lineTo(tx[j] - off * 3, ty[j] + off * (34 + 36 * grown));
      }
      shadow.closePath();
      c.save();
      c.beginPath();
      c.rect(-750, -370, 750 + fold, 610);
      c.clip();
      c.fillStyle = gradient(c, fold, 0, pullX - 1, 0, [
        [0, '#29130022'],
        [0.18, '#38180012'],
        [0.58, '#40180007'],
        [1, '#40180000'],
      ]);
      c.globalAlpha = haze;
      for (let i = 0; i < 8; i++) {
        const d = (i - 3.5) / 3.5;
        c.save();
        c.translate(-5 + 5 * d, 17 * d * grown);
        c.fill(shadow);
        c.restore();
      }
      c.restore();
    }
    c.fillStyle = stock.flap;
    c.fill(strip);
    c.save();
    c.clip(strip);
    const join = Math.max(48, Math.min(132, dx * 0.68));
    const lit = gradient(c, fold + lead * 10, 0, fold - join, -join * 0.14, [
      [0, '#3719028c'],
      [0.07, '#62391c62'],
      [0.19, '#9e693029'],
      [0.36, '#ffe4b444'],
      [0.48, '#fffbedad'],
      [0.62, '#fff8e863'],
      [0.88, '#edd4a217'],
      [1, '#dfad8408'],
    ]);
    c.globalAlpha = lead;
    c.fillStyle = gradient(c, fold, 0, pullX - 1, 0, [
      [0, '#29110029'],
      [0.38, '#bd885c1b'],
      [0.67, '#fff5e554'],
      [1, '#60341319'],
    ]);
    c.fill(strip);
    c.globalAlpha = haze;
    c.fillStyle = lit;
    c.fill(strip);
    c.globalAlpha = 0.88;
    c.fillStyle = texture;
    c.fill(strip);
    // A narrow line of the tab's ink is printed on the hidden side of the strip.
    c.lineJoin = 'round';
    const seam = new Path2D();
    for (let j = 0; j <= n; j++)
      seam.lineTo(tx[j] * 0.83 + ox[j] * 0.17, ty[j] * 0.83 + oy[j] * 0.17);
    c.globalAlpha = 0.72 * lead;
    c.strokeStyle = stock.ink;
    c.lineWidth = 2.6;
    c.stroke(seam);
    c.strokeStyle = '#fffdf2';
    c.lineWidth = 3.6;
    c.stroke(strip);
    c.restore();
    c.strokeStyle = '#45200421';
    c.lineWidth = 1.1;
    c.stroke(strip);
    stamp(c, pullX, pullY, turnAngle, 1 + 0.026 * load);
  }
  const texture = c.createPattern(tile, 'repeat');
  let density;
  return function renderTear(progress, w, rise = 0, load = 0, slack = 0, release = 0) {
    const k = (Math.min(1.65, Math.max(1.25, devicePixelRatio)) * w) / 1000;
    if (k !== density) {
      density = k;
      canvas.width = Math.ceil(1960 * k);
      canvas.height = Math.ceil((1120 / 1.59) * k);
    }
    c.resetTransform();
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.setTransform(k, 0, 0, k, k * 760, (k * 600) / 1.59);
    // Slightly resist each bridge between cuts, without ever reversing it.
    const p = progress - (0.67 * Math.sin(progress * teeth * 2 * Math.PI)) / (teeth * 2 * Math.PI);
    const length = p * 1000,
      fold = 1000 - length;
    if (fold > 0.01) c.drawImage(stock.strip, 0, 0, fold, 96, 0, 0, fold, 96);
    if (length < 1) stamp(c, grip - 2 * load, 44 - 10 * load, -0.105 * load, 1 + 0.025 * load);
    else drawArc(fold, length, rise * 1000, load, slack * 1000, release);
  };
}
export function mountEnvelope(root, actions) {
  const renderTear = paper(root);
  const $ = (id) => root.getElementById(id);
  const [
    web,
    stage,
    mail,
    sheet,
    hinge,
    leaf,
    pull,
    curl,
    hint,
    close,
    later,
    skip,
    language,
    message,
  ] = 'web stage mail sheet hinge leaf pull curl hint close later skip language message'
    .split(' ')
    .map($);
  const lining = mail.querySelector('.lining'),
    pocket = mail.querySelector('.pocket');
  let english = actions.english,
    disposed = false,
    saving = false;
  const tools = ['refresh', 'manage', 'logout'];
  for (const id of tools) $(id).onclick = actions[id];
  web.tabIndex = -1;
  function updateLabels() {
    $('refresh').textContent = commonText('refresh');
    $('manage').textContent = letterText('account');
    $('logout').textContent = letterText('signOut');
    later.textContent = letterText(actions.reread ? 'backToChat' : 'readLater');
    skip.textContent = letterText('skipAnimation');
    web.setAttribute('aria-label', letterText('welcome'));
    pull.setAttribute('aria-label', letterText('openLetter'));
    $('foldLabel').textContent = letterText('fold');
    close.title = letterText(actions.reread ? 'closeLetter' : 'closeAndMarkRead');
    close.setAttribute('aria-label', close.title);
    hint.textContent = letterText(torn ? 'keepPulling' : 'pullLeft');
    if (message.textContent) message.textContent = letterText('confirmFailed');
  }
  // Keep the fold between paragraphs, with short closing lines together.
  function typeset() {
    const lines = (english ? actions.letter.en : chineseLetter)
      .trim()
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    sheet.lang = english ? 'en' : 'zh-CN';
    const title = $('recipient');
    title.hidden = lines.length < 2 || lines[0].length > 64;
    title.textContent = title.hidden ? '' : lines.shift();
    const signature =
      lines.length >= 4 && lines.slice(-2).every((line) => line.length <= 32)
        ? lines.splice(-2)
        : [];
    const paragraphs = lines.map((line) => {
      const p = document.createElement('p');
      if (english) p.textContent = line;
      else {
        for (const phrase of line.split(/(?<=[，。！？；])/u)) {
          if (!phrase) continue;
          const span = document.createElement('span');
          span.textContent = phrase;
          p.append(span);
        }
      }
      return p;
    });
    const split = Math.ceil(paragraphs.length / 2);
    $('first').replaceChildren(...paragraphs.slice(0, split));
    $('second').replaceChildren(...paragraphs.slice(split));
    $('signature').replaceChildren(
      ...signature.map((line) => {
        const div = document.createElement('div');
        div.textContent = line;
        return div;
      }),
    );
    language.textContent = localeRuntime.language(english ? 'zh' : 'en').label;
    web.scrollTop = 0;
  }
  typeset();
  const prefs = matchMedia('(prefers-reduced-motion: reduce)');
  const reduce = () => prefs.matches;
  const PI = Math.PI,
    clamp = (v) => Math.min(1, Math.max(0, v)),
    mix = (a, b, q) => a + (b - a) * q;
  const ease = (t) => t * t * (3 - 2 * t);
  const part = (t, a, b) => ease(clamp((t - a) / (b - a)));
  const pose = (x, y, r = 0, k = 1) =>
    'translate(' + x + 'px,' + y + 'px) rotate(' + r + 'deg) scale(' + k + ')';
  let state = 'sealed',
    target = 'sealed',
    broken = false,
    drag,
    hand,
    frame,
    relax;
  let w,
    h,
    sw,
    H,
    eye,
    landing,
    readY,
    fit,
    phase = 0,
    torn = 0,
    lift = 0,
    destination;
  let arrival = [],
    physicalOpening = false;
  const [under, upperShade, cast, pageShade, slotShade, desk] =
    'under upper-shade cast page-shade slot-shade desk'.split(' ').map($);
  let slack = 0,
    grab = 0;
  let pressure = 0,
    viewHeight,
    compact = false,
    lastFold = null,
    previousTear = false;
  updateLabels();
  const unsubscribe = subscribeLocale(updateLabels);
  // Both faces live on a single composited sheet. The projection is shared,
  // including when the user catches and scrubs the turn.
  function measure() {
    w = mail.offsetWidth;
    h = mail.offsetHeight;
    sw = sheet.offsetWidth;
    H = sheet.offsetHeight / 2;
    viewHeight = innerHeight;
    compact = innerWidth < 560;
    eye = Math.max(1390, H * (compact ? 8.1 : 6.3));
    fit = Math.min((0.896 * w) / sw, (0.84 * h) / H, 1);
    const height = Math.max(innerHeight, H * 2 + 124);
    landing = (height - innerHeight) / 2;
    web.style.setProperty('--height', height + 'px');
    hinge.style.setProperty('--eye', eye + 'px');
  }
  function bend(q) {
    if (lastFold === q) return;
    lastFold = q;
    const angle = PI * (1 - q),
      rise = Math.sin(angle),
      reach = Math.cos(angle);
    // A small roll about the crease catches the light near the fold.
    leaf.classList.toggle('faceUp', q >= 0.5);
    leaf.style.transform = 'rotateX(' + angle + 'rad)';
    under.style.transform = 'scaleY(' + (1 + part(q, 0.68, 1)) * 0.5 + ')';
    upperShade.style.opacity = rise * (1 - part(q, 0.38, 0.74));
    upperShade.style.transform = 'scaleY(' + Math.max(0.04, -reach + 0.15) + ')';
    cast.style.transform = 'scaleY(' + Math.max(0.001, reach + 0.17 * rise) + ')';
    cast.style.opacity = Math.min(1, rise * 1.25);
    pageShade.style.opacity = rise;
  }
  function slot(edge, opacity) {
    slotShade.style.transform = 'translateY(' + ((edge * 100) / 1.35 - 50) + '%)';
    slotShade.style.opacity = opacity;
  }
  function stopArrival() {
    arrival.forEach((a) => a.cancel());
    arrival = [];
  }
  function arrive() {
    if (reduce()) return;
    arrival.push(
      mail.animate(
        [
          { opacity: 0, transform: pose(3, 13, -5, 0.975) },
          { opacity: 1, transform: mail.style.transform },
        ],
        { duration: 680, easing: 'cubic-bezier(.19,.72,.26,1)' },
      ),
    );
    arrival.push(
      hint.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 350,
        delay: 270,
        fill: 'backwards',
      }),
    );
  }
  function mode(next) {
    state = web.dataset.mode = next;

    const sealed = next === 'sealed',
      reading = next === 'reading';
    for (const id of tools) $(id).hidden = !sealed || !!actions.close;
    later.hidden = !sealed || !actions.close;
    hint.hidden = pull.hidden = !sealed;
    skip.hidden = next !== 'moving';
    language.hidden = !reading;
    sheet.inert = !reading;
    stage.classList.remove('canTurn');
    if (!reading) web.scrollTop = 0;
    if (next !== 'moving') desk.style.opacity = 1;
  }
  function stopMotion() {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(queued);
    queued = 0;
    latest = null;
    cancelAnimationFrame(relax);
    cancelAnimationFrame(grab);
    stopArrival();
    hand = drag = null;
  }
  function finish() {
    stopMotion();

    if (target === 'chat') {
      state = 'chat';
      if (!broken || actions.reread) actions.close?.();
      else actions.complete();
      return;
    }
    if (target === 'reading') broken = true;
    mode(target);
    measure();
    if (state === 'sealed') {
      hovering = false;
      lining.style.transform = pocket.style.transform = '';
      curl.style.opacity = 1;
      curl.style.transform = '';
      seat(true);
      tear(0);
      arrive();

      web.focus({ preventScroll: true });
    } else if (state === 'reading') {
      web.scrollTop = 0;
      readY = 0;
      spread(1);
      sheet.focus({ preventScroll: true });
    }
  }

  // The real folded sheet is present from the start. Only the perforated
  // binding covers it. At the last tooth, keep this pose as the extraction origin.
  function seat(first) {
    sheet.style.transform = pose(0, H * fit - h * (first ? 0.44 : 0.57), 0, fit);
    slot(((first ? 0.08 : 0.21) * h) / (H * fit), 1);
    bend(0);
  }
  function tear(value, angle = 0, load = 0, bow = 0) {
    torn = clamp(value);
    lift = angle;
    slack = bow;
    const pulled = torn > 0;
    pull.classList.toggle('peeled', pulled);
    hint.style.opacity = drag || state === 'moving' ? 0 : 1;
    if (previousTear !== pulled) {
      hint.textContent = letterText(pulled ? 'keepPulling' : 'pullLeft');
      previousTear = pulled;
    }
    const t = (pressure = reduce() ? 0 : load);
    const tug = t * part(torn, 0, 0.13);
    const r = -3.5 + 2 * part(torn, 0, 0.95) - tug * 1.16;
    mail.style.transform = pose(-w * (0.025 * torn + 0.016 * tug), -h * 0.05 - h * 0.016 * tug, r);
    renderTear(torn, w, angle, t, bow);
  }
  // Leave the cut where the user stopped. Only the lifted loose end settles.
  function waitForPull() {
    const from = lift,
      value = torn,
      begin = performance.now();
    const startingLoad = pressure,
      bow = slack;
    cancelAnimationFrame(grab);
    function settle(now) {
      const u = reduce() ? 1 : 1 - (1 - clamp((now - begin) / 255)) ** 3;
      tear(
        value,
        mix(from, Math.min(0.045, value * 0.22), u),
        startingLoad * (1 - u),
        bow * (1 - u),
      );
      if (u < 1) relax = requestAnimationFrame(settle);
    }
    settle(begin);
  }
  // A lift on hover is restricted to the grip, never the whole envelope.
  function pinch(to) {
    cancelAnimationFrame(grab);
    if (reduce() || state !== 'sealed' || torn || drag) return;
    const begin = performance.now(),
      start = pressure;
    function liftEnd(now) {
      const q = clamp((now - begin) / 155);
      if (state !== 'sealed' || torn || drag) return;
      pressure = mix(start, to, 1 - (1 - q) ** 3);
      renderTear(0, w, 0, pressure);
      if (q < 1) grab = requestAnimationFrame(liftEnd);
    }
    grab = requestAnimationFrame(liftEnd);
  }
  let hovering = false;
  pull.onpointerleave = () => {
    hovering = false;
    pinch(0);
  };
  pull.onpointerdown = (e) => {
    if (e.button || !e.isPrimary || drag || state !== 'sealed') return;
    cancelAnimationFrame(grab);
    cancelAnimationFrame(relax);
    stopArrival();
    pull.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      from: torn,
      angle: lift,
      when: e.timeStamp,
      lastX: e.clientX,
      speed: 0,
    };
    tear(torn, lift, 0.72, slack);
  };
  // At most one paint per frame, even on mice with high polling rates.
  let queued = 0,
    latest;
  function flushMove() {
    if (!queued) return;
    cancelAnimationFrame(queued);
    queued = 0;
    const next = latest;
    latest = null;
    next();
  }
  function schedule(draw) {
    latest = draw;
    if (!queued) queued = requestAnimationFrame(flushMove);
  }
  pull.onpointermove = (e) => {
    if (!drag) {
      if (e.pointerType === 'mouse' && state === 'sealed' && !torn) {
        const near = e.offsetX > w * 0.83 && e.offsetY < h * 0.22;
        if (near !== hovering) {
          hovering = near;
          pinch(near ? 0.86 : 0);
        }
      }
      return;
    }
    if (drag.id === e.pointerId) schedule(() => moveTab(e));
  };
  function moveTab(e) {
    const d = drag.x - e.clientX,
      dy = drag.y - e.clientY;
    if (Math.hypot(d, dy) > 5) drag.moved = true;
    if (!drag.moved) return;
    const dt = Math.max(1, e.timeStamp - drag.when);
    drag.speed = 0.6 * clamp((drag.lastX - e.clientX) / dt / 1.5) + 0.4 * drag.speed;
    drag.lastX = e.clientX;
    drag.when = e.timeStamp;
    const take = d - (drag.from ? 0 : 5);
    const held = drag.from + take / (w * 1.81);
    const value = Math.max(torn, Math.min(0.54, held));
    const bow = Math.max(0, Math.min(0.14, (value - held) * 1.79, value * 0.48));
    const angle = Math.max(-0.085, Math.min(0.21, drag.angle + dy / w + (0.032 * take) / w));
    tear(value, angle, clamp(0.37 + take / 46 + drag.speed * 0.2), bow);
    if (value >= 0.54) open(drag.speed);
  }
  function release(e) {
    flushMove();
    if (!drag || drag.id !== e.pointerId) return;
    const gesture = drag;
    drag = null;
    const speed = e.timeStamp - gesture.when > 95 ? 0 : gesture.speed;
    if (e.type === 'pointerup' && (!gesture.moved || torn >= 0.25 || (torn > 0.19 && speed > 0.75)))
      open(speed);
    else waitForPull();
  }
  pull.onpointerup = pull.onpointercancel = pull.onlostpointercapture = release;
  pull.onclick = (e) => {
    if (!e.detail && state === 'sealed') open();
  };

  // The fold line is the origin for both sides. Draw the cover on top until
  // its free edge has cleared the pocket, then let the lower panel turn toward us.
  function spread(t, initial = false) {
    phase = t;
    physicalOpening = initial;
    const out = part(t, 0.005, 0.55),
      liftOut = part(t, 0, 0.4),
      center = part(t, 0.36, 0.98);
    const fold = part(t, 0.386, 0.977);
    const seated = H * fit - h * (initial ? 0.44 : 0.57);
    const end = state === 'reading' ? 0 : readY;
    const sheetY =
      mix(-h * 0.05 + seated, Math.min(0.186 * viewHeight, 0.43 * H), liftOut) -
      0.052 * h * Math.sin(PI * liftOut);
    const y = mix(sheetY, end, center);
    const r = -1.5 * (1 - center) - 1.2 * Math.sin(liftOut * PI);
    const k =
      mix(fit, 1, part(t, 0.245, 0.895)) * (1 - (compact ? 0.045 : 0) * Math.sin(PI * fold));
    // Brief reaction as the last bridge releases. No rebound on reread.
    const free = initial ? 1 - part(t, 0, 0.124) : 0;
    const pocketY =
      -h * 0.05 -
      h * 0.016 * free +
      out * (Math.max(viewHeight * 0.53, H * 0.54 + h * 0.5) + h * 0.65);
    const base = pose(
      w * (-0.025 + 0.085 * out - 0.016 * free),
      pocketY,
      -1.5 + out * 5 - 1.16 * free,
    );
    mail.style.transform = 'none';
    lining.style.transform = pocket.style.transform = base;
    const under = 1 - part(t, 0, 0.32);
    const tilt = 1.16 * free;
    const dx =
      mix(-w * 0.025, 0, part(t, 0, 0.64)) + under * Math.sin(((1.5 + tilt) * PI) / 180) * seated;
    sheet.style.transform = pose(dx - 0.016 * w * free, y - 0.016 * h * free, r - 1.16 * free, k);
    slot(1 + (pocketY - 0.36 * h - y) / (H * k), 1 - part(t, 0.22, 0.36));
    if (initial && t < 0.22) {
      // Release overlaps extraction and departs tangentially past the left edge.
      const u = t / 0.22;
      renderTear(1, w, lift, 1 - u, 0, part(u, 0, 0.8));
      curl.style.opacity = 1 - part(u, 0.45, 0.98);
      curl.style.transform = pose(
        -w * (0.041 + 0.92 * u),
        h * (-0.066 - 0.22 * u + 0.4 * u * u),
        -2.66 - 12 * u,
      );
    } else curl.style.opacity = 0;
    close.style.opacity = part(t, 0.945, 1);
    bend(fold);
    stage.classList.toggle(
      'canTurn',
      target === 'reading' && state === 'moving' && t > 0.215 && t < 0.98,
    );
  }
  function parked() {
    lining.style.transform = pocket.style.transform = '';
    curl.style.transform = '';
    seat(!broken);
    curl.style.opacity = broken ? 0 : 1;
    if (!broken) renderTear(torn, w, lift);
  }
  function dock(q) {
    const { x, y, width } = destination;
    const fraction = part(q, 0, 1);
    const fromX = -w * 0.025 * (broken ? 1 : torn);
    const fromR = broken ? -1.5 : -3.5 + 2 * part(torn, 0, 0.95);
    mail.style.transform = pose(
      mix(fromX, x, fraction) + 0.02 * w * Math.sin(fraction * PI),
      mix(-h * 0.05, y, fraction),
      mix(fromR, -4, fraction) + 1.7 * Math.sin(fraction * PI),
      mix(1, width / w, fraction),
    );
    desk.style.opacity = 1 - part(q, 0.06, 0.91);
  }
  function prepare(to) {
    stopMotion();
    const from = state;
    target = to;
    readY = from === 'reading' ? landing - web.scrollTop : 0;
    mode('moving');
    measure();
    if (to === 'reading') readY = landing;

    destination = { x: 0, y: -innerHeight * 0.32, width: Math.min(128, w * 0.42) };
    skip.focus({ preventScroll: true });
    if (reduce()) {
      finish();
      return false;
    }
    return true;
  }
  function run(duration, draw, done = finish) {
    const start = performance.now();
    const tick = (now) => {
      const q = clamp((now - start) / duration);
      draw(q);
      if (q < 1) frame = requestAnimationFrame(tick);
      else done();
    };
    tick(start);
  }
  function turn(from = 0, initial = false) {
    run(Math.max(125, (1 - from) * 1470), (u) => spread(mix(from, 1, u), initial));
  }
  function open(speed = 0) {
    if (state !== 'sealed' || !prepare('reading')) return;
    seat(true);
    const start = torn,
      angle = lift,
      bow = slack;
    const startingLoad = pressure;
    // Take up the binding, accelerate through the line, leave at speed.
    // A flick continues with its own velocity. A tap supplies the whole gesture.
    const duration = (start ? Math.max(275, 628 * (1 - start)) : 765) * (1 - speed * 0.29);
    run(
      duration,
      (q) => {
        const drive = start
          ? mix(q * (0.6 + q * (0.93 - 0.53 * q)), q * (1.32 - 0.32 * q), speed)
          : q * q * (1.94 - 0.94 * q);
        const t = mix(start, 1, drive);
        const rise = 0.082 + 0.056 * Math.sin(PI * t) - 0.017 * part(t, 0.76, 1);
        const grip = mix(startingLoad, 1, part(q, 0, 0.19));
        tear(
          t,
          mix(angle, rise, part(q, 0, start ? 0.42 : 0.34)),
          grip,
          bow * (1 - part(q, 0, 0.24)),
        );
      },
      () => {
        broken = true;
        turn(0, true);
      },
    );
  }

  function leave() {
    const from = state;
    if (!prepare('chat')) return;
    if (from === 'reading') {
      run(
        770,
        (u) => spread(1 - u),
        () => {
          parked();
          run(495, dock);
        },
      );
    } else {
      parked();
      run(545, dock);
    }
  }
  // Optional direct manipulation: catch the moving paper, scrub the fold, let go.
  stage.onpointerdown = (e) => {
    if (!stage.classList.contains('canTurn') || e.button || !e.isPrimary || hand) return;
    const box = sheet.getBoundingClientRect();
    if (
      e.clientX < box.left - 16 ||
      e.clientX > box.right + 16 ||
      e.clientY < box.top - 12 ||
      e.clientY > box.bottom + 15
    )
      return;
    cancelAnimationFrame(frame);
    stage.setPointerCapture(e.pointerId);
    hand = { id: e.pointerId, y: e.clientY, from: phase, initial: physicalOpening };
  };
  stage.onpointermove = (e) => {
    if (!hand || hand.id !== e.pointerId) return;
    schedule(() => moveSheet(e));
  };
  function moveSheet(e) {
    const delta = (e.clientY - hand.y) / Math.min(H * 1.32, viewHeight * 0.52);
    spread(
      Math.max(Math.min(0.34, hand.from), Math.min(0.984, hand.from + delta * 0.61)),
      hand.initial,
    );
  }
  function releaseSheet(e) {
    flushMove();
    if (!hand || hand.id !== e.pointerId) return;
    const initial = hand.initial;
    hand = null;
    turn(phase, initial);
  }
  stage.onlostpointercapture = stage.onpointercancel = stage.onpointerup = releaseSheet;

  later.onclick = leave;
  close.onclick = async () => {
    if (saving || state !== 'reading') return;
    if (actions.reread) return leave();
    saving = true;
    close.disabled = language.disabled = true;
    message.textContent = '';
    try {
      await actions.confirm();
    } catch {
      if (disposed) return;
      saving = false;
      close.disabled = language.disabled = false;
      message.textContent = letterText('confirmFailed');
      resize();
      close.focus();
      actions.refresh();
      return;
    }
    if (!disposed) leave();
  };
  language.onclick = () => {
    english = !english;
    typeset();
    resize();
  };
  skip.onclick = finish;
  function resize() {
    if (disposed || state === 'chat') return;
    if (state === 'moving') return finish();
    measure();
    if (state === 'sealed') {
      seat(true);
      tear(torn, lift);
    } else spread(1);
  }
  function onKey(event) {
    if (state === 'sealed' && event.target === web && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      open();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (saving) return;
    if (state === 'moving') finish();
    else if (state === 'reading') {
      if (actions.reread) leave();
      else {
        target = 'sealed';
        broken = false;
        message.textContent = '';
        finish();
      }
    } else if (state === 'sealed' && actions.close) leave();
  }
  prefs.addEventListener('change', resize);
  window.addEventListener('resize', resize);
  root.addEventListener('keydown', onKey);
  finish();
  document.fonts.ready.then(() => {
    if (!disposed && state !== 'moving') resize();
  });
  return () => {
    disposed = true;
    unsubscribe();
    stopMotion();
    prefs.removeEventListener('change', resize);
    window.removeEventListener('resize', resize);
    root.removeEventListener('keydown', onKey);
    root.replaceChildren();
  };
}
