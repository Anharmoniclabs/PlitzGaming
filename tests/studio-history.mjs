import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory } from '../site/studio/studio-history.js';
import { createProject, makeObject } from '../site/studio/studio-model.js';

test('history groups a completed drag and restores its selection through undo and redo', () => {
  const project = createProject('Scene');
  const history = createHistory(project);
  history.select(3);
  const drag = history.current;
  for (let i = 1; i <= 100; i++) drag.objects[2].position[0] = i / 10;
  assert.equal(history.canUndo, false, 'viewport previews do not change authoring history');
  assert.equal(history.execute('Move Player Start', drag, 3), true);
  assert.equal(history.undoLabel, 'Move Player Start');
  assert.equal(history.dirty, true);
  history.select(1);
  const undone = history.undo();
  assert.equal(undone.selection, 3);
  assert.equal(undone.project.objects[2].position[0], 0);
  assert.equal(history.dirty, false);
  assert.equal(history.canUndo, false, 'one gesture creates one undo step');
  const redone = history.redo();
  assert.equal(redone.selection, 1, 'redo restores the selection at undo time');
  assert.equal(redone.project.objects[2].position[0], 10);
  assert.equal(history.dirty, true);
});

test('invalid edits and resets leave scene, saved marker and redo intact', () => {
  const history = createHistory(createProject('Scene'));
  const changed = history.current;
  changed.name = 'Changed';
  history.execute('Rename project', changed);
  history.undo();
  const before = history.current;
  const invalid = history.current;
  invalid.objects[0].scale[0] = 0;
  assert.throws(() => history.execute('Bad scale', invalid), /scale/);
  assert.throws(() => history.reset(invalid), /scale/);
  assert.throws(() => history.execute('Other project', createProject('Other')), /switching projects/);
  assert.deepEqual(history.current, before);
  assert.equal(history.dirty, false);
  assert.equal(history.canRedo, true);
  assert.equal(history.redo().project.name, 'Changed');
});

test('no-op edits retain redo, while a new edit creates a new branch', () => {
  const history = createHistory(createProject('Scene'));
  const renamed = history.current;
  renamed.objects[0].name = 'Main Camera';
  history.execute('Rename camera', renamed);
  history.undo();
  const equivalent = history.current;
  equivalent.name = ` ${equivalent.name} `;
  assert.equal(history.execute('Trimmed name', equivalent, 2), false);
  assert.equal(history.selection, 2);
  assert.equal(history.canRedo, true);
  const moved = history.current;
  moved.objects[1].position[1] = 9;
  history.execute('Move sunlight', moved);
  assert.equal(history.canRedo, false);
  assert.equal(history.redo(), null);
  assert.equal(history.undo().selection, 2);
});

test('caller mutations cannot rewrite retained history or saved state', () => {
  const source = createProject('Source');
  const history = createHistory(source);
  source.name = 'Outside mutation';
  assert.equal(history.current.name, 'Source');
  const edit = history.current;
  edit.name = 'New name';
  history.execute('Rename', edit);
  history.markSaved();
  edit.name = 'Mutated after execute';
  const current = history.current;
  current.objects[0].position[0] = 900;
  assert.equal(history.current.objects[0].position[0], 0);
  assert.equal(history.current.name, 'New name');
  const undo = history.undo();
  undo.project.name = 'Mutated undo result';
  assert.equal(history.current.name, 'Source');
  assert.equal(history.dirty, true);
  const redo = history.redo();
  redo.project.objects.length = 0;
  assert.equal(history.current.objects.length, 3);
  assert.equal(history.dirty, false);
});

test('bounded history drops oldest operations without losing the saved checkpoint', () => {
  const history = createHistory(createProject('Scene'), { limit: 2, saved: false });
  assert.equal(history.dirty, true);
  for (let i = 1; i <= 3; i++) {
    const next = history.current;
    next.objects[0].position[0] = i;
    history.execute(`Move ${i}`, next);
    if (i === 1) history.markSaved();
  }
  assert.equal(history.undo().project.objects[0].position[0], 2);
  assert.equal(history.undo().project.objects[0].position[0], 1);
  assert.equal(history.dirty, false);
  assert.equal(history.undo(), null);
  assert.equal(history.redoLabel, 'Move 2');
  history.reset(createProject('Fresh'), { saved: false, selection: 999 });
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  assert.equal(history.selection, null);
  assert.equal(history.dirty, true);
  history.markSaved();
  assert.equal(history.dirty, false);
  assert.throws(() => createHistory(createProject('Bad'), { limit: Infinity }), /History limit/);
});

test('deleting a selection clears it and undo restores the object and selection', () => {
  const project = createProject('Scene');
  project.objects.push(makeObject(project.nextObjectId++, 'cube', 'Cube'));
  const history = createHistory(project, { selection: 4 });
  const next = history.current;
  next.objects = next.objects.filter(object => object.id !== 4);
  history.execute('Delete Cube', next);
  assert.equal(history.selection, null);
  const restored = history.undo();
  assert.equal(restored.selection, 4);
  assert.equal(restored.project.objects.at(-1).name, 'Cube');
});

test('an asynchronous save marks its captured checkpoint without losing newer edits', () => {
  const history = createHistory(createProject('Scene'), { saved: false });
  const saving = history.current;
  const next = history.current;
  next.name = 'Changed during save';
  history.execute('Rename during save', next);
  history.markSaved(saving);
  assert.equal(history.current.name, 'Changed during save');
  assert.equal(history.dirty, true);
  history.undo();
  assert.equal(history.dirty, false, 'undo returns to the checkpoint that actually reached storage');
  saving.name = 'Caller mutation';
  assert.equal(history.dirty, false, 'saved input was detached');
  assert.throws(() => history.markSaved(createProject('Other')), /another project/);
  assert.equal(history.dirty, false, 'rejected checkpoint preserves the previous saved marker');
});
