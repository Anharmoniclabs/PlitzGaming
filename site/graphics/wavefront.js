import {makeMaterialMesh} from './material-renderer.js';

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

// The parsers take strings and have no file, network or graphics-context dependency.
function records(text, format, visit) {
    if (typeof text !== 'string') throw new TypeError(`${format} source must be text.`);
    let position = 0, line = 0;
    while (position < text.length) {
        const end = text.indexOf('\n', position);
        const raw = text.slice(position, end < 0 ? text.length : end);
        const comment = raw.indexOf('#');
        const content = (comment < 0 ? raw : raw.slice(0, comment)).trim();
        position = end < 0 ? text.length : end + 1;
        line++;
        if (!content) continue;
        const split = content.search(/\s/);
        const op = split < 0 ? content : content.slice(0, split);
        const rest = split < 0 ? '' : content.slice(split).trim();
        visit(op, rest, message => { throw new Error(`${format} line ${line}: ${message}`); });
    }
}

function numbers(rest, counts, fail) {
    const tokens = rest ? rest.split(/\s+/) : [];
    if (!counts.includes(tokens.length)) fail(`Expected ${counts.join(' or ')} numbers.`);
    return tokens.map(token => {
        const value = Number(token);
        if (!decimal.test(token) || !Number.isFinite(Math.fround(value))) fail(`Invalid number '${token}'.`);
        return value;
    });
}

function unit(v, fail) {
    const length = Math.hypot(...v);
    if (!length || !Number.isFinite(length)) fail('Zero-length normal or degenerate face.');
    return v.map(x => x / length);
}

function name(rest, fail) {
    if (!rest) fail('Missing name.');
    const first = rest[0];
    if (first !== '"' && first !== "'") return rest;
    if (rest.length < 3 || rest[rest.length-1] !== first) fail('Invalid quoted name.');
    return rest.slice(1, -1);
}

function indexOf(token, length, fail) {
    if (!/^[+-]?\d+$/.test(token)) fail(`Invalid index '${token}'.`);
    const value = Number(token), index = value < 0 ? length + value : value - 1;
    if (!Number.isSafeInteger(value) || index < 0 || index >= length) fail(`Index '${token}' is out of range.`);
    return index;
}

function faceCorner(token, positions, uvs, normals, fail) {
    const parts = token.split('/');
    if (parts.length > 3 || !parts[0] || !parts[parts.length-1]) fail(`Invalid face corner '${token}'.`);
    return [indexOf(parts[0], positions.length, fail),
        parts[1] ? indexOf(parts[1], uvs.length, fail) : -1,
        parts[2] ? indexOf(parts[2], normals.length, fail) : -1];
}

function faceCross(a, b, c) {
    const ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    const vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    return [uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx];
}

// Choose the interior diagonal of a quad, including a simple concave quad.
// The sum of its two area vectors gives the normal for unshaded face corners.
function triangulate(points, fail) {
    const [a,b,c,d] = points, abc = faceCross(a,b,c);
    if (points.length === 3) return {order:[0,1,2], normal:unit(abc, fail)};
    const acd = faceCross(a,c,d), normal = unit(abc.map((v,i) => v + acd[i]), fail);
    const forward = v => v[0]*normal[0] + v[1]*normal[1] + v[2]*normal[2] > 0;
    if (forward(abc) && forward(acd)) return {order:[0,1,2,0,2,3], normal};
    if (forward(faceCross(a,b,d)) && forward(faceCross(b,c,d))) return {order:[0,1,3,1,2,3], normal};
    fail('Invalid or self-intersecting quad.');
}

/** Import polygonal OBJ positions, RGB vertex colors, UVs, normals and materials.
 * Faces may be triangles or quads. Missing normals use a flat polygon normal.
 * GPU vertexCount includes splits at UV seams, hard normals and material changes.
 */
export function parseOBJ(text) {
    const positions=[], colors=[], normals=[], uvs=[], groups=new Map(), materialLibraries=[];
    const bounds={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]};
    let material='', triangles=0, face=0, byteColors=false;
    records(text,'OBJ',(op,rest,fail) => {
        if (op === 'v') {
            const values=numbers(rest,[3,4,6],fail);
            const w=values.length === 4 ? values[3] : 1;
            if (!w) fail('A homogeneous vertex must have nonzero weight.');
            const p=values.slice(0,3).map(v => v/w);
            if (p.some(v => !Number.isFinite(Math.fround(v)))) fail('Vertex lies outside the renderer coordinate range.');
            const color=values.length === 6 ? values.slice(3) : null;
            if (color?.some(v => v < 0 || v > 255)) fail('RGB vertex colors must be in 0–1 or 0–255.');
            if (color?.some(v => v > 1)) byteColors=true;
            positions.push(p); colors.push(color);
        } else if (op === 'vt') {
            const [u,v=0]=numbers(rest,[1,2,3],fail);
            // DOM images are uploaded by MaterialRenderer with UNPACK_FLIP_Y_WEBGL=false.
            uvs.push([u,1-v]);
        } else if (op === 'vn') {
            normals.push(unit(numbers(rest,[3],fail),fail));
        } else if (op === 'usemtl') {
            material=name(rest,fail);
        } else if (op === 'mtllib') {
            const names=rest.match(/"[^"]*"|'[^']*'|[^\s]+/g);
            if (!names) fail('Missing material library name.');
            for (const n of names) materialLibraries.push(name(n,fail));
        } else if (op === 'f') {
            const tokens=rest.split(/\s+/);
            if (tokens.length !== 3 && tokens.length !== 4) fail('Faces must be triangles or quads. Triangulate larger polygons before export.');
            const corners=tokens.map(t => faceCorner(t,positions,uvs,normals,fail));
            const {order,normal}=triangulate(corners.map(c => positions[c[0]]),fail);
            let group=groups.get(material);
            if (!group) {
                group={positions:[],normals:[],uvs:[],colorIndices:[],indices:[],lookup:new Map()};
                groups.set(material,group);
            }
            const local=corners.map(([pos,tex,norm]) => {
                const key=`${pos}/${tex}/${norm < 0 ? 'f'+face : norm}`;
                if (group.lookup.has(key)) return group.lookup.get(key);
                const index=group.colorIndices.length;
                group.lookup.set(key,index);
                group.positions.push(...positions[pos]);
                group.normals.push(...(normals[norm] || normal));
                group.uvs.push(...(uvs[tex] || [0,0]));
                group.colorIndices.push(pos);
                for (let axis=0;axis<3;axis++) {
                    bounds.min[axis]=Math.min(bounds.min[axis],positions[pos][axis]);
                    bounds.max[axis]=Math.max(bounds.max[axis],positions[pos][axis]);
                }
                return index;
            });
            for (const corner of order) group.indices.push(local[corner]);
            triangles+=order.length/3; face++;
        }
    });
    if (!triangles) throw new Error('OBJ contains no polygon faces.');
    const parts=[];
    let vertexCount=0;
    for (const [material,group] of groups) {
        const palette=[];
        for (const pos of group.colorIndices) {
            const c=colors[pos];
            if (!c) palette.push(1,1,1);
            else for (const v of c) palette.push(byteColors ? v/255 : v);
        }
        parts.push({material,mesh:makeMaterialMesh({...group,colors:palette})});
        vertexCount+=group.colorIndices.length;
    }
    return {parts,bounds,triangles,vertexCount,sourceVertexCount:positions.length,materialLibraries};
}

function diffusePath(rest, fail) {
    // Preserve spaces in filenames. Recognized MTL sampler options precede the path.
    const tokens=rest.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
    let i=0;
    while (i < tokens.length && /^-\w/.test(tokens[i])) {
        const flag=tokens[i++];
        if (['-o','-s','-t'].includes(flag)) {
            const start=i;
            while (i<start+3 && i<tokens.length && decimal.test(tokens[i])) i++;
            if (i===start) fail(`Missing numeric value for ${flag}.`);
        } else {
            const optionSizes={'-blendu':1,'-blendv':1,'-cc':1,'-clamp':1,'-texres':1,'-imfchan':1,'-bm':1,'-boost':1,'-type':1,'-colorspace':1,'-mm':2};
            if (!Object.prototype.hasOwnProperty.call(optionSizes,flag)) fail(`Unsupported diffuse map option '${flag}'.`);
            i+=optionSizes[flag];
        }
    }
    return name(tokens.slice(i).join(' '),fail);
}

/** Read diffuse material tints and texture references. The caller resolves paths. */
export function parseMTL(text) {
    const materials=new Map();
    let current=null;
    records(text,'MTL',(op,rest,fail) => {
        if (op === 'newmtl') {
            const key=name(rest,fail);
            current={color:[1,1,1,1],diffuseMap:null};
            materials.set(key,current);
        } else if (['Kd','d','Tr','map_Kd'].includes(op)) {
            if (!current) fail(`${op} must follow newmtl.`);
            if (op === 'Kd') {
                const [r,g=r,b=r]=numbers(rest,[1,3],fail);
                current.color.splice(0,3,r,g,b);
            } else if (op === 'map_Kd') {
                current.diffuseMap=diffusePath(rest,fail);
            } else {
                const [alpha]=numbers(rest.replace(/^-halo\s+/,''),[1],fail);
                if (alpha<0 || alpha>1) fail('Opacity must be between zero and one.');
                current.color[3]=op==='Tr' ? 1-alpha : alpha;
            }
        }
    });
    return materials;
}
