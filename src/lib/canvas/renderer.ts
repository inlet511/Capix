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

export class Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private checkerProgram: WebGLProgram;
  private quadVAO: WebGLVertexArrayObject;
  private layerTextures = new Map<string, WebGLTexture>();
  private framebuffer: WebGLFramebuffer;
  private compositeTexture: WebGLTexture;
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
    this.quadVAO = this.createQuad();
    this.framebuffer = gl.createFramebuffer()!;
    this.compositeTexture = gl.createTexture()!;
  }

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    const gl = this.gl;
    this.canvas.width = width;
    this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    // Resize composite texture
    gl.bindTexture(gl.TEXTURE_2D, this.compositeTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  updateLayerTexture(layerId: string, pixels: ImageData) {
    const gl = this.gl;
    let tex = this.layerTextures.get(layerId);
    if (!tex) {
      tex = gl.createTexture()!;
      this.layerTextures.set(layerId, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // Upload only a sub-rectangle of pixel data into an existing layer texture.
  // Used for brush strokes so each frame only transfers the touched region
  // instead of the whole layer (critical for perf on large documents).
  updateLayerTextureRegion(
    layerId: string, pixels: ImageData,
    x: number, y: number, width: number, height: number
  ) {
    const gl = this.gl;
    const tex = this.layerTextures.get(layerId);
    if (!tex || width <= 0 || height <= 0) return;
    // Extract the sub-rect into a tightly packed buffer since texSubImage2D
    // with a source ImageData always uses the ImageData's own dimensions.
    const region = new Uint8ClampedArray(width * height * 4);
    const src = pixels.data;
    const srcW = pixels.width;
    for (let row = 0; row < height; row++) {
      const srcOffset = ((y + row) * srcW + x) * 4;
      const dstOffset = row * width * 4;
      region.set(src.subarray(srcOffset, srcOffset + width * 4), dstOffset);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height,
      gl.RGBA, gl.UNSIGNED_BYTE, region);
  }

  removeLayerTexture(layerId: string) {
    const tex = this.layerTextures.get(layerId);
    if (tex) {
      this.gl.deleteTexture(tex);
      this.layerTextures.delete(layerId);
    }
  }

  render(layers: { id: string; visible: boolean; opacity: number; blendMode: number;
                   offsetX?: number; offsetY?: number }[],
         zoom: number, panX: number, panY: number,
         viewWidth: number, viewHeight: number) {
    const gl = this.gl;
    // Resize canvas to viewport
    if (this.canvas.width !== viewWidth || this.canvas.height !== viewHeight) {
      this.canvas.width = viewWidth;
      this.canvas.height = viewHeight;
      gl.viewport(0, 0, viewWidth, viewHeight);
    }

    // Pasteboard colour (area outside the document).
    gl.clearColor(0.12, 0.12, 0.12, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.bindVertexArray(this.quadVAO);

    // Pass 1: checkerboard filling the document rect, so transparent artwork
    // reads as empty and the document bounds are visible against the pasteboard.
    gl.useProgram(this.checkerProgram);
    gl.uniform1f(gl.getUniformLocation(this.checkerProgram, 'u_zoom'), zoom);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_pan'), panX, panY);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_viewSize'), viewWidth, viewHeight);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_docSize'), this.width, this.height);
    gl.uniform2f(gl.getUniformLocation(this.checkerProgram, 'u_layerOffset'), 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 2: composite the layers.
    gl.useProgram(this.program);

    // Set view transform uniforms
    const uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    const uPan = gl.getUniformLocation(this.program, 'u_pan');
    const uViewSize = gl.getUniformLocation(this.program, 'u_viewSize');
    const uDocSize = gl.getUniformLocation(this.program, 'u_docSize');
    const uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    const uLayerOffset = gl.getUniformLocation(this.program, 'u_layerOffset');

    gl.uniform1f(uZoom, zoom);
    gl.uniform2f(uPan, panX, panY);
    gl.uniform2f(uViewSize, viewWidth, viewHeight);
    gl.uniform2f(uDocSize, this.width, this.height);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    for (const layer of layers) {
      if (!layer.visible) continue;
      const tex = this.layerTextures.get(layer.id);
      if (!tex) continue;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1f(uOpacity, layer.opacity);
      gl.uniform2f(uLayerOffset, layer.offsetX ?? 0, layer.offsetY ?? 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  getPixels(): Uint8Array {
    const gl = this.gl;
    const pixels = new Uint8Array(this.width * this.height * 4);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }

  destroy() {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.checkerProgram);
    gl.deleteVertexArray(this.quadVAO);
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteTexture(this.compositeTexture);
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

  private createProgram(fragSrc: string = FRAG_SRC): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, VERT_SRC);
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