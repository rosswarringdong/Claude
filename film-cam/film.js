// The film lab: camera recipes plus the WebGL pipeline that applies them.
// Every size is relative to the frame, so the preview and the saved photo match.

export const CAMERAS = {
  sunday: {
    name: 'Sunday 27', kind: 'Disposable', ratio: 3 / 2, long: 2400, stamp: 'led', frame: false,
    // Rows are output R, G, B. Each row sums to 1 so neutrals stay neutral.
    matrix: [1.10, -0.04, -0.06, 0.05, 0.98, -0.03, -0.02, 0.10, 0.92],
    lift: [0.030, 0.045, 0.030], gain: [1.03, 1.00, 0.90], gamma: [1.04, 1.02, 0.95],
    haloTint: [1.0, 0.42, 0.16], chroma: 0.35, grainSize: 620, barrel: 0.10, fringe: 0.006,
    tune: { warmth: 0.15, contrast: 0.42, fade: 0.02, colour: 1.12, grain: 0.15, glow: 0.55, soft: 0.45, vignette: 0.55, leaks: 0.45 },
  },
  pocket: {
    name: 'Pocket 5.0', kind: 'Digicam', ratio: 4 / 3, long: 2048, stamp: 'text', frame: false,
    matrix: [1.08, -0.06, -0.02, -0.04, 1.08, -0.04, 0.00, -0.08, 1.08],
    lift: [0.004, 0.008, 0.024], gain: [1.07, 1.08, 1.12], gamma: [1.00, 1.03, 1.07],
    haloTint: [0.75, 0.70, 1.0], chroma: 0.85, grainSize: 760, barrel: 0.05, fringe: 0.009,
    tune: { warmth: -0.14, contrast: 0.50, fade: 0, colour: 1.12, grain: 0.07, glow: 0.38, soft: -0.70, vignette: 0.18, leaks: 0 },
  },
  square: {
    name: 'Square One', kind: 'Instant', ratio: 1, long: 1800, stamp: null, frame: true,
    matrix: [0.96, 0.06, -0.02, 0.02, 0.95, 0.03, 0.02, 0.10, 0.88],
    lift: [0.075, 0.095, 0.125], gain: [0.985, 0.955, 0.865], gamma: [1.08, 1.05, 1.02],
    haloTint: [1.0, 0.82, 0.62], chroma: 0.15, grainSize: 420, barrel: 0.03, fringe: 0.003,
    tune: { warmth: 0.10, contrast: 0.22, fade: 0.03, colour: 0.80, grain: 0.07, glow: 0.45, soft: 0.75, vignette: 0.42, leaks: 0.15 },
  },
};

const VERT = `attribute vec2 p; varying vec2 v; void main(){ v = p*.5+.5; gl_Position = vec4(p,0.,1.); }`;

const COPY = `precision highp float; varying vec2 v; uniform sampler2D src; uniform vec2 scale; uniform float mirror;
void main(){ vec2 u = (v-.5)*scale; u.x *= mirror; gl_FragColor = vec4(texture2D(src,u+.5).rgb,1.); }`;

// Averages while shrinking, keeping only what is bright enough to glow.
const BRIGHT = `precision highp float; varying vec2 v; uniform sampler2D src; uniform vec2 px;
void main(){ vec3 c = vec3(0.);
  for(int y=0;y<4;y++) for(int x=0;x<4;x++) c += texture2D(src, v+(vec2(float(x),float(y))-1.5)*px).rgb;
  c /= 16.; float l = max(c.r,max(c.g,c.b)); gl_FragColor = vec4(c*smoothstep(.62,1.,l),1.); }`;

const BLUR = `precision highp float; varying vec2 v; uniform sampler2D src; uniform vec2 dir;
void main(){ vec3 c = vec3(0.); float w = 0.;
  for(int i=-8;i<=8;i++){ float f=float(i); float g=exp(-f*f/24.); c+=texture2D(src,v+dir*f).rgb*g; w+=g; }
  gl_FragColor = vec4(c/w,1.); }`;

const FILM = `precision highp float; varying vec2 v;
uniform sampler2D src, halo, stamp;
uniform vec2 size; uniform mat3 matrix; uniform vec3 lift, gain, gamma, haloTint;
uniform float chroma, grainSize, barrel, fringe, ev, seed, leak;
uniform float warmth, contrast, fade, colour, grain, glow, soft, vignette;

float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float grainAt(vec2 p){ return (noise(p)+noise(p*1.9+17.3)*.7)/1.7-.5; }

void main(){
  vec2 asp = size/min(size.x,size.y);
  vec2 d = v-.5; float r2 = dot(d*asp,d*asp); float edge = dot(d,d)*2.;
  float rmax = dot(asp*.5,asp*.5);
  vec2 bend = d*(1.+barrel*r2)/(1.+barrel*rmax);
  vec2 u = bend+.5;
  vec3 c = vec3(texture2D(src,bend*(1.-fringe*edge)+.5).r, texture2D(src,u).g, texture2D(src,bend*(1.+fringe*edge)/(1.+fringe)+.5).b);

  // Positive softness blurs like a plastic lens, negative sharpens like a cheap digicam.
  vec2 rad = (soft>0. ? .0022+.0030*edge : .0016)/asp;
  vec3 b = vec3(0.);
  for(int i=0;i<8;i++){ float a=float(i)*.7854; b += texture2D(src,u+vec2(cos(a),sin(a))*rad).rgb; }
  c = max(mix(c,b/8.,soft>0. ? min(1.,soft*(.55+edge)) : soft),0.);

  vec3 lin = pow(c,vec3(2.2))*exp2(ev);
  lin *= vec3(1.+warmth*.55, 1.+warmth*.06, 1.-warmth*.55);
  lin *= 1.-vignette*smoothstep(.12,1.15,edge+r2*.25);
  vec3 h = texture2D(halo,u).rgb; h = h*h*haloTint*glow;
  lin = lin+h*(1.-min(lin,1.)*.6);

  // Highlights roll off instead of clipping.
  vec3 x = pow(lin,vec3(1./2.2));
  x = mix(x, .82+.20*(1.-exp(-(x-.82)/.20)), step(.82,x));
  x = clamp(matrix*x,0.,1.);
  x = pow(x,1./gamma);
  x = mix(x,x*x*(3.-2.*x),contrast);
  float l = dot(x,vec3(.299,.587,.114));
  x = max(mix(vec3(l),x,colour),0.);
  vec3 lo = lift+fade;
  x = lo+x*(gain-lo);

  if(leak>0.){
    float s = floor(seed*4.), k = fract(seed*37.7), m = fract(seed*91.3);
    vec2 q = s<1. ? v : s<2. ? vec2(1.-v.x,v.y) : s<3. ? vec2(v.y,v.x) : vec2(1.-v.y,v.x);
    float n = noise(vec2(q.y*2.6+k*40.,q.x*1.4+m*9.));
    float w = .10+.20*k;
    float body = exp(-pow(q.x/(w*(.45+n)),1.5))*smoothstep(-.35,.35,.62-abs(q.y-m));
    vec3 hot = mix(vec3(.95,.16,.10),vec3(1.,.72,.30),smoothstep(.35,1.,body));
    x = 1.-(1.-x)*(1.-hot*body*leak);
  }

  vec4 st = texture2D(stamp,v); x = x*(1.-st.a)+st.rgb;

  vec2 gp = v*asp*grainSize+seed*311.;
  vec3 g = mix(vec3(grainAt(gp)), vec3(grainAt(gp+51.),grainAt(gp+97.),grainAt(gp+149.)), chroma);
  x += g*grain*mix(1.35,.45,smoothstep(.0,.95,l));
  gl_FragColor = vec4(clamp(x,0.,1.),1.);
}`;

export class Film {
  constructor(canvas) {
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => this.init());
    this.init();
  }

  init() {
    const gl = this.gl = this.canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('This browser has no WebGL, which the film effect needs.');
    this.programs = Object.fromEntries(Object.entries({ copy: COPY, bright: BRIGHT, blur: BLUR, film: FILM }).map(([k, f]) => [k, this.program(f)]));
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.source = this.texture();
    this.stamp = this.texture();
    this.stampOf = undefined;
    this.targets = [];
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.lost = false;
  }

  program(frag) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    const at = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i); at[u.name] = [gl.getUniformLocation(p, u.name), u.type]; }
    return { p, at };
  }

  texture() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, val] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'CLAMP_TO_EDGE'], ['WRAP_T', 'CLAMP_TO_EDGE']])
      gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + k], gl[val]);
    return t;
  }

  target(i, w, h) {
    const gl = this.gl, old = this.targets[i];
    if (old && old.w === w && old.h === h) return old;
    if (old) { gl.deleteTexture(old.tex); gl.deleteFramebuffer(old.fb); }
    const tex = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return this.targets[i] = { tex, fb, w, h };
  }

  pass(name, out, textures, values) {
    const gl = this.gl, { p, at } = this.programs[name];
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.viewport(0, 0, out.w, out.h);
    Object.entries(textures).forEach(([k, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(at[k][0], i);
    });
    for (const [k, val] of Object.entries(values)) {
      if (!at[k]) continue;
      const [loc, type] = at[k];
      if (type === gl.FLOAT) gl.uniform1f(loc, val);
      else if (type === gl.FLOAT_VEC2) gl.uniform2fv(loc, val);
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(loc, val);
      else if (type === gl.FLOAT_MAT3) gl.uniformMatrix3fv(loc, false, val);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  render(src, sw, sh, w, h, cam, tune, { ev = 0, seed = 0.5, leak = 0, mirror = false, stamp = null } = {}) {
    if (this.lost) return;
    const gl = this.gl;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }

    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (stamp !== this.stampOf) {
      gl.bindTexture(gl.TEXTURE_2D, this.stamp);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      if (stamp) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stamp);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      this.stampOf = stamp;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.source);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);

    const a = (w / h) / (sw / sh);
    const frame = this.target(0, w, h);
    this.pass('copy', frame, { src: this.source }, { scale: a < 1 ? [a, 1] : [1, 1 / a], mirror: mirror ? -1 : 1 });

    // Two stages, so the glow has a tight core and a wide spill.
    const k = 160 / Math.min(w, h), bw = Math.round(w * k), bh = Math.round(h * k);
    const A = this.target(1, bw, bh), B = this.target(2, bw, bh);
    this.pass('bright', A, { src: frame.tex }, { px: [0.25 / bw, 0.25 / bh] });
    for (const step of [0.45, 1]) {
      this.pass('blur', B, { src: A.tex }, { dir: [step / bw, 0] });
      this.pass('blur', A, { src: B.tex }, { dir: [0, step / bh] });
    }

    const m = cam.matrix;
    this.pass('film', { fb: null, w, h }, { src: frame.tex, halo: A.tex, stamp: this.stamp }, {
      ...cam, ...tune, size: [w, h], ev, seed, leak,
      matrix: [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]],
    });
  }
}

// Seven-segment digits, drawn by hand so there is no font to load.
const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
function digit(c, ch, x, y, h) {
  const w = h * 0.52, t = h * 0.05, m = h / 2;
  const line = { a: [0, 0, w, 0], b: [w, 0, w, m], c: [w, m, w, h], d: [0, h, w, h], e: [0, m, 0, h], f: [0, 0, 0, m], g: [0, m, w, m] };
  if (ch === "'") { c.beginPath(); c.moveTo(x + w * 0.7, y); c.lineTo(x + w * 0.7, y + h * 0.22); c.stroke(); return; }
  for (const s of SEG[ch] || '') {
    const [x1, y1, x2, y2] = line[s], hz = y1 === y2;
    c.beginPath();
    c.moveTo(x + x1 + (hz ? t * 1.5 : 0), y + y1 + (hz ? 0 : t * 1.5));
    c.lineTo(x + x2 - (hz ? t * 1.5 : 0), y + y2 - (hz ? 0 : t * 1.5));
    c.stroke();
  }
}

export function makeStamp(style, w, h, when) {
  if (!style) return null;
  const k = 1200 / Math.max(w, h), cv = document.createElement('canvas');
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  const c = cv.getContext('2d'), s = Math.min(cv.width, cv.height), two = n => String(n).padStart(2, '0');
  const D = when.getDate(), M = when.getMonth() + 1, Y = when.getFullYear();
  if (style === 'led') {
    const dh = s * 0.042, step = dh * 0.8, text = `${String(D).padStart(2)} ${String(M).padStart(2)} '${two(Y % 100)}`;
    c.translate(cv.width - s * 0.07 - text.length * step, cv.height - s * 0.07 - dh);
    c.transform(1, 0, -0.12, 1, 0, 0);
    c.lineCap = 'round'; c.shadowColor = 'rgba(255,70,10,.95)';
    for (const [blur, col, lw] of [[dh * 0.55, '#ff4d10', 0.17], [dh * 0.15, '#ff9a45', 0.11]]) {
      c.shadowBlur = blur; c.strokeStyle = col; c.lineWidth = dh * lw;
      [...text].forEach((ch, i) => digit(c, ch, i * step, 0, dh));
    }
  } else {
    const f = s * 0.043;
    c.font = `700 ${f}px Menlo, "Courier New", monospace`; c.textAlign = 'right'; c.textBaseline = 'alphabetic';
    c.lineJoin = 'round'; c.lineWidth = f * 0.16; c.strokeStyle = 'rgba(40,20,0,.75)'; c.fillStyle = '#ffc93c';
    const text = `${two(D)}/${two(M)}/${Y} ${two(when.getHours())}:${two(when.getMinutes())}`;
    c.strokeText(text, cv.width - s * 0.05, cv.height - s * 0.055);
    c.fillText(text, cv.width - s * 0.05, cv.height - s * 0.055);
  }
  return cv;
}

// Instant prints get their paper border here, after the film pass.
export function printPhoto(canvas, cam) {
  const out = document.createElement('canvas'), c = out.getContext('2d'), w = canvas.width, h = canvas.height;
  if (!cam.frame) { out.width = w; out.height = h; c.drawImage(canvas, 0, 0); return out; }
  const m = Math.round(w * 0.065), foot = Math.round(w * 0.235);
  out.width = w + m * 2; out.height = h + m + foot;
  const g = c.createLinearGradient(0, 0, out.width, out.height);
  g.addColorStop(0, '#f6f3ea'); g.addColorStop(1, '#ebe6d9');
  c.fillStyle = g; c.fillRect(0, 0, out.width, out.height);
  c.drawImage(canvas, m, m);
  c.strokeStyle = 'rgba(40,34,24,.28)'; c.lineWidth = Math.max(1, w * 0.002); c.strokeRect(m, m, w, h);
  return out;
}
