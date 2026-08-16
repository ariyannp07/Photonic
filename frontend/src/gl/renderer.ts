/**
 * WebGL2 renderer.
 *
 * Owns the GL context, the four render passes and every texture. The same
 * instance renders the live preview, the recipe thumbnails and the export
 * tiles — one code path, so they cannot disagree.
 */

import { buildCurveLUT, LUT_SIZE } from "./curve";
import {
  BLUR_FRAGMENT_SHADER,
  FINISH_FRAGMENT_SHADER,
  maskKindCode,
  MAX_MASKS,
  MAX_POLYGON_POINTS,
  POINT_FRAGMENT_SHADER,
  VERTEX_SHADER,
} from "./shaders";
import type { Edit, Mask } from "../types";
import { HSL_BANDS } from "../types";

/** Reference long edge the radius-dependent effects are authored against. */
const REFERENCE_LONG_EDGE = 2400;
/** Brush masks are stored coarsely; they are soft-edged by nature. */
const BRUSH_TEXTURE_SIZE = 512;
const BLUR_DIVISOR = 4;

export class RendererError extends Error {}

interface RenderTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

/**
 * Where the pixels being rendered sit inside the whole photograph, in image UV
 * with the origin at the top-left.
 *
 * The preview renders the entire frame, so this is the identity. An export
 * renders one tile at a time, and anything positional — mask geometry, the
 * vignette, grain — has to be evaluated against the full image rather than
 * against the tile, or each tile gets its own copy of the effect and the
 * boundaries show as bands.
 */
export interface TilePlacement {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
}

export const WHOLE_IMAGE: TilePlacement = { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new RendererError("could not create shader");

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "unknown error";
    gl.deleteShader(shader);
    const kind = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
    throw new RendererError(`${kind} shader failed to compile: ${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, fragmentSource: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new RendererError("could not create program");

  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "aPos");
  gl.linkProgram(program);

  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "unknown error";
    gl.deleteProgram(program);
    throw new RendererError(`program failed to link: ${log}`);
  }
  return program;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly pointProgram: WebGLProgram;
  private readonly blurProgram: WebGLProgram;
  private readonly finishProgram: WebGLProgram;
  private readonly quad: WebGLVertexArrayObject;

  private sourceTexture: WebGLTexture;
  private curveTexture: WebGLTexture;
  private brushTexture: WebGLTexture;
  private polyTexture: WebGLTexture;

  private pointTarget: RenderTarget | null = null;
  private blurTargetA: RenderTarget | null = null;
  private blurTargetB: RenderTarget | null = null;

  private sourceWidth = 0;
  private sourceHeight = 0;
  private lastCurveKey = "";

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      // Export reads the canvas back after drawing, which needs the buffer to
      // survive the frame.
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      alpha: false,
    } as WebGLContextAttributes);

    if (!gl) throw new RendererError("WebGL2 is not available in this browser");
    this.gl = gl;

    // Rendering into 16-bit float targets is what keeps the intermediate passes
    // from banding; without it the pipeline would have to run in 8-bit.
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new RendererError("this GPU cannot render to float textures (EXT_color_buffer_float)");
    }

    this.pointProgram = linkProgram(gl, POINT_FRAGMENT_SHADER);
    this.blurProgram = linkProgram(gl, BLUR_FRAGMENT_SHADER);
    this.finishProgram = linkProgram(gl, FINISH_FRAGMENT_SHADER);

    const vao = gl.createVertexArray();
    if (!vao) throw new RendererError("could not create vertex array");
    this.quad = vao;
    gl.bindVertexArray(vao);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // One oversized triangle covers the viewport with no seam down the middle.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.sourceTexture = this.createTexture();
    this.curveTexture = this.createTexture();
    this.brushTexture = this.createBrushArray();
    this.polyTexture = this.createPolygonTexture();
  }

  private createTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new RendererError("could not create texture");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private createBrushArray(): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new RendererError("could not create brush texture");
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      gl.R8,
      BRUSH_TEXTURE_SIZE,
      BRUSH_TEXTURE_SIZE,
      MAX_MASKS,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** One row per mask, one texel per polygon point. Read with texelFetch, so
   *  it needs no filtering and float precision is safe. */
  private createPolygonTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new RendererError("could not create polygon texture");

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_POLYGON_POINTS, MAX_MASKS, 0,
      gl.RGBA, gl.FLOAT, new Float32Array(MAX_POLYGON_POINTS * MAX_MASKS * 4),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private createTarget(width: number, height: number): RenderTarget {
    const gl = this.gl;
    const texture = this.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);

    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new RendererError("could not create framebuffer");
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new RendererError("render target is incomplete");
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return { framebuffer, texture, width, height };
  }

  private ensureTargets(width: number, height: number): void {
    if (this.pointTarget?.width === width && this.pointTarget.height === height) return;

    for (const target of [this.pointTarget, this.blurTargetA, this.blurTargetB]) {
      if (!target) continue;
      this.gl.deleteFramebuffer(target.framebuffer);
      this.gl.deleteTexture(target.texture);
    }

    const blurWidth = Math.max(1, Math.floor(width / BLUR_DIVISOR));
    const blurHeight = Math.max(1, Math.floor(height / BLUR_DIVISOR));

    this.pointTarget = this.createTarget(width, height);
    this.blurTargetA = this.createTarget(blurWidth, blurHeight);
    this.blurTargetB = this.createTarget(blurWidth, blurHeight);
  }

  /** Upload linear float16 RGBA pixel data as the image being edited. */
  setSource(pixels: Uint16Array, width: number, height: number): void {
    const gl = this.gl;
    const expected = width * height * 4;
    if (pixels.length !== expected) {
      throw new RendererError(
        `pixel buffer is ${pixels.length} values, expected ${expected} for ${width}x${height}`,
      );
    }

    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      width,
      height,
      0,
      gl.RGBA,
      gl.HALF_FLOAT,
      pixels,
    );

    this.sourceWidth = width;
    this.sourceHeight = height;
  }

  get width(): number {
    return this.sourceWidth;
  }

  get height(): number {
    return this.sourceHeight;
  }

  /** Rasterise brush strokes into the mask array. */
  uploadBrushMask(layer: number, coverage: Uint8Array): void {
    const gl = this.gl;
    if (layer < 0 || layer >= MAX_MASKS) return;

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.brushTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      layer,
      BRUSH_TEXTURE_SIZE,
      BRUSH_TEXTURE_SIZE,
      1,
      gl.RED,
      gl.UNSIGNED_BYTE,
      coverage,
    );
  }

  private updateCurve(edit: Edit): void {
    const key = JSON.stringify(edit.globals.curve);
    if (key === this.lastCurveKey) return;
    this.lastCurveKey = key;

    const lut = buildCurveLUT(edit.globals.curve);
    const rgba = new Float32Array(LUT_SIZE * 4);
    for (let i = 0; i < LUT_SIZE; i++) {
      rgba[i * 4] = lut[i]!;
      rgba[i * 4 + 1] = lut[i]!;
      rgba[i * 4 + 2] = lut[i]!;
      rgba[i * 4 + 3] = 1;
    }

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    // RGBA16F, not RGBA32F: 32-bit float textures are not filterable in core
    // WebGL2, and this one is sampled with LINEAR. An unfilterable texture is
    // *incomplete*, samples as solid black, and since applyCurve returns the
    // lookup directly that turns the entire image black — with no GL error.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, LUT_SIZE, 1, 0, gl.RGBA, gl.FLOAT, rgba);
  }

  private setPointUniforms(
    edit: Edit,
    aspect: number,
    showMask: boolean,
    flip: boolean,
    placement: TilePlacement,
  ): void {
    const gl = this.gl;
    const program = this.pointProgram;
    const g = edit.globals;

    const uniform = (name: string) => gl.getUniformLocation(program, name);

    gl.uniform4f(uniform("uGlobalA0"), g.exposure, g.contrast, g.highlights, g.shadows);
    gl.uniform4f(uniform("uGlobalA1"), g.whites, g.blacks, g.temperature, g.tint);
    gl.uniform4f(uniform("uGlobalA2"), g.vibrance, g.saturation, g.clarity, g.dehaze);

    const hue = new Float32Array(8);
    const sat = new Float32Array(8);
    const lum = new Float32Array(8);
    HSL_BANDS.forEach((band, index) => {
      const values = g.hsl[band] ?? { hue: 0, sat: 0, lum: 0 };
      hue[index] = values.hue;
      sat[index] = values.sat;
      lum[index] = values.lum;
    });
    gl.uniform1fv(uniform("uHslHue"), hue);
    gl.uniform1fv(uniform("uHslSat"), sat);
    gl.uniform1fv(uniform("uHslLum"), lum);

    gl.uniform3f(uniform("uGradeShadows"), g.grade_shadows.hue, g.grade_shadows.sat, g.grade_shadows.lum);
    gl.uniform3f(uniform("uGradeMidtones"), g.grade_midtones.hue, g.grade_midtones.sat, g.grade_midtones.lum);
    gl.uniform3f(uniform("uGradeHighlights"), g.grade_highlights.hue, g.grade_highlights.sat, g.grade_highlights.lum);
    gl.uniform1f(uniform("uGradeBlend"), g.grade_blend);

    const active = edit.masks.filter((mask) => mask.enabled).slice(0, MAX_MASKS);
    gl.uniform1i(uniform("uMaskCount"), active.length);
    gl.uniform1i(uniform("uShowMask"), showMask ? 1 : 0);
    gl.uniform1f(uniform("uAspect"), aspect);
    // A camera JPEG has already been rendered by the camera; a RAW has not.
    // Applying the base curve to the former would develop it twice.
    gl.uniform1f(uniform("uFinishedSource"), edit.source === "jpeg" ? 1 : 0);
    gl.uniform1i(uniform("uFlipSource"), flip ? 1 : 0);
    gl.uniform2f(uniform("uTileOffset"), placement.offsetX, placement.offsetY);
    gl.uniform2f(uniform("uTileScale"), placement.scaleX, placement.scaleY);

    if (active.length > 0) {
      const kinds = new Int32Array(MAX_MASKS);
      const geom = new Float32Array(MAX_MASKS * 4);
      const angle = new Float32Array(MAX_MASKS);
      const feather = new Float32Array(MAX_MASKS);
      const opacity = new Float32Array(MAX_MASKS);
      const invert = new Float32Array(MAX_MASKS);
      const lumaOn = new Float32Array(MAX_MASKS);
      const lumaRange = new Float32Array(MAX_MASKS * 3);
      const a0 = new Float32Array(MAX_MASKS * 4);
      const a1 = new Float32Array(MAX_MASKS * 4);
      const a2 = new Float32Array(MAX_MASKS * 4);
      const polyCounts = new Int32Array(MAX_MASKS);
      const polyPoints = new Float32Array(MAX_POLYGON_POINTS * MAX_MASKS * 4);

      active.forEach((mask: Mask, i) => {
        const adjustments = mask.adjustments;
        kinds[i] = maskKindCode(mask.geometry.kind);

        if (mask.geometry.kind === "radial") {
          geom.set(
            [mask.geometry.cx, mask.geometry.cy, mask.geometry.rx, mask.geometry.ry],
            i * 4,
          );
          angle[i] = mask.geometry.angle;
        } else if (mask.geometry.kind === "linear") {
          geom.set([mask.geometry.x, mask.geometry.y, 0, mask.geometry.width], i * 4);
          angle[i] = mask.geometry.angle;
        } else if (mask.geometry.kind === "polygon") {
          const points = mask.geometry.points.slice(0, MAX_POLYGON_POINTS);
          // Fewer than three points is not an outline; leave the mask inert
          // rather than rendering a degenerate shape while it is being drawn.
          polyCounts[i] = points.length >= 3 ? points.length : 0;
          points.forEach((point, index) => {
            const offset = (i * MAX_POLYGON_POINTS + index) * 4;
            // Stored aspect-corrected to match how the shader measures distance.
            polyPoints[offset] = point.x * aspect;
            polyPoints[offset + 1] = point.y;
          });
        }

        feather[i] = mask.feather;
        opacity[i] = mask.opacity;
        invert[i] = mask.invert ? 1 : 0;
        lumaOn[i] = mask.luma_range ? 1 : 0;
        if (mask.luma_range) {
          lumaRange.set(
            [mask.luma_range.low, mask.luma_range.high, mask.luma_range.softness],
            i * 3,
          );
        }

        a0.set(
          [adjustments.exposure, adjustments.contrast, adjustments.highlights, adjustments.shadows],
          i * 4,
        );
        a1.set(
          [adjustments.whites, adjustments.blacks, adjustments.temperature, adjustments.tint],
          i * 4,
        );
        a2.set(
          [adjustments.vibrance, adjustments.saturation, adjustments.clarity, adjustments.dehaze],
          i * 4,
        );
      });

      gl.uniform1iv(uniform("uMaskKind"), kinds);
      gl.uniform4fv(uniform("uMaskGeom"), geom);
      gl.uniform1fv(uniform("uMaskAngle"), angle);
      gl.uniform1fv(uniform("uMaskFeather"), feather);
      gl.uniform1fv(uniform("uMaskOpacity"), opacity);
      gl.uniform1fv(uniform("uMaskInvert"), invert);
      gl.uniform1fv(uniform("uMaskLumaOn"), lumaOn);
      gl.uniform3fv(uniform("uMaskLuma"), lumaRange);
      gl.uniform4fv(uniform("uMaskA0"), a0);
      gl.uniform4fv(uniform("uMaskA1"), a1);
      gl.uniform4fv(uniform("uMaskA2"), a2);
      gl.uniform1iv(uniform("uPolyCount"), polyCounts);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.polyTexture);
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, MAX_POLYGON_POINTS, MAX_MASKS,
        gl.RGBA, gl.FLOAT, polyPoints,
      );
      gl.uniform1i(uniform("uPolyPoints"), 3);
    }
  }

  private drawQuad(): void {
    this.gl.bindVertexArray(this.quad);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    this.gl.bindVertexArray(null);
  }

  /**
   * Render `edit` into the canvas.
   *
   * `radiusScale` tells the neighbourhood passes how much bigger this render is
   * than the 2400px reference, so an export applies clarity and sharpening at
   * the same visual scale as the preview rather than at a fraction of it.
   */
  render(
    edit: Edit,
    options: {
      showMask?: boolean;
      radiusScale?: number;
      flipSource?: boolean;
      placement?: TilePlacement;
      imageAspect?: number;
    } = {},
  ): void {
    const gl = this.gl;
    const width = this.sourceWidth;
    const height = this.sourceHeight;
    if (width === 0 || height === 0) return;

    const showMask = options.showMask ?? false;
    const radiusScale = options.radiusScale ?? Math.max(width, height) / REFERENCE_LONG_EDGE;
    const placement = options.placement ?? WHOLE_IMAGE;
    // A tile is not the shape of the photograph, so circles stay circles only
    // if the aspect comes from the whole image.
    const aspect = options.imageAspect ?? width / height;

    this.ensureTargets(width, height);
    this.updateCurve(edit);

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    const point = this.pointTarget!;
    const blurA = this.blurTargetA!;
    const blurB = this.blurTargetB!;

    // --- pass 1: point operations ---
    gl.useProgram(this.pointProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, point.framebuffer);
    gl.viewport(0, 0, width, height);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.uniform1i(gl.getUniformLocation(this.pointProgram, "uSource"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.uniform1i(gl.getUniformLocation(this.pointProgram, "uCurve"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.brushTexture);
    gl.uniform1i(gl.getUniformLocation(this.pointProgram, "uBrushMasks"), 2);

    this.setPointUniforms(edit, aspect, showMask, options.flipSource ?? true, placement);
    this.drawQuad();

    // --- passes 2 and 3: separable blur at quarter resolution ---
    const blurRadius = 2.0 * radiusScale;
    gl.useProgram(this.blurProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(gl.getUniformLocation(this.blurProgram, "uSource"), 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, blurA.framebuffer);
    gl.viewport(0, 0, blurA.width, blurA.height);
    gl.bindTexture(gl.TEXTURE_2D, point.texture);
    gl.uniform2f(gl.getUniformLocation(this.blurProgram, "uDirection"), 1 / blurA.width, 0);
    gl.uniform1f(gl.getUniformLocation(this.blurProgram, "uRadius"), blurRadius);
    this.drawQuad();

    gl.bindFramebuffer(gl.FRAMEBUFFER, blurB.framebuffer);
    gl.viewport(0, 0, blurB.width, blurB.height);
    gl.bindTexture(gl.TEXTURE_2D, blurA.texture);
    gl.uniform2f(gl.getUniformLocation(this.blurProgram, "uDirection"), 0, 1 / blurB.height);
    gl.uniform1f(gl.getUniformLocation(this.blurProgram, "uRadius"), blurRadius);
    this.drawQuad();

    // --- pass 4: neighbourhood effects, straight to the canvas ---
    gl.useProgram(this.finishProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, point.texture);
    gl.uniform1i(gl.getUniformLocation(this.finishProgram, "uSharp"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blurB.texture);
    gl.uniform1i(gl.getUniformLocation(this.finishProgram, "uBlurred"), 1);

    const g = edit.globals;
    gl.uniform2f(gl.getUniformLocation(this.finishProgram, "uTexel"), 1 / width, 1 / height);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uRadiusScale"), radiusScale);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uSharpen"), showMask ? 0 : g.sharpen);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uDenoise"), showMask ? 0 : g.denoise);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uVignette"), showMask ? 0 : g.vignette);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uGrain"), showMask ? 0 : g.grain);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uAspect"), aspect);
    gl.uniform1f(gl.getUniformLocation(this.finishProgram, "uGrainSeed"), 0);
    gl.uniform2f(
      gl.getUniformLocation(this.finishProgram, "uTileOffset"),
      placement.offsetX,
      placement.offsetY,
    );
    gl.uniform2f(
      gl.getUniformLocation(this.finishProgram, "uTileScale"),
      placement.scaleX,
      placement.scaleY,
    );

    this.drawQuad();
  }

  dispose(): void {
    const gl = this.gl;
    for (const target of [this.pointTarget, this.blurTargetA, this.blurTargetB]) {
      if (!target) continue;
      gl.deleteFramebuffer(target.framebuffer);
      gl.deleteTexture(target.texture);
    }
    gl.deleteTexture(this.sourceTexture);
    gl.deleteTexture(this.curveTexture);
    gl.deleteTexture(this.brushTexture);
    gl.deleteProgram(this.pointProgram);
    gl.deleteProgram(this.blurProgram);
    gl.deleteProgram(this.finishProgram);
    gl.deleteVertexArray(this.quad);
  }
}
