// Being-SVG-Transparent handoff. Its interactive sprite differs from the standalone loop.
import sprite from '../assets/orb/being-avatar.svg?raw';

if (typeof customElements !== 'undefined' && !customElements.get('being-avatar')) {
  let template;
  function avatarTemplate() {
    if (template) return template;
    template = document.createElement('template');
    template.innerHTML =
      `<style>
    :host{display:inline-block;width:72px;height:72px;vertical-align:middle;position:relative}
    svg{width:100%;height:100%;display:block;pointer-events:none}
    svg.watching #ber-spread > :not(#ber-wings){display:none}
    </style>` + sprite;
    return template;
  }
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = (x, l = 0, h = 1) => {
    const v = clamp((x - l) / (h - l));
    return v * v * (3 - 2 * v);
  };
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  class BeingAvatar extends HTMLElement {
    static get observedAttributes() {
      return ['loading'];
    }
    constructor() {
      super();
      const root = this.attachShadow({ mode: 'open' });
      root.append(avatarTemplate().content.cloneNode(true));
      this.svg = root.querySelector('svg');
      this.svg.setAttribute('aria-hidden', 'true');
      this.motion = root.querySelector('#ber-movement');
      this.spread = root.querySelector('#ber-spread');
      this.logo = root.querySelector('#ber-emblem');
      this.wings = [...root.querySelectorAll('#ber-wings path')].filter((path) =>
        /ber-(?:high|low)/.test(path.getAttribute('fill') || ''),
      );
      this.mode = 'idle';
      this.pressure = 0;
      this.frame = 0;
      this.x = this.y = this.tx = this.ty = 0;
      this.tick = this.tick.bind(this);
      this.preference = () => {
        this.reset();
        if (this.loading) this.start();
      };
      this.addEventListener('pointermove', (e) => this.follow(e));
      this.addEventListener('pointerenter', (e) => this.follow(e));
      for (const name of ['pointerleave', 'pointercancel'])
        this.addEventListener(name, () => this.leave());
    }
    get loading() {
      return this.hasAttribute('loading');
    }
    set loading(v) {
      this.toggleAttribute('loading', !!v);
    }
    get reduced() {
      return motionPreference.matches;
    }
    connectedCallback() {
      motionPreference.addEventListener('change', this.preference);
      this.reset();
      if (this.loading) this.start();
    }
    disconnectedCallback() {
      motionPreference.removeEventListener('change', this.preference);
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.svg.pauseAnimations();
    }
    attributeChangedCallback(_name, old, value) {
      if (!this.isConnected || old === value) return;
      if (value === null) this.finish();
      else this.start();
    }
    blend(p) {
      this.pressure = p;
      const fold = ease(p, 0.02, 0.725);
      this.spread.setAttribute(
        'transform',
        'scale(' +
          (0.62 + 0.38 * ease(p, 0.21, 1) + 0.022 * Math.sin(ease(p, 0.48, 0.97) * Math.PI)) +
          ')',
      );
      this.logo.setAttribute('transform', 'scale(' + (1 - 0.48 * fold) + ')');
      this.motion.setAttribute('opacity', ease(p, 0.235, 0.595));
      this.logo.setAttribute('opacity', 1 - ease(p, 0.48, 0.808));
      this.logo.setAttribute('stroke-width', 239 * fold);
    }
    clearPose() {
      this.svg.classList.remove('watching');
      this.motion.removeAttribute('transform');
      this.wings.forEach((n) => n.removeAttribute('transform'));
      this.x = this.y = this.tx = this.ty = 0;
    }
    reset() {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.svg.pauseAnimations();
      this.svg.setCurrentTime(0);
      this.clearPose();
      this.blend(0);
      this.mode = 'idle';
      this.removeAttribute('aria-busy');
    }
    follow(event) {
      if (
        this.reduced ||
        this.loading ||
        event.pointerType === 'touch' ||
        !['idle', 'hover', 'leaving'].includes(this.mode)
      )
        return;
      const b = this.getBoundingClientRect();
      if (!b.width || !b.height) return;
      this.tx = clamp((2 * (event.clientX - b.left)) / b.width - 1, -1, 1);
      this.ty = clamp((2 * (event.clientY - b.top)) / b.height - 1, -1, 1);
      if (this.mode !== 'hover') {
        this.svg.pauseAnimations();
        this.svg.setCurrentTime(0);
        this.svg.classList.add('watching');
        this.enter('hover');
      } else this.wake();
    }
    leave() {
      if (this.mode !== 'hover') return;
      this.tx = this.ty = 0;
      this.enter('leaving');
    }
    pose(dt, elapsed) {
      const k = 1 - Math.exp(-dt / 85);
      this.x += (this.tx - this.x) * k;
      this.y += (this.ty - this.y) * k;
      const d = Math.hypot(this.tx - this.x, this.ty - this.y);
      const lift = this.mode === 'hover' ? Math.sin(Math.PI * clamp(elapsed / 435)) ** 2 : 0;
      const fold = Math.min(0.183, 0.165 * lift + 0.044 * d);
      for (let i = 0; i < this.wings.length; i++) {
        const sign = i % 2 === 0 ? -1 : 1;
        const f = fold * (i < 2 ? 0.68 : 1);
        this.wings[i].setAttribute(
          'transform',
          `rotate(${sign * f * 15}) scale(${1 - f + sign * 0.026 * this.x} 1)`,
        );
      }
      this.motion.setAttribute(
        'transform',
        `translate(${106 * this.x} ${102 * this.y - lift * 26}) rotate(${this.x * 5.5 + this.y * 1.4}) scale(${0.946 + 0.019 * lift})`,
      );
      return d;
    }
    start() {
      if (this.reduced) {
        this.reset();
        return;
      }
      this.setAttribute('aria-busy', 'true');
      if (this.mode === 'hover' || this.mode === 'leaving') {
        this.tx = this.ty = 0;
        this.enter('align');
        return;
      }
      this.beginCycle();
    }
    beginCycle() {
      this.clearPose();
      this.svg.setCurrentTime(0);
      this.svg.unpauseAnimations();
      this.enter('running');
    }
    finish() {
      if (this.mode === 'align') {
        this.enter('leaving');
        return;
      }
      if (this.mode !== 'running') return;
      const t = this.svg.getCurrentTime() % 9.2;
      // Preserve the two pushes if the film is already stretching.
      if (t >= 7.48 && t < 8.54) this.enter('breach');
      else this.enter('settling');
    }
    enter(mode) {
      this.mode = mode;
      this.origin = this.pressure;
      this.since = performance.now();
      this.wake();
    }
    wake() {
      if (this.frame) return;
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
    tick(now) {
      this.frame = 0;
      const dt = clamp(now - this.last, 0, 64),
        elapsed = Math.max(0, now - this.since);
      this.last = now;
      let more = true;
      if (this.mode === 'hover' || this.mode === 'leaving' || this.mode === 'align') {
        const on = this.mode !== 'leaving';
        const duration = this.mode === 'align' ? 140 : on ? 295 : 320;
        this.blend(this.origin + ((on ? 1 : 0) - this.origin) * ease(elapsed / duration));
        const d = this.pose(dt, elapsed);
        if (this.mode === 'align' && elapsed >= duration) this.beginCycle();
        else if (!on && elapsed >= duration) {
          this.reset();
          return;
        } else if (this.mode === 'hover' && elapsed > 450 && d < 0.002) more = false;
      } else if (this.mode === 'running') {
        const t = this.svg.getCurrentTime();
        this.blend(this.origin + (1 - this.origin) * ease(t, 0.016, 0.276));
        // SVG runs the loop itself once the initial blend is complete.
        if (t > 0.38) more = false;
      } else if (this.mode === 'breach') {
        if (elapsed >= 1100 || this.svg.getCurrentTime() % 9.2 >= 8.54) this.enter('settling');
      } else if (this.mode === 'settling') {
        const u = ease(elapsed / 360);
        this.blend(this.origin * (1 - u));
        if (u >= 1) {
          this.reset();
          return;
        }
      } else more = false;
      if (more && !this.frame) this.frame = requestAnimationFrame(this.tick);
    }
  }
  customElements.define('being-avatar', BeingAvatar);
}
