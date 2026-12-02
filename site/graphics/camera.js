// Column-major transforms for WebGL. Camera basis vectors are orthonormal.
// Screen coordinates start at the top left and use drawing-buffer pixels.
function dot(a, b) {
    return a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
}

function cross(a, b) {
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
}

function normalized(v) {
    const length = Math.hypot(v[0], v[1], v[2]);
    if (!(length > 0) || !Number.isFinite(length)) throw new RangeError('Direction must be finite and nonzero.');
    return [v[0]/length, v[1]/length, v[2]/length];
}

export function modelMatrix(origin, xAxis, yAxis, zAxis = [0,0,1]) {
    return new Float32Array([...xAxis,0, ...yAxis,0, ...zAxis,0, ...origin,1]);
}

// depthRadius is measured from focus toward both clip planes.
export function orthographicCameraMatrix(camera, width, height, depthRadius = 400) {
    if (!(width > 0 && height > 0 && depthRadius > 0 && camera.zoom > 0)) {
        throw new RangeError('Orthographic viewport, zoom and depth radius must be positive.');
    }
    const {right, up, look, focus, zoom, cx, cy} = camera;
    const sx = 2*zoom/width, sy = 2*zoom/height, sz = 1/depthRadius;
    return new Float32Array([
        sx*right[0], sy*up[0], sz*look[0], 0,
        sx*right[1], sy*up[1], sz*look[1], 0,
        sx*right[2], sy*up[2], sz*look[2], 0,
        2*cx/width-1-sx*dot(right,focus), 1-2*cy/height-sy*dot(up,focus), -sz*dot(look,focus), 1
    ]);
}

// Return pixel x/y and signed forward distance from the eye.
export function projectOrthographic(camera, point) {
    const {focus, right, up, look, eye, zoom, cx, cy} = camera;
    const x = point[0]-focus[0], y = point[1]-focus[1], z = point[2]-focus[2];
    return [
        cx + zoom*(x*right[0]+y*right[1]+z*right[2]),
        cy - zoom*(x*up[0]+y*up[1]+z*up[2]),
        (point[0]-eye[0])*look[0] + (point[1]-eye[1])*look[1] + (point[2]-eye[2])*look[2]
    ];
}

// Intersect the screen ray with the horizontal world plane at z.
// A ray parallel to the plane has no unique intersection.
export function unprojectOrthographicPlane(camera, x, y, z) {
    const {right, up, look, focus, zoom, cx, cy} = camera;
    if (Math.abs(look[2]) < 1e-10) return null;
    const u = (x-cx)/zoom, v = (cy-y)/zoom;
    const along = (z-focus[2]-u*right[2]-v*up[2])/look[2];
    return [focus[0]+u*right[0]+v*up[0]+along*look[0],
        focus[1]+u*right[1]+v*up[1]+along*look[1], z];
}

// Positive forward depth maps to clip W. Lens values are focal lengths in NDC.
export function perspectiveCameraMatrix(camera, near = 0.15, far = 625) {
    if (!(near > 0 && far > near && Number.isFinite(far))) {
        throw new RangeError('Perspective distances require 0 < near < far.');
    }
    const {right, up, forward, eye, lensX, lensY} = camera;
    const a = (far+near)/(far-near), b = -2*far*near/(far-near);
    const originDepth = -dot(forward,eye);
    return new Float32Array([
        right[0]*lensX, up[0]*lensY, forward[0]*a, forward[0],
        right[1]*lensX, up[1]*lensY, forward[1]*a, forward[1],
        right[2]*lensX, up[2]*lensY, forward[2]*a, forward[2],
        -dot(right,eye)*lensX, -dot(up,eye)*lensY, originDepth*a+b, originDepth
    ]);
}

// Orthographic directional-light camera. Its depth span is twice its width.
// Direction points from the scene toward the light.
export function sunMatrix(center, direction, radius) {
    if (!(radius > 0) || !Number.isFinite(radius)) throw new RangeError('Light radius must be finite and positive.');
    const z = normalized(direction);
    const x = normalized(cross(Math.abs(z[2]) < 0.95 ? [0,0,1] : [0,1,0], z));
    const y = cross(z,x), s = 1/radius, d = -s/2;
    return new Float32Array([
        x[0]*s,y[0]*s,z[0]*d,0, x[1]*s,y[1]*s,z[1]*d,0,
        x[2]*s,y[2]*s,z[2]*d,0, -dot(x,center)*s,-dot(y,center)*s,-dot(z,center)*d,1
    ]);
}
