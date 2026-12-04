import { validateProject } from './studio-model.js';

// Keep authoring state separate from a viewport's temporary drag preview. A
// gesture commits once, so undo restores the complete operation in one step.
export function createHistory(project, { limit = 64, selection = null, saved = true } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) {
    throw new RangeError('History limit must be an integer between 1 and 256.');
  }
  let current = snapshot(project, selection);
  let savedProject = saved ? current.project : null;
  const past = [];
  const future = [];

  function result(entry, label) {
    return { project: structuredClone(entry.project), selection: entry.selection, label };
  }

  return {
    get current() { return structuredClone(current.project); },
    get selection() { return current.selection; },
    get dirty() { return !sameValue(current.project, savedProject); },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get undoLabel() { return past.at(-1)?.label ?? ''; },
    get redoLabel() { return future.at(-1)?.label ?? ''; },

    select(id) {
      current.selection = selectionIn(current.project, id);
      return current.selection;
    },

    execute(label, nextProject, nextSelection = current.selection) {
      if (typeof label !== 'string' || !label.trim() || label.length > 80) {
        throw new TypeError('History actions need a label of 1–80 characters.');
      }
      // Validation and cloning happen before any stack or saved-state change.
      const next = snapshot(nextProject, nextSelection);
      if (next.project.id !== current.project.id) {
        throw new TypeError('Use a separate history when switching projects.');
      }
      if (sameValue(next.project, current.project)) {
        current.selection = next.selection;
        return false;
      }
      past.push({ ...current, label: label.trim() });
      if (past.length > limit) past.shift();
      future.length = 0;
      current = next;
      return true;
    },

    undo() {
      if (!past.length) return null;
      const previous = past.pop();
      future.push({ ...current, label: previous.label });
      current = previous;
      return result(current, previous.label);
    },

    redo() {
      if (!future.length) return null;
      const next = future.pop();
      past.push({ ...current, label: next.label });
      current = next;
      return result(current, next.label);
    },

    markSaved(project) {
      const saved = project === undefined ? current.project : validateProject(project);
      if (saved.id !== current.project.id) throw new TypeError('The saved checkpoint belongs to another project.');
      savedProject = saved;
    },

    reset(nextProject, { selection: nextSelection = null, saved: isSaved = true } = {}) {
      const next = snapshot(nextProject, nextSelection);
      current = next;
      past.length = 0;
      future.length = 0;
      savedProject = isSaved ? next.project : null;
    },
  };
}

function selectionIn(project, id) {
  return project.objects.some(object => object.id === id) ? id : null;
}

function snapshot(project, selection) {
  const clean = validateProject(project);
  return {
    project: clean,
    selection: selectionIn(clean, selection),
  };
}

// Compare normalized project data without retaining a serialized asset copy for
// every operation. Base64 strings are immutable and can stay shared by snapshots.
function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}
