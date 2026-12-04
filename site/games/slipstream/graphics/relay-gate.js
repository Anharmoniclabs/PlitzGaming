import {Mesh} from '../../../graphics/mesh.js';

// Open center preserves the driving line. Renderer scales this fixed mesh by pad half-width.
export function makeRelayGate() {
  const mesh=new Mesh();
  for(const side of [-1,1]){
    const p=(x,y)=>[x*side,y,0];
    mesh.quad(p(.96,.08),p(1.02,.08),p(1.02,1.98),p(.96,1.98),'66ebd0',1);
    mesh.quad(p(1.02,1.98),p(.96,1.98),p(.72,2.39),p(.72,2.47),'a3fff0',1);
    mesh.quad(p(.72,2.39),p(.72,2.47),p(.42,2.47),p(.42,2.39),'a3fff0',1);
  }
  return mesh.finish();
}
