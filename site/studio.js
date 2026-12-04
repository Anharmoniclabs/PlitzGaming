import {
  MAX_OBJECTS, MAX_PROJECTS, OBJECT_TYPES, createProject, makeObject,
  validateProject, validateProjectStore,
} from './studio-model.js';
import { createPlaytestState, stepPlaytest } from './studio-playtest.js';
import { createEngine } from './engine.js';
import { readProp } from './graphics/prop-mesh.js';
import { STRIDE } from './graphics/mesh.js';

const STORAGE_KEY = 'plitz.studio.projects.v1';
const MAX_FILE_BYTES = 1_000_000;
const MAX_MESH_BYTES = 192 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024;
const glyphs = {
  camera: '▣', light: '☼', player: '⚑', cube: '◧', sphere: '●', tree: '♣',
  building: '▥', rig: '⌁', mesh: '⬡', image: '▧',
};
const byId = id => document.getElementById(id);
const canvas = byId('scene-canvas');
const context = canvas.getContext('2d');
const state = {
  projects: [],
  project: null,
  selected: null,
  view: 'scene',
  tool: 'select',
  zoom: 1,
  panX: 0,
  panY: 0,
  drag: null,
  play: null,
  meshes: new Map(),
  images: new Map(),
  animation: {
    engine: null,
    loading: null,
    error: null,
    pose: [0, 0, 0.42, 0, 0.82, 0],
    time: 0,
    blend: 1,
    playing: false,
    lastTime: 0,
    frame: 0,
  },
  dirty: true,
};

function message(text, error = false) {
  const status = byId('status-message');
  status.textContent = text;
  status.dataset.error = String(error);
}

function activeObject() {
  return state.project?.objects.find(object => object.id === state.selected) ?? null;
}

function setDirty() {
  state.dirty = true;
  const indicator = byId('save-indicator');
  indicator.textContent = 'Unsaved changes';
  indicator.dataset.dirty = 'true';
  indicator.dataset.error = 'false';
}

function refreshProjectControls() {
  const picker = byId('project-switch');
  const currentId = state.project?.id;
  picker.replaceChildren(...state.projects.map(project => new Option(project.name, project.id)));
  if (currentId) picker.value = currentId;
  byId('export-project').disabled = !state.project;
}

function refreshObjectList() {
  const list = byId('object-list');
  if (!state.project) return;
  list.replaceChildren(...state.project.objects.map(object => {
    const item = document.createElement('li');
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'object-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(object.id === state.selected));
    row.classList.toggle('is-hidden', !object.visible);
    row.style.setProperty('--glyph', object.color);
    const icon = document.createElement('span');
    icon.className = 'object-glyph';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = glyphs[object.type];
    const name = document.createElement('span');
    name.className = 'object-row-name';
    name.textContent = object.name;
    row.append(icon, name);
    row.addEventListener('click', () => selectObject(object.id));
    item.append(row);
    return item;
  }));
  byId('object-count').textContent = String(state.project.objects.length);
}

function refreshAnimationControls() {
  const animation = state.animation;
  const ready = Boolean(animation.engine);
  const locked = Boolean(state.play);
  const play = byId('animation-play');
  play.disabled = !ready || locked;
  play.textContent = animation.playing ? 'Ⅱ Pause preview' : '▶ Play preview';
  byId('animation-time').disabled = !ready || locked;
  byId('animation-blend').disabled = !ready || locked;
  byId('animation-time').value = animation.time.toFixed(2);
  byId('animation-blend').value = animation.blend.toFixed(2);
  byId('animation-time-label').textContent = `${animation.time.toFixed(2)} s`;
  byId('animation-blend-label').textContent = `${Math.round(animation.blend * 100)}%`;
  byId('animation-status').textContent = animation.error
    ? `Animation preview unavailable: ${animation.error.message}`
    : ready ? 'Using the existing Rust/WASM rig sampler.'
      : animation.loading ? 'Loading the existing Rust/WASM rig sampler…'
        : 'Loads the existing WASM animation sampler.';
}

function loadAnimationEngine() {
  const animation = state.animation;
  if (animation.engine || animation.loading || animation.error) return animation.loading;
  animation.loading = createEngine({ storage: null }).then(engine => {
    if (typeof engine.rigPose !== 'function') throw new Error('This engine build has no rig sampler.');
    animation.engine = engine;
    animation.loading = null;
    sampleAnimation();
    refreshAnimationControls();
    return engine;
  }).catch(error => {
    animation.loading = null;
    animation.engine = null;
    animation.error = error;
    animation.playing = false;
    refreshAnimationControls();
    message(`Animation preview unavailable: ${error.message}`, true);
    return null;
  });
  refreshAnimationControls();
  return animation.loading;
}

function sampleAnimation() {
  const animation = state.animation;
  if (!animation.engine) return false;
  try {
    const pose = animation.engine.rigPose(animation.time, animation.blend);
    if (pose.length !== 6 || !Array.from(pose).every(Number.isFinite)) {
      throw new Error('The rig sampler returned an invalid pose.');
    }
    animation.pose = Array.from(pose);
  } catch (error) {
    animation.engine = null;
    animation.playing = false;
    animation.error = error;
    cancelAnimationFrame(animation.frame);
    refreshAnimationControls();
    message(`Animation preview stopped: ${error.message}`, true);
    return false;
  }
  refreshAnimationControls();
  render();
  return true;
}

function animationFrame(time) {
  const animation = state.animation;
  if (!animation.playing) return;
  const delta = Math.min(0.05, Math.max(0, (time - animation.lastTime) / 1000));
  animation.lastTime = time;
  animation.time = (animation.time + delta) % 2;
  if (!sampleAnimation()) return;
  animation.frame = requestAnimationFrame(animationFrame);
}

function toggleAnimationPreview() {
  const animation = state.animation;
  if (animation.playing) {
    animation.playing = false;
    cancelAnimationFrame(animation.frame);
    refreshAnimationControls();
    return;
  }
  if (!animation.engine) {
    loadAnimationEngine();
    return;
  }
  animation.playing = true;
  animation.lastTime = performance.now();
  refreshAnimationControls();
  animation.frame = requestAnimationFrame(animationFrame);
}

function decodeBase64(value) {
  const decoded = atob(value);
  return Uint8Array.from(decoded, character => character.charCodeAt(0));
}

function encodeBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function meshBounds(vertices) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += STRIDE) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], vertices[i + axis]);
      max[axis] = Math.max(max[axis], vertices[i + axis]);
    }
  }
  return max.map((value, axis) => value - min[axis]);
}

function refreshProjectAssets() {
  state.meshes.clear();
  state.images.clear();
  for (const object of state.project?.objects ?? []) {
    if (object.type === 'mesh') {
      const vertices = readProp(decodeBase64(object.asset.data));
      state.meshes.set(object.id, { vertices, bounds: meshBounds(vertices) });
    } else if (object.type === 'image') {
      const image = new Image();
      image.onload = render;
      image.onerror = () => {
        if (state.project?.objects.some(item => item.id === object.id && item.asset === object.asset)) {
          message(`Could not decode image asset “${object.name}”.`, true);
        }
      };
      image.src = `data:${object.asset.mime};base64,${object.asset.data}`;
      state.images.set(object.id, image);
    }
  }
}

function refreshInspector() {
  const object = activeObject();
  byId('empty-inspector').hidden = Boolean(object);
  byId('inspector-form').hidden = !object;
  if (!object) return;
  byId('inspect-glyph').textContent = glyphs[object.type];
  byId('inspect-glyph').style.setProperty('--glyph', object.color);
  byId('object-name').value = object.name;
  byId('object-type').textContent = OBJECT_TYPES[object.type].label;
  byId('object-color').value = object.color;
  byId('object-visible').checked = object.visible;
  const dimensions = {
    camera: [0.3, 0.3, 0.3],
    light: [0.4, 0.4, 0.4],
    player: [0.5, 1.7, 0.5],
    cube: [0.92, 1.05, 0.92],
    sphere: [1, 1, 1],
    tree: [0.8, 2, 0.8],
    building: [1.24, 2, 1.24],
    rig: [0.82, 0.82, 0.05],
    mesh: state.meshes.get(object.id)?.bounds ?? [1, 1, 1],
    image: [2, 0.02, 2],
  }[object.type].map((size, axis) => size * object.scale[axis]);
  byId('asset-detail-type').textContent = ({
    player: 'Scene spawn marker',
    rig: 'Built-in two-joint planar WASM rig',
    mesh: 'Imported static PM01 mesh',
    image: 'Imported image-texture plane',
  })[object.type] ?? `Built-in ${OBJECT_TYPES[object.type].label.toLowerCase()}`;
  byId('asset-detail-bounds').textContent = `${bounds.map(size => size.toFixed(2)).join(' × ')} m`;
  byId('asset-detail-collision').textContent =
    ['cube', 'building', 'sphere', 'tree'].includes(object.type) ? 'Solid in playtest' : 'No collider';
  for (const input of document.querySelectorAll('[data-vector]')) {
    const values = object[input.dataset.vector];
    input.value = Number(values[Number(input.dataset.axis)].toFixed(2));
  }
  const animationPanel = byId('animation-details');
  animationPanel.hidden = object.type !== 'rig';
  if (object.type === 'rig') {
    refreshAnimationControls();
    if (!state.animation.engine && !state.animation.loading && !state.animation.error) {
      loadAnimationEngine();
    }
  }
}

function selectObject(id) {
  state.selected = id;
  refreshObjectList();
  refreshInspector();
  render();
}

function updateObjectListState() {
  refreshObjectList();
  refreshInspector();
  render();
}

function createSceneObject(type, asset = null, customName = null, scale = null) {
  if (!state.project || state.project.objects.length >= MAX_OBJECTS) {
    message(`A scene can contain up to ${MAX_OBJECTS} objects.`, true);
    return;
  }
  const definition = Object.hasOwn(OBJECT_TYPES, type) ? OBJECT_TYPES[type] : null;
  if (!definition) {
    message('That asset type is not available.', true);
    return;
  }
  const number = state.project.objects.filter(object => object.type === type).length + 1;
  const name = customName || `${definition.label} ${String(number).padStart(2, '0')}`;
  const index = state.project.objects.length;
  const angle = index * 2.399;
  const radius = index === 0 ? 0 : 1.5 + Math.sqrt(index) * 0.8;
  const id = state.project.nextObjectId;
  const object = makeObject(
    id,
    type,
    name,
    [Math.cos(angle) * radius, 0, Math.sin(angle) * radius],
    asset,
  );
  if (scale) object.scale = [...scale];
  validateProject({
    ...state.project,
    nextObjectId: id + 1,
    objects: [...state.project.objects, object],
  });
  state.project.nextObjectId = id + 1;
  state.project.objects.push(object);
  if (object.type === 'mesh' || object.type === 'image') refreshProjectAssets();
  state.selected = object.id;
  setDirty();
  updateObjectListState();
  message(`${name} added to the scene.`);
  return object;
}

function removeSelected() {
  const object = activeObject();
  if (!object) return;
  state.project.objects = state.project.objects.filter(item => item.id !== object.id);
  if (object.type === 'mesh' || object.type === 'image') refreshProjectAssets();
  state.selected = null;
  setDirty();
  updateObjectListState();
  message(`${object.name} removed.`);
}

function deleteProject() {
  const project = state.project;
  if (!project || !window.confirm(`Delete “${project.name}” from this browser?`)) return;
  try {
    const remaining = state.projects.filter(item => item.id !== project.id);
    const next = remaining[0] ?? createProject('Untitled Game');
    const library = validateProjectStore({
      version: 1,
      activeId: next.id,
      projects: remaining.length ? remaining : [next],
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(library));
    state.projects = library.projects;
    setProject(state.projects.find(item => item.id === library.activeId));
    state.dirty = false;
    byId('save-indicator').textContent = 'Project loaded';
    byId('save-indicator').dataset.dirty = 'false';
    byId('save-indicator').dataset.error = 'false';
    message(`Deleted “${project.name}”.`);
  } catch (error) {
    message(`Could not delete project: ${error.message}`, true);
  }
}

function setProject(project) {
  state.project = validateProject(project);
  if (!state.projects.some(item => item.id === state.project.id)) {
    state.projects.unshift(state.project);
  } else {
    state.projects = state.projects.map(item => item.id === state.project.id ? state.project : item);
  }
  state.selected = null;
  state.panX = 0;
  state.panY = 0;
  state.zoom = 1;
  state.animation.playing = false;
  cancelAnimationFrame(state.animation.frame);
  refreshProjectAssets();
  byId('scene-title').textContent = state.project.name;
  byId('breadcrumb').replaceChildren();
  byId('breadcrumb').append(
    document.createTextNode(state.project.name),
    Object.assign(document.createElement('i'), { textContent: '/' }),
    document.createTextNode(state.view === 'scene' ? 'Scene' : 'Map'),
  );
  refreshProjectControls();
  updateObjectListState();
}

function readProjectLibrary() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return null;
  let parsed;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new TypeError('Saved project library could not be read as JSON.');
  }
  return validateProjectStore(parsed);
}

function saveProject() {
  if (!state.project) return;
  try {
    const project = validateProject(state.project);
    const projects = state.projects.map(item => item.id === project.id ? project : item);
    if (!projects.some(item => item.id === project.id)) projects.unshift(project);
    if (projects.length > MAX_PROJECTS) throw new RangeError(`Keep at most ${MAX_PROJECTS} projects in this browser.`);
    const library = validateProjectStore({ version: 1, activeId: project.id, projects });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(library));
    state.projects = library.projects;
    state.project = project;
    state.dirty = false;
    const indicator = byId('save-indicator');
    indicator.textContent = 'Saved on this device';
    indicator.dataset.dirty = 'false';
    indicator.dataset.error = 'false';
    refreshProjectControls();
    message(`Saved “${project.name}” on this device.`);
  } catch (error) {
    byId('save-indicator').textContent = 'Save failed';
    byId('save-indicator').dataset.error = 'true';
    message(`Could not save project: ${error.message}`, true);
  }
}

function exportProject() {
  if (!state.project) return;
  try {
    const data = JSON.stringify(validateProject(state.project), null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeFilename(state.project.name)}.plitz.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message(`Exported “${state.project.name}”.`);
  } catch (error) {
    message(`Could not export project: ${error.message}`, true);
  }
}

function safeFilename(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game-project';
}

function newProject() {
  if (state.projects.length >= MAX_PROJECTS) {
    message(`This browser can hold up to ${MAX_PROJECTS} projects. Delete a project before creating another.`, true);
    return;
  }
  const form = byId('new-project-form');
  if (!form.reportValidity()) return;
  try {
    const project = createProject(byId('new-project-name').value, byId('new-project-template').value);
    state.projects.unshift(project);
    setProject(project);
    state.dirty = true;
    byId('save-indicator').textContent = 'Unsaved project';
    byId('save-indicator').dataset.dirty = 'true';
    byId('new-project-dialog').close();
    message(`Created “${project.name}”. Save it to keep it in your project library.`);
  } catch (error) {
    message(error.message, true);
  }
}

async function importProject(file) {
  if (!file) return;
  try {
    if (file.size > MAX_FILE_BYTES) throw new RangeError('Project files must be smaller than 1 MB.');
    const imported = validateProject(JSON.parse(await file.text()));
    if (state.projects.length >= MAX_PROJECTS) throw new RangeError(`This browser can hold up to ${MAX_PROJECTS} projects.`);
    imported.id = `import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    imported.name = imported.name.length > 54 ? `${imported.name.slice(0, 54)} (copy)` : `${imported.name} (copy)`;
    state.projects.unshift(imported);
    setProject(imported);
    state.dirty = true;
    byId('save-indicator').textContent = 'Imported · save to keep';
    byId('save-indicator').dataset.dirty = 'true';
    message(`Imported “${imported.name}”. Save it to keep the copy in this browser.`);
  } catch (error) {
    message(`Could not import project: ${error.message}`, true);
  } finally {
    byId('project-file').value = '';
  }
}

async function imageDimensions(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth < 1 || image.naturalHeight < 1 ||
        image.naturalWidth > 4096 || image.naturalHeight > 4096) {
      throw new RangeError('Images must be no larger than 4096 × 4096 pixels.');
    }
    return [image.naturalWidth, image.naturalHeight];
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function importAsset(file) {
  if (!file) return;
  try {
    if (!state.project) throw new Error('Create or open a project before importing assets.');
    if (state.project.objects.length >= MAX_OBJECTS) {
      throw new RangeError(`A scene can contain up to ${MAX_OBJECTS} objects.`);
    }
    let type;
    let asset;
    let scale = null;
    if (file.name.toLowerCase().endsWith('.pmsh')) {
      if (file.size > MAX_MESH_BYTES) throw new RangeError('PM01 mesh files must be smaller than 192 KiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const vertices = readProp(bytes);
      if (vertices.length / STRIDE > 12_000) {
        throw new RangeError('Studio previews support up to 4,000 mesh triangles.');
      }
      type = 'mesh';
      asset = { kind: 'pmsh', data: encodeBase64(bytes) };
    } else {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new TypeError('Choose a cooked .pmsh mesh or PNG, JPEG, or WebP image. Cook static glTF/GLB with node scripts/cook-gltf.mjs first.');
      }
      if (file.size > MAX_IMAGE_BYTES) throw new RangeError('Image files must be smaller than 256 KiB.');
      const [width, height] = await imageDimensions(file);
      const bytes = new Uint8Array(await file.arrayBuffer());
      type = 'image';
      asset = { kind: 'image', mime: file.type, data: encodeBase64(bytes) };
      scale = [1, 1, height / width];
    }
    const basename = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 64);
    if (!createSceneObject(type, asset, basename || OBJECT_TYPES[type].label, scale)) return;
    message(`Imported ${file.name} into the scene.`);
  } catch (error) {
    message(`Could not import asset: ${error.message}`, true);
  } finally {
    byId('asset-file').value = '';
  }
}

function createAssetShelf() {
  const shelf = byId('asset-list');
  shelf.replaceChildren(...Object.entries(OBJECT_TYPES)
    .filter(([type]) => !['camera', 'light', 'mesh', 'image'].includes(type))
    .map(([type, definition]) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'asset-card';
      card.dataset.assetType = type;
      card.style.setProperty('--asset-color', definition.color);
      const preview = document.createElement('span');
      preview.className = 'asset-preview';
      preview.setAttribute('aria-hidden', 'true');
      preview.textContent = glyphs[type];
      const name = document.createElement('span');
      name.textContent = definition.label;
      card.append(preview, name);
      card.addEventListener('click', () => createSceneObject(type));
      return card;
    }));
}

function setView(view) {
  state.view = view;
  for (const [id, value] of [['scene-view', 'scene'], ['map-view', 'map']]) {
    const button = byId(id);
    const active = value === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  }
  byId('view-label').textContent = view === 'scene' ? 'PERSPECTIVE · GRID 1 M' : 'TOP VIEW · GRID 1 M';
  const label = view === 'scene' ? 'Scene' : 'Map';
  const breadcrumb = byId('breadcrumb');
  breadcrumb.replaceChildren(document.createTextNode(state.project?.name ?? 'Untitled Game'));
  const divider = document.createElement('i');
  divider.textContent = '/';
  breadcrumb.append(divider, document.createTextNode(label));
  render();
}

function setTool(tool) {
  state.tool = tool;
  document.querySelector('.canvas-wrap').dataset.tool = tool;
  for (const button of document.querySelectorAll('[data-tool]')) {
    button.classList.toggle('active', button.dataset.tool === tool);
    button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  }
  byId('tool-menu').hidden = true;
  byId('tool-menu-toggle').setAttribute('aria-expanded', 'false');
}

function centerOnPlayer() {
  if (!state.play) return;
  const view = viewport();
  const [x, y, z] = state.play.position;
  if (state.view === 'map') {
    state.panX = -x * view.unit;
    state.panY = -z * view.unit;
    return;
  }
  const unit = view.unit * 0.83;
  state.panX = -(x - z) * unit * 0.72;
  state.panY = -(x + z) * unit * 0.34 + y * unit * 0.8;
}

function updatePlaytestControls(active) {
  byId('playtest-button').textContent = active ? '■ Stop playtest' : '▶ Playtest';
  byId('playtest-button').setAttribute('aria-pressed', String(active));
  byId('playtest-hud').hidden = !active;
  byId('tool-menu').hidden = true;
  byId('tool-menu-toggle').setAttribute('aria-expanded', 'false');
  byId('editor').dataset.playtest = String(active);
  for (const id of [
    'project-switch', 'new-project', 'import-project', 'export-project', 'delete-project',
    'save-project', 'add-object', 'scene-view', 'map-view', 'frame-scene', 'tool-menu-toggle',
    'asset-import',
  ]) {
    byId(id).disabled = active;
  }
  for (const control of document.querySelectorAll(
    '.hierarchy button,.inspector input,.inspector button,.inspector select,.asset-card,[data-tool]',
  )) {
    control.disabled = active;
  }
  byId('project-file').disabled = active;
  byId('asset-file').disabled = active;
}

function startPlaytest() {
  if (!state.project || state.play) return;
  state.play = {
    ...createPlaytestState(state.project),
    active: true,
    keys: new Set(),
    jumpRequested: false,
    lastTime: performance.now(),
    frame: 0,
  };
  const spawn = state.project.objects.find(object => object.type === 'player' && object.visible);
  state.selected = spawn?.id ?? null;
  centerOnPlayer();
  refreshObjectList();
  refreshInspector();
  updatePlaytestControls(true);
  render();
  message('Playtest started. Move with WASD or arrow keys; jump with Space; Esc stops.');
  state.play.frame = requestAnimationFrame(playtestFrame);
}

function stopPlaytest() {
  if (!state.play) return;
  cancelAnimationFrame(state.play.frame);
  state.play = null;
  state.panX = 0;
  state.panY = 0;
  updatePlaytestControls(false);
  refreshInspector();
  render();
  message('Playtest stopped. Scene edits are unchanged.');
}

function playtestFrame(time) {
  if (!state.play) return;
  const play = state.play;
  const delta = Math.min(0.05, Math.max(0, (time - play.lastTime) / 1000));
  play.lastTime = time;
  stepPlaytest(play, state.project, play.keys, delta, play.jumpRequested);
  play.jumpRequested = false;
  centerOnPlayer();
  render();
  play.frame = requestAnimationFrame(playtestFrame);
}

function viewport() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const unit = Math.max(12, Math.min(28, height / 17)) * state.zoom;
  return {
    width, height, unit,
    cx: width * 0.5 + state.panX,
    cy: height * (state.view === 'scene' ? 0.57 : 0.5) + state.panY,
  };
}

function projectPoint(x, y, z, view) {
  if (state.view === 'map') return { x: view.cx + x * view.unit, y: view.cy + z * view.unit };
  const unit = view.unit * 0.83;
  return { x: view.cx + (x - z) * unit * 0.72, y: view.cy + (x + z) * unit * 0.34 - y * unit * 0.8 };
}

function polygon(points, fill, stroke) {
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
  context.fillStyle = fill;
  context.fill();
  if (stroke) {
    context.strokeStyle = stroke;
    context.lineWidth = 1;
    context.stroke();
  }
}

function shade(color, factor) {
  const value = Number.parseInt(color.slice(1), 16);
  const r = Math.round(((value >> 16) & 255) * factor);
  const g = Math.round(((value >> 8) & 255) * factor);
  const b = Math.round((value & 255) * factor);
  return `rgb(${r},${g},${b})`;
}

function drawGrid(view) {
  context.fillStyle = '#242b2e';
  context.fillRect(0, 0, view.width, view.height);
  context.lineWidth = 1;
  const extent = Math.ceil(Math.max(view.width, view.height) / view.unit) + 2;
  context.strokeStyle = '#353e42';
  for (let i = -extent; i <= extent; i++) {
    context.beginPath();
    const a = projectPoint(i, 0, -extent, view);
    const b = projectPoint(i, 0, extent, view);
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
    context.beginPath();
    const c = projectPoint(-extent, 0, i, view);
    const d = projectPoint(extent, 0, i, view);
    context.moveTo(c.x, c.y);
    context.lineTo(d.x, d.y);
    context.stroke();
  }
  const origin = projectPoint(0, 0, 0, view);
  context.strokeStyle = '#627075';
  context.beginPath();
  context.arc(origin.x, origin.y, 3, 0, Math.PI * 2);
  context.stroke();
}

function drawBox(object, view, selected) {
  const [x, y, z] = object.position;
  const [sx, sy, sz] = object.scale;
  const multiplier = object.type === 'building' ? 1.35 : 1;
  const halfX = 0.46 * sx * multiplier;
  const halfZ = 0.46 * sz * multiplier;
  const height = (object.type === 'building' ? 2 : 1.05) * sy;
  const corners = [
    [-halfX, -halfZ], [halfX, -halfZ], [halfX, halfZ], [-halfX, halfZ],
  ];
  const angle = object.rotation[1] * Math.PI / 180;
  const rotate = ([dx, dz]) => [
    dx * Math.cos(angle) - dz * Math.sin(angle),
    dx * Math.sin(angle) + dz * Math.cos(angle),
  ];
  const base = corners.map(([dx, dz]) => {
    const [rx, rz] = rotate([dx, dz]);
    return projectPoint(x + rx, y, z + rz, view);
  });
  const top = corners.map(([dx, dz]) => {
    const [rx, rz] = rotate([dx, dz]);
    return projectPoint(x + rx, y + height, z + rz, view);
  });
  if (state.view === 'map') {
    const center = projectPoint(x, y, z, view);
    const angle = object.rotation[1] * Math.PI / 180;
    const w = Math.max(7, view.unit * sx * multiplier);
    const d = Math.max(7, view.unit * sz * multiplier);
    context.save();
    context.translate(center.x, center.y);
    context.rotate(angle);
    context.fillStyle = object.color;
    context.fillRect(-w / 2, -d / 2, w, d);
    if (selected) {
      context.strokeStyle = '#fff2d6';
      context.lineWidth = 2;
      context.strokeRect(-w / 2 - 3, -d / 2 - 3, w + 6, d + 6);
    }
    context.restore();
    return;
  }
  polygon([base[1], base[2], top[2], top[1]], shade(object.color, 0.65), selected ? '#fff1d2' : '#121719');
  polygon([base[2], base[3], top[3], top[2]], shade(object.color, 0.48), selected ? '#fff1d2' : '#121719');
  polygon(top, shade(object.color, 1.14), selected ? '#fff1d2' : '#121719');
}

function transformAssetPoint(object, point) {
  let [x, y, z] = point.map((value, axis) => value * object.scale[axis]);
  const radians = object.rotation.map(value => value * Math.PI / 180);
  let nextY = y * Math.cos(radians[0]) - z * Math.sin(radians[0]);
  let nextZ = y * Math.sin(radians[0]) + z * Math.cos(radians[0]);
  y = nextY;
  z = nextZ;
  let nextX = x * Math.cos(radians[1]) - z * Math.sin(radians[1]);
  nextZ = x * Math.sin(radians[1]) + z * Math.cos(radians[1]);
  x = nextX;
  z = nextZ;
  nextX = x * Math.cos(radians[2]) - y * Math.sin(radians[2]);
  nextY = x * Math.sin(radians[2]) + y * Math.cos(radians[2]);
  return [
    object.position[0] + nextX,
    object.position[1] + nextY,
    object.position[2] + z,
  ];
}

function tintedVertexColor(vertices, offsets, tint, brightness) {
  const tintValue = Number.parseInt(tint.slice(1), 16);
  const channels = [16, 8, 0].map(shift => (tintValue >> shift) & 255);
  const rgb = [0, 0, 0];
  for (const offset of offsets) {
    for (let channel = 0; channel < 3; channel++) {
      rgb[channel] += vertices[offset + 6 + channel] * channels[channel] / 255;
    }
  }
  return `rgb(${rgb.map(value => Math.round(Math.max(0, Math.min(255, value / offsets.length * brightness * 255)))).join(',')})`;
}

function drawMesh(object, view, selected) {
  const mesh = state.meshes.get(object.id);
  if (!mesh) return;
  const vertices = mesh.vertices;
  const triangles = [];
  const light = [0.45, 0.82, 0.35];
  for (let offset = 0; offset < vertices.length; offset += STRIDE * 3) {
    const world = [0, 1, 2].map(vertex => {
      const start = offset + vertex * STRIDE;
      return transformAssetPoint(object, [vertices[start], vertices[start + 1], vertices[start + 2]]);
    });
    const normal = [0, 0, 0];
    for (let vertex = 0; vertex < 3; vertex++) {
      const start = offset + vertex * STRIDE + 3;
      for (let axis = 0; axis < 3; axis++) normal[axis] += vertices[start + axis] / 3;
    }
    const length = Math.hypot(...normal) || 1;
    const diffuse = Math.max(0, normal.reduce((sum, value, axis) => sum + value / length * light[axis], 0));
    const color = tintedVertexColor(vertices, [offset, offset + STRIDE, offset + STRIDE * 2], object.color, 0.42 + diffuse * 0.58);
    triangles.push({
      points: world.map(point => projectPoint(...point, view)),
      depth: world.reduce((sum, point) => sum + point[0] + point[2], 0) / 3,
      color,
    });
  }
  triangles.sort((a, b) => a.depth - b.depth);
  for (const triangle of triangles) polygon(triangle.points, triangle.color, selected ? '#fff1d2' : null);
  if (selected) {
    const center = projectPoint(object.position[0], object.position[1], object.position[2], view);
    const sizeX = Math.max(7, mesh.bounds[0] * object.scale[0] * view.unit * 0.5);
    const sizeZ = Math.max(7, mesh.bounds[2] * object.scale[2] * view.unit * 0.5);
    context.beginPath();
    context.ellipse(center.x, center.y, sizeX, state.view === 'map' ? sizeZ : sizeZ * 0.45, 0, 0, Math.PI * 2);
    context.strokeStyle = '#fff1d2';
    context.setLineDash([4, 3]);
    context.stroke();
    context.setLineDash([]);
  }
}

function drawTexturedTriangle(image, source, destination) {
  const [s0, s1, s2] = source;
  const [d0, d1, d2] = destination;
  const sx1 = s1[0] - s0[0], sy1 = s1[1] - s0[1];
  const sx2 = s2[0] - s0[0], sy2 = s2[1] - s0[1];
  const determinant = sx1 * sy2 - sx2 * sy1;
  if (!determinant) return;
  const dx1 = d1.x - d0.x, dy1 = d1.y - d0.y;
  const dx2 = d2.x - d0.x, dy2 = d2.y - d0.y;
  const a = (dx1 * sy2 - dx2 * sy1) / determinant;
  const c = (dx2 * sx1 - dx1 * sx2) / determinant;
  const b = (dy1 * sy2 - dy2 * sy1) / determinant;
  const d = (dy2 * sx1 - dy1 * sx2) / determinant;
  const e = d0.x - a * s0[0] - c * s0[1];
  const f = d0.y - b * s0[0] - d * s0[1];
  context.save();
  context.beginPath();
  context.moveTo(d0.x, d0.y);
  context.lineTo(d1.x, d1.y);
  context.lineTo(d2.x, d2.y);
  context.closePath();
  context.clip();
  context.transform(a, b, c, d, e, f);
  context.drawImage(image, 0, 0);
  context.restore();
}

function drawImageAsset(object, view, selected) {
  const halfX = object.scale[0];
  const halfZ = object.scale[2];
  const world = [
    [-halfX, 0, -halfZ],
    [halfX, 0, -halfZ],
    [halfX, 0, halfZ],
    [-halfX, 0, halfZ],
  ];
  const points = world.map(point => projectPoint(...transformAssetPoint(object, point), view));
  const image = state.images.get(object.id);
  if (image?.complete && image.naturalWidth) {
    const source = [
      [0, 0], [image.naturalWidth, 0],
      [image.naturalWidth, image.naturalHeight], [0, image.naturalHeight],
    ];
    drawTexturedTriangle(image, [source[0], source[1], source[3]], [points[0], points[1], points[3]]);
    drawTexturedTriangle(image, [source[1], source[2], source[3]], [points[1], points[2], points[3]]);
  } else {
    polygon(points, object.color);
  }
  if (selected) polygon(points, 'rgba(0,0,0,0)', '#fff1d2');
}

function drawRig(object, view, selected) {
  const center = projectPoint(...object.position, view);
  if (state.view === 'map') {
    context.beginPath();
    context.arc(center.x, center.y, Math.max(8, view.unit * 0.22), 0, Math.PI * 2);
    context.fillStyle = object.color;
    context.fill();
    context.strokeStyle = selected ? '#fff1d2' : '#181b1e';
    context.lineWidth = 2;
    context.stroke();
    return;
  }
  const pose = state.animation.pose;
  const points = [
    projectPoint(...transformAssetPoint(object, [pose[0], pose[1], 0]), view),
    projectPoint(...transformAssetPoint(object, [pose[2], pose[3], 0]), view),
    projectPoint(...transformAssetPoint(object, [pose[4], pose[5], 0]), view),
  ];
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  context.lineTo(points[1].x, points[1].y);
  context.lineTo(points[2].x, points[2].y);
  context.strokeStyle = selected ? '#fff1d2' : object.color;
  context.lineWidth = Math.max(4, view.unit * 0.16 * object.scale[0]);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke();
  for (const point of points) {
    context.beginPath();
    context.arc(point.x, point.y, Math.max(3, view.unit * 0.07), 0, Math.PI * 2);
    context.fillStyle = '#fff1d2';
    context.fill();
  }
}

function drawObject(object, view) {
  if (!object.visible || (state.play && object.type === 'player')) return;
  const selected = object.id === state.selected;
  if (object.type === 'mesh') {
    drawMesh(object, view, selected);
  } else if (object.type === 'image') {
    drawImageAsset(object, view, selected);
  } else if (object.type === 'rig') {
    drawRig(object, view, selected);
  } else if (object.type === 'player') {
    const point = projectPoint(...object.position, view);
    context.strokeStyle = selected ? '#fff1d2' : '#72d4c2';
    context.fillStyle = object.color;
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(point.x, point.y + 8);
    context.lineTo(point.x, point.y - 14);
    context.lineTo(point.x + 12, point.y - 9);
    context.lineTo(point.x, point.y - 5);
    context.stroke();
    context.fill();
    if (selected) {
      context.beginPath();
      context.arc(point.x, point.y + 2, 13, 0, Math.PI * 2);
      context.stroke();
    }
  } else if (object.type === 'cube' || object.type === 'building') {
    drawBox(object, view, selected);
  } else {
    const center = projectPoint(...object.position, view);
    const size = Math.max(7, view.unit * object.scale[0] * (state.view === 'map' ? 0.24 : 0.29));
    if (object.type === 'sphere') {
      const p = projectPoint(object.position[0], object.position[1] + object.scale[1] * 0.55, object.position[2], view);
      context.beginPath();
      context.arc(p.x, p.y, size, 0, Math.PI * 2);
      context.fillStyle = object.color;
      context.fill();
      context.strokeStyle = selected ? '#fff1d2' : '#131719';
      context.lineWidth = selected ? 2 : 1;
      context.stroke();
    } else if (object.type === 'tree') {
      const crown = projectPoint(object.position[0], object.position[1] + 1.35 * object.scale[1], object.position[2], view);
      if (state.view === 'map') {
        context.beginPath();
        context.arc(center.x, center.y, size, 0, Math.PI * 2);
        context.fillStyle = object.color;
        context.fill();
      } else {
        context.strokeStyle = '#927153';
        context.lineWidth = Math.max(3, size * 0.26);
        context.beginPath();
        context.moveTo(center.x, center.y);
        context.lineTo(crown.x, crown.y + size * 0.45);
        context.stroke();
        context.beginPath();
        context.arc(crown.x, crown.y, size, 0, Math.PI * 2);
        context.fillStyle = object.color;
        context.fill();
      }
      if (selected) {
        context.beginPath();
        context.arc(center.x, center.y, size + 4, 0, Math.PI * 2);
        context.strokeStyle = '#fff1d2';
        context.stroke();
      }
    } else {
      context.beginPath();
      context.arc(center.x, center.y, size * 0.72, 0, Math.PI * 2);
      context.fillStyle = object.color;
      context.fill();
      context.strokeStyle = selected ? '#fff1d2' : '#171c20';
      context.lineWidth = selected ? 2 : 1;
      context.stroke();
    }
  }
  if (selected && (object.type === 'cube' || object.type === 'building')) {
    const center = projectPoint(...object.position, view);
    context.beginPath();
    context.ellipse(center.x, center.y + (state.view === 'scene' ? 2 : 0), view.unit * 0.7, view.unit * 0.34, 0, 0, Math.PI * 2);
    context.strokeStyle = '#ffdbab';
    context.setLineDash([4, 3]);
    context.stroke();
    context.setLineDash([]);
  }
}

function drawPlaytestPlayer(view) {
  if (!state.play) return;
  const [x, , z] = state.play.position;
  const ground = projectPoint(x, 0, z, view);
  const body = projectPoint(x, state.play.height + 0.72, z, view);
  const size = Math.max(6, view.unit * 0.22);
  context.beginPath();
  context.ellipse(ground.x, ground.y + 2, size * 1.15, size * 0.48, 0, 0, Math.PI * 2);
  context.fillStyle = '#09121199';
  context.fill();
  context.beginPath();
  context.ellipse(body.x, body.y, size * 0.67, size, 0, 0, Math.PI * 2);
  context.fillStyle = '#72d4c2';
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = '#e8fff5';
  context.stroke();
  const direction = state.play.facing;
  const tip = projectPoint(x + Math.sin(direction) * 0.48, state.play.height + 0.72, z - Math.cos(direction) * 0.48, view);
  context.beginPath();
  context.moveTo(body.x, body.y);
  context.lineTo(tip.x, tip.y);
  context.strokeStyle = '#102521';
  context.lineWidth = 2;
  context.stroke();
}

function render() {
  if (!context || !canvas.clientWidth || !canvas.clientHeight) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  const view = viewport();
  drawGrid(view);
  if (state.project) {
    const ordered = [...state.project.objects].sort((a, b) => {
      const depthA = a.position[0] + a.position[2];
      const depthB = b.position[0] + b.position[2];
      return depthA - depthB || a.id - b.id;
    });
    for (const object of ordered) drawObject(object, view);
  }
  drawPlaytestPlayer(view);
}

function objectAt(screenX, screenY) {
  const view = viewport();
  let nearest = null;
  let nearestDistance = Infinity;
  for (const object of state.project?.objects ?? []) {
    if (!object.visible) continue;
    const point = projectPoint(...object.position, view);
    const distance = Math.hypot(screenX - point.x, screenY - point.y);
    const radius = Math.max(15, view.unit * Math.max(object.scale[0], object.scale[2]) * 0.65);
    if (distance <= radius && distance < nearestDistance) {
      nearest = object;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function worldDelta(dx, dy, view) {
  if (state.view === 'map') return [dx / view.unit, dy / view.unit];
  const unit = view.unit * 0.83;
  const a = dx / (unit * 0.72);
  const b = dy / (unit * 0.34);
  return [(a + b) / 2, (b - a) / 2];
}

canvas.addEventListener('pointerdown', event => {
  if (!state.project) return;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const hit = objectAt(x, y);
  if (!hit) {
    selectObject(null);
    return;
  }
  selectObject(hit.id);
  if (state.tool === 'select') return;
  state.drag = {
    id: hit.id,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    position: [...hit.position],
    rotation: [...hit.rotation],
    scale: [...hit.scale],
  };
  canvas.setPointerCapture(event.pointerId);
  document.querySelector('.canvas-wrap').dataset.dragging = 'true';
});

canvas.addEventListener('pointermove', event => {
  const drag = state.drag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  const object = state.project.objects.find(item => item.id === drag.id);
  if (!object) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (state.tool === 'move') {
    const [worldX, worldZ] = worldDelta(dx, dy, viewport());
    object.position = [
      Math.max(-10000, Math.min(10000, drag.position[0] + worldX)),
      drag.position[1],
      Math.max(-10000, Math.min(10000, drag.position[2] + worldZ)),
    ];
  } else if (state.tool === 'rotate') {
    object.rotation = [...drag.rotation];
    object.rotation[1] = Math.max(-10000, Math.min(10000, drag.rotation[1] + dx));
  } else if (state.tool === 'scale') {
    const factor = Math.min(1000, Math.max(0.01, Math.exp(-dy / 100)));
    object.scale = drag.scale.map(value => Math.min(1000, Math.max(0.01, value * factor)));
  }
  setDirty();
  refreshInspector();
  render();
});

function endDrag(event) {
  if (state.drag?.pointerId !== event.pointerId) return;
  state.drag = null;
  delete document.querySelector('.canvas-wrap').dataset.dragging;
  message('Scene object updated.');
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  state.zoom = Math.max(0.45, Math.min(2.5, state.zoom * (event.deltaY < 0 ? 1.08 : 0.92)));
  render();
}, { passive: false });

byId('object-name').addEventListener('change', event => {
  const object = activeObject();
  const name = event.target.value.trim();
  if (!object || !name || name.length > 64) {
    refreshInspector();
    message('Object names must be 1–64 characters.', true);
    return;
  }
  object.name = name;
  setDirty();
  refreshObjectList();
  message('Object renamed.');
});
for (const input of document.querySelectorAll('[data-vector]')) {
  input.addEventListener('change', () => {
    const object = activeObject();
    if (!object || !input.value.trim() || !input.checkValidity()) {
      refreshInspector();
      message('Enter a valid transform value.', true);
      return;
    }
    const vector = input.dataset.vector;
    const axis = Number(input.dataset.axis);
    const value = Number(input.value);
    if (!Number.isFinite(value) || Math.abs(value) > 10000 ||
        (vector === 'scale' && (value < 0.01 || value > 1000))) {
      refreshInspector();
      message('Transform is outside the supported range.', true);
      return;
    }
    object[vector][axis] = value;
    setDirty();
    render();
    message('Transform updated.');
  });
}
byId('object-color').addEventListener('input', event => {
  const object = activeObject();
  if (!object) return;
  object.color = event.target.value;
  setDirty();
  byId('inspect-glyph').style.setProperty('--glyph', object.color);
  refreshObjectList();
  render();
});
byId('object-visible').addEventListener('change', event => {
  const object = activeObject();
  if (!object) return;
  object.visible = event.target.checked;
  setDirty();
  updateObjectListState();
});
byId('delete-object').addEventListener('click', removeSelected);
byId('add-object').addEventListener('click', () => createSceneObject('cube'));
byId('save-project').addEventListener('click', saveProject);
byId('export-project').addEventListener('click', exportProject);
byId('delete-project').addEventListener('click', deleteProject);
byId('import-project').addEventListener('click', () => byId('project-file').click());
byId('project-file').addEventListener('change', event => importProject(event.target.files[0]));
byId('asset-import').addEventListener('click', () => byId('asset-file').click());
byId('asset-file').addEventListener('change', event => importAsset(event.target.files[0]));
byId('animation-play').addEventListener('click', toggleAnimationPreview);
byId('animation-time').addEventListener('input', event => {
  state.animation.time = Number(event.target.value);
  sampleAnimation();
});
byId('animation-blend').addEventListener('input', event => {
  state.animation.blend = Number(event.target.value);
  sampleAnimation();
});
byId('new-project').addEventListener('click', () => {
  byId('new-project-name').value = 'My Game';
  byId('new-project-dialog').showModal();
  byId('new-project-name').focus();
});
byId('new-project-form').addEventListener('submit', event => {
  event.preventDefault();
  newProject();
});
byId('cancel-new-project').addEventListener('click', () => byId('new-project-dialog').close());
byId('project-switch').addEventListener('change', event => {
  const project = state.projects.find(item => item.id === event.target.value);
  if (project) {
    setProject(project);
    state.dirty = false;
    byId('save-indicator').textContent = 'Project loaded';
    byId('save-indicator').dataset.dirty = 'false';
    message(`Opened “${project.name}”.`);
  }
});
byId('scene-view').addEventListener('click', () => setView('scene'));
byId('map-view').addEventListener('click', () => setView('map'));
for (const button of document.querySelectorAll('[data-tool]')) {
  button.addEventListener('click', () => setTool(button.dataset.tool));
}
byId('tool-menu-toggle').addEventListener('click', () => {
  const menu = byId('tool-menu');
  menu.hidden = !menu.hidden;
  byId('tool-menu-toggle').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.tool-menu-wrap')) {
    byId('tool-menu').hidden = true;
    byId('tool-menu-toggle').setAttribute('aria-expanded', 'false');
  }
});
byId('playtest-button').addEventListener('click', () => {
  if (state.play) stopPlaytest();
  else startPlaytest();
});
byId('frame-scene').addEventListener('click', () => {
  const view = viewport();
  const objects = (state.project?.objects ?? []).filter(object => object.visible);
  if (!objects.length) {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    render();
    return;
  }
  const baseUnit = Math.max(12, Math.min(28, view.height / 17));
  const points = objects.map(object => {
    const [x, y, z] = object.position;
    if (state.view === 'map') return [x * baseUnit, z * baseUnit];
    const unit = baseUnit * 0.83;
    return [(x - z) * unit * 0.72, (x + z) * unit * 0.34 - y * unit * 0.8];
  });
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const padding = baseUnit * 2;
  const width = Math.max(baseUnit, maxX - minX + padding * 2);
  const height = Math.max(baseUnit, maxY - minY + padding * 2);
  state.zoom = Math.max(0.45, Math.min(2.5,
    Math.min((view.width - 80) / width, (view.height - 70) / height)));
  state.panX = -(minX + maxX) * state.zoom / 2;
  state.panY = -(minY + maxY) * state.zoom / 2;
  render();
});
byId('asset-search').addEventListener('input', event => {
  const query = event.target.value.trim().toLowerCase();
  for (const card of document.querySelectorAll('.asset-card')) {
    card.hidden = !card.textContent.toLowerCase().includes(query);
  }
});
window.addEventListener('keydown', event => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement ||
      byId('new-project-dialog').open) return;
  if (state.play) {
    const key = event.key === ' ' ? 'space' : event.key.toLowerCase();
    if (key === 'escape') {
      event.preventDefault();
      stopPlaytest();
    } else {
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'space'].includes(key)) {
        event.preventDefault();
        if (key === 'space' && !event.repeat) state.play.jumpRequested = true;
        state.play.keys.add(key);
      }
    }
    return;
  }
  const shortcuts = { q: 'select', w: 'move', e: 'rotate', r: 'scale' };
  const tool = shortcuts[event.key.toLowerCase()];
  if (tool) setTool(tool);
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    saveProject();
  }
  if (event.key === 'Delete' || event.key === 'Backspace') removeSelected();
});
window.addEventListener('keyup', event => {
  if (!state.play) return;
  const key = event.key === ' ' ? 'space' : event.key.toLowerCase();
  state.play.keys.delete(key);
});
window.addEventListener('blur', () => state.play?.keys.clear());
new ResizeObserver(render).observe(canvas);

function boot() {
  createAssetShelf();
  let library = null;
  try {
    library = readProjectLibrary();
  } catch (error) {
    message(`${error.message} A blank scene is open; export it before saving over the library.`, true);
  }
  if (library?.projects.length) {
    state.projects = library.projects;
    setProject(state.projects.find(project => project.id === library.activeId) ?? state.projects[0]);
    state.dirty = false;
    byId('save-indicator').textContent = 'Project loaded';
    byId('save-indicator').dataset.dirty = 'false';
  } else {
    const project = createProject('Untitled Game');
    state.projects = [project];
    setProject(project);
    byId('save-indicator').textContent = 'Unsaved project';
    byId('save-indicator').dataset.dirty = 'true';
  }
  setView('scene');
  setTool('select');
}

boot();
