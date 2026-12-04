import { AdaptiveMusic, musicIntensity } from './music.js';

// The engine owns motion and impacts. The audio graph follows its committed snapshot.
export class RaceAudio {
  constructor() {
    this.enabled = false;
    this.musicEnabled = true;
    this.context = null;
  }
  async toggle() {
    if (this.enabled) {
      this.enabled = false;
      this.score?.stop();
      if (this.context) this.master.gain.setTargetAtTime(0, this.context.currentTime, .03);
      return false;
    }
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error('Audio playback is unavailable.');
    if (!this.context) {
      const ctx = new Context();
      this.context = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(ctx.destination);
      this.score = new AdaptiveMusic(ctx,this.master);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 370;
      this.motor = ctx.createOscillator();
      this.motor.type = 'sawtooth';
      this.motor.frequency.value = 46;
      this.gain = ctx.createGain();
      this.gain.gain.value = 0;
      this.motor.connect(filter).connect(this.gain).connect(this.master);
      this.motor.start();
      this.rivals = Array.from({length: 4}, (_,i) => {
        const oscillator = ctx.createOscillator();
        oscillator.type = 'triangle';
        oscillator.frequency.value = 47 + i * 5;
        const volume = ctx.createGain();
        volume.gain.value = 0;
        const pan = ctx.createStereoPanner?.();
        oscillator.connect(volume);
        if (pan) volume.connect(pan).connect(this.master);
        else volume.connect(this.master);
        oscillator.start();
        return {oscillator,volume,pan};
      });
    }
    await this.context.resume();
    this.enabled = true;
    this.master.gain.setTargetAtTime(.55, this.context.currentTime, .05);
    return true;
  }
  update(snapshot, racing, throttle, boosting = false, urgent = false) {
    if (!this.enabled) return;
    const t = this.context.currentTime;
    this.score.update(this.musicEnabled && racing,musicIntensity(snapshot.speed,boosting,urgent));
    this.motor.frequency.setTargetAtTime(33 + snapshot.speed * 1.3 + 8 * throttle, t, .09);
    this.gain.gain.setTargetAtTime(racing ? .024 + Math.min(.055, snapshot.speed * .00045) : 0, t, .07);
    for (let i = 0; i < this.rivals.length; i++) {
      const voice = this.rivals[i];
      const rival = snapshot.opponents[i];
      if (!racing || !rival) {
        voice.volume.gain.setTargetAtTime(0,t,.06);
        continue;
      }
      const forward = ((rival.s - snapshot.s + 5400) % 3600) - 1800;
      const across = rival.lateral - snapshot.lateral;
      const range = Math.hypot(forward,across);
      const proximity = Math.max(0, 1 - range / 75);
      const relativeSpeed = (rival.speed - snapshot.speed) * Math.sign(forward);
      const doppler = 1 - Math.min(.16,Math.max(-.16,relativeSpeed / 343));
      voice.oscillator.frequency.setTargetAtTime((48 + i * 4 + rival.speed * .62) * doppler,t,.1);
      voice.volume.gain.setTargetAtTime(.066 * proximity * proximity,t,.08);
      voice.pan?.pan.setTargetAtTime(Math.max(-1,Math.min(1,across / Math.max(4,range * .55))),t,.08);
    }
  }
  cue(kind) {
    if (!this.enabled) return;
    const ctx = this.context;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    const impact = kind === 'impact';
    const finish = kind === 'finish';
    const end = impact ? .16 : finish ? .5 : .14;
    const hz = { count: 420, go: 780, impact: 99, lap: 670, boost: 230, recharge: 940, finish: 520 }[kind] || 440;
    osc.type = impact ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(hz, t);
    osc.frequency.exponentialRampToValueAtTime(impact ? 34 : finish ? 1040 : hz * 1.08, t + end);
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(impact ? .28 : .16, t + .01);
    amp.gain.exponentialRampToValueAtTime(.001, t + end);
    osc.connect(amp).connect(this.master);
    osc.start(t);
    osc.stop(t + end + .01);
    osc.onended = () => { osc.disconnect(); amp.disconnect(); };
  }
}
