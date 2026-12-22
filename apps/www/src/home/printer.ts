/** Lid tilt, tier height and gap, in radii. */
export interface Shape {
  k: number;
  tier: number;
  gap: number;
}

/** One database: the centre of its lid, its radius, and optionally where its dots stop. */
export interface Solid {
  x: number;
  y: number;
  r: number;
  low?: number;
  span?: [number, number];
}

export interface Frame {
  /** 0 and 1 are the page's own ink, 2 is yellow on green, 3 is green. */
  ink?: number;
  dim?: number;
  /** Where the light comes from. */
  angle?: number;
  /** How far a band of light has travelled down each database; -9 is off. */
  sweep?: number[];
  /** How far each tier is knocked sideways. */
  slip?: number[];
  /** Damage: x, y and how far it has spread. */
  hit?: number[];
  drop?: number;
  /** Database 0 is the green copy, behind database 1. */
  pair?: boolean;
  move?: [number, number][];
}

export interface Printer {
  layout: (w: number, h: number, dpr: number, list: Solid[], pitch: number, shape?: Shape, spare?: number) => void;
  draw: (frame: Frame) => void;
}

export const SOLID: Shape = { k: 0.27, tier: 0.36, gap: 0.06 };

const bottomOf = (b: Solid, shape: Shape) => b.y + b.r * (shape.k + 3 * shape.tier + 2 * shape.gap);

/* Every dot is one vertex on a square grid, and the vertex shader lights the database behind it. */
const VERTEX = `#version 300 es
precision highp float;
in vec3 cell;                                           // x, y in css px, and which database it belongs to
uniform vec2 uRes; uniform float uDpr, uPitch, uDim; uniform vec3 uSolid, uSlip, uHit;
uniform vec4 uDb[3];                                    // centre x, centre y of the lid, radius, light angle
uniform float uSweep[3]; uniform int uInk, uPair;             // a pair: database 0 is the green copy, behind database 1
out vec3 vInk; out float vR;
float hash(vec2 p) { return fract(sin(p.x * 12.9898 + p.y * 78.233) * 43758.5453); }
void main() {
  int code = int(cell.z), id = code & 3; float cut = (float(code >> 2) + .5) / 256.; vec4 d = uDb[id]; vec2 p = cell.xy;
  float R = d.z, k = uSolid.x, T = uSolid.y * R, G = uSolid.z * R, a = d.w, light = -1., deep = 0., soft = uPitch * .75, cover = 1.;
  if (uPair > 0 && id == 0) {
    vec4 f = uDb[1]; float x = (p.x - f.x) / (f.z + uPitch * 2.);
    if (abs(x) < 1.) { float e = k * f.z * sqrt(1. - x * x); if (p.y > f.y - e - uPitch * 2. && p.y < f.y + e + 3. * T + 2. * G) { gl_Position = vec4(3.); gl_PointSize = 0.; return; } }
  }
  vec2 L = vec2(sin(a), cos(a));
  for (int i = 0; i < 3; i++) {
    float x = (p.x - d.x - uSlip[i] * R) / R;
    if (abs(x) >= 1.) continue;
    float z = sqrt(1. - x * x), e = k * R * z, yc = d.y + float(i) * (T + G);
    if (p.y < yc - e || p.y > yc + e + T) continue;
    float side = smoothstep(0., soft / R, 1. - abs(x));
    deep = (p.y - d.y + k * R) / (2. * k * R + 3. * T + 2. * G);
    if (p.y < yc + e) {
      // The lid: a brushed disc. Its highlight is a streak through the middle that turns with the light.
      vec2 q = vec2(x, (p.y - yc) / (k * R)); float r = length(q);
      float along = max(0., dot(q / max(r, .001), L)), back = max(0., -dot(q / max(r, .001), L));
      float streak = pow(along, 20.) + .5 * pow(back, 26.);
      light = .27 + .10 * q.y * L.y + .13 * x * L.x + .62 * streak * smoothstep(.04, .50, r);
      float groove = .045 * R * length(vec2(q.x, k * q.y)) / max(r, .001);   // its width on screen; too thin for the dots means no groove
      light *= 1. - .62 * smoothstep(.045, .0, abs(r - .84)) * smoothstep(uPitch * .8, uPitch * 1.6, groove);
      light += .30 * smoothstep(.90, .95, r) * (.35 + .65 * along);
      if (i > 0) light = .05 * smoothstep(0., .5, abs(x));
      cover = smoothstep(0., soft, p.y - (yc - e) + soft * .3);
    } else {
      // The wall: a key light, a narrow highlight and a thin rim on the far side.
      float v = (p.y - yc - e) / T, spec = exp(-pow((asin(x) - a * .62) / .17, 2.));
      light = .075 + .46 * pow(max(0., x * L.x + z * L.y), 1.5) + .36 * spec + .20 * pow(abs(x), 9.) * step(0., -x * a);
      light *= mix(1.05, .60, v) * (1. - .10 * float(i));
      light += .24 * smoothstep(soft * 2.6, 0., p.y - yc - e) * (.3 + z * .7);
      cover = smoothstep(0., soft, yc + e + T - p.y + soft * .3);
    }
    cover *= side;
    break;
  }
  if (light < 0.) { gl_Position = vec4(3.); gl_PointSize = 0.; return; }
  light += .55 * exp(-pow((deep - uSweep[id]) / .11, 2.));
  light = clamp(light, 0., 1.);
  light *= cover;
  vec3 high = vec3(.945, .941, .918), low = vec3(.33, .33, .315); float a1 = pow(light, 1.4) * 1.18, a2 = .08 + light * 1.8;
  if (uInk == 2) { high = vec3(1., .953, .69); low = vec3(0., .33, .19); a1 = smoothstep(.10, .80, light); a2 = cover * (.25 + .55 * (1. - smoothstep(.0, .24, light))); }
  if (uInk == 3 || (uPair > 0 && id == 0)) { high = mix(vec3(.18, .75, .49), vec3(1., .953, .69), step(.62, light)); low = vec3(.05, .34, .21); }
  float reach = length((p - uHit.xy) / vec2(R, R * .92)) + (hash(p) - .5) * .62;
  if (uInk < 2 && uHit.z > 0. && reach < uHit.z * 1.12) { high = vec3(.965, .50, .42); low = vec3(.45, .17, .145); a1 *= 1.12; }
  a1 *= uDim; a2 *= uDim;                               // a database that fades loses its cells one by one
  bool top = a1 > cut;
  if (!top && a2 <= cut) { gl_Position = vec4(3.); gl_PointSize = 0.; return; }
  vInk = top ? high : low; vR = 1.; gl_PointSize = floor(uPitch * uDpr + .5);
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vInk; in float vR; out vec4 o;
void main() { o = vec4(vInk, 1.); }`;

/** The ordered 16 by 16 pattern every dither on the page uses, 0 to 255. */
export function threshold(i: number, j: number) {
  let value = 0;
  for (let bit = 0; bit < 4; bit++) {
    value = value * 4 + [0, 2, 3, 1][((j >> bit) & 1) * 2 + ((i >> bit) & 1)];
  }
  return value;
}

export function printer(canvas: HTMLCanvasElement): Printer {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) {
    return flatPrinter(canvas);
  }
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error("no shader");
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) ?? "shader failed");
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const [uPair, uDb, uSweep, uSlip, uHit, uDim, uInk] = ["uPair", "uDb[0]", "uSweep[0]", "uSlip", "uHit", "uDim", "uInk"].map(at);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const slot = gl.getAttribLocation(program, "cell");
  gl.enableVertexAttribArray(slot);
  gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  /** Per database: where its dots start in the buffer, and how they are spread over columns. */
  let grids: { first: number; x0: number; s: number; columns: number; rows: number }[] = [];
  let dbs: Solid[] = [];
  let drawn = "";

  return {
    layout(w, h, dpr, list, pitch, shape = SOLID, spare = 0.12) {
      dbs = list;
      drawn = "";
      grids = [];
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      const s = Math.max(2, Math.round(pitch * 0.25 * dpr)) / dpr;
      const data: number[] = [];
      for (const [id, b] of list.entries()) {
        const cx = Math.round(b.x * dpr) / dpr;
        const top = Math.round((b.y - shape.k * b.r - s) * dpr) / dpr;
        const low = Math.min(h + s, b.low ?? bottomOf(b, shape) + s);
        const n = Math.ceil((b.r * (1 + spare)) / s);
        const [n0, n1] = b.span ? b.span.map((x) => Math.round((x - cx) / s)) : [-n, n];
        const i0 = Math.max(n0, Math.floor((-s - cx) / s) + 1);
        const i1 = Math.min(n1, Math.ceil((w + s - cx) / s) - 1);
        const columns = Math.max(0, i1 - i0 + 1);
        const rows = Math.max(0, Math.ceil((low - top) / s));
        grids.push({ first: data.length / 3, x0: cx + i0 * s, s, columns, rows });
        for (let i = i0; i <= i1; i++) {
          for (let j = 0; j < rows; j++) {
            data.push(cx + i * s, top + j * s, id + 4 * threshold(i, j));
          }
        }
      }
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.uniform2f(at("uRes"), w, h);
      gl.uniform1f(at("uDpr"), dpr);
      gl.uniform1f(at("uPitch"), s);
      gl.uniform3f(at("uSolid"), shape.k, shape.tier, shape.gap);
    },
    draw({ ink = 0, dim = 1, angle = -0.5, sweep = [-9, -9, -9], slip = [0, 0, 0], hit = [0, 0, 0], drop = 0, pair = false, move = [] }) {
      const frame = JSON.stringify([ink, dim, angle, sweep, slip, hit, drop, pair, move]);
      if (frame === drawn) {
        return;
      }
      drawn = frame;
      const flat = new Float32Array(12);
      for (const [i, b] of dbs.entries()) {
        const [dx, dy] = move[i] ?? [0, 0];
        flat.set([b.x + dx, b.y + drop + dy, b.r, angle], i * 4);
      }
      gl.uniform1i(uPair, pair ? 1 : 0);
      gl.uniform4fv(uDb, flat);
      gl.uniform1fv(uSweep, sweep);
      gl.uniform3fv(uSlip, slip);
      gl.uniform3fv(uHit, hit);
      gl.uniform1f(uDim, dim);
      gl.uniform1i(uInk, ink);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Only the columns the database is in now.
      for (const [i, { first, x0, s, columns, rows }] of grids.entries()) {
        const { r } = dbs[i];
        const from = Math.max(0, Math.floor((flat[i * 4] + (Math.min(...slip) - 1) * r - x0) / s));
        const to = Math.min(columns, Math.ceil((flat[i * 4] + (Math.max(...slip) + 1) * r - x0) / s) + 1);
        if (to > from) {
          gl.drawArrays(gl.POINTS, first + from * rows, (to - from) * rows);
        }
      }
    },
  };
}

/** Without WebGL: the same database, evenly lit, in one or two inks. */
function flatPrinter(canvas: HTMLCanvasElement): Printer {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("no canvas");
  }
  let [width, height, dpr, s] = [0, 0, 1, 1];
  let dbs: Solid[] = [];
  let shape = SOLID;
  return {
    layout(w, h, density, list, pitch, form = SOLID) {
      [width, height, dpr, s] = [w, h, density, pitch * 0.6 * Math.SQRT1_2];
      dbs = list;
      shape = form;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    },
    draw({ ink = 0, dim = 1, hit = [0, 0, 0], pair = false }) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const step = shape.tier + shape.gap;
      for (const b of dbs) {
        for (let j = 0, y = b.y - shape.k * b.r; y < Math.min(height, bottomOf(b, shape)); y += s, j++) {
          for (let x = b.x - b.r + (j % 2) * s; x < b.x + b.r; x += 2 * s) {
            const u = (x - b.x) / b.r;
            const edge = shape.k * b.r * Math.sqrt(Math.max(0, 1 - u * u));
            const down = (y - b.y - edge) / b.r;
            let light = 0.12 + 0.5 * Math.exp(-(((u + 0.35) / 0.45) ** 2));
            if (y < b.y - edge || down > step * 3 - shape.gap || (down >= 0 && down % step > shape.tier)) {
              light = 0;
            } else if (down < 0) {
              light = 0.5;
            }
            if (light) {
              const hurt = hit[2] && Math.hypot(x - hit[0], y - hit[1]) < b.r;
              const green = ink === 3 || (pair && b === dbs[0]);
              ctx.fillStyle = ink === 2 ? "#fff3b0" : green ? "#1f8a59" : hurt ? "#ef6a5a" : "#c9c8c1";
              ctx.beginPath();
              ctx.arc(x, y, s * 0.9 * Math.sqrt(light) * dim, 0, 7);
              ctx.fill();
            }
          }
        }
      }
    },
  };
}
