// Original 4/4 synth arrangement. All layers share one sixteenth-note clock.
const ROOTS = [38, 41, 36, 43];
const MOTIF = [12, 19, 15, 22, 12, 19, 17, 15];
export function musicIntensity(speed, boost, urgent) {
  return Math.min(1, Math.max(0, speed / 120 + (boost ? .22 : 0) + (urgent ? .3 : 0)));
}
export function scoreStep(tick, intensity) {
  const beat = tick % 16;
  const root = ROOTS[Math.floor(tick / 16) % ROOTS.length];
  const notes = [];
  if (beat % 4 === 0) notes.push({voice:'kick', note:36, beats:.31});
  if (beat % 4 === 0 || (intensity >= .4 && beat % 4 === 3)) {
    notes.push({voice:'bass', note:root + (beat === 15 ? 7 : 0), beats:beat % 4 === 0 ? .65 : .19});
  }
  if (intensity >= .4 && beat % 4 === 2) notes.push({voice:'hat', note:89, beats:.10});
  if (intensity >= .72 && beat % 2 === 0) notes.push({voice:'lead', note:root + MOTIF[beat/2], beats:.31});
  return notes;
}
export class AdaptiveMusic {
  constructor(ctx, output, bpm = 124) {
    this.ctx = ctx;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0; this.bus.connect(output);
    this.beat = 60 / bpm;
    this.next = null;
    this.tick = 0;
  }
  stop() {
    if (this.next === null) return;
    this.next = null; this.tick = 0;
    this.bus.gain.setTargetAtTime(0,this.ctx.currentTime,.017);
  }
  update(playing, intensity) {
    if (!playing) { this.stop(); return; }
    const now = this.ctx.currentTime;
    if (this.next === null || this.next < now - .15) {
      this.next = now + .035; this.tick = 0;
      this.bus.gain.setTargetAtTime(.65,now,.06);
    }
    const division = this.beat / 4;
    while (this.next < now + .12) {
      for (const note of scoreStep(this.tick,intensity)) this.schedule(note,this.next);
      this.next += division; this.tick++;
    }
  }
  schedule({voice,note,beats}, when) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(), amp = ctx.createGain();
    const freq = 440 * 2 ** ((note - 69) / 12);
    const end = when + beats * this.beat;
    osc.type = {kick:'sine',bass:'triangle',lead:'triangle',hat:'square'}[voice];
    osc.frequency.setValueAtTime(voice === 'kick' ? 142 : freq,when);
    if (voice === 'kick') osc.frequency.exponentialRampToValueAtTime(44,end);
    const level = {kick:.27,bass:.16,lead:.045,hat:.012}[voice];
    amp.gain.setValueAtTime(.0001,when);
    amp.gain.linearRampToValueAtTime(level,when + .006);
    amp.gain.exponentialRampToValueAtTime(.0001,end);
    osc.connect(amp).connect(this.bus); osc.start(when); osc.stop(end+.005);
    osc.onended = () => {osc.disconnect();amp.disconnect();};
  }
}
