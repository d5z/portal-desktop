// Adapted from Being-Letter-05. All animation state belongs to one mounted sheet.
import { localeRuntime, subscribeLocale } from '../../../../shared/i18n';
import { t as commonText } from '../../locales/common';
import { t as letterText } from '../../locales/home-access';

function paper(root) {
  let seed = 1304;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 320;
  const g = tile.getContext('2d');
  const pixels = g.createImageData(320, 320);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const light = random() < 0.55;
    pixels.data.set(light ? [255, 255, 255, random() * 36] : [96, 71, 42, random() ** 2 * 17], i);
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

  // A tear advances only at the contact line. Paper behind that line can't reattach.
  const curl = root.getElementById('curl');
  const seam = root.getElementById('seam');
  const lip = root.getElementById('lip');
  const c = curl.getContext('2d');
  const fibers = Array.from({ length: 480 }, () => random());
  const edge = (x, base, amount) =>
    base + amount * (fibers[Math.max(0, Math.min(479, Math.round(x * 478)))] - 0.45);
  const stock = c.createPattern(tile, 'repeat');
  let colors;
  const readPaperColors = () => {
    const theme = getComputedStyle(root.host);
    colors = Object.fromEntries(
      ['--inside', '--flap', '--stock', '--rip', '--print'].map((k) => [
        k,
        theme.getPropertyValue(k),
      ]),
    );
  };
  const top = [];
  for (let i = 0; i <= 200; i++) {
    const pct = i / 2 + '% ';
    top.unshift(pct + (100 - (0.2 + fibers[i] * 2.8)) + '%');
  }
  const renderTear = function (progress, w, dy = 0, held = false) {
    const h = w / 1.59;
    const dpr = Math.min(devicePixelRatio, 2);
    const cw = Math.ceil(w * 2.15 * dpr),
      ch = Math.ceil(h * 0.7 * dpr);
    if (curl.width !== cw || curl.height !== ch) {
      curl.width = cw;
      curl.height = ch;
    }
    c.resetTransform();
    c.clearRect(0, 0, cw, ch);
    if (progress <= 0) {
      seam.style.clipPath = lip.style.clipPath = '';
      return;
    }
    const fold = 1 - progress;
    const jagged = Array.from(
      { length: 19 },
      (_, j) =>
        100 * fold + 0.48 * fibers[j + Math.round(315 * fold)] + '% ' + (j * 100) / 18 + '%',
    );
    seam.style.clipPath = 'polygon(0 0,' + jagged.join(',') + ',0 100%)';
    lip.style.clipPath = 'polygon(0 0,100% 0,' + top.join(',') + ')';
    c.scale(w * dpr, w * dpr);
    c.translate(0.99, 0.28 / 1.59);
    const y = 0.04 / 1.59,
      thick = 0.1 / 1.59;
    // torn edge, small fibers and the exposed lining
    c.fillStyle = '#fff9edb0';
    c.beginPath();
    c.moveTo(fold, y + thick);
    for (let i = 0; i <= 340; i++) {
      const x = fold + (progress * i) / 340;
      c.lineTo(x, edge(x, y + thick - 0.002, 0.006));
    }
    c.lineTo(1, y + thick + 0.002);
    c.lineTo(fold, y + thick + 0.002);
    c.fill();
    for (let i = 0; i < 320; i++) {
      const x = (i + fibers[i]) / 320;
      if (x < fold) continue;
      c.fillStyle = i % 2 ? '#442f192d' : '#fff8e6c9';
      c.fillRect(x, y + thick - 0.002, 0.0016, (fibers[479 - i] - 0.5) * 0.015);
    }
    // Peeling backwards moves the loose end almost twice as fast as the tear.
    const bend = Math.min(1, progress * 7);
    const tail = progress * 0.86;
    const lift = Math.min(0.116, progress * 0.28);
    const rise =
      Math.max(-0.068, Math.min(0.136, held ? dy : lift + dy)) * Math.min(1, progress * 25);
    const path = new Path2D();
    const n = 160;
    function point(t) {
      const loop = Math.sin(Math.PI * t);
      return [
        fold - tail * t + 0.021 * loop * bend,
        y -
          rise * t -
          loop * bend * (0.037 + 0.011 * Math.sin(progress * 8) + Math.abs(rise) * 0.11),
      ];
    }
    path.moveTo(fold, y);
    for (let i = 1; i <= n; i++) {
      const [x, z] = point(i / n);
      path.lineTo(x, z + fibers[i] * 0.0024);
    }
    const [tx, ty] = point(1);
    path.lineTo(tx, ty + thick);
    for (let i = n; i >= 0; i--) {
      const [x, z] = point(i / n);
      path.lineTo(x, z + thick - fibers[i + 220] * 0.003);
    }
    path.closePath();
    const grad = c.createLinearGradient(fold, y, tx, ty);
    grad.addColorStop(0, '#665245');
    grad.addColorStop(0.047, colors['--inside']);
    grad.addColorStop(0.112, colors['--flap']);
    grad.addColorStop(0.133, '#fff8e7');
    grad.addColorStop(0.19, colors['--flap']);
    grad.addColorStop(0.53, colors['--stock']);
    grad.addColorStop(1, colors['--flap']);
    c.save();
    c.shadowBlur = (3 + 9 * bend) * dpr;
    c.shadowColor = '#28231c45';
    c.shadowOffsetY = (7 + progress * 13) * dpr;
    c.fillStyle = grad;
    c.fill(path);
    c.restore();
    c.save();
    c.clip(path);
    c.scale(1 / 450, 1 / 450);
    c.fillStyle = stock;
    c.fillRect(-430, -120, 1020, 280);
    c.restore();
    c.save();
    c.translate(tx - 0.017, ty + thick / 2);
    c.rotate(0.08 * bend + rise * 0.8);
    c.shadowBlur = 6 * dpr;
    c.shadowOffsetY = (3 + progress * 6) * dpr;
    c.shadowColor = '#28231c38';
    c.fillStyle = colors['--rip'];
    c.beginPath();
    c.roundRect(-0.072, -thick / 2, 0.144, thick, 0.008);
    c.fill();
    c.shadowColor = 'transparent';
    const silk = c.createLinearGradient(-0.072, 0, 0.072, 0);
    silk.addColorStop(0, '#18040020');
    silk.addColorStop(0.66, '#ffffff1f');
    silk.addColorStop(1, '#1900000c');
    c.fillStyle = silk;
    c.fill();
    for (let j = 0; j < 3; j++) {
      c.fillStyle = '#15000042';
      c.fillRect(0.044 + j * 0.006, -0.017, 0.0018, 0.034);
      c.fillStyle = '#fff5';
      c.fillRect(0.046 + j * 0.006, -0.017, 0.0018, 0.034);
    }
    c.translate(-0.004, 0);
    c.strokeStyle = colors['--print'];
    c.lineWidth = 0.0028;
    c.beginPath();
    c.moveTo(0.022, 0);
    c.lineTo(-0.022, 0);
    c.moveTo(-0.01, -0.012);
    c.lineTo(-0.022, 0);
    c.lineTo(-0.01, 0.012);
    c.stroke();
    c.restore();
  };

  return { readPaperColors, renderTear };
}
export function mountEnvelope(root, actions) {
  const { readPaperColors, renderTear } = paper(root);
  const $ = (id) => root.getElementById(id);

  const [
    web,
    mail,
    back,
    sachet,
    sheet,
    pull,
    rip,
    curl,
    hint,
    flutter,
    close,
    skip,
    done,
    language,
    message,
  ] = 'web mail back sachet sheet pull rip curl hint flutter close skip done language message'
    .split(' ')
    .map($);
  let english = actions.english,
    disposed = false,
    saving = false;
  $('refresh').onclick = actions.refresh;
  $('manage').onclick = actions.manage;
  $('logout').onclick = actions.logout;
  $('backToChat').onclick = actions.close;
  for (const id of ['refresh', 'manage', 'logout']) $(id).hidden = !!actions.close;
  $('backToChat').hidden = !actions.close;
  web.tabIndex = -1;
  const tab = pull.querySelector('.tab');
  // Duplicate just the lower panel for folding, then return to a single selectable page.
  const fold = sheet.cloneNode(true);
  fold.removeAttribute('id');
  fold.removeAttribute('aria-labelledby');
  fold.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  fold.classList.add('underfold');
  fold.inert = true;
  fold.setAttribute('aria-hidden', 'true');
  sheet.before(fold);
  const prefs = matchMedia('(prefers-reduced-motion: reduce)');
  const reduce = () => prefs.matches;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const ease = (t) => t * t * (3 - 2 * t);
  const part = (t, a, b) => ease(clamp((t - a) / (b - a)));
  let state = 'sealed',
    target,
    frame,
    drag,
    torn = 0,
    arriving = [],
    thumbWidth;
  let w,
    h,
    sw,
    sh,
    dx,
    dy,
    origin,
    offset = 0,
    landing = 0;
  let lift = 0,
    rewindFrame = 0;
  const PI = Math.PI;
  const lerp = (a, b, t) => a + (b - a) * t;
  const stocks = [...$('stocks').querySelectorAll('button')];
  function updateLabels() {
    $('refresh').textContent = commonText('refresh');
    $('manage').textContent = letterText('account');
    $('logout').textContent = letterText('signOut');
    $('backToChat').textContent = letterText(actions.reread ? 'backToChat' : 'readLater');
    skip.textContent = letterText('skipAnimation');
    pull.setAttribute('aria-label', letterText('openLetter'));
    web.setAttribute('aria-label', letterText('welcome'));
    sheet.setAttribute('aria-label', letterText('letterTitle'));
    close.textContent = letterText('fold');
    done.textContent = letterText(actions.reread ? 'backToChat' : 'markRead');
    hint.textContent = letterText(torn ? 'keepPulling' : 'pullLeft');
    if (message.textContent) message.textContent = letterText('confirmFailed');
    $('stocks').setAttribute('aria-label', letterText('envelopeColors'));
    const colors = {
      ivory: letterText('ivory'),
      lake: letterText('lake'),
      sage: letterText('sage'),
      poppy: letterText('poppy'),
    };
    for (const button of stocks) {
      const color = colors[button.dataset.stock];
      button.setAttribute('aria-label', color);
      button.title = color + '  (' + button.getAttribute('aria-keyshortcuts') + ')';
    }
  }
  updateLabels();
  const unsubscribe = subscribeLocale(updateLabels);
  const pocket = $('pocket');
  function choose(button) {
    root.host.dataset.tone = button.dataset.stock;
    for (const sample of stocks) sample.setAttribute('aria-pressed', String(sample === button));
    readPaperColors();
    if (state === 'sealed' && torn) renderTear(torn, w, lift, true);
  }
  stocks.forEach((b) => (b.onclick = () => choose(b)));

  choose(stocks[3]);
  function typeset() {
    for (const page of [sheet, fold]) {
      const text = page.querySelector('.typeset');
      text.lang = english ? 'en' : 'zh-CN';
      text.textContent = english ? actions.letter.en : actions.letter.zh;
    }
    language.textContent = localeRuntime.language(english ? 'zh' : 'en').label;
    web.scrollTop = 0;
  }
  typeset();
  function wings(value) {
    $('rightFold').setAttribute('transform', 'scale(' + (1 - 0.71 * value) + ' 1)');
    $('leftFold').setAttribute('transform', 'scale(' + (1 - 0.63 * value) + ' 1)');
  }
  function butterfly(x, y, angle, size, wing = 0) {
    wings(reduce() ? 0 : wing);
    const depth =
      state === 'sealed' ? part(torn, 0.17, 0.34) : state === 'moving' ? Math.min(1, wing * 4) : 0;
    flutter.style.setProperty('--depth', depth * 6 + 'px');
    flutter.style.setProperty('--blur', depth * 4 + 'px');
    flutter.style.transform = transform(x, y, angle, size / 52);
  }

  function rest() {
    butterfly(-0.007 * h, -0.1575 * h, -3.5, 0.11 * w);
  }
  function cancelArrival() {
    arriving.forEach((a) => a.cancel());
    arriving = [];
  }
  function arrive() {
    if (reduce()) return;
    for (const el of [mail, flutter]) {
      const origin = el === flutter ? '-50% -50%' : '0 0';
      const start = el === flutter ? '-50% calc(-50% + 21px)' : '0 21px';
      arriving.push(
        el.animate(
          [
            { opacity: 0, translate: start },
            { opacity: 1, translate: origin },
          ],
          { duration: 760, easing: 'cubic-bezier(.2,.72,.18,1)' },
        ),
      );
    }
    arriving.push(
      hint.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 400,
        delay: 380,
        fill: 'backwards',
      }),
    );
  }
  function measure() {
    if (state !== 'reading') {
      w = mail.offsetWidth;
      h = mail.offsetHeight;
    }
    sw = sheet.offsetWidth;
    sh = sheet.offsetHeight;
    const height = Math.max(innerHeight, sh + 94);
    const shift = Math.min(18, Math.max(0, (sh + 134 - height) / 2));
    web.style.setProperty('--shift', shift + 'px');
    web.style.setProperty('--read-height', height + 'px');
    landing = (height - innerHeight) / 2 - shift;

    thumbWidth = 48;
    dx = 0;
    dy = innerHeight * 0.34;
  }
  function mode(next) {
    web.dataset.mode = state = next;
    const chat = next === 'chat',
      reading = next === 'reading',
      sealed = next === 'sealed';
    const moving = next === 'moving';
    web.hidden = chat;

    $('mast')
      .querySelectorAll('button:not(#skip)')
      .forEach((b) => (b.style.display = sealed ? '' : 'none'));
    flutter.style.opacity = 1;
    skip.hidden = !moving;
    pull.disabled = !sealed;
    pull.inert = !sealed;
    pull.hidden = reading || chat;
    fold.style.visibility = moving ? 'visible' : 'hidden';
    sheet.inert = !reading;
    sheet.style.visibility = reading || moving ? 'visible' : 'hidden';
    hint.hidden = !sealed;
    web.style.backgroundColor = '';
    $('mast').style.opacity = '';
    if (!reading) web.scrollTop = 0;
  }
  function transform(x, y, r = 0, s = 1) {
    return 'translate(' + x + 'px,' + y + 'px) rotate(' + r + 'deg) scale(' + s + ')';
  }
  function tear(value, tilt = 0, held = false) {
    torn = clamp(value);
    const pulling = torn > 0;
    pull.classList.toggle('peeled', pulling);
    lift = held ? tilt : Math.min(0.116, torn * 0.28) + tilt;
    const angle = -3.5 + 2 * part(torn, 0, 0.9);
    mail.style.transform = transform(-w * 0.025 * torn, -h * 0.05, angle);
    tab.style.opacity = pulling ? 0 : 1;
    hint.style.opacity = pulling ? 0 : 1;
    renderTear(torn, w, tilt, held);
    pocket.style.setProperty('--tension', Math.min(1, torn * 10));
    const rise = part(torn, 0.16, 0.87);
    const x = lerp(-0.007 * h - w * 0.025 * torn, -w * 0.12, rise);
    const y = lerp(-0.1575 * h, -h * 0.7 - 19, rise) - 20 * Math.sin(PI * rise);
    butterfly(
      x,
      y,
      lerp(-3.5, 8, rise) - 10 * Math.sin(PI * rise),
      lerp(0.11 * w, 44, rise),
      0.75 * Math.sin(PI * rise) ** 2,
    );
    if (state === 'sealed' && !held) {
      hint.style.opacity = 1;
      hint.textContent = letterText(torn ? 'keepPulling' : 'pullLeft');
    }
  }
  // t travels from 0 to 1 on opening, then back towards 0 on stowing.
  function extract(t) {
    const first = origin === 'sealed';
    const leave = part(t, 0.035, 0.635),
      settle = part(t, 0.34, 0.965);
    const pocketY = -h * 0.05 + leave * (innerHeight * 0.48 + h * 0.55);
    const pocketX = w * (-0.025 + 0.057 * leave);
    const base = transform(pocketX, pocketY, -1.5 + leave * 4);
    mail.style.transform = 'none';
    back.style.transform = sachet.style.transform = base;
    back.style.opacity = sachet.style.opacity = 1 - part(t, 0.4, 0.64);
    rip.style.opacity = first ? 1 - part(t, 0.02, 0.38) : 0;
    curl.style.opacity = first ? 1 - part(t, 0, 0.18) : 0;
    curl.style.translate = -t * 97 + '% ' + -t * 96 + '%';

    // The top half and lower panel meet along their common fold at sheetY.
    const rest = state === 'reading';
    const end = rest ? -parseFloat(web.style.getPropertyValue('--shift')) : offset;
    const fit = Math.min((0.9 * w) / sw, (1.54 * h) / sh, 1);
    const scale = lerp(fit, 1, settle);
    const seam = sh * fit * 0.25 - h * 0.1;
    const sheetY = lerp(seam + h * 0.05 - h * 0.27 * part(t, 0, 0.42), end, settle);
    const sheetX = lerp(-w * 0.025, 0, settle);
    const tilt = -1.5 * (1 - settle) - 1.3 * Math.sin(PI * leave);
    const face = transform(sheetX, sheetY, tilt, scale);
    const unfold = part(t, 0.36, 0.925);
    const mouth = (pocketY - h * 0.36 - sheetY) / (sh * scale) + 0.5;
    sheet.style.setProperty('--mouth', mouth * 100 + '%');
    sheet.style.setProperty('--occlusion', 1 - part(t, 0.24, 0.48));
    pocket.style.clipPath = 'inset(' + 14 * part(t, 0, 0.115) + '% 0 0 0)';
    pocket.style.setProperty('--tension', 1 - part(t, 0.18, 0.51));
    const angle = -178 * (1 - unfold);
    sheet.style.transform = face;
    sheet.style.opacity = part(t, 0, 0.055);
    sheet.style.clipPath = unfold === 1 ? 'none' : 'inset(-28% -25% 49.92% -25%)';
    close.style.opacity = part(t, 0.84, 1);
    fold.style.opacity = unfold === 1 ? 0 : sheet.style.opacity;
    fold.style.transform = face + ' perspective(1250px) rotateX(' + angle + 'deg)';
    fold.style.setProperty('--shade', Math.sin(PI * unfold) * 0.95);
    fold.classList.toggle('reverse', angle < -90);

    // Lift the exposed corner and settle on the paper.
    const f = part(t, first ? 0.045 : 0, 1);
    const arc = Math.sin(PI * f);
    const x0 = first ? -w * 0.12 : -w * 0.025;
    const y0 = first ? -h * 0.7 - 19 : -h * 0.14;
    const x1 = sw * 0.5 - Math.min(62, sw * 0.15);
    const y1 = end - sh * 0.5 + Math.min(57, sh * 0.115, innerWidth <= 540 ? 46 : 57);
    const x = lerp(x0, x1, f) + w * 0.068 * Math.sin(PI * 2 * f) * arc;
    const y = lerp(y0, y1, f) + (first ? Math.min(120, sh * 0.21) : -25) * arc;
    const beat = Math.sin(PI * f * 2.7) ** 2 * arc;
    const contact = first ? part(t, 0.04, 0.435) * (1 - part(t, 0.64, 0.965)) : 0;
    const edgeX = sheetX + x1 * scale;
    const edgeY = sheetY - sh * 0.5 * scale + 21;
    butterfly(
      lerp(x, edgeX, contact),
      lerp(y, edgeY, contact),
      8 - 17 * contact,
      lerp(44, 36, f),
      beat,
    );
  }
  function dock(t) {
    const q = part(t, 0, 1);
    const startX = -w * 0.025;
    const angle = -1.5;
    mail.style.transform = transform(
      lerp(startX, dx, q),
      lerp(-h * 0.05, dy, q),
      lerp(angle, -4, q) + 2.4 * Math.sin(PI * q),
      lerp(1, thumbWidth / w, q),
    );
    pocket.style.clipPath = '';
    pocket.style.setProperty('--tension', 0);
    back.style.transform = sachet.style.transform = '';
    back.style.opacity = sachet.style.opacity = 1;

    const bx = 0,
      by = 36 - innerHeight / 2;
    butterfly(
      lerp(-w * 0.025, bx, q),
      lerp(-h * 0.14, by, q),
      8 * (1 - q),
      lerp(44, 23, q),
      Math.sin(PI * q) ** 2,
    );
    rip.style.opacity = 0;
    tab.style.opacity = 0;
    fold.style.opacity = sheet.style.opacity = 0;
    curl.style.opacity = 0;
    web.style.backgroundColor =
      'color-mix(in srgb,var(--ground) ' + 100 * (1 - q) + '%, transparent)';
    $('mast').style.opacity = 1 - q;
  }
  function finish() {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(rewindFrame);
    drag = null;
    mode(target);
    if (state === 'chat') {
      if (actions.reread) actions.close?.();
      else actions.complete();
      return;
    }
    measure();
    if (state === 'reading') {
      web.scrollTop = 0;
      offset = 0;
      extract(1);
      sheet.focus({ preventScroll: true });
    } else {
      for (const el of [sachet, back, rip, curl, sheet]) el.removeAttribute('style');
      pocket.removeAttribute('style');
      tear(0);
      rest();
      arrive();

      if (origin) pull.focus({ preventScroll: true });
      else web.focus({ preventScroll: true });
    }
  }
  function play(to) {
    cancelAnimationFrame(rewindFrame);
    cancelArrival();

    drag = null;
    origin = state;
    offset = state === 'reading' ? landing - web.scrollTop : 0;
    target = to;
    const start = torn,
      startLift = lift;
    if (origin === 'sealed') fold.style.opacity = sheet.style.opacity = 0;
    mode('moving');
    measure();
    if (to === 'reading') offset = landing;
    if (reduce()) return finish();
    const opening = origin === 'sealed' && to === 'reading';
    const unseal = opening ? (start === 0 ? 560 : Math.max(210, (1 - start) * 525)) : 0;
    const unfoldMs = 1280;
    const duration = opening ? unfoldMs + unseal : 1120;
    const begin = performance.now();
    skip.focus({ preventScroll: true });

    function step(now) {
      const p = clamp((now - begin) / duration);
      if (p >= 1) return finish();
      if (opening) {
        const run = p * duration;
        if (run < unseal) {
          const u = run / unseal;
          const q = start > 0 ? u * (1.45 - 0.45 * u) : ease(u);
          const v = lerp(start, 1, q);
          const release = (startLift - Math.min(0.116, start * 0.28)) * (1 - part(u, 0, 0.7));
          tear(v, release);
        } else {
          if (torn < 1) tear(1);
          extract((run - unseal) / unfoldMs);
        }
      } else if (to === 'sealed') extract(1 - p);
      else {
        const r = p;
        if (r < 0.6) {
          web.style.backgroundColor = '';
          $('mast').style.opacity = 1;
          extract(1 - r / 0.6);
        } else dock((r - 0.6) / 0.4);
      }
      frame = requestAnimationFrame(step);
    }
    step(begin);
  }
  pull.onpointerdown = (e) => {
    if (e.button || !e.isPrimary || drag) return;
    cancelAnimationFrame(rewindFrame);
    cancelArrival();
    pull.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lift, from: torn };
  };
  pull.onpointermove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag.x - e.clientX;
    if (Math.hypot(d, e.clientY - drag.y) > 5) drag.moved = true;
    if (!drag.moved) return;
    const value = drag.from + d / (w * 1.86);
    const level = Math.max(
      -0.066,
      Math.min(0.133, drag.lift + (drag.y - e.clientY) / w + 0.061 * Math.max(0, d / w)),
    );
    tear(Math.max(torn, value), level, true);
    if (value >= 0.505) play('reading');
  };
  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const held = drag.from,
      moved = drag.moved;
    drag = null;
    if (state !== 'sealed') return;
    if (e.type === 'pointerup' && (!moved || torn >= 0.26)) play('reading');
    else {
      const start = torn,
        end = torn < 0.018 ? held : torn,
        angle = lift,
        begin = performance.now();
      function settle(now) {
        const u = reduce() ? 1 : part(now - begin, 0, 240);
        tear(lerp(start, end, u), lerp(angle, Math.min(0.116, end * 0.28), u), true);
        if (u < 1) rewindFrame = requestAnimationFrame(settle);
        else tear(end);
      }
      settle(begin);
    }
  }
  pull.onpointerup = pull.onpointercancel = pull.onlostpointercapture = release;
  pull.onclick = (e) => {
    if (!e.detail && state === 'sealed') play('reading');
  };

  close.onclick = () => {
    message.textContent = '';
    play('sealed');
  };
  language.onclick = () => {
    english = !english;
    typeset();
    resize();
  };
  done.onclick = async () => {
    if (saving || state !== 'reading') return;
    saving = true;
    message.textContent = '';
    done.disabled = close.disabled = language.disabled = true;
    try {
      if (!actions.reread) await actions.confirm();
      if (!disposed) play('chat');
    } catch {
      if (disposed) return;
      saving = false;
      done.disabled = close.disabled = language.disabled = false;
      message.textContent = letterText('confirmFailed');
      actions.refresh();
    }
  };
  skip.onclick = finish;
  function resize() {
    if (disposed || state === 'chat') return;
    if (state === 'moving') return finish();
    measure();
    if (state === 'sealed') tear(torn);
    else extract(1);
  }
  prefs.addEventListener('change', resize);
  window.addEventListener('resize', resize);
  root.addEventListener('keydown', onKey);
  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state === 'reading' && !saving) close.click();
      else if (state === 'sealed') actions.close?.();
      else if (state === 'moving') finish();
    }
    if (
      state === 'sealed' &&
      /^[1-4]$/.test(event.key) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    )
      choose(stocks[Number(event.key) - 1]);
  }
  target = 'sealed';
  finish();
  document.fonts.ready.then(() => {
    if (state !== 'moving') resize();
  });

  return () => {
    disposed = true;
    unsubscribe();
    cancelArrival();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(rewindFrame);
    prefs.removeEventListener('change', resize);
    window.removeEventListener('resize', resize);
    root.removeEventListener('keydown', onKey);
    root.replaceChildren();
  };
}
