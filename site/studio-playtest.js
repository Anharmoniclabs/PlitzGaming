const PLAYER_RADIUS = 0.22;
const WALK_SPEED = 4;
const GRAVITY = 15;
const JUMP_SPEED = 5.8;

export function createPlaytestState(project) {
  const spawn = project.objects.find(object => object.type === 'player' && object.visible);
  return {
    position: spawn ? [spawn.position[0], 0, spawn.position[2]] : [0, 0, 0],
    height: 0,
    verticalVelocity: 0,
    facing: 0,
  };
}

export function stepPlaytest(state, project, keys, deltaSeconds, jumpPressed = false) {
  const dt = Math.max(0, Math.min(0.05, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  let dx = Number(keys.has('d') || keys.has('arrowright')) - Number(keys.has('a') || keys.has('arrowleft'));
  let dz = Number(keys.has('s') || keys.has('arrowdown')) - Number(keys.has('w') || keys.has('arrowup'));
  const magnitude = Math.hypot(dx, dz);
  if (magnitude > 0) {
    dx /= magnitude;
    dz /= magnitude;
    state.facing = Math.atan2(dx, -dz);
  }

  const distance = WALK_SPEED * dt;
  const nextX = state.position[0] + dx * distance;
  if (!collides(nextX, state.position[2], project.objects)) state.position[0] = nextX;
  const nextZ = state.position[2] + dz * distance;
  if (!collides(state.position[0], nextZ, project.objects)) state.position[2] = nextZ;

  if (jumpPressed && state.height === 0) state.verticalVelocity = JUMP_SPEED;
  if (state.height > 0 || state.verticalVelocity > 0) {
    state.height = Math.max(0, state.height + state.verticalVelocity * dt - 0.5 * GRAVITY * dt * dt);
    state.verticalVelocity -= GRAVITY * dt;
    if (state.height === 0) state.verticalVelocity = 0;
  }
  return state;
}

function collides(x, z, objects) {
  if (Math.abs(x) > 10000 || Math.abs(z) > 10000) return true;
  for (const object of objects) {
    if (!object.visible || !['cube', 'building', 'sphere', 'tree'].includes(object.type)) continue;
    const dx = x - object.position[0];
    const dz = z - object.position[2];
    if (object.type === 'cube' || object.type === 'building') {
      const angle = object.rotation[1] * Math.PI / 180;
      const localX = dx * Math.cos(angle) + dz * Math.sin(angle);
      const localZ = -dx * Math.sin(angle) + dz * Math.cos(angle);
      const multiplier = object.type === 'building' ? 1.35 : 1;
      const halfX = 0.46 * object.scale[0] * multiplier + PLAYER_RADIUS;
      const halfZ = 0.46 * object.scale[2] * multiplier + PLAYER_RADIUS;
      if (Math.abs(localX) < halfX && Math.abs(localZ) < halfZ) return true;
    } else {
      const radius = (object.type === 'tree' ? 0.3 : 0.5) *
        Math.max(object.scale[0], object.scale[2]) + PLAYER_RADIUS;
      if (dx * dx + dz * dz < radius * radius) return true;
    }
  }
  return false;
}
