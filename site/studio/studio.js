import {
  MAX_MODEL_BYTES, MAX_OBJECTS, MAX_PROJECTS, OBJECT_TYPES, createProject, makeObject,
  validateProject, validateProjectStore, validateImageBytes,
} from './studio-model.js';
import { createHistory } from './studio-history.js';
import { createBrowserProjectStorage } from './studio-project-db.js';
import { prepareImageImport } from './studio-image-import.js';
import { StudioViewport } from './studio-viewport.js';
import { createRigEngine } from '../engine/api/rig-engine.js';
import { parseGltf } from '../graphics/gltf.js';
import { createPlaytestState, stepPlaytest } from './studio-playtest.js';
import { createEngine } from '../engine/api/engine.js';
import { readProp } from '../graphics/prop-mesh.js';
import { STRIDE } from '../graphics/mesh.js';
import {
  applyMeshSilhouette, buildImageMeshGlb, buildMultiviewMeshGlb, createMeshSilhouette, processImageToCutout,
} from '../models/image-to-3d/image-to-3d-orchestrator.js';
import { predictDepth } from '../models/image-to-3d/background-segmenter.js';
import { prepareMultiviewImages } from '../models/image-to-3d/multiview-images.js';

// Open lazily; export and editing remain available if browser storage fails.
let storagePromise;
let storageOpened = false;
function storage() {
  return storagePromise ??= createBrowserProjectStorage().then(store => {
    storageOpened = true;
    return store;
  });
}
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_MESH_BYTES = 192 * 1024;
const glyphs = {
  camera: '▣', light: '☼', player: '⚑', cube: '◧', sphere: '●', tree: '♣',
  building: '▥', rig: '⌁', mesh: '⬡', image: '▧', model: '⬢',
};
const byId = id => document.getElementById(id);
const canvas = byId('scene-canvas');
let viewportRenderer;
let rigRuntimePromise;
let rigGeneration = 0;
let rigRuntime;
let rigBinding = null;
let backgroundModelPromise;
const additionalViews = ['left', 'back', 'right'];
let referenceSelection;
const modelRigs = new Map();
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
  histories: new Map(),
  ready: false,
  transitionBusy: false,
  saving: false,
  editRevision: 0,
  recovery: null,
  recoveryPending: false,
  recoveryTimer: 0,
  snap: false,
  axis: 'free',
  importBusy: false,
  imageProcessing: false,
  clipIndex: 0,
  jointIndex: null,
};

function message(text, error = false) {
  const status = byId('status-message');
  status.textContent = text;
  status.dataset.error = String(error);
}

function activeObject() {
  return state.project?.objects.find(object => object.id === state.selected) ?? null;
}

function currentHistory() {
  return state.histories.get(state.project?.id);
}

function editingBlocked() {
  return !state.ready || state.transitionBusy || state.recoveryPending;
}

function refreshWorkspaceAvailability() {
  const blocked = editingBlocked();
  byId('editor').inert = blocked;
  document.querySelector('.commandbar').inert = blocked;
  for (const id of ['project-switch', 'new-project', 'import-project', 'delete-project', 'save-project']) {
    byId(id).disabled = blocked || state.saving || Boolean(state.play);
  }
  byId('playtest-button').disabled = blocked || state.saving;
  byId('export-project').disabled = !state.project || !state.ready || state.transitionBusy || Boolean(state.play);
  byId('recovery-restore').disabled = !state.recovery || state.transitionBusy;
  byId('recovery-discard').disabled = !state.ready || state.transitionBusy;
}

function librarySnapshot() {
  return validateProjectStore({ version: 1, activeId: state.project?.id, projects: state.projects });
}

function refreshHistoryControls() {
  const history = currentHistory();
  byId('undo').disabled = Boolean(state.play || state.drag) || !history?.canUndo;
  byId('redo').disabled = Boolean(state.play || state.drag) || !history?.canRedo;
  byId('undo').title = history?.canUndo ? `Undo ${history.undoLabel} (Ctrl/Cmd+Z)` : 'Undo (Ctrl/Cmd+Z)';
  byId('redo').title = history?.canRedo ? `Redo ${history.redoLabel} (Ctrl/Cmd+Shift+Z)` : 'Redo (Ctrl/Cmd+Shift+Z)';
  byId('duplicate-object').disabled = Boolean(state.play || state.drag) || !activeObject();
  state.dirty = [...state.histories.values()].some(item => item.dirty);
  const indicator = byId('save-indicator');
  indicator.textContent = state.dirty ? 'Unsaved changes' : 'Saved on this device';
  indicator.dataset.dirty = String(state.dirty);
  indicator.dataset.error = 'false';
  document.title = `${state.dirty ? '● ' : ''}${state.project?.name ?? 'Scene'} · Plitz Studio`;
}

async function checkpointRecovery() {
  clearTimeout(state.recoveryTimer);
  if (!state.project || state.drag || editingBlocked()) return;
  const revision = state.editRevision;
  try {
    if (state.dirty) {
      await (await storage()).saveRecovery(librarySnapshot());
      if (revision === state.editRevision && state.dirty) {
        byId('save-indicator').textContent = 'Draft recovered on reload · Save to keep';
      }
    } else {
      await (await storage()).clearRecovery();
    }
  } catch (error) {
    byId('save-indicator').textContent = 'Autosave unavailable · export your work';
    byId('save-indicator').dataset.error = 'true';
    message(`Could not autosave: ${error.message}`, true);
  }
}

function scheduleRecovery() {
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = setTimeout(checkpointRecovery, 650);
}

function setDirty() {
  state.editRevision++;
  refreshHistoryControls();
  scheduleRecovery();
}

function applyProjectSnapshot(project, selection) {
  state.project = project;
  state.projects = state.projects.map(item => item.id === project.id ? project : item);
  state.selected = project.objects.some(item => item.id === selection) ? selection : null;
  refreshProjectAssets();
  refreshProjectControls();
  byId('scene-title').textContent = project.name;
  setView(state.view);
  updateObjectListState();
}

function commitEdit(label, next, selection = state.selected) {
  if (editingBlocked() || state.play || !currentHistory()) return false;
  try {
    const history = currentHistory();
    const changed = history.execute(label, next, selection);
    applyProjectSnapshot(history.current, history.selection);
    setDirty();
    if (changed) message(`${label}.`);
    return changed;
  } catch (error) {
    applyProjectSnapshot(currentHistory().current, currentHistory().selection);
    message(`Change rejected: ${error.message}`, true);
    return false;
  }
}

function editSelected(label, update) {
  if (!activeObject() || state.play || state.drag) return;
  const next = structuredClone(state.project);
  update(next.objects.find(item => item.id === state.selected));
  commitEdit(label, next);
}

function restoreHistory(direction) {
  if (editingBlocked() || state.play || state.drag) return;
  const restored = currentHistory()?.[direction]();
  if (!restored) return;
  applyProjectSnapshot(restored.project, restored.selection);
  setDirty();
  message(`${direction === 'undo' ? 'Undid' : 'Redid'} ${restored.label.toLowerCase()}.`);
}

function duplicateSelected() {
  const source = activeObject();
  if (!source || state.play || state.drag) return;
  const next = structuredClone(state.project);
  const duplicate = structuredClone(source);
  duplicate.id = next.nextObjectId++;
  duplicate.name = `${source.name.slice(0, 57)} (copy)`;
  duplicate.position[0] = Math.min(10000, duplicate.position[0] + 1);
  next.objects.push(duplicate);
  commitEdit('Duplicate object', next, duplicate.id);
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
  const query = byId('object-search').value.trim().toLowerCase();
  list.replaceChildren(...state.project.objects.filter(object =>
    `${object.name} ${OBJECT_TYPES[object.type].label}`.toLowerCase().includes(query)).map(object => {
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

function selectedModelRig() { return modelRigs.get(`${state.project?.id}:${state.selected}`); }
function animationDuration() { return selectedModelRig()?.model.animations[state.clipIndex]?.duration ?? 2; }

function refreshAnimationControls() {
  const animation = state.animation;
  const object = activeObject();
  const model = object?.type === 'model';
  const record = model ? selectedModelRig() : null;
  const ready = model ? Boolean(record && rigRuntime) : Boolean(animation.engine);
  const clips = record?.model.animations ?? [];
  const locked = Boolean(state.play);
  const play = byId('animation-play');
  play.disabled = !ready || locked || (model && !clips.length);
  play.textContent = animation.playing ? 'Ⅱ Pause preview' : '▶ Play preview';
  byId('animation-time').disabled = !ready || locked || (model && !clips.length);
  byId('animation-blend').disabled = !ready || locked;
  byId('animation-time').max = String(animationDuration());
  byId('animation-time').value = animation.time.toFixed(2);
  byId('animation-blend').value = animation.blend.toFixed(2);
  byId('animation-time-label').textContent = `${animation.time.toFixed(2)} s`;
  byId('animation-blend-label').textContent = `${Math.round(animation.blend * 100)}%`;
  byId('animation-description').textContent = model
    ? `${record?.model.skins.length ?? 0} skins · ${record?.model.nodes.length ?? 0} nodes · ${clips.length} clips`
    : 'Built-in two-joint semaphore rig.';
  byId('animation-status').textContent = animation.error
    ? `Animation preview unavailable: ${animation.error.message}`
    : ready ? (model ? 'Rust/WASM 3D sampling · imported skin weights retained.' : 'Rust/WASM semaphore sampler.')
      : 'Loading the Rust/WASM sampler…';
  byId('animation-clip').disabled = !model || !clips.length || locked;
  byId('animation-clip-row').hidden = !model;
}

function stopAnimation() {
  state.animation.playing = false;
  cancelAnimationFrame(state.animation.frame);
}

function rigNodes(model, overrides = []) {
  const byNode = new Map(overrides.map(value => [value.node, value]));
  return model.nodes.map((node, index) => {
    const override = byNode.get(index);
    return override ? { ...node, ...override, matrix: undefined, usesMatrix: false } : node;
  });
}

async function prepareModelRigs() {
  const generation = ++rigGeneration;
  const project = state.project;
  if (!project || !viewportRenderer) return;
  const objects = project.objects.filter(object => object.type === 'model');
  const wanted = new Set(objects.map(object => `${project.id}:${object.id}`));
  for (const key of modelRigs.keys()) if (!wanted.has(key)) modelRigs.delete(key);
  if (!objects.length) return;
  try {
    rigRuntimePromise ??= createRigEngine();
    const runtime = await rigRuntimePromise;
    if (generation !== rigGeneration || project !== state.project) return;
    rigRuntime = runtime;
    for (const object of objects) {
      const key = `${project.id}:${object.id}`;
      const model = viewportRenderer.getModel(object.id);
      if (!model) continue;
      const overrides = JSON.stringify(object.rigOverrides ?? []);
      const previous = modelRigs.get(key);
      if (previous?.model === model && previous.overrides === overrides) continue;
      const nodes = rigNodes(model, object.rigOverrides);
      modelRigs.set(key, { model, nodes, overrides });
      runtime.setRig(nodes);
      runtime.setAnimation(null);
      viewportRenderer.setModelPose(object.id, runtime.sample(0, { blend: 0, loop: false }));
      rigBinding = null;
    }
    if (activeObject()?.type === 'model') { refreshRigInspector(); sampleAnimation(); }
    render();
  } catch (error) { message(`Model rig: ${error.message}`, true); }
}

function bindModelAnimation(record) {
  const binding = `${state.project.id}:${state.selected}:${state.clipIndex}:${record.overrides}`;
  if (rigBinding !== binding) {
    rigRuntime.setRig(record.nodes);
    rigRuntime.setAnimation(record.model.animations[state.clipIndex] ?? null);
    rigBinding = binding;
  }
}

function quaternionFromEuler(degrees) {
  const [x, y, z] = degrees.map(value => value * Math.PI / 360);
  const cx=Math.cos(x),cy=Math.cos(y),cz=Math.cos(z),sx=Math.sin(x),sy=Math.sin(y),sz=Math.sin(z);
  return [sx*cy*cz+cx*sy*sz, cx*sy*cz-sx*cy*sz, cx*cy*sz+sx*sy*cz, cx*cy*cz-sx*sy*sz];
}
function eulerFromQuaternion([x,y,z,w]) {
  const m13=2*(x*z+y*w);
  return [Math.atan2(2*(x*w-y*z),1-2*(x*x+y*y)), Math.asin(Math.max(-1,Math.min(1,m13))), Math.atan2(2*(z*w-x*y),1-2*(y*y+z*z))].map(v=>v*180/Math.PI);
}

function refreshRigInspector() {
  const object = activeObject();
  const record = selectedModelRig();
  const model = object?.type === 'model' ? record?.model : null;
  byId('rig-details').hidden = !model?.skins.length;
  const clips = model?.animations ?? [];
  byId('animation-clip').replaceChildren(...clips.map((clip,index)=>new Option(clip.name || `Clip ${index+1}`,String(index))));
  state.clipIndex = Math.max(0, Math.min(state.clipIndex, clips.length - 1));
  byId('animation-clip').value = String(state.clipIndex);
  if (!model?.skins.length) return;
  const joints = [...new Set(model.skins.flatMap(skin => skin.joints))];
  if (!joints.includes(state.jointIndex)) state.jointIndex = joints[0];
  byId('rig-joint').replaceChildren(...joints.map(index=>new Option(model.nodes[index].name || `Joint ${index}`,String(index))));
  byId('rig-joint').value = String(state.jointIndex);
  const node = record.nodes[state.jointIndex];
  const values = { translation: node.translation, rotation: eulerFromQuaternion(node.rotation), scale: node.scale };
  for (const input of document.querySelectorAll('[data-joint-vector]')) {
    input.value = Number(values[input.dataset.jointVector][Number(input.dataset.axis)].toFixed(4));
    input.disabled = Boolean(state.play || node.usesMatrix);
  }
  const parent = model.nodes[state.jointIndex].parent;
  byId('rig-parent').textContent = parent >= 0 ? (model.nodes[parent].name || `Node ${parent}`) : 'Root';
  byId('rig-note').textContent = node.usesMatrix ? 'This joint uses an explicit matrix. TRS editing is unavailable.' : 'Edit the rest pose. Mesh weights and inverse bind matrices stay with the imported skin.';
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
  if (activeObject()?.type === 'model') {
    const record = selectedModelRig();
    if (!record || !rigRuntime) return false;
    try {
      bindModelAnimation(record);
      viewportRenderer.setModelPose(state.selected, rigRuntime.sample(animation.time, { blend: animation.blend, loop: byId('animation-loop').checked }));
      refreshAnimationControls();
      render();
      return true;
    } catch (error) { stopAnimation(); animation.error = error; refreshAnimationControls(); return false; }
  }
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
  const duration = Math.max(0.001, animationDuration());
  animation.time += delta;
  if (animation.time > duration) {
    if (byId('animation-loop').checked) animation.time %= duration;
    else { animation.time = duration; stopAnimation(); }
  }
  if (!sampleAnimation()) return;
  if (animation.playing) animation.frame = requestAnimationFrame(animationFrame);
}

function toggleAnimationPreview() {
  const animation = state.animation;
  if (animation.playing) {
    animation.playing = false;
    cancelAnimationFrame(animation.frame);
    refreshAnimationControls();
    return;
  }
  if (activeObject()?.type !== 'model' && !animation.engine) {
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

function loadBackgroundModel() {
  if (!backgroundModelPromise) {
    backgroundModelPromise = fetch(new URL('../models/image-to-3d/background-segmenter.json', import.meta.url))
      .then(response => {
        if (!response.ok) throw new Error(`Segmentation model could not load (HTTP ${response.status}).`);
        return response.json();
      })
      .catch(error => {
        backgroundModelPromise = null;
        throw error;
      });
  }
  return backgroundModelPromise;
}

async function decodeImageCanvas(asset, maxSide) {
  const url = URL.createObjectURL(new Blob([decodeBase64(asset.data)], { type: asset.mime }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, maxSide / image.naturalWidth, maxSide / image.naturalHeight);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Image processing canvas is unavailable.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function resizeCanvas(source, maxSide) {
  const scale = Math.min(1, maxSide / source.width, maxSide / source.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image processing canvas is unavailable.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function canvasBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(`Could not encode ${mime} image.`)), mime, quality);
  });
}

async function encodeCutout(canvas) {
  const blob = await canvasBlob(canvas, 'image/png');
  const prepared = await prepareImageImport(new File([blob], 'cutout.png', { type: blob.type }));
  return { bytes: decodeBase64(prepared.asset.data), mime: prepared.asset.mime };
}

function ensureImageUnchanged(projectId, objectId, sourceData) {
  if (state.project?.id !== projectId) {
    throw new Error('The active project changed while the image was processing. Run the action again.');
  }
  const current = state.project.objects.find(object => object.id === objectId);
  if (current?.type !== 'image' || current.asset.data !== sourceData) {
    throw new Error('The source image changed while it was processing. Run the action again.');
  }
  return current;
}

async function singleViewMesh(canvas, input, result, model) {
  const meshCanvas = resizeCanvas(canvas, 128);
  const meshContext = meshCanvas.getContext('2d', { willReadFrequently: true });
  const meshPixels = meshContext.getImageData(0, 0, meshCanvas.width, meshCanvas.height);
  const alpha = new Uint8Array(meshCanvas.width * meshCanvas.height);
  const depthMask = createMeshSilhouette(
    Uint8Array.from({ length: result.rgba.length / 4 }, (_, pixel) => result.rgba[pixel * 4 + 3]),
    canvas.width,
    canvas.height,
  );
  const imageDepth = predictDepth(input.data, canvas.width, canvas.height, model, depthMask);
  const meshDepth = new Float32Array(meshCanvas.width * meshCanvas.height);
  for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = meshPixels.data[pixel * 4 + 3];
  const silhouette = createMeshSilhouette(alpha, meshCanvas.width, meshCanvas.height);
  meshPixels.data.set(applyMeshSilhouette(
    meshPixels.data, alpha, silhouette, meshCanvas.width, meshCanvas.height,
  ));
  meshContext.putImageData(meshPixels, 0, 0);
  for (let y = 0; y < meshCanvas.height; y++) for (let x = 0; x < meshCanvas.width; x++) {
    const sourceX = Math.min(canvas.width - 1, Math.floor((x + 0.5) * canvas.width / meshCanvas.width));
    const sourceY = Math.min(canvas.height - 1, Math.floor((y + 0.5) * canvas.height / meshCanvas.height));
    meshDepth[y * meshCanvas.width + x] = imageDepth[sourceY * canvas.width + sourceX];
  }
  const texture = await canvasBlob(meshCanvas, 'image/png');
  const textureBytes = new Uint8Array(await texture.arrayBuffer());
  const glb = buildImageMeshGlb({
    rgba: meshPixels.data,
    width: meshCanvas.width,
    height: meshCanvas.height,
    mask: silhouette,
    depth: 0.03,
    depthMap: meshDepth,
    imageDataUri: `data:image/png;base64,${encodeBase64(textureBytes)}`,
  });
  const extent = Math.max(meshCanvas.width, meshCanvas.height);
  return { glb, widthFactor: extent / meshCanvas.width, heightFactor: extent / meshCanvas.height, heightFraction: 1 };
}

async function fourViewMesh(front, files, model, threshold) {
  const canvases = { front };
  for (const view of additionalViews) {
    try {
      const prepared = await prepareImageImport(files[view]);
      canvases[view] = await decodeImageCanvas(prepared.asset, 512);
    } catch (error) {
      throw new Error(`${view} reference: ${error.message}`);
    }
  }
  const prepared = await prepareMultiviewImages(canvases, model, threshold);
  const view = prepared.views.front;
  const heightFraction = view.bounds.height / view.sourceHeight;
  return {
    glb: buildMultiviewMeshGlb(prepared),
    widthFactor: view.bounds.width / view.sourceWidth * view.height / view.width,
    heightFactor: heightFraction,
    heightFraction,
  };
}

async function processSelectedImage(action) {
  const selected = activeObject();
  if (selected?.type !== 'image' || state.play || state.importBusy || state.imageProcessing) return;
  const projectId = state.project.id;
  const objectId = selected.id;
  const files = action === 'four-view'
    ? Object.fromEntries(additionalViews.map(view => [view, byId(`reference-${view}`).files[0]]))
    : null;
  if (files && additionalViews.some(view => !files[view])) return;
  const threshold = Number(byId('background-threshold').value);
  const sourceData = selected.asset.data;
  const sourceAsset = structuredClone(selected.asset);
  state.imageProcessing = true;
  refreshInspector();
  try {
    const canvas = await decodeImageCanvas(sourceAsset, 512);
    const model = await loadBackgroundModel();
    let mesh;
    if (files) {
      mesh = await fourViewMesh(canvas, files, model, threshold);
    } else {
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const input = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = processImageToCutout(input.data, canvas.width, canvas.height, model, threshold);
      context.putImageData(new ImageData(result.rgba, canvas.width, canvas.height), 0, 0);
      if (action === 'remove-background') {
        const { bytes, mime } = await encodeCutout(canvas);
        ensureImageUnchanged(projectId, objectId, sourceData);
        const next = structuredClone(state.project);
        const updated = next.objects.find(object => object.id === objectId);
        updated.asset = { kind: 'image', mime, data: encodeBase64(bytes) };
        commitEdit('Remove image background', next, state.selected);
        return;
      }
      mesh = await singleViewMesh(canvas, input, result, model);
    }
    const { glb } = mesh;
    if (glb.length > MAX_MODEL_BYTES) throw new RangeError('The generated mesh exceeds the 8 MiB model limit.');
    ensureImageUnchanged(projectId, objectId, sourceData);
    const next = structuredClone(state.project);
    if (next.objects.length >= MAX_OBJECTS) throw new RangeError(`A scene can contain up to ${MAX_OBJECTS} objects.`);
    const source = next.objects.find(object => object.id === objectId);
    // The GLB already includes the image aspect ratio. Apply only the remaining scene scale.
    const limitScale = value => Math.max(0.01, Math.min(1000, value));
    const scaleX = limitScale(source.scale[0] * mesh.widthFactor);
    const scaleY = limitScale(source.scale[2] * mesh.heightFactor);
    const meshObject = makeObject(
      next.nextObjectId,
      'model',
      `${source.name.slice(0, 56)} 3D`,
      [source.position[0], source.position[1] + source.scale[2] * mesh.heightFraction / 2 + 0.02, source.position[2]],
      { kind: 'gltf', data: encodeBase64(glb) },
    );
    meshObject.scale = [scaleX, scaleY, Math.min(scaleX, scaleY)];
    next.nextObjectId++;
    next.objects.push(meshObject);
    commitEdit(files ? 'Create four-view mesh' : 'Create full 3D model', next, meshObject.id);
  } catch (error) {
    message(`Image processing failed: ${error.message}`, true);
  } finally {
    state.imageProcessing = false;
    refreshInspector();
  }
}

function refreshProjectAssets() {
  viewportRenderer?.load(state.project);
  prepareModelRigs();
}

function refreshInspector() {
  const object = activeObject();
  const referenceKey = object?.type === 'image' ? `${state.project.id}:${object.id}` : null;
  if (referenceSelection !== referenceKey) {
    for (const view of additionalViews) byId(`reference-${view}`).value = '';
    referenceSelection = referenceKey;
  }
  byId('empty-inspector').hidden = Boolean(object);
  byId('inspector-form').hidden = !object;
  if (!object) return;
  byId('inspect-glyph').textContent = glyphs[object.type];
  byId('inspect-glyph').style.setProperty('--glyph', object.color);
  byId('object-name').value = object.name;
  byId('object-type').textContent = OBJECT_TYPES[object.type].label;
  byId('object-color').value = object.color;
  byId('object-color').disabled = Boolean(state.play) || ['image', 'mesh'].includes(object.type);
  byId('object-color').title = ['image', 'mesh'].includes(object.type) ? 'This asset retains its imported colors.' : 'Object color';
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
    mesh: viewportRenderer?.modelBounds(object.id) ?? [1, 1, 1],
    image: [2, 0.02, 2],
    model: viewportRenderer?.modelBounds(object.id) ?? [1, 1, 1],
  }[object.type].map((size, axis) => size * object.scale[axis]);
  byId('asset-detail-type').textContent = ({
    player: 'Scene spawn marker',
    rig: 'Built-in two-joint planar WASM rig',
    mesh: 'Imported static PM01 mesh',
    image: 'Imported image-texture plane',
    model: 'glTF scene · textured 3D model',
  })[object.type] ?? `Built-in ${OBJECT_TYPES[object.type].label.toLowerCase()}`;
  byId('asset-detail-bounds').textContent = `${dimensions.map(size => size.toFixed(2)).join(' × ')} m`;
  byId('asset-detail-collision').textContent =
    ['cube', 'building', 'sphere', 'tree'].includes(object.type) ? 'Solid in playtest' : 'No collider';
  byId('model-download').hidden = object.type !== 'model';
  byId('image-tools-details').hidden = object.type !== 'image';
  const busy = Boolean(state.play || state.importBusy || state.imageProcessing);
  for (const view of additionalViews) byId(`reference-${view}`).disabled = busy;
  byId('four-view-mesh').disabled = busy || additionalViews.some(view => !byId(`reference-${view}`).files.length);
  for (const id of ['remove-image-background', 'image-to-mesh']) {
    byId(id).disabled = busy;
  }
  byId('background-threshold').disabled = Boolean(state.play || state.imageProcessing);
  for (const input of document.querySelectorAll('[data-vector]')) {
    const values = object[input.dataset.vector];
    input.value = Number(values[Number(input.dataset.axis)].toFixed(2));
  }
  const animationPanel = byId('animation-details');
  animationPanel.hidden = !['rig', 'model'].includes(object.type);
  refreshRigInspector();
  if (['rig', 'model'].includes(object.type)) refreshAnimationControls();
  if (object.type === 'rig') {
    refreshAnimationControls();
    if (!state.animation.engine && !state.animation.loading && !state.animation.error) {
      loadAnimationEngine();
    }
  }
}

function selectObject(id) {
  if (state.selected !== id) { stopAnimation(); state.animation.time = 0; state.animation.error = null; state.clipIndex = 0; }
  state.selected = id;
  currentHistory()?.select(id);
  refreshHistoryControls();
  refreshObjectList();
  refreshInspector();
  if (activeObject()?.type === 'model') sampleAnimation();
  render();
}

function updateObjectListState() {
  refreshObjectList();
  refreshInspector();
  render();
}

function createSceneObject(type, asset = null, customName = null, scale = null) {
  if (state.play || state.drag) return;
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
  const next = {
    ...state.project,
    nextObjectId: id + 1,
    objects: [...state.project.objects, object],
  };
  if (commitEdit(`Add ${name}`, next, object.id)) return object;
}

function removeSelected() {
  const object = activeObject();
  if (!object || state.play || state.drag) return;
  const next = { ...state.project, objects: state.project.objects.filter(item => item.id !== object.id) };
  commitEdit(`Delete ${object.name}`, next, null);
}

async function deleteProject() {
  if (editingBlocked() || state.play || state.drag || state.importBusy || state.saving) return;
  const project = state.project;
  if (!project || !window.confirm(`Delete “${project.name}” from this browser?`)) return;
  state.transitionBusy = true;
  clearTimeout(state.recoveryTimer);
  refreshWorkspaceAvailability();
  try {
    const remaining = state.projects.filter(item => item.id !== project.id);
    const next = remaining[0] ?? createProject('Untitled Game');
    const library = validateProjectStore({
      version: 1,
      activeId: next.id,
      projects: remaining.length ? remaining : [next],
    });
    await (await storage()).save(library);
    for (const saved of library.projects) state.histories.get(saved.id)?.markSaved(saved);
    state.projects = library.projects;
    state.histories.delete(project.id);
    setProject(state.projects.find(item => item.id === library.activeId));
    state.dirty = false;
    byId('save-indicator').textContent = 'Project loaded';
    byId('save-indicator').dataset.dirty = 'false';
    byId('save-indicator').dataset.error = 'false';
    message(`Deleted “${project.name}”.`);
  } catch (error) {
    message(`Could not delete project: ${error.message}`, true);
  } finally {
    state.transitionBusy = false;
    refreshWorkspaceAvailability();
    if (state.dirty) scheduleRecovery();
  }
}

function setProject(project, { saved = true } = {}) {
  if (state.drag) cancelDrag();
  state.project = validateProject(project);
  if (!state.histories.has(project.id)) {
    state.histories.set(project.id, createHistory(state.project, { saved }));
  }
  if (!state.projects.some(item => item.id === state.project.id)) {
    state.projects.unshift(state.project);
  } else {
    state.projects = state.projects.map(item => item.id === state.project.id ? state.project : item);
  }
  state.selected = currentHistory().selection;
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
  refreshHistoryControls();
}

function readProjectLibrary() {
  return storage().then(store => store.readSaved());
}

async function saveProject() {
  if (!state.ready || state.transitionBusy || state.saving || !state.project || state.play || state.drag || state.importBusy) return;
  if (state.recoveryPending) {
    message('Restore or discard the recovered draft before saving.', true);
    return;
  }
  state.saving = true;
  clearTimeout(state.recoveryTimer);
  refreshWorkspaceAvailability();
  try {
    const snapshot = librarySnapshot();
    await (await storage()).save(snapshot);
    for (const project of snapshot.projects) {
      const history = state.histories.get(project.id);
      history?.markSaved(project);
    }
    refreshHistoryControls();
    message(`Saved “${state.project.name}” and the project library on this device.`);
  } catch (error) {
    byId('save-indicator').textContent = 'Save failed · export your work';
    byId('save-indicator').dataset.error = 'true';
    message(`Could not save project: ${error.message}`, true);
  } finally {
    state.saving = false;
    refreshWorkspaceAvailability();
    if (state.dirty) scheduleRecovery();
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
  if (editingBlocked() || state.saving || state.importBusy) return;
  if (state.projects.length >= MAX_PROJECTS) {
    message(`This browser can hold up to ${MAX_PROJECTS} projects. Delete a project before creating another.`, true);
    return;
  }
  const form = byId('new-project-form');
  if (!form.reportValidity()) return;
  try {
    const project = createProject(byId('new-project-name').value, byId('new-project-template').value);
    state.projects.unshift(project);
    setProject(project, { saved: false });
    setDirty();
    byId('save-indicator').textContent = 'Unsaved project';
    byId('save-indicator').dataset.dirty = 'true';
    byId('new-project-dialog').close();
    message(`Created “${project.name}”. Save it to keep it in your project library.`);
  } catch (error) {
    message(error.message, true);
  }
}

async function importProject(file) {
  if (editingBlocked() || state.saving || !file || state.play || state.importBusy) return;
  state.importBusy = true;
  try {
    if (file.size > MAX_FILE_BYTES) throw new RangeError('Project files must be smaller than 24 MiB.');
    const imported = validateProject(JSON.parse(await file.text()));
    await decodeProjectImages(imported);
    if (state.play) throw new Error('Stop playtest before importing a project.');
    if (state.projects.length >= MAX_PROJECTS) throw new RangeError(`This browser can hold up to ${MAX_PROJECTS} projects.`);
    imported.id = `import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    imported.name = imported.name.length > 54 ? `${imported.name.slice(0, 54)} (copy)` : `${imported.name} (copy)`;
    state.projects.unshift(imported);
    setProject(imported, { saved: false });
    setDirty();
    byId('save-indicator').textContent = 'Imported · save to keep';
    byId('save-indicator').dataset.dirty = 'true';
    message(`Imported “${imported.name}”. Save it to keep the copy in this browser.`);
  } catch (error) {
    message(`Could not import project: ${error.message}`, true);
  } finally {
    state.importBusy = false;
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
  if (editingBlocked() || !file || state.play || state.importBusy) return;
  const targetProject = state.project;
  state.importBusy = true;
  try {
    if (!state.project) throw new Error('Create or open a project before importing assets.');
    if (state.project.objects.length >= MAX_OBJECTS) {
      throw new RangeError(`A scene can contain up to ${MAX_OBJECTS} objects.`);
    }
    let type;
    let asset;
    let scale = null;
    let importDetails = '';
    if (/\.(gltf|glb)$/i.test(file.name)) {
      if (file.size > 8 * 1024 * 1024) throw new RangeError('glTF/GLB files must be no larger than 8 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const model = parseGltf(bytes);
      await decodeModelImages(model);
      type = 'model';
      asset = { kind: 'gltf', data: encodeBase64(bytes) };
    } else if (file.name.toLowerCase().endsWith('.pmsh')) {
      if (file.size > MAX_MESH_BYTES) throw new RangeError('PM01 mesh files must be smaller than 192 KiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const vertices = readProp(bytes);
      if (vertices.length / STRIDE > 12_000) {
        throw new RangeError('Studio previews support up to 4,000 mesh triangles.');
      }
      type = 'mesh';
      asset = { kind: 'pmsh', data: encodeBase64(bytes) };
    } else {
      message(`Preparing ${file.name} for import…`);
      const prepared = await prepareImageImport(file);
      const { width, height } = prepared;
      type = 'image';
      asset = prepared.asset;
      // Use the original aspect ratio, including for very narrow artwork. Keep
      // both axes inside the editor's minimum scale without stretching a side.
      const unit = Math.min(Math.max(prepared.sourceWidth, prepared.sourceHeight),
        Math.min(prepared.sourceWidth, prepared.sourceHeight) * 100);
      scale = [prepared.sourceWidth / unit, 1, prepared.sourceHeight / unit];
      if (prepared.optimized) {
        importDetails = ` Texture prepared: ${width} × ${height}, ${(prepared.textureBytes / (1024 * 1024)).toFixed(2)} MiB. Original file unchanged.`;
      }
    }
    if (state.project !== targetProject || state.play) throw new Error('The scene changed during import. Import the asset again in the intended scene.');
    const basename = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 64);
    if (!createSceneObject(type, asset, basename || OBJECT_TYPES[type].label, scale)) return;
    message(`Imported ${file.name} into the scene.${importDetails}`);
  } catch (error) {
    message(`Could not import asset: ${error.message}`, true);
  } finally {
    state.importBusy = false;
    byId('asset-file').value = '';
    refreshInspector();
  }
}

async function decodeModelImages(model) {
  for (const image of model.images) {
    const [width, height] = await imageDimensions(new Blob([image.bytes], { type: image.mime }));
    if (!((width === image.width && height === image.height) || (image.mime === 'image/jpeg' && width === image.height && height === image.width))) {
      throw new Error('Model texture dimensions do not match the image header.');
    }
  }
}

async function decodeProjectImages(project) {
  for (const object of project.objects) {
    if (object.type === 'model') { await decodeModelImages(parseGltf(decodeBase64(object.asset.data))); continue; }
    if (object.type !== 'image') continue;
    const bytes = decodeBase64(object.asset.data);
    const metadata = validateImageBytes(bytes, object.asset.mime);
    const [width, height] = await imageDimensions(new Blob([bytes], { type: object.asset.mime }));
    if (!((width === metadata.width && height === metadata.height) || (object.asset.mime === 'image/jpeg' && width === metadata.height && height === metadata.width))) throw new Error(`Invalid dimensions for ${object.name}.`);
  }
}

function createAssetShelf() {
  const shelf = byId('asset-list');
  shelf.replaceChildren(...Object.entries(OBJECT_TYPES)
    .filter(([type]) => !['camera', 'light', 'mesh', 'image', 'model'].includes(type))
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
  if (state.drag) cancelDrag();
  state.view = view;
  for (const [id, value] of [['scene-view', 'scene'], ['map-view', 'map']]) {
    const button = byId(id);
    const active = value === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  }
  byId('view-label').textContent = view === 'scene' ? 'ISOMETRIC · GRID 1 M' : 'TOP VIEW · GRID 1 M';
  const label = view === 'scene' ? 'Scene' : 'Map';
  const breadcrumb = byId('breadcrumb');
  breadcrumb.replaceChildren(document.createTextNode(state.project?.name ?? 'Untitled Game'));
  const divider = document.createElement('i');
  divider.textContent = '/';
  breadcrumb.append(divider, document.createTextNode(label));
  render();
}

function setTool(tool) {
  if (state.drag) cancelDrag();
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
    'asset-import', 'sample-model', 'snap-toggle', 'snap-step', 'transform-axis', 'focus-selected', 'rename-project', 'shortcuts-toggle',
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
  refreshHistoryControls();
  refreshAnimationControls();
}

function startPlaytest() {
  if (editingBlocked() || state.saving || !state.project || state.play || state.importBusy) return;
  if (state.drag) cancelDrag();
  state.animation.playing = false;
  cancelAnimationFrame(state.animation.frame);
  const editorView = { panX: state.panX, panY: state.panY, zoom: state.zoom, selected: state.selected };
  state.play = {
    editorView,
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
  const editorView = state.play.editorView;
  state.play = null;
  Object.assign(state, editorView);
  updatePlaytestControls(false);
  refreshObjectList();
  refreshInspector();
  refreshHistoryControls();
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

function render() {
  if (!viewportRenderer || !state.project || !canvas.clientWidth || !canvas.clientHeight) return;
  try {
    viewportRenderer.render(state.project, {
      selected: state.selected, view: state.view, zoom: state.zoom,
      panX: state.panX, panY: state.panY,
      width: canvas.clientWidth, height: canvas.clientHeight,
      play: state.play, rigPose: state.animation.pose, jointIndex: state.jointIndex, showSkeleton: true,
    });
  } catch (error) { message(`Viewport: ${error.message}`, true); }
}

function objectAt(screenX, screenY) {
  if (viewportRenderer) {
    const id = viewportRenderer.pick(screenX, screenY);
    return state.project?.objects.find(object => object.id === id) ?? null;
  }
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

function cancelDrag() {
  const drag = state.drag;
  if (!drag) return;
  state.drag = null;
  if (!drag.pan) state.project = currentHistory().current;
  if (canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  delete document.querySelector('.canvas-wrap').dataset.dragging;
  refreshHistoryControls();
  refreshInspector();
  render();
}

canvas.addEventListener('pointerdown', event => {
  if (editingBlocked() || !state.project || state.play || state.drag) return;
  if (event.button === 1 || event.button === 2 || event.altKey) {
    event.preventDefault();
    state.drag = { pointerId: event.pointerId, pan: true, startX: event.clientX, startY: event.clientY, panX: state.panX, panY: state.panY };
  } else if (event.button === 0) {
    const rect = canvas.getBoundingClientRect();
    const hit = objectAt(event.clientX - rect.left, event.clientY - rect.top);
    selectObject(hit?.id ?? null);
    if (!hit || state.tool === 'select') return;
    state.drag = {
      id: hit.id, pointerId: event.pointerId, tool: state.tool,
      startX: event.clientX, startY: event.clientY,
      position: [...hit.position], rotation: [...hit.rotation], scale: [...hit.scale],
    };
    // A preview is detached from the saved library and history until pointerup.
    state.project = structuredClone(state.project);
  } else return;
  canvas.focus();
  canvas.setPointerCapture(event.pointerId);
  document.querySelector('.canvas-wrap').dataset.dragging = 'true';
  refreshHistoryControls();
});
canvas.addEventListener('contextmenu', event => event.preventDefault());

canvas.addEventListener('pointermove', event => {
  const drag = state.drag;
  if (!drag || drag.pointerId !== event.pointerId || state.play) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (drag.pan) {
    state.panX = drag.panX + dx;
    state.panY = drag.panY + dy;
    render();
    return;
  }
  if (Math.hypot(dx, dy) < 2 && !drag.moved) return;
  drag.moved = true;
  const object = activeObject();
  if (!object) return;
  const snap = state.snap || event.shiftKey;
  const step = Number(byId('snap-step').value);
  const quantize = (value, amount) => snap ? Math.round(value / amount) * amount : value;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const axis = { x: 0, y: 1, z: 2 }[state.axis];
  if (drag.tool === 'move') {
    const [worldX, worldZ] = worldDelta(dx, dy, viewport());
    const delta = [worldX, -dy / (viewport().unit * 0.83 * 0.8), worldZ];
    object.position = drag.position.map((value, i) => {
      const movable = axis === undefined ? i !== 1 : i === axis;
      return movable ? clamp(quantize(value + delta[i], step), -10000, 10000) : value;
    });
  } else if (drag.tool === 'rotate') {
    const index = axis ?? 1;
    object.rotation = [...drag.rotation];
    object.rotation[index] = clamp(quantize(drag.rotation[index] + dx, 15), -10000, 10000);
  } else if (drag.tool === 'scale') {
    const factor = Math.exp(clamp(-dy / 100, -10, 10));
    object.scale = drag.scale.map((value, i) => axis === undefined || i === axis
      ? clamp(quantize(value * factor, 0.1), 0.01, 1000) : value);
  }
  refreshInspector();
  render();
});

function endDrag(event) {
  const drag = state.drag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  state.drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  delete document.querySelector('.canvas-wrap').dataset.dragging;
  if (drag.pan) return refreshHistoryControls();
  if (!drag.moved) return cancelPreview();
  commitEdit({ move: 'Move object', rotate: 'Rotate object', scale: 'Scale object' }[drag.tool], state.project);
}
function cancelPreview() {
  state.project = currentHistory().current;
  refreshHistoryControls();
  refreshInspector();
  render();
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', cancelDrag);
canvas.addEventListener('lostpointercapture', cancelDrag);
canvas.addEventListener('wheel', event => {
  if (state.play || state.drag) return;
  event.preventDefault();
  state.zoom = Math.max(0.05, Math.min(8, state.zoom * (event.deltaY < 0 ? 1.08 : 0.92)));
  render();
}, { passive: false });

byId('object-name').addEventListener('change', event => {
  const name = event.target.value.trim();
  editSelected('Rename object', object => { object.name = name; });
});
for (const input of document.querySelectorAll('[data-vector]')) {
  input.addEventListener('change', () => {
    if (!input.value.trim() || !input.checkValidity()) {
      refreshInspector();
      message('Enter a valid transform value.', true);
      return;
    }
    editSelected(`Set ${input.dataset.vector} ${['X', 'Y', 'Z'][Number(input.dataset.axis)]}`, object => {
      object[input.dataset.vector][Number(input.dataset.axis)] = Number(input.value);
    });
  });
}
byId('object-color').addEventListener('change', event => {
  editSelected('Change color', object => { object.color = event.target.value; });
});
byId('object-visible').addEventListener('change', event => {
  editSelected('Change visibility', object => { object.visible = event.target.checked; });
});
byId('undo').addEventListener('click', () => restoreHistory('undo'));
byId('redo').addEventListener('click', () => restoreHistory('redo'));
byId('duplicate-object').addEventListener('click', duplicateSelected);
byId('object-search').addEventListener('input', refreshObjectList);
byId('snap-toggle').addEventListener('click', () => {
  state.snap = !state.snap;
  byId('snap-toggle').setAttribute('aria-pressed', String(state.snap));
});
byId('transform-axis').addEventListener('change', event => { state.axis = event.target.value; });
byId('rename-project').addEventListener('click', () => {
  const name = window.prompt('Project name', state.project?.name);
  if (name !== null) commitEdit('Rename project', { ...state.project, name });
});
byId('shortcuts-toggle').addEventListener('click', () => byId('shortcuts-dialog').showModal());
byId('close-shortcuts').addEventListener('click', () => byId('shortcuts-dialog').close());
byId('focus-selected').addEventListener('click', focusSelected);
function focusSelected() {
  const object = activeObject();
  if (!object || state.play || state.drag) return;
  state.panX = 0;
  state.panY = 0;
  const view = viewport();
  const point = projectPoint(...object.position, view);
  state.panX = view.cx - point.x;
  state.panY = view.cy - point.y;
  render();
}
byId('delete-object').addEventListener('click', removeSelected);
byId('add-object').addEventListener('click', () => createSceneObject('cube'));
byId('save-project').addEventListener('click', saveProject);
byId('export-project').addEventListener('click', exportProject);
byId('delete-project').addEventListener('click', deleteProject);
byId('import-project').addEventListener('click', () => byId('project-file').click());
byId('project-file').addEventListener('change', event => importProject(event.target.files[0]));
byId('sample-model').addEventListener('click', async () => {
  if (state.play || state.importBusy) return;
  byId('sample-model').disabled = true;
  try {
    const response = await fetch(new URL('./assets/skinned-banner.glb', import.meta.url));
    if (!response.ok) throw new Error(`Sample could not load (HTTP ${response.status}).`);
    await importAsset(new File([await response.arrayBuffer()], 'skinned-banner.glb', { type: 'model/gltf-binary' }));
    focusSelected();
  } catch (error) { message(error.message, true); }
  finally { byId('sample-model').disabled = Boolean(state.play); }
});
byId('asset-import').addEventListener('click', () => byId('asset-file').click());
byId('asset-file').addEventListener('change', event => importAsset(event.target.files[0]));
byId('remove-image-background').addEventListener('click', () => processSelectedImage('remove-background'));
for (const view of additionalViews) byId(`reference-${view}`).addEventListener('change', refreshInspector);
byId('four-view-mesh').addEventListener('click', () => processSelectedImage('four-view'));
byId('download-model').addEventListener('click', () => {
  const object = activeObject();
  if (object?.type !== 'model') return;
  const bytes = decodeBase64(object.asset.data);
  const binary = bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
  const url = URL.createObjectURL(new Blob([bytes], { type: binary ? 'model/gltf-binary' : 'model/gltf+json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeFilename(object.name)}.${binary ? 'glb' : 'gltf'}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
byId('image-to-mesh').addEventListener('click', () => processSelectedImage('mesh'));
byId('background-threshold').addEventListener('input', event => {
  byId('background-threshold-label').textContent = `${Math.round(Number(event.target.value) * 100)}%`;
});
byId('animation-clip').addEventListener('change', event => {
  stopAnimation();
  state.clipIndex = Number(event.target.value);
  state.animation.time = 0;
  sampleAnimation();
});
byId('animation-loop').addEventListener('change', sampleAnimation);
byId('rig-joint').addEventListener('change', event => { state.jointIndex = Number(event.target.value); refreshRigInspector(); });
for (const input of document.querySelectorAll('[data-joint-vector]')) {
  input.addEventListener('change', () => {
    const record = selectedModelRig();
    if (!record || !input.checkValidity() || !input.value.trim()) return refreshRigInspector();
    const node = record.nodes[state.jointIndex];
    const override = { node: state.jointIndex, translation: Array.from(node.translation), rotation: Array.from(node.rotation), scale: Array.from(node.scale) };
    const vector = input.dataset.jointVector, axis = Number(input.dataset.axis), value = Number(input.value);
    if (vector === 'rotation') { const angles = eulerFromQuaternion(override.rotation); angles[axis] = value; override.rotation = quaternionFromEuler(angles); }
    else override[vector][axis] = value;
    stopAnimation(); state.animation.blend = 0;
    editSelected('Edit joint rest pose', object => { object.rigOverrides = [...(object.rigOverrides ?? []).filter(item => item.node !== override.node), override]; });
  });
}
byId('rig-reset').addEventListener('click', () => {
  stopAnimation(); state.animation.blend = 0;
  editSelected('Reset joint rest pose', object => { object.rigOverrides = (object.rigOverrides ?? []).filter(item => item.node !== state.jointIndex); });
});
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
  if (editingBlocked() || state.saving || state.play) return refreshProjectControls();
  const project = state.projects.find(item => item.id === event.target.value);
  if (project) {
    setProject(project);
    refreshHistoryControls();
    if (state.dirty) checkpointRecovery();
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
  if (document.querySelector('dialog[open]')) return;
  const key = event.key.toLowerCase();
  const modifier = event.ctrlKey || event.metaKey;
  if (editingBlocked()) {
    if (modifier && ['s', 'z', 'y', 'd'].includes(key)) event.preventDefault();
    return;
  }
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target.isContentEditable;
  if (state.play) {
    const playKey = key === ' ' ? 'space' : key;
    if (playKey === 'escape') {
      event.preventDefault();
      stopPlaytest();
    } else if (!typing && ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'space'].includes(playKey)) {
      event.preventDefault();
      if (playKey === 'space' && !event.repeat) state.play.jumpRequested = true;
      state.play.keys.add(playKey);
    }
    return;
  }
  if (modifier && key === 's') {
    event.preventDefault();
    if (typing) event.target.blur();
    saveProject();
    return;
  }
  if (typing) return;
  if (key === 'escape') { cancelDrag(); selectObject(null); return; }
  if (modifier) {
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      restoreHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    } else if (key === 'd') { event.preventDefault(); duplicateSelected(); }
    return;
  }
  const tool = { q: 'select', w: 'move', e: 'rotate', r: 'scale' }[key];
  if (tool) setTool(tool);
  if (['x', 'y', 'z'].includes(key)) {
    state.axis = state.axis === key ? 'free' : key;
    byId('transform-axis').value = state.axis;
  }
  if (key === 'f') focusSelected();
  if (key === 'delete' || key === 'backspace') { event.preventDefault(); removeSelected(); }
});
window.addEventListener('keyup', event => {
  if (!state.play) return;
  const key = event.key === ' ' ? 'space' : event.key.toLowerCase();
  state.play.keys.delete(key);
});
window.addEventListener('blur', () => { state.play?.keys.clear(); cancelDrag(); });
window.addEventListener('beforeunload', event => {
  if (state.dirty) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('pagehide', checkpointRecovery);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { state.play?.keys.clear(); cancelDrag(); checkpointRecovery(); }
});
new ResizeObserver(render).observe(canvas);

function dismissRecovery() {
  state.recovery = null;
  state.recoveryPending = false;
  byId('recovery-banner').hidden = true;
  refreshWorkspaceAvailability();
}
byId('recovery-restore').addEventListener('click', async () => {
  if (!state.ready || state.transitionBusy || !state.recovery) return;
  state.transitionBusy = true;
  refreshWorkspaceAvailability();
  try {
    const store = validateProjectStore(state.recovery.store);
    if (!store.projects.length) {
      const project = createProject('Untitled Game');
      store.projects = [project];
      store.activeId = project.id;
    }
    for (const project of store.projects) await decodeProjectImages(project);
    const histories = new Map(store.projects.map(project =>
      [project.id, createHistory(project, { saved: false })]));
    state.projects = store.projects;
    state.histories = histories;
    setProject(store.projects.find(project => project.id === store.activeId) ?? store.projects[0], { saved: false });
    dismissRecovery();
    setDirty();
    message('Recovered your draft. Save to keep this version.');
  } catch (error) { message(`Could not recover the draft: ${error.message}`, true); }
  finally {
    state.transitionBusy = false;
    refreshWorkspaceAvailability();
  }
});
byId('recovery-discard').addEventListener('click', async () => {
  if (!state.ready || state.transitionBusy) return;
  state.transitionBusy = true;
  refreshWorkspaceAvailability();
  try {
    await (await storage()).clearRecovery();
    dismissRecovery();
    message('Recovery draft discarded. The saved project is unchanged.');
    if (state.dirty) setDirty();
  } catch (error) { message(`Could not discard draft: ${error.message}`, true); }
  finally {
    state.transitionBusy = false;
    refreshWorkspaceAvailability();
  }
});

async function boot() {
  refreshWorkspaceAvailability();
  message('Loading projects…');
  try {
    viewportRenderer = new StudioViewport(canvas, { onInvalidate: render, onError: error => message(`Viewport: ${error.message ?? error}`, true) });
  } catch (error) { message(`3D viewport unavailable: ${error.message}`, true); }
  createAssetShelf();
  let library = null;
  try {
    library = await readProjectLibrary();
  } catch (error) {
    message(`${error.message} The saved copy is preserved; export your work if saving is unavailable.`, true);
  }
  if (library?.projects.length) {
    state.projects = library.projects;
    setProject(state.projects.find(project => project.id === library.activeId) ?? state.projects[0]);
  } else {
    const project = createProject('Untitled Game');
    state.projects = [project];
    setProject(project, { saved: false });
  }
  try {
    state.recovery = await (await storage()).readRecovery();
    if (state.recovery) {
      state.recoveryPending = true;
      byId('recovery-banner').hidden = false;
      byId('recovery-message').textContent = `Unsaved draft from ${new Date(state.recovery.savedAt).toLocaleString()}. Restore it or keep your saved version.`;
    }
  } catch (error) {
    if (storageOpened) {
      state.recoveryPending = true;
      byId('recovery-banner').hidden = false;
      byId('recovery-restore').disabled = true;
      byId('recovery-message').textContent = `Recovery draft could not be read: ${error.message}`;
    } else {
      message(`Project storage is unavailable. You can edit and export your work. ${error.message}`, true);
    }
  }
  setView('scene');
  setTool('select');
  state.ready = true;
  if (byId('status-message').textContent === 'Loading projects…') message('Ready · WebGL scene editor');
  refreshHistoryControls();
  refreshWorkspaceAvailability();
}

boot().catch(error => message(`Studio could not start: ${error.message}`, true));
