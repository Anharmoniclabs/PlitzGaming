// A distant equirectangular strip. Mirror every other half-turn to avoid a seam in non-panoramic art.
export const HORIZON_UV = .78;
export const HALF_VIEW = Math.PI;
export const VE = 1.32;
export function loadSkyImage(onReady) {
 if(typeof Image==='undefined')return;
 const image=new Image();image.decoding='async';
 image.onload=()=>onReady(image);
 image.src=new URL('../assets/meridian-sky.webp',import.meta.url).href;
}

export function paintPanorama(ctx,c,W,H,image) {
 if(!image)return;
 const yaw=Math.atan2(c.forward[0],c.forward[2]);
 const horizon=H*(.5+.5*c.lensY*c.forward[1]/Math.max(c.up[1],.2));
 const scale=H*.5*c.lensY*VE;
 const top=horizon-scale*HORIZON_UV;
 // Draw narrow strips to account for wide-angle projection and yaw wrap.
 for(let x=0;x<W;x+=8) {
   const rx=(2*(x+4)/W-1)/c.lensX;
   const v=(yaw+Math.atan(rx))/HALF_VIEW+.52;
   const cell=Math.floor(v),t=v-cell;
   const u=cell%2===0?t:1-t;
   const delta=8/W*2/c.lensX/((1+rx*rx)*HALF_VIEW);
   const sw=Math.min(image.width,Math.max(1,delta*image.width+.8));
   const sx=Math.max(0,Math.min(image.width-sw,u*image.width-sw/2));
   const width=Math.min(8,W-x)+.1;
   if(cell%2===0)ctx.drawImage(image,sx,0,sw,image.height,x,top,width,scale);
   else{
     ctx.save();ctx.translate(x+width,0);ctx.scale(-1,1);
     ctx.drawImage(image,sx,0,sw,image.height,0,top,width,scale);ctx.restore();
   }
 }
}
