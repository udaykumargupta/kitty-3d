// engine/gl.js — small WebGL2 helpers for Mochi's renderer (owner: [model]).
//
// Every GL object is created through a Resources tracker so the renderer can free *everything* on dispose()
// or rebuild after a context loss. Programs are compiled with readable errors (source line numbers).
(function (MK) {
  'use strict';

  /** Tracks GL objects created through it. `live()` reports counts; `freeAll()` deletes every object. */
  class Resources {
    constructor(gl) {
      this.gl = gl;
      this.list = [];
    }

    _add(kind, obj) {
      if (obj) this.list.push({ kind, obj });
      return obj;
    }

    buffer(target, data, usage) {
      const gl = this.gl;
      const b = this._add('buffer', gl.createBuffer());
      gl.bindBuffer(target, b);
      if (typeof data === 'number') gl.bufferData(target, data, usage || gl.DYNAMIC_DRAW);
      else gl.bufferData(target, data, usage || gl.STATIC_DRAW);
      return b;
    }

    vao() { return this._add('vao', this.gl.createVertexArray()); }

    texture() { return this._add('texture', this.gl.createTexture()); }

    query() { return this._add('query', this.gl.createQuery()); }

    framebuffer() { return this._add('framebuffer', this.gl.createFramebuffer()); }

    renderbuffer() { return this._add('renderbuffer', this.gl.createRenderbuffer()); }

    /** Delete one tracked object now (size-dependent targets are recreated on resize). */
    free(obj) {
      const i = this.list.findIndex((e) => e.obj === obj);
      if (i < 0) return;
      const { kind } = this.list[i];
      this.list.splice(i, 1);
      this._delete(kind, obj);
    }

    _delete(kind, obj) {
      const gl = this.gl;
      switch (kind) {
        case 'buffer': gl.deleteBuffer(obj); break;
        case 'vao': gl.deleteVertexArray(obj); break;
        case 'texture': gl.deleteTexture(obj); break;
        case 'program': gl.deleteProgram(obj); break;
        case 'shader': gl.deleteShader(obj); break;
        case 'query': gl.deleteQuery(obj); break;
        case 'framebuffer': gl.deleteFramebuffer(obj); break;
        case 'renderbuffer': gl.deleteRenderbuffer(obj); break;
        default:
      }
    }

    /** Compile + link a program. `defines` is an object of #define NAME VALUE lines inserted after #version. */
    program(vsSrc, fsSrc, { defines = {}, label = 'program', ubos = {}, samplers = {} } = {}) {
      const gl = this.gl;
      const head = Object.keys(defines).map((k) => `#define ${k} ${defines[k]}`).join('\n');
      const inject = (src) => {
        const i = src.indexOf('\n');
        return `${src.slice(0, i + 1)}${head}\n${src.slice(i + 1)}`;
      };
      const vs = this._shader(gl.VERTEX_SHADER, inject(vsSrc), `${label}.vs`);
      const fs = this._shader(gl.FRAGMENT_SHADER, inject(fsSrc), `${label}.fs`);
      const p = this._add('program', gl.createProgram());
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      // shaders can be deleted once linked (the program keeps them alive)
      gl.detachShader(p, vs);
      gl.detachShader(p, fs);
      this._forget(vs); this._forget(fs);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`[Mochi] ${label} link failed: ${gl.getProgramInfoLog(p)}`);
      }
      const uniforms = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
      for (let i = 0; i < n; i++) {
        const info = gl.getActiveUniform(p, i);
        if (!info) continue;
        const name = info.name.replace(/\[0\]$/, '');
        const loc = gl.getUniformLocation(p, info.name);
        if (loc) uniforms[name] = loc;
      }
      for (const name in ubos) {
        const idx = gl.getUniformBlockIndex(p, name);
        if (idx !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, idx, ubos[name]);
      }
      gl.useProgram(p);
      for (const name in samplers) if (uniforms[name]) gl.uniform1i(uniforms[name], samplers[name]);
      return { program: p, uniforms, label };
    }

    _shader(type, src, label) {
      const gl = this.gl;
      const s = this._add('shader', gl.createShader(type));
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        const logText = gl.getShaderInfoLog(s) || '';
        const lines = src.split('\n');
        const ctxLines = [];
        const m = /ERROR: \d+:(\d+)/.exec(logText);
        if (m) {
          const ln = Number(m[1]);
          for (let i = Math.max(1, ln - 3); i <= Math.min(lines.length, ln + 2); i++) ctxLines.push(`${i}: ${lines[i - 1]}`);
        }
        throw new Error(`[Mochi] ${label} compile failed: ${logText}\n${ctxLines.join('\n')}`);
      }
      return s;
    }

    _forget(obj) {
      const i = this.list.findIndex((e) => e.obj === obj);
      if (i >= 0) this.list.splice(i, 1);
    }

    /** Counts of live objects by kind (for leak tests). */
    live() {
      const out = {};
      for (const e of this.list) out[e.kind] = (out[e.kind] || 0) + 1;
      return out;
    }

    freeAll() {
      const gl = this.gl;
      for (let i = this.list.length - 1; i >= 0; i--) {
        const { kind, obj } = this.list[i];
        this._delete(kind, obj);
      }
      this.list.length = 0;
    }

    /** Forget everything without deleting (after a context loss the old handles are dead anyway). */
    reset() { this.list.length = 0; }
  }

  /**
   * Bind interleaved/separate attribute arrays into a VAO.
   * attribs: [{ loc, buffer, size, type, normalized, integer, stride, offset, divisor }]
   */
  function setupVAO(gl, vao, attribs, indexBuffer) {
    gl.bindVertexArray(vao);
    for (const a of attribs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, a.buffer);
      gl.enableVertexAttribArray(a.loc);
      if (a.integer) gl.vertexAttribIPointer(a.loc, a.size, a.type, a.stride || 0, a.offset || 0);
      else gl.vertexAttribPointer(a.loc, a.size, a.type, !!a.normalized, a.stride || 0, a.offset || 0);
      if (a.divisor) gl.vertexAttribDivisor(a.loc, a.divisor);
    }
    if (indexBuffer) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  /** Decode a base64 string into a Uint8Array (works in pages, workers and content scripts). */
  function base64ToBytes(s) {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  MK.GL = { Resources, setupVAO, base64ToBytes };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
