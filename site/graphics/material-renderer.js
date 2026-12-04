import {linkProgram} from './gl-program.js';
import {sunMatrix} from './camera.js';

const identity = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
const white = [1,1,1,1];
const defaultAmbient = [0.60,0.60,0.60], defaultDiffuse = [0.44,0.44,0.44];
const defaultSpecular = [1,1,1], defaultUnlitShadow = [0.72,0.72,0.72];
const stride = 11;
const attrs = [['aPos',3,0], ['aNorm',3,3], ['aColor',3,6], ['aUV',2,9]];

const worldVS = `
attribute vec3 aPos, aNorm, aColor;
attribute vec2 aUV;
uniform mat4 uModel, uCamera, uLightMatrix;
uniform mat3 uNormal;
varying vec3 vWorld, vNormal, vColor;
varying vec2 vUV;
varying vec4 vShadow;
void main() {
    vec4 p = uModel * vec4(aPos, 1.0);
    vWorld = p.xyz;
    vNormal = uNormal * aNorm;
    vColor = aColor;
    vUV = aUV;
    vShadow = uLightMatrix * p;
    gl_Position = uCamera * p;
}`;

const worldFS = `
uniform sampler2D uImage, uShadow;
uniform vec4 uTint;
uniform vec3 uSun, uEye, uAmbient, uDiffuse, uSpecularColor, uUnlitShadow;
uniform float uUsesImage, uCutoff, uShadowTexel, uReceives, uUnlit, uSpecular, uShininess, uOpaque, uMask, uDoubleSided;
varying vec3 vWorld, vNormal, vColor;
varying vec2 vUV;
varying vec4 vShadow;

float visibility(vec3 n) {
    if (uReceives < 0.5) return 1.0;
    vec3 p = (vShadow.xyz / vShadow.w) * 0.5 + 0.5;
    if (any(lessThanEqual(p, vec3(0.0))) || any(greaterThanEqual(p, vec3(1.0)))) return 1.0;
    float slope = 1.0 - abs(dot(n, uSun));
    float z = p.z - (0.00050 + 0.00165 * slope);
    float lit = 0.0;
    for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
            vec2 packedDepth = texture2D(uShadow, p.xy + vec2(float(x), float(y)) * uShadowTexel).rg;
            lit += step(z, packedDepth.r + packedDepth.g / 255.0);
        }
    }
    return lit / 9.0;
}
void main() {
    vec4 base = uTint * vec4(vColor, 1.0);
    if (uUsesImage > 0.5) base *= texture2D(uImage, vUV);
    if (uOpaque > 0.5) base.a = 1.0;
    if (uMask > 0.5 ? base.a < uCutoff : base.a <= uCutoff) discard;
    if (uMask > 0.5) base.a = 1.0;
    vec3 n = normalize(vNormal);
    if (uDoubleSided > 0.5 && !gl_FrontFacing) n = -n;
    float lit = visibility(n);
    float diffuse = max(dot(n, uSun), 0.0);
    vec3 light = uAmbient + uDiffuse * diffuse * lit;
    vec3 halfVector = normalize(normalize(uEye - vWorld) + uSun);
    float highlight = uSpecular * pow(max(dot(n, halfVector), 0.0), uShininess) * lit * step(0.01,diffuse);
    vec3 shaded = base.rgb * light + uSpecularColor * highlight;
    vec3 unlitColor = base.rgb * mix(uUnlitShadow, vec3(1.0), lit);
    gl_FragColor = vec4(mix(shaded, unlitColor, uUnlit), base.a);
}`;

const depthVS = `
attribute vec3 aPos;
attribute vec2 aUV;
uniform mat4 uModel, uCamera;
varying vec2 vUV;
void main() {
    vUV = aUV;
    gl_Position = uCamera * uModel * vec4(aPos, 1.0);
}`;

const depthFS = `
varying vec2 vUV;
uniform sampler2D uImage;
uniform float uUsesImage, uCutoff, uOpacity, uOpaque, uMask;
void main() {
    float alpha = uOpacity;
    if (uUsesImage > 0.5) alpha *= texture2D(uImage, vUV).a;
    if (uOpaque > 0.5) alpha = 1.0;
    if (uMask > 0.5 ? alpha < uCutoff : alpha <= uCutoff) discard;
    // Two color channels retain depth on WebGL 1 without a depth-texture extension.
    float scaled = gl_FragCoord.z * 255.0;
    gl_FragColor = vec4(floor(scaled)/255.0, fract(scaled), 0.0, 1.0);
}`;

function textureSettings(gl, filter) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

// The second pass samples an RGBA8 depth encoding. Both the color texture
// and 16-bit depth attachment are core WebGL 1 formats on desktop and mobile.
function shadowTarget(gl, limit) {
    const maximum = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), limit);
    for (let size = 2**Math.floor(Math.log2(maximum)); size >= 1; size /= 2) {
        const framebuffer = gl.createFramebuffer();
        const image = gl.createTexture();
        const depth = gl.createRenderbuffer();
        let complete = false;
        try {
            if (!framebuffer || !image || !depth) continue;
            gl.bindTexture(gl.TEXTURE_2D, image);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,size,size,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
            textureSettings(gl, gl.NEAREST);
            gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,image,0);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
            complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
            if (complete) return {framebuffer, image, depth, size};
        } finally {
            gl.bindFramebuffer(gl.FRAMEBUFFER,null);
            gl.bindRenderbuffer(gl.RENDERBUFFER,null);
            gl.bindTexture(gl.TEXTURE_2D,null);
            if (!complete) {
                gl.deleteRenderbuffer(depth);
                gl.deleteTexture(image);
                gl.deleteFramebuffer(framebuffer);
            }
        }
    }
    throw new Error('Could not allocate a WebGL scene shadow target.');
}

export function makeMaterialMesh(data) {
    const {positions, normals, colors, uvs, indices} = data;
    const count = positions.length / 3;
    if (!Number.isInteger(count) || (normals && normals.length !== count*3)
        || (colors && colors.length !== count*3) || (uvs && uvs.length !== count*2))
        throw new Error('Mesh attributes have incompatible vertex counts.');
    const vertices = new Float32Array(count * stride);
    for (let i=0; i<count; i++) {
        const p=i*3, t=i*2, dst=i*stride;
        vertices[dst]=positions[p]; vertices[dst+1]=positions[p+1]; vertices[dst+2]=positions[p+2];
        vertices[dst+3]=normals ? normals[p] : 0;
        vertices[dst+4]=normals ? normals[p+1] : 0;
        vertices[dst+5]=normals ? normals[p+2] : 1;
        vertices[dst+6]=colors ? colors[p] : 1;
        vertices[dst+7]=colors ? colors[p+1] : 1;
        vertices[dst+8]=colors ? colors[p+2] : 1;
        if (uvs) { vertices[dst+9]=uvs[t]; vertices[dst+10]=uvs[t+1]; }
    }
    if (!vertices.every(Number.isFinite)) throw new RangeError('Mesh attributes must be finite.');
    if ((indices ? indices.length : count) % 3 !== 0) throw new RangeError('A triangle requires three vertices or indices.');
    if (!indices) return {vertices, indices:null, count};
    let maxIndex = 0;
    for (const i of indices) {
        if (!Number.isInteger(i) || i<0 || i>=count) throw new RangeError('Mesh index out of range.');
        if (i>maxIndex) maxIndex=i;
    }
    return {vertices, indices:maxIndex<=65535 ? new Uint16Array(indices) : new Uint32Array(indices), count:indices.length};
}

// Inverse transpose including reflections and non-uniform sprite dimensions.
// The cofactors avoid matrix inversion and translation does not affect normals.
function normalMatrix(m,out) {
    const a=m[0],b=m[1],c=m[2], d=m[4],e=m[5],f=m[6], g=m[8],h=m[9],i=m[10];
    const x=e*i-f*h, y=f*g-d*i, z=d*h-e*g;
    const inv=1/(a*x+b*y+c*z || 1);
    out[0]=x*inv; out[1]=y*inv; out[2]=z*inv;
    out[3]=(h*c-i*b)*inv; out[4]=(i*a-g*c)*inv; out[5]=(g*b-h*a)*inv;
    out[6]=(b*f-c*e)*inv; out[7]=(c*d-a*f)*inv; out[8]=(a*e-b*d)*inv;
    return out;
}

// Callers using an existing GL context own loss/restore and rebuild this pass on
// restore. CPU mesh and texture handles may be submitted again to the new pass.
export function createMaterialPass(gl, {shadowSize = 1024, allowShadowFallback = false} = {}) {
    if (!Number.isSafeInteger(shadowSize) || shadowSize < 1) {
        throw new RangeError('Shadow size must be a positive integer.');
    }
    const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    const preamble = 'precision ' + (precision?.precision ? 'highp' : 'mediump') + ' float;\n';
    const world = linkProgram(gl, preamble+worldVS, preamble+worldFS);
    let depth, target, whiteTexture;
    const uploaded = new Map(), images = new Map();
    const normal = new Float32Array(9);
    let disposed = false;

    function release(handle) {
        const mesh = uploaded.get(handle);
        if (mesh) {
            gl.deleteBuffer(mesh.buffer);
            if (mesh.indexBuffer) gl.deleteBuffer(mesh.indexBuffer);
            uploaded.delete(handle);
        }
        const image = images.get(handle);
        if (image) {
            gl.deleteTexture(image);
            images.delete(handle);
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        for (const mesh of uploaded.keys()) release(mesh);
        for (const image of images.keys()) release(image);
        if (whiteTexture) gl.deleteTexture(whiteTexture);
        if (target) {
            gl.deleteRenderbuffer(target.depth);
            gl.deleteTexture(target.image);
            gl.deleteFramebuffer(target.framebuffer);
        }
        gl.deleteProgram(world.prg);
        if (depth) gl.deleteProgram(depth.prg);
    }

    try {
        depth = linkProgram(gl, preamble+depthVS, preamble+depthFS);
        gl.activeTexture(gl.TEXTURE0);
        try {
            target = shadowTarget(gl, shadowSize);
        } catch (error) {
            if (!allowShadowFallback) throw error;
            target = {framebuffer:null, image:null, depth:null, size:0};
        }
        whiteTexture = gl.createTexture();
        if (!whiteTexture) throw new Error('Could not allocate the default material texture.');
        gl.bindTexture(gl.TEXTURE_2D,whiteTexture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
        textureSettings(gl,gl.LINEAR);
    } catch (error) {
        dispose();
        throw error;
    }
    const uintIndices = typeof gl.texStorage2D === 'function' || !!gl.getExtension('OES_element_index_uint');
    const stats = {drawCalls:0, shadowDrawCalls:0, triangles:0, shadowTriangles:0, shadowSize:target.size};

    function uploadTexture(handle) {
        if (!handle) return whiteTexture;
        if (images.has(handle)) return images.get(handle);
        const image = gl.createTexture();
        if (!image) throw new Error('Could not allocate a material texture.');
        try {
            gl.bindTexture(gl.TEXTURE_2D,image);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
            const sampler = handle.sampler;
            let source = handle.uploadSource || handle.source;
            let width = source.naturalWidth || source.width;
            let height = source.naturalHeight || source.height;
            const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE);
            if (!(width > 0 && height > 0) || width > maximum || height > maximum) {
                throw new RangeError('Image exceeds the device texture limit.');
            }
            const powerOfTwo = value => value > 0 && (value & (value - 1)) === 0;
            const needsRepeat = sampler && ((sampler.wrapS ?? gl.REPEAT) !== gl.CLAMP_TO_EDGE ||
                (sampler.wrapT ?? gl.REPEAT) !== gl.CLAMP_TO_EDGE);
            const needsMips = sampler && ![gl.NEAREST, gl.LINEAR].includes(sampler.minFilter ?? gl.LINEAR);
            if (sampler && (!powerOfTwo(width) || !powerOfTwo(height)) && (needsRepeat || needsMips)) {
                // WebGL 1 requires power-of-two storage for repeat and mipmaps.
                // Resampling retains the image's full normalized UV domain.
                width = 2 ** Math.ceil(Math.log2(width));
                height = 2 ** Math.ceil(Math.log2(height));
                if (width > maximum || height > maximum) throw new RangeError('Texture sampler exceeds the device limit.');
                const surface = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
                surface.width = width; surface.height = height;
                const context = surface.getContext('2d');
                if (!context) throw new Error('Could not prepare the texture sampler.');
                context.drawImage(source, 0, 0, width, height);
                handle.uploadSource = source = surface;
            }
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
            textureSettings(gl,gl.LINEAR);
            if (sampler) {
                const mipmaps = powerOfTwo(width) && powerOfTwo(height);
                const min = sampler.minFilter ?? gl.LINEAR;
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, sampler.magFilter ?? gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER,
                    mipmaps || min === gl.NEAREST || min === gl.LINEAR ? min : gl.LINEAR);
                if (mipmaps) {
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, sampler.wrapS ?? gl.REPEAT);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, sampler.wrapT ?? gl.REPEAT);
                    if (min !== gl.NEAREST && min !== gl.LINEAR) gl.generateMipmap(gl.TEXTURE_2D);
                }
            }
            images.set(handle,image);
            return image;
        } catch (error) {
            gl.deleteTexture(image);
            throw error;
        }
    }

    function uploadMesh(mesh) {
        const cached = uploaded.get(mesh);
        if (cached && cached.version === (mesh.version ?? 0)) return cached;
        let {vertices, indices} = mesh;
        const wide = indices instanceof Uint32Array;
        // WebGL 1 devices without the uint extension draw the same triangles
        // from an expanded vertex buffer, preserving submission order.
        if (wide && !uintIndices) {
            vertices = new Float32Array(indices.length * stride);
            for (let i = 0; i < indices.length; i++) {
                const start = indices[i] * stride;
                vertices.set(mesh.vertices.subarray(start,start+stride),i*stride);
            }
            indices = null;
        }
        if (cached) {
            gl.bindBuffer(gl.ARRAY_BUFFER, cached.buffer);
            gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
            cached.version = mesh.version ?? 0;
            return cached;
        }
        const buffer = gl.createBuffer();
        if (!buffer) throw new Error('Could not allocate a material vertex buffer.');
        let indexBuffer = null;
        try {
            gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
            gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
            if (indices) {
                indexBuffer = gl.createBuffer();
                if (!indexBuffer) throw new Error('Could not allocate a material index buffer.');
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indexBuffer);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
            }
            const buffers = {buffer,indexBuffer,indexType:wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,version:mesh.version ?? 0};
            uploaded.set(mesh,buffers);
            return buffers;
        } catch (error) {
            if (indexBuffer) gl.deleteBuffer(indexBuffer);
            gl.deleteBuffer(buffer);
            throw error;
        }
    }

    function setArrays(program, enabled) {
        for (const [name] of attrs) {
            if (program[name] === undefined) continue;
            if (enabled) gl.enableVertexAttribArray(program[name]);
            else gl.disableVertexAttribArray(program[name]);
        }
    }

    function draw(item, program, isShadow) {
        const {mesh, texture, model=identity, color=white} = item;
        if (!mesh?.count) return;
        const buffers = uploadMesh(mesh);
        gl.bindBuffer(gl.ARRAY_BUFFER,buffers.buffer);
        for (const [name,size,offset] of attrs) {
            if (program[name] !== undefined) {
                gl.vertexAttribPointer(program[name],size,gl.FLOAT,false,stride*4,offset*4);
            }
        }
        gl.uniformMatrix4fv(program.uModel,false,model);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,uploadTexture(texture));
        gl.uniform1f(program.uUsesImage,texture ? 1 : 0);
        gl.uniform1f(program.uOpaque,item.opaque ? 1 : 0);
        gl.uniform1f(program.uMask,item.mask ? 1 : 0);
        if (item.doubleSided === false) {
            gl.enable(gl.CULL_FACE);
            gl.cullFace(gl.BACK);
            const determinant = model[0]*(model[5]*model[10]-model[6]*model[9])
                - model[4]*(model[1]*model[10]-model[2]*model[9])
                + model[8]*(model[1]*model[6]-model[2]*model[5]);
            gl.frontFace(determinant < 0 ? gl.CW : gl.CCW);
        } else gl.disable(gl.CULL_FACE);
        const cutoff = typeof item.cutout === 'number' ? item.cutout : (item.cutout ? 0.10 : 0.001);
        gl.uniform1f(program.uCutoff,isShadow ? (item.shadowCutoff ?? Math.max(cutoff,0.32)) : cutoff);
        if (isShadow) {
            gl.uniform1f(program.uOpacity,color[3]);
        } else {
            gl.uniformMatrix3fv(program.uNormal,false,normalMatrix(model,normal));
            gl.uniform4fv(program.uTint,color);
            gl.uniform1f(program.uUnlit,item.unlit ? 1 : 0);
            gl.uniform1f(program.uDoubleSided,item.doubleSided === true ? 1 : 0);
            gl.uniform1f(program.uReceives,!target.size || item.receiveShadow === false ? 0 : 1);
            gl.uniform1f(program.uSpecular,item.specular ?? 0);
            gl.uniform1f(program.uShininess,Math.max(1,item.shininess ?? 32));
        }
        if (buffers.indexBuffer) {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,buffers.indexBuffer);
            gl.drawElements(gl.TRIANGLES,mesh.count,buffers.indexType,0);
        } else {
            gl.drawArrays(gl.TRIANGLES,0,mesh.count);
        }
        if (isShadow) {
            stats.shadowDrawCalls++;
            stats.shadowTriangles += mesh.count/3;
        } else {
            stats.drawCalls++;
            stats.triangles += mesh.count/3;
        }
    }

    function render(scene, {loadColor = false, loadDepth = false} = {}) {
        if (disposed) return false;
        const {items,viewProjection,lightViewProjection,eye,lightDirection,lighting = {}} = scene;
        const magnitude = Math.hypot(...lightDirection);
        if (!(magnitude > 0) || !Number.isFinite(magnitude)) throw new RangeError('Invalid directional light.');
        const sun = lightDirection.map(v => v/magnitude);
        stats.drawCalls = stats.shadowDrawCalls = stats.triangles = stats.shadowTriangles = 0;
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.CULL_FACE);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        gl.colorMask(true,true,true,true);
        gl.disable(gl.BLEND);
        // Unbind the sampled depth texture before attaching it for the next write.
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D,null);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,whiteTexture);
        gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer);
        try {
            if (target.size) {
            gl.viewport(0,0,target.size,target.size);
            gl.clearColor(1,1,1,1);
            gl.clearDepth(1);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            gl.useProgram(depth.prg);
            setArrays(depth,true);
            gl.uniformMatrix4fv(depth.uCamera,false,lightViewProjection);
            gl.uniform1i(depth.uImage,0);
            for (const item of items) {
                if (item.castShadow !== false && !item.background) draw(item,depth,true);
            }
            }
        } finally {
            setArrays(depth,false);
            gl.bindFramebuffer(gl.FRAMEBUFFER,null);
            gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
        }

        const clear = (loadColor ? 0 : gl.COLOR_BUFFER_BIT) | (loadDepth ? 0 : gl.DEPTH_BUFFER_BIT);
        if (clear) {
            const bg = scene.clearColor || [0.10,0.12,0.18,1];
            gl.clearColor(bg[0],bg[1],bg[2],bg[3] ?? 1);
            gl.clear(clear);
        }
        gl.useProgram(world.prg);
        setArrays(world,true);
        try {
            gl.uniformMatrix4fv(world.uCamera,false,viewProjection);
            gl.uniformMatrix4fv(world.uLightMatrix,false,lightViewProjection);
            gl.uniform3fv(world.uEye,eye);
            gl.uniform3fv(world.uSun,sun);
            gl.uniform3fv(world.uAmbient,lighting.ambient || defaultAmbient);
            gl.uniform3fv(world.uDiffuse,lighting.diffuse || defaultDiffuse);
            gl.uniform3fv(world.uSpecularColor,lighting.specular || defaultSpecular);
            gl.uniform3fv(world.uUnlitShadow,lighting.unlitShadow || defaultUnlitShadow);
            gl.uniform1f(world.uShadowTexel,1/(target.size || 1));
            gl.uniform1i(world.uImage,0);
            gl.uniform1i(world.uShadow,1);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D,target.image || whiteTexture);
            gl.activeTexture(gl.TEXTURE0);
            gl.disable(gl.DEPTH_TEST);
            gl.depthMask(false);
            for (const item of items) if (item.background) draw(item,world,false);
            gl.enable(gl.DEPTH_TEST);
            gl.depthMask(true);
            for (const item of items) if (!item.background && !item.overlay && !item.blend && !item.cutout) draw(item,world,false);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
            for (const item of items) if (!item.background && !item.overlay && !item.blend && item.cutout) draw(item,world,false);
            // Callers submit translucent items back to front. They test opaque
            // depth without writing it so overlapping transparent objects blend.
            gl.depthMask(false);
            for (const item of items) if (!item.background && !item.overlay && item.blend) draw(item,world,false);
            gl.disable(gl.DEPTH_TEST);
            for (const item of items) if (item.overlay) draw(item,world,false);
        } finally {
            gl.depthMask(true);
            gl.enable(gl.DEPTH_TEST);
            gl.disable(gl.BLEND);
            setArrays(world,false);
        }
        return true;
    }
    return {backend:'webgl',render,release,dispose,stats};
}

// Canvas-owned adapter. Mesh attributes and image sources remain in CPU
// handles; after context restoration resources are recreated on first use.
export class MaterialRenderer {
    constructor(canvas, {shadowSize = 1024, allowShadowFallback = false} = {}) {
        this.canvas = canvas;
        const gl = canvas.getContext('webgl',{alpha:false, antialias:true, depth:true, stencil:false,
            preserveDrawingBuffer:false, powerPreference:'high-performance'});
        if (!gl) throw new Error('WebGL context unavailable.');
        this.gl = gl;
        this.disposed = false;
        this.lost = false;
        this.backend = createMaterialPass(gl,{shadowSize,allowShadowFallback});
        this.onLost = event => {
            event.preventDefault();
            this.lost = true;
            this.backend = null;
        };
        this.onRestored = () => {
            if (this.disposed) return;
            try {
                this.backend = createMaterialPass(gl,{shadowSize,allowShadowFallback});
                this.lost = false;
            } catch (error) {
                this.lost = true;
                console.warn('Material renderer restore failed.',error);
            }
        };
        canvas.addEventListener('webglcontextlost',this.onLost);
        canvas.addEventListener('webglcontextrestored',this.onRestored);
    }
    static sunMatrix(center,direction,radius) { return sunMatrix(center,direction,radius); }
    get ready() { return !!this.backend && !this.disposed && !this.gl.isContextLost(); }
    get stats() { return this.backend?.stats || null; }
    mesh(data) { return makeMaterialMesh(data); }
    texture(source) { return {source}; }
    updateTexture(handle,source) {
        this.release(handle);
        handle.source = source;
        delete handle.uploadSource;
    }
    release(handle) { this.backend?.release(handle); }
    render(scene) {
        return this.ready && this.backend.render(scene);
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.canvas.removeEventListener('webglcontextlost',this.onLost);
        this.canvas.removeEventListener('webglcontextrestored',this.onRestored);
        if (!this.gl.isContextLost()) this.backend?.dispose();
        this.backend = null;
    }
}
