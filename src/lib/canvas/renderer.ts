/**
 * WebGL2 compositor for layer rendering.
 * Renders visible layers with blend modes onto a single canvas.
 */

// Vertex shader: maps a unit quad to the document rect in the viewport,
// applying zoom and pan. The document is centered by default.
const VERT_SRC = `#version 300 es
layout(location = 0) in vec2 a_pos;   // -1..1 clip-ish local quad
layout(location = 1) in vec2 a_uv;    // 0..1 texture coords

uniform float u_zoom;
uniform vec2 u_pan;         // pan offset in pixels
uniform vec2 u_viewSize;    // viewport size in pixels
uniform vec2 u_docSize;     // document size in pixels
uniform vec2 u_layerOffset; // per-layer move offset in doc pixels

out vec2 v_uv;

void main() {
  // a_pos is -1..1; convert to 0..1 then scale to document pixel size
  vec2 unit = a_pos * 0.5 + 0.5;         // 0..1
  vec2 docPx = unit * u_docSize + u_layerOffset; // 0..docSize + drag offset
  // Center document in viewport, apply zoom + pan
  vec2 viewCenter = u_viewSize * 0.5;
  vec2 docCenter = u_docSize * 0.5;
  vec2 screenPx = (docPx - docCenter) * u_zoom + viewCenter + u_pan;
  // Convert screen pixels to clip space (-1..1), flip Y
  vec2 clip = (screenPx / u_viewSize) * 2.0 - 1.0;
  clip.y = -clip.y;
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_uv;
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
out vec4 fragColor;

void main() {
  vec4 c = texture(u_tex, v_uv);
  fragColor = vec4(c.rgb, c.a * u_opacity);
}`;

// Offscreen compositing vertex shader: a full-target quad in document space (no
// zoom/pan). The layer's content is shifted by u_layerOffset (doc pixels) via
// the sampling UV, so a moved layer composites at its dragged position.
const COMPOSITE_VERT_SRC = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;
uniform vec2 u_docSize;
uniform mat3 u_layerMatrix; // INVERSE (dst→src) affine in doc pixels
out vec2 v_uv;        // backdrop / target coord (0..1)
out vec2 v_layerUv;   // layer sampling coord (transformed)
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
  // Map this destination doc pixel back through the inverse affine to find the
  // source texel to sample. For a plain move this is a translation; for free
  // transform it also carries scale/rotation.
  vec2 docCoord = a_uv * u_docSize;
  vec3 srcPx = u_layerMatrix * vec3(docCoord, 1.0);
  v_layerUv = srcPx.xy / u_docSize;
}`;

// Offscreen blend shader: composite one layer over the accumulated backdrop.
// Both are straight-alpha; GL blending is OFF — all compositing is done here so
// the backdrop can be read for separable blend modes. blendChannel() mirrors
// engine/blending.ts exactly (same integer ids).
const BLEND_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_layerUv;
uniform sampler2D u_backdrop;
uniform sampler2D u_layer;
uniform float u_opacity;
uniform int u_blend;
out vec4 fragColor;

float blendChannel(int m, float b, float s) {
  if (m == 1) return b * s;                                        // multiply
  if (m == 2) return b + s - b * s;                                // screen
  if (m == 3) return b <= 0.5 ? 2.0*b*s : 1.0 - 2.0*(1.0-b)*(1.0-s); // overlay
  if (m == 4) return min(b, s);                                    // darken
  if (m == 5) return max(b, s);                                    // lighten
  if (m == 6) return s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s));     // color-dodge
  if (m == 7) return s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0-b) / s); // color-burn
  if (m == 8) {                                                    // soft-light
    if (s <= 0.5) return b - (1.0 - 2.0*s) * b * (1.0 - b);
    float d = b <= 0.25 ? ((16.0*b - 12.0)*b + 4.0)*b : sqrt(b);
    return b + (2.0*s - 1.0) * (d - b);
  }
  if (m == 9) return s <= 0.5 ? 2.0*s*b : 1.0 - 2.0*(1.0-s)*(1.0-b); // hard-light
  if (m == 10) return abs(b - s);                                  // difference
  return s;                                                        // normal
}

void main() {
  vec4 bd = texture(u_backdrop, v_uv);
  // Layer is transparent outside its 0..1 range (no edge smear from a moved layer).
  vec4 ly = texture(u_layer, v_layerUv);
  bool inside = v_layerUv.x >= 0.0 && v_layerUv.x <= 1.0 &&
                v_layerUv.y >= 0.0 && v_layerUv.y <= 1.0;
  float as = inside ? ly.a * u_opacity : 0.0;
  float ab = bd.a;
  float ao = as + ab * (1.0 - as);
  if (ao <= 0.0) { fragColor = vec4(0.0); return; }
  vec3 outc;
  for (int c = 0; c < 3; c++) {
    float s = ly[c];
    float b = bd[c];
    float cs = u_blend == 0 ? s : (1.0 - ab) * s + ab * blendChannel(u_blend, b, s);
    outc[c] = (cs * as + b * ab * (1.0 - as)) / ao;
  }
  fragColor = vec4(outc, ao);
}`;

// Checkerboard shader: fills the document rect with a fixed-size screen-space
// checker so transparent areas of the artwork read as "empty" (like PS) and the
// document bounds stand out from the darker pasteboard. Screen-space (using
// gl_FragCoord) keeps the checker squares a constant size regardless of zoom.
const CHECKER_FRAG_SRC = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  vec2 cell = floor(gl_FragCoord.xy / 8.0);
  float c = mod(cell.x + cell.y, 2.0);
  vec3 col = mix(vec3(0.26), vec3(0.32), c); // two greys
  fragColor = vec4(col, 1.0);
}`;

// Column-major mat3 for the inverse (dst→src) affine of a plain translation by
// (offsetX, offsetY): a dst doc pixel maps back to src by subtracting the offset.
function offsetToInvMat3(offsetX: number, offsetY: number): number[] {
  return [1, 0, 0, 0, 1, 0, -offsetX, -offsetY, 1];
}

export class Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private checkerProgram: WebGLProgram;
  private blendProgram: WebGLProgram;
  private quadVAO: WebGLVertexArrayObject;
  private layerTextures = new Map<string, WebGLTexture>();
  private framebuffer: WebGLFramebuffer;
  // Ping-pong document-sized targets: layers are composited one at a time,
  // reading the previous accumulation as the backdrop and writing the next.
  private compositeTex: [WebGLTexture, WebGLTexture];
  private width = 0;
  private height = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;
    this.program = this.createProgram();
    this.checkerProgram = this.createProgram(CHECKER_FRAG_SRC);
    this.blendProgram = this.createProgram(BLEND_FRAG_SRC, COMPOSITE_VERT_SRC);
    this.quadVAO = this.createQuad();
    this.framebuffer = gl.createFramebuffer()!;
    this.compositeTex = [gl.createTexture()!, gl.createTexture()!];
  }

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    const gl = this.gl;
    this.canvas.width = width;
    this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    // Resize both ping-pong composite targets to the document size.
    for (const tex of this.compositeTex) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
  }

  // `linear` selects bilinear filtering — used by the free-transform float so a
  // scaled/rotated preview is smooth; all other layers stay NEAREST (crisp).
  updateLayerTexture(layerId: string, pixels: ImageData, linear = false) {
    const gl = this.gl;
    let tex = this.layerTextures.get(layerId);
    if (!tex) {
      tex = gl.createTexture()!;
      this.layerTextures.set(layerId, tex);
    }
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // Upload only a sub-rectangle of pixel data into an existing layer texture.
  // Uses UNPACK_ROW_LENGTH/SKIP so texSubImage2D reads directly from the source
  // ImageData without any intermediate buffer allocation or copy.
  updateLayerTextureRegion(
    layerId: string, pixels: ImageData,
    x: number, y: number, width: number, height: number
  ) {
    const gl = this.gl;
    const tex = this.layerTextures.get(layerId);
    if (!tex || width <= 0 || height <= 0) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH,    pixels.width);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS,   x);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS,     y);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels.data);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH,  0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS,   0);
  }

  removeLayerTexture(layerId: string) {
    const tex = this.layerTextures.get(layerId);
    if (tex) {
      this.gl.deleteTexture(tex);
      this.layerTextures.delete(layerId);
    }
  }

  render(layers: { id: string; visible: boolean; opacity: number; blendMode: number;
                   offsetX?: number; offsetY?: number; matrix?: number[] }[],
         zoom: number, panX: number, panY: number,
         viewWidth: number, viewHeight: number) {
    const gl = this.gl;

    // Pass 1 (offscreen): flatten all visible layers into a single document-
    // sized composite texture, blending each over the running backdrop so
    // separable blend modes can read what's beneath them.
    const composite = this.composite(layers);

    // Resize canvas to viewport
    if (this.canvas.width !== viewWidth || this.canvas.height !== viewHeight) {
      this.canvas.width = viewWidth;
      this.canvas.height = viewHeight;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, viewWidth, viewHeight);

    // Pasteboard colour (area outside the document).
    gl.clearColor(0.12, 0.12, 0.12, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.bindVertexArray(this.quadVAO);

    // Pass 2: checkerboard filling the document rect, so transparent artwork
    // reads as empty and the document bounds are visible against the pasteboard.
    gl.useProgram(this.checkerProgram);
    gl.uniform1f(gl.getUniformLocation(this.checkerProgram, 'u_zoom'), zoom);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_pan'), panX, panY);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_viewSize'), viewWidth, viewHeight);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_docSize'), this.width, this.height);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_layerOffset'), 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 3: present the flattened composite over the checker with the view
    // transform. Straight-alpha source-over via fixed-function blending.
    gl.useProgram(this.program);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_zoom'), zoom);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_pan'), panX, panY);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_viewSize'), viewWidth, viewHeight);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_docSize'), this.width, this.height);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_layerOffset'), 0, 0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_opacity'), 1);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, composite);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_tex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  // Flatten the layer list into one document-sized texture using the blend
  // program and the ping-pong targets. Returns the texture holding the result.
  private composite(layers: { id: string; visible: boolean; opacity: number;
                              blendMode: number; offsetX?: number; offsetY?: number;
                              matrix?: number[] }[]): WebGLTexture {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.bindVertexArray(this.quadVAO);
    gl.disable(gl.BLEND); // all compositing done in-shader; never GL-blend here

    // Start with target 0 cleared to fully transparent (the initial backdrop).
    let read = 0, write = 1;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D, this.compositeTex[read], 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.blendProgram);
    gl.uniform2f(gl.getUniformLocation(this.blendProgram, 'u_docSize'), this.width, this.height);
    gl.uniform1i(gl.getUniformLocation(this.blendProgram, 'u_backdrop'), 0);
    gl.uniform1i(gl.getUniformLocation(this.blendProgram, 'u_layer'), 1);
    const uOpacity = gl.getUniformLocation(this.blendProgram, 'u_opacity');
    const uBlend = gl.getUniformLocation(this.blendProgram, 'u_blend');
    const uMatrix = gl.getUniformLocation(this.blendProgram, 'u_layerMatrix');

    for (const layer of layers) {
      if (!layer.visible) continue;
      const tex = this.layerTextures.get(layer.id);
      if (!tex) continue;
      // Render backdrop(read) + layer -> write.
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D, this.compositeTex[write], 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.compositeTex[read]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1f(uOpacity, layer.opacity);
      gl.uniform1i(uBlend, layer.blendMode | 0);
      // Inverse (dst→src) affine as a column-major mat3. A plain offset becomes
      // the translation −offset (dst pixel maps back to src by subtracting it).
      gl.uniformMatrix3fv(uMatrix, false, layer.matrix ?? offsetToInvMat3(layer.offsetX ?? 0, layer.offsetY ?? 0));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      read ^= 1; write ^= 1;
    }

    gl.bindVertexArray(null);
    return this.compositeTex[read];
  }

  getPixels(): Uint8Array {
    // Reads the on-screen framebuffer (with view transform). Kept for callers
    // that want the presented image; export uses the CPU compositor instead.
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const pixels = new Uint8Array(this.width * this.height * 4);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }

  destroy() {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.checkerProgram);
    gl.deleteProgram(this.blendProgram);
    gl.deleteVertexArray(this.quadVAO);
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteTexture(this.compositeTex[0]);
    gl.deleteTexture(this.compositeTex[1]);
    for (const tex of this.layerTextures.values()) {
      gl.deleteTexture(tex);
    }
    this.layerTextures.clear();
  }

  private createQuad(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // Full-screen quad positions + UVs.
    // UV.v is aligned so screen-top (after the shader's clip.y flip) samples
    // texture row 0 — i.e. the top of the ImageData. This keeps the rendered
    // image and screenToDoc() in the same y-down coordinate system.
    const data = new Float32Array([
      -1, -1, 0, 0,
       1, -1, 1, 0,
      -1,  1, 0, 1,
       1,  1, 1, 1,
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
    return vao;
  }

  private createProgram(fragSrc: string = FRAG_SRC, vertSrc: string = VERT_SRC): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) ?? 'Link failed');
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(info ?? 'Compile failed');
    }
    return shader;
  }
}