import {Mesh} from '../../../graphics/mesh.js';

// Enter close detail at 92 m and leave it at 112 m; hovering near a threshold
// never forces both representations to be submitted or switches detail each tick.
export function rivalDetail(distance, previous) {
  if (distance < -28 || distance > 390) return 'culled';
  const threshold = previous === 'lights' ? 92 : previous === 'full' ? 112 : 102;
  return distance > threshold ? 'lights' : 'full';
}

export function makeRivalLights() {
  const m = new Mesh();
  const rear = -2.2;
  m.tri([-1.9,-.05,rear],[0,.55,.6],[1.9,-.05,rear],'334051');
  for (const side of [-1,1]) {
    const x=side*1.12;
    m.quad([x-.44,-.12,rear-.04],[x+.44,-.12,rear-.04],
      [x+.39,.20,rear-.04],[x-.39,.20,rear-.04],'a5efff',1);
  }
  m.quad([-.48,.04,rear-.05],[.48,.04,rear-.05],
    [.42,.18,rear-.05],[-.42,.18,rear-.05],'ff735c',1);
  return m.finish();
}
