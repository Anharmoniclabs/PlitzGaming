// Compile both stages and reflect the linked uniform and attribute names.
export function linkProgram(gl, vertexSource, fragmentSource) {
    const prg = gl.createProgram();
    if (!prg) throw new Error('Could not allocate a WebGL program.');
    const shaders = [];
    try {
        for (const [kind, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
            const shader = gl.createShader(kind);
            if (!shader) throw new Error('Could not allocate a WebGL shader.');
            shaders.push(shader);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                throw new Error(gl.getShaderInfoLog(shader) || 'WebGL shader compilation failed.');
            }
            gl.attachShader(prg, shader);
        }
        gl.linkProgram(prg);
        if (!gl.getProgramParameter(prg, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(prg) || 'WebGL program link failed.');
        }
        const locations = {prg};
        for (let i = 0; i < gl.getProgramParameter(prg, gl.ACTIVE_UNIFORMS); i++) {
            const {name} = gl.getActiveUniform(prg, i);
            locations[name] = gl.getUniformLocation(prg, name);
        }
        for (let i = 0; i < gl.getProgramParameter(prg, gl.ACTIVE_ATTRIBUTES); i++) {
            const {name} = gl.getActiveAttrib(prg, i);
            locations[name] = gl.getAttribLocation(prg, name);
        }
        return locations;
    } catch (error) {
        gl.deleteProgram(prg);
        throw error;
    } finally {
        for (const shader of shaders) gl.deleteShader(shader);
    }
}
