import { localeRuntime, subscribeLocale } from '../../../../shared/i18n';
import { t as commonText } from '../../locales/common';
import { t as letterText } from '../../locales/home-access';
import chineseLetter from './Being-Letter-15.zh.txt?raw';
import { createSeal } from './seal';

// Being-Letter-15. A single mount owns the gesture, seal, paper and all animation frames.
export function mountEnvelope(root, actions) {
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
  const renderTear = createSeal(curl);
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
    hint.textContent = letterText('pullLeft');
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

    const paragraphs = lines.map((line, index) => {
      const p = document.createElement('p');
      if (english || (index !== 1 && index !== 3)) {
        p.textContent = line;
      } else {
        // Only the paired introductions and the four questions are kept together.
        const phrases = line.split(/(?<=，)/u);
        if (index === 1) p.append(phrases.shift());
        for (const phrase of phrases) {
          const span = document.createElement('span');
          if (index === 1) span.className = 'phrase';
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
      ...signature.map((line, index) => {
        const div = document.createElement('div');

        if (index === 1 && line.includes('Being')) {
          const split = line.indexOf('Being');
          const brand = document.createElement('em');
          brand.textContent = 'Being';
          div.append(line.slice(0, split), brand, line.slice(split + 5));
        } else div.textContent = line;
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
    broken = actions.reread,
    drag,
    frame,
    relax;
  let exitRate = 0,
    relaxed = false;
  const extraction = 970;
  let w,
    h,
    sw,
    H,
    eye,
    landing,
    readY,
    fit,
    torn = 0,
    lift = 0,
    destination;
  let arrival = [];
  const [under, upperShade, cast, pageShade, slotShade, desk] =
    'under upper-shade cast page-shade slot-shade desk'.split(' ').map($);
  let grab = 0;
  let pressure = 0,
    compact = false,
    lastFold = null;
  updateLabels();
  const unsubscribe = subscribeLocale(updateLabels);
  // Both faces live on a single composited sheet. The projection is shared,
  // including when the sheet returns to the envelope.
  function measure() {
    w = mail.offsetWidth;
    h = mail.offsetHeight;
    sw = sheet.offsetWidth;
    H = sheet.offsetHeight / 2;
    compact = innerWidth < 560;
    eye = Math.max(1390, H * (compact ? 8.1 : 6.3));
    fit = Math.min((0.896 * w) / sw, (0.84 * h) / H, 1);
    // Leave room for the language switch on narrow screens and for Fold below the sheet.
    const top = innerWidth <= 740 ? 56 : 24;
    const offset = (top - 72) / 2;
    const height = Math.max(innerHeight, H * 2 + top + 72);
    landing = (height - innerHeight) / 2 + offset;
    web.style.setProperty('--reading-offset', offset + 'px');
    web.style.setProperty('--height', height + 'px');
    hinge.style.setProperty('--eye', eye + 'px');
  }
  function bend(q) {
    if (lastFold === q) return;
    lastFold = q;
    // Control the projected distance of the free edge. Easing the angle
    // instead puts the fastest part of the swing right over the text.
    const reach = 2 * q - 1,
      angle = Math.acos(reach),
      rise = Math.sin(angle);
    // A small roll about the crease catches the light near the fold.
    leaf.classList.toggle('face-up', q >= 0.5);
    leaf.style.transform = 'rotateX(' + angle + 'rad)';
    under.style.transform = 'scaleY(' + (1 + Math.max(0, reach)) * 0.5 + ')';
    upperShade.style.opacity = rise * (1 - part(q, 0.38, 0.74));
    upperShade.style.transform = 'scaleY(' + Math.max(0.04, -reach + 0.15) + ')';
    cast.style.transform = 'scaleY(' + Math.max(0.001, reach + 0.19 * rise) + ')';
    cast.style.opacity = rise * part(q, 0.36, 0.64);
    pageShade.style.opacity = 0.85 * rise;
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
          { opacity: 0, transform: pose(1, 10, -3.8, 0.99) },
          { opacity: 1, transform: mail.style.transform },
        ],
        { duration: 470, easing: 'cubic-bezier(.19,.72,.26,1)' },
      ),
    );
    arrival.push(
      hint.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 230,
        delay: 135,
        fill: 'backwards',
      }),
    );
  }

  function mode(next) {
    state = web.dataset.mode = next;
    const sealed = next === 'sealed',
      reading = next === 'reading',
      moving = next === 'moving';
    for (const id of tools) $(id).hidden = !sealed || !!actions.close;
    later.hidden = !sealed || !actions.close;
    pull.hidden = !sealed;
    close.hidden = sealed;
    if (!moving) hint.hidden = !sealed;
    skip.hidden = !moving;
    language.hidden = !reading;
    sheet.inert = !reading;
    if (!reading) web.scrollTop = 0;
    if (!moving) desk.style.opacity = 1;
  }

  function stopMotion() {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(queued);
    queued = 0;
    latest = null;
    cancelAnimationFrame(relax);
    cancelAnimationFrame(grab);
    stopArrival();
    drag = null;
  }
  function finish() {
    stopMotion();
    restoreThumbnail();

    if (target === 'chat') {
      state = 'chat';
      if (!broken || actions.reread) actions.close?.();
      else actions.complete();
      return;
    }
    if (target === 'reading') broken = true;
    mode(target);
    lining.style.opacity = pocket.style.opacity = 1;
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
    close.style.opacity = 0;
    sheet.style.transform = pose(0, H * fit - h * (first ? 0.44 : 0.57), 0, fit);
    slot(((first ? 0.08 : 0.21) * h) / (H * fit), 1);
    bend(0);
  }
  function tear(value, angle = 0, load = 0) {
    torn = clamp(value);
    lift = angle;
    const t = (pressure = reduce() ? 0 : load);
    const tug = t * part(torn, 0, 0.18);
    const r = -2.8 + 1.3 * part(torn, 0, 0.95) - tug * 0.55;
    mail.style.transform = pose(
      -w * (0.018 * ease(torn) + 0.008 * tug),
      -h * (0.05 + 0.01 * tug),
      r,
    );
    renderTear(torn, w, angle, t);
  }
  // Only the first few millimetres belong to the hand. Below that point the
  // score is intact, so a cancelled gesture can go back to a clean envelope.
  function settleGrip() {
    const from = lift,
      value = torn,
      begin = performance.now(),
      load = pressure;
    function settle(now) {
      const k = reduce() ? 0 : (1 - clamp((now - begin) / 145)) ** 3;
      tear(value * k, from * k, load * k);
      if (k > 0) relax = requestAnimationFrame(settle);
    }
    settle(begin);
  }
  function pinch(to) {
    cancelAnimationFrame(grab);
    if (reduce() || state !== 'sealed' || torn || drag) return;
    cancelAnimationFrame(relax);
    const begin = performance.now(),
      start = pressure;
    function liftEnd(now) {
      const q = clamp((now - begin) / 140);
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
      when: e.timeStamp,
      lastX: 0,
      lastTime: e.timeStamp,
      velocity: 0,
      threshold: Math.min(22, Math.max(14, w * 0.045)),
      moved: false,
    };
    tear(0, 0, Math.max(0.72, pressure));
  };
  // Detect commitment on every event, even if down, move and up are delivered
  // within the same frame. Draw the small pre-commit displacement at most once.
  let queued = 0,
    latest;
  function flushMove() {
    queued = 0;
    if (!drag || !latest) return;
    const { dx, dy } = latest;
    latest = null;
    tear(dx / (w * 1.79), dy / w, clamp(0.72 + dx / 60));
  }
  function track(e) {
    const dx = drag.x - e.clientX,
      dy = drag.y - e.clientY;
    if (Math.hypot(dx, dy) > 6) drag.moved = true;
    const left = dx > 0 && dx >= Math.abs(dy) * 0.7;
    const take = left ? Math.min(dx, drag.threshold) : 0;
    const rise = Math.max(-8, Math.min(16, dy));
    // Use recent movement, so resting a finger on the tab doesn't slow the pull.
    const dt = e.timeStamp - drag.lastTime;
    if (dt >= 6) {
      const velocity = Math.max(0, (dx - drag.lastX) / dt);
      drag.velocity = dt > 80 ? velocity : mix(drag.velocity, velocity, 0.72);
      drag.lastTime = e.timeStamp;
      drag.lastX = dx;
    }
    if (take >= drag.threshold) {
      const speed = clamp((drag.velocity || dx / Math.max(12, e.timeStamp - drag.when)) / 1.1);
      if (!reduce()) tear(take / (w * 1.79), rise / w, 1);
      open(speed);
      return;
    }
    if (reduce()) return;
    latest = { dx: take, dy: rise };
    if (!queued) queued = requestAnimationFrame(flushMove);
  }
  pull.onpointermove = (e) => {
    if (!drag) {
      if (e.pointerType === 'mouse' && state === 'sealed' && !torn) {
        const near = e.offsetX > w * 0.83 && e.offsetY < h * 0.22;
        if (near !== hovering) {
          hovering = near;
          pinch(near ? 0.8 : 0);
        }
      }
      return;
    }
    if (drag.id === e.pointerId) track(e);
  };
  function release(e) {
    if (!drag || drag.id !== e.pointerId) return;
    cancelAnimationFrame(queued);
    queued = 0;
    latest = null;
    if (e.type === 'pointerup') {
      // Accept a tap with normal hand jitter, or a short intentional nudge.
      const dx = drag.x - e.clientX,
        dy = drag.y - e.clientY;
      const nudge = dx >= 6 && dx >= Math.abs(dy) * 0.7;
      if ((!drag.moved && Math.hypot(dx, dy) <= 6) || nudge) {
        // A short flick can end before the next animation frame.
        if (nudge && !reduce())
          tear(Math.min(dx, drag.threshold) / (w * 1.79), Math.max(-8, Math.min(16, dy)) / w, 1);
        open(nudge ? clamp(drag.velocity / 1.1) : 0);
        return;
      }
    }
    drag = null;
    settleGrip();
  }
  pull.onpointerup = pull.onpointercancel = pull.onlostpointercapture = release;
  pull.onclick = (e) => {
    if (!e.detail && state === 'sealed') open();
  };
  // The fold line is the origin for both sides. Draw the cover on top until
  // its free edge has cleared the pocket, then let the lower panel turn toward us.
  function spread(t, initial = false) {
    // Travel is sized to the object rather than to the viewport. By the
    // time the hinge opens the mouth of the envelope is below the crease.
    const out = part(t, 0, 0.75),
      liftOut = part(t, 0, 0.42),
      center = part(t, 0.31, 0.975);
    const swing = clamp((t - 0.35) / 0.65);
    // Flatten the angular velocity at both ends of the hinge. The middle
    // section stays close to a constant speed in screen space.
    const fold = ease(swing - 0.055 * Math.sin(2 * PI * swing));
    const seated = H * fit - h * (initial ? 0.44 : 0.57);
    const end = state === 'reading' ? 0 : readY;
    // While closed, the sheet is pivoted on its lower edge. Lift that edge
    // first, so it never follows the pocket downward before the fold opens.
    const startY = -h * 0.05 + seated;
    const clearY = Math.min(startY - 0.105 * h, 0.07 * h);
    const sheetY = mix(startY, clearY, liftOut);
    const y = mix(sheetY, end, center);
    const r = -1.5 * (1 - center) - 0.54 * Math.sin(liftOut * PI);
    // Keep the finite perspective bulge of the lifted edge inside the
    // screen, especially on narrow devices. No additional layout reads.
    const bulge = 4 * fold * (1 - fold);
    const k = mix(fit, 1, part(t, 0.27, 0.985)) * (1 - (compact ? 0.085 : 0.03) * bulge);
    // Brief reaction as the last bridge releases. No rebound on reread.
    const free = initial ? 1 - part(t, 0, 0.15) : 0;
    const pocketY = h * (-0.05 - 0.01 * free + out * 1.62);
    const base = pose(
      w * (-0.018 + 0.043 * out - 0.008 * free),
      pocketY,
      -1.5 + out * 3.3 - 0.55 * free,
    );
    mail.style.transform = 'none';
    lining.style.transform = pocket.style.transform = base;
    lining.style.opacity = pocket.style.opacity = 1 - part(t, 0.38, 0.68);
    const under = 1 - part(t, 0, 0.32);
    const tilt = 0.55 * free;
    const dx =
      mix(-w * 0.018, 0, part(t, 0, 0.64)) + under * Math.sin(((1.5 + tilt) * PI) / 180) * seated;
    sheet.style.transform = pose(dx - 0.008 * w * free, y - 0.01 * h * free, r - 0.55 * free, k);
    slot(1 + (pocketY - 0.36 * h - y) / (H * k), 1 - part(t, 0.22, 0.35));
    if (initial && t < 0.235) {
      // The torn end relaxes over the first half of the flight. Once
      // flattened, the canvas can travel as a composited layer.
      const u = t / 0.235;
      const release = part(u, 0, 0.58);
      if (release < 1 || !relaxed) {
        renderTear(1, w, lift, 1, release);
        relaxed = release === 1;
      }
      const travel = exitRate * u * (1 - 0.19 * u);
      curl.style.opacity = 1 - part(u, 0.18, 1);
      curl.style.transform = pose(
        -w * (0.026 + travel),
        h * (-0.06 - 0.023 * u + 0.18 * u * u),
        -2.05 - 3.1 * u * u,
      );
    } else curl.style.opacity = 0;
    close.style.opacity = part(t, 0.89, 1);
    bend(fold);
  }
  function parked() {
    lining.style.opacity = pocket.style.opacity = 1;
    lining.style.transform = pocket.style.transform = '';
    curl.style.transform = '';
    seat(!broken);
    curl.style.opacity = broken ? 0 : 1;
    if (!broken) renderTear(0, w);
  }

  let thumbnail;
  function restoreThumbnail() {
    if (thumbnail) thumbnail.style.removeProperty('visibility');
    thumbnail = null;
  }
  // Read geometry only from the active chat. A virtualized row can be outside the window.
  function findThumbnail() {
    const chat = document.getElementById('chat-view');
    const frame = chat?.querySelector(':scope > iframe');
    const row = (frame ? frame.contentDocument : chat)?.querySelector('[data-letter-thumbnail]');
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const offset = frame?.getBoundingClientRect();
    const x = rect.left + rect.width / 2 + (offset?.left ?? 0);
    const y = rect.top + rect.height / 2 + (offset?.top ?? 0);
    const bounds = chat.getBoundingClientRect();
    if (!rect.width || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom)
      return;
    thumbnail = row;
    row.style.visibility = 'hidden';
    return { x: x - innerWidth / 2, y: y - innerHeight / 2, width: rect.width };
  }
  function dock(q) {
    // The first deferral creates the row as the animation starts. Web delivers it via postMessage.
    if (!destination && actions.close && (target === 'reading' || q < 0.18))
      destination = findThumbnail();
    const { x, y, width } = destination ?? {
      x: 0,
      y: -innerHeight * 0.32,
      width: Math.min(128, w * 0.42),
    };

    const fraction = part(q, 0, 1);
    const fromX = broken ? -w * 0.018 : 0;
    const fromR = broken ? -1.5 : -2.8;
    mail.style.transform = pose(
      mix(fromX, x, fraction) + 0.02 * w * Math.sin(fraction * PI),
      mix(-h * 0.05, y, fraction),
      mix(fromR, -4, fraction) + 1.7 * Math.sin(fraction * PI),
      mix(1, width / w, fraction),
    );
    if (actions.close) desk.style.opacity = 1 - part(q, 0.06, 0.91);
  }

  function prepare(to) {
    stopMotion();
    destination = undefined;
    const from = state;
    if (to === 'chat') {
      if (from === 'sealed') torn = lift = pressure = 0;
      actions.prepareArchive(!broken);
    }
    target = to;
    readY = from === 'reading' ? landing - web.scrollTop : 0;
    mode('moving');
    measure();
    if (to === 'reading') readY = landing;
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
  function open(speed = 0) {
    if (state === 'sealed' && !prepare('reading')) return;
    relaxed = false;
    seat(true);
    const start = torn,
      angle = lift,
      startingLoad = pressure;
    // The start tangent comes from the hand. The free strip leaves at the same
    // speed it had at the last cut, as the pocket begins to drop away.
    const duration = start ? 432 - speed * 84 : 456;
    const initial = start ? 0.14 + speed * 0.57 : 0;
    const exit = 0.71 + speed * 0.13;
    exitRate = (exit * (1 - start) * extraction * 0.235) / duration;
    const total = duration + extraction;
    run(total, (fraction) => {
      const time = fraction * total;
      if (!broken) {
        // Cubic Hermite distance: follow the finger, gather momentum,
        // then ease through the last cut without stopping there.
        const q = clamp(time / duration);
        const travel = ease(q) + q * (1 - q) * (initial * (1 - q) - exit * q);
        const t = mix(start, 1, travel);
        const rise = 0.036 + 0.049 * Math.sin(PI * t) + 0.024 * t;
        const grip = mix(startingLoad, 1, part(q, 0, 0.24));
        tear(t, mix(angle, rise, part(q, 0, 0.22)), grip);
        if (q < 1) return;
        broken = true;
      }
      // A frame landing past the tear continues straight into extraction.
      spread(clamp((time - duration) / extraction), true);
    });
  }
  function leave() {
    const from = state;
    if (!prepare('chat')) return;
    if (from === 'reading') {
      run(
        695,
        (u) => spread(1 - u),
        () => {
          parked();
          run(415, dock);
        },
      );
    } else {
      parked();
      run(455, dock);
    }
  }

  function reopen() {
    if (!prepare('reading')) return;
    parked();
    run(
      415,
      (q) => dock(1 - q),
      () => (broken ? run(850, spread) : open()),
    );
  }
  later.onclick = () => {
    if (state === 'sealed' && actions.close) leave();
  };
  async function putAway() {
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
  }

  close.onclick = putAway;
  const outside = (e) => e.target === web || e.target === stage || e.target === mail;
  let pressedOutside = false;
  web.onpointerdown = (e) => {
    pressedOutside = state === 'reading' && e.button === 0 && outside(e);
  };
  web.onclick = (e) => {
    if (pressedOutside && state === 'reading' && outside(e) && !window.getSelection()?.toString())
      void putAway();
    pressedOutside = false;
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
    if (event.repeat || event.isComposing) return;
    if (state === 'sealed' && event.target === web && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      open();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();

    if (saving && state === 'reading') return;
    if (state === 'moving') finish();
    else if (state === 'reading') void putAway();
    else if (state === 'sealed' && actions.close) leave();
  }

  prefs.addEventListener('change', resize);
  window.addEventListener('resize', resize);
  root.addEventListener('keydown', onKey);
  if (actions.fromArchive || actions.reread) {
    hint.hidden = true;
    reopen();
  } else finish();
  document.fonts.ready.then(() => {
    if (!disposed && state !== 'moving') resize();
  });
  return () => {
    disposed = true;
    unsubscribe();
    restoreThumbnail();
    stopMotion();
    prefs.removeEventListener('change', resize);
    window.removeEventListener('resize', resize);
    root.removeEventListener('keydown', onKey);
    root.replaceChildren();
  };
}
