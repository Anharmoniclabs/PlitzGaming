const $ = id => document.getElementById(id);
const side = 16;
const statuses = ['Route found','Outside map','Endpoint blocked','No route','Budget exhausted'];
const tiles = [];
let api, start = 2 * side, goal = start + side - 1, current = start;

function focusTile(index) {
  tiles[current].tabIndex = -1;
  current = index;
  tiles[current].tabIndex = 0;
  tiles[current].focus();
}
function refresh() {
  const budget = Number($('budget').value);
  $('budget-value').textContent = budget + (budget === 1 ? ' cell' : ' cells');
  const status = api.pg_nav_plan(start,goal,budget);
  const grid = new Uint8Array(api.memory.buffer,api.pg_nav_tiles(),side * side);
  const len = api.pg_nav_len();
  const path = new Uint16Array(api.memory.buffer,api.pg_nav_path(),len);
  const counts = api.pg_nav_expanded();
  $('line').setAttribute('d',Array.from(path,(cell,i) => (i ? 'L' : 'M') + (cell % side + .5) + ' ' + (Math.floor(cell / side) + .5)).join(' '));
  for (let i = 0; i < grid.length; i++) {
    const el = tiles[i];
    const type = ['street','building','closure'][grid[i]];
    el.dataset.type = type;
    if (i === start || i === goal) el.dataset.mark = i === goal ? 'G' : 'S';
    else delete el.dataset.mark;
    el.setAttribute('aria-label','Column ' + (i % side + 1) + ', row ' + (Math.floor(i / side) + 1) + ', ' + type + (i === start ? ', start' : '') + (i === goal ? ', goal' : ''));
  }
  $('status').textContent = statuses[status] || 'Planner unavailable';
  $('stats').textContent = (status === 0 ? (len - 1) + ' steps · ' : '') + counts + ' cells explored';
}
function edit(cell) {
  const mode = document.querySelector('[name="mode"]:checked').value;
  if (mode === 'start') start = cell;
  else if (mode === 'goal') goal = cell;
  else api.pg_nav_toggle(cell);
  refresh();
}
async function init() {
  const response = await fetch(new URL('../../../engine.wasm',import.meta.url));
  if (!response.ok) throw Error('Module unavailable');
  api = (await WebAssembly.instantiate(await response.arrayBuffer(),{})).instance.exports;
  api.pg_nav_reset(8173);
  for (let i = 0; i < side * side; i++) {
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.tabIndex = i === current ? 0 : -1;
    tile.type = 'button';
    tile.addEventListener('click',() => { focusTile(i); edit(i); });
    tile.addEventListener('keydown',e => {
      const x = i % side, z = Math.floor(i / side);
      const candidate = {ArrowLeft:z * side + Math.max(0,x-1),ArrowRight:z * side + Math.min(side-1,x+1),ArrowUp:Math.max(0,z-1) * side + x,ArrowDown:Math.min(side-1,z+1) * side + x}[e.key];
      if (candidate !== undefined) { e.preventDefault(); focusTile(candidate); }
    });
    $('tiles').append(tile); tiles.push(tile);
  }
  $('budget').addEventListener('input',refresh);
  $('reset').addEventListener('click',() => {
    api.pg_nav_reset(8173);start=2*side;goal=start+side-1;
    $('budget').value=256;document.querySelector('[value="close"]').checked=true;
    refresh();
  });
  $('tools').disabled=false;
  refresh();
}
init().catch(error => { console.error(error); $('status').textContent='Could not load the planner. Reload to retry.'; });
