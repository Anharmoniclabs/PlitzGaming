const DRIVING = new Set(['KeyW','KeyS','KeyA','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight']);
export class RaceInput {
  constructor(touchPad, active, shortcut) {
    this.keys = new Set();
    this.touches = new Map();
    this.padPause = false;
    this.active = active;
    this.shortcut = shortcut;
    this.touchPad = touchPad;
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (active() && DRIVING.has(e.code)) {
        e.preventDefault();
        this.keys.add(e.code);
      } else if (!e.repeat && shortcut(e.code, e.target)) {
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    for (const el of touchPad.querySelectorAll('[data-input]')) {
      el.addEventListener('pointerdown', e => {
        if (!active()) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        this.touches.set(e.pointerId, el.dataset.input);
        el.dataset.held = 'true';
      });
      const release = e => {
        this.touches.delete(e.pointerId);
        el.dataset.held = String([...this.touches.values()].includes(el.dataset.input));
      };
      el.addEventListener('lostpointercapture', release);
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
    }
    window.addEventListener('blur', () => this.clear());
  }
  clear() {
    this.keys.clear(); this.touches.clear();
    for (const el of this.touchPad.querySelectorAll('[data-held]')) el.dataset.held = 'false';
  }
  poll() {
    let pad;
    try { pad = [...(navigator.getGamepads?.() || [])].find(g => g?.connected && g.mapping === 'standard'); } catch {}
    const start = !!pad?.buttons[9]?.pressed;
    if (start && !this.padPause) this.shortcut('GamepadStart', null);
    this.padPause = start;
    const key = (...codes) => codes.some(c => this.keys.has(c));
    const pressed = new Set(this.touches.values());
    const axis = pad?.axes[0] || 0;
    const analog = Math.abs(axis) > .12 ? Math.sign(axis) * (Math.abs(axis) - .12) / .88 : 0;
    const right = key('KeyD','ArrowRight') || pressed.has('right');
    const left = key('KeyA','ArrowLeft') || pressed.has('left');
    return {
      throttle: Math.max(Number(key('KeyW','ArrowUp') || pressed.has('gas')), pad?.buttons[7]?.value || 0),
      steer: left || right ? Number(right) - Number(left) : analog,
      brake: Math.max(Number(key('KeyS','ArrowDown') || pressed.has('brake')), pad?.buttons[6]?.value || 0),
      boost: key('Space','ShiftLeft','ShiftRight') || pressed.has('boost') || !!pad?.buttons[0]?.pressed
    };
  }
}
