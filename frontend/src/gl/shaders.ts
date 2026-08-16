/**
 * The image pipeline, as GLSL.
 *
 * This is the single source of truth for what an edit *means*. The live preview
 * and the full-resolution export both run this exact code, so what you approve
 * on screen is what lands on disk.
 *
 * Working model: exposure and white balance happen in linear light (where they
 * are physically meaningful), then the image is encoded to a display domain for
 * the tone and colour controls (where the sliders behave the way a Lightroom
 * user expects). Neighbourhood effects — clarity, sharpening, denoise — come
 * last, in a separate pass, because they need to read their surroundings.
 *
 * Masks do not re-run the pipeline. Each pixel accumulates its *effective*
 * parameters from the global values plus every mask that covers it, weighted by
 * mask strength, and the chain runs once. Overlapping masks therefore blend
 * their intent rather than stacking their results, which is both cheaper and
 * closer to how local adjustments feel in a normal editor.
 */

export const MAX_MASKS = 8;
export const MAX_POLYGON_POINTS = 24;

/**
 * Geometry kind -> the integer the shader switches on.
 *
 * Kept as a named function rather than an inline chain because a missing case
 * fails silently: an unmapped kind fell through to the brush branch, sampled an
 * empty texture, and the mask simply did nothing with no error anywhere.
 */
export function maskKindCode(kind: string): number {
  switch (kind) {
    case "radial":
      return 0;
    case "linear":
      return 1;
    case "brush":
      return 2;
    case "full":
      return 3;
    case "polygon":
      return 4;
    default:
      throw new Error(`unknown mask geometry: ${kind}`);
  }
}

/** Fullscreen triangle. UVs are GL-oriented (v=0 at the bottom). */
export const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/** Shared colour-space and helper functions. */
const COMMON = `
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float luma(vec3 c) { return dot(c, LUMA); }

vec3 toDisplay(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec3 toLinear(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

float hash21(vec2 p) {
  p = fract(p * vec2(233.34, 851.73));
  p += dot(p, p + 23.45);
  return fract(p.x * p.y);
}
`;

/**
 * Pass 1 — point operations.
 *
 * Adjustments arrive packed into vec4s to stay well inside uniform limits:
 *   a0 = exposure, contrast, highlights, shadows
 *   a1 = whites,   blacks,   temperature, tint
 *   a2 = vibrance, saturation, clarity,   dehaze
 * Clarity travels through this pass untouched and is consumed in pass 4, which
 * is the one that can see neighbouring pixels.
 */
export const POINT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2DArray;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uSource;
uniform sampler2D uCurve;
uniform sampler2DArray uBrushMasks;
uniform bool uFlipSource;

// Polygon outlines live in a texture rather than uniform arrays: eight masks of
// twenty-four points would be 192 vec2 uniforms, which crowds the limit on
// weaker GPUs. Row = mask index, column = point, rg = the point.
uniform sampler2D uPolyPoints;
uniform int uPolyCount[${MAX_MASKS}];

uniform vec4 uGlobalA0;
uniform vec4 uGlobalA1;
uniform vec4 uGlobalA2;

uniform float uHslHue[8];
uniform float uHslSat[8];
uniform float uHslLum[8];

uniform vec3 uGradeShadows;
uniform vec3 uGradeMidtones;
uniform vec3 uGradeHighlights;
uniform float uGradeBlend;

uniform int uMaskCount;
uniform int uMaskKind[${MAX_MASKS}];
uniform vec4 uMaskGeom[${MAX_MASKS}];
uniform float uMaskAngle[${MAX_MASKS}];
uniform float uMaskFeather[${MAX_MASKS}];
uniform float uMaskOpacity[${MAX_MASKS}];
uniform float uMaskInvert[${MAX_MASKS}];
uniform float uMaskLumaOn[${MAX_MASKS}];
uniform vec3 uMaskLuma[${MAX_MASKS}];
uniform vec4 uMaskA0[${MAX_MASKS}];
uniform vec4 uMaskA1[${MAX_MASKS}];
uniform vec4 uMaskA2[${MAX_MASKS}];

// Set when rendering the mask-coverage overlay instead of the photo.
uniform int uShowMask;

// Where this render sits inside the whole photograph, in image UV with the
// origin at the TOP-LEFT. The preview renders the whole frame (offset 0, scale
// 1); an export renders one tile at a time and must still evaluate mask
// geometry against the full image, or each tile applies the gradient as though
// it were the entire picture and the seams show up as banding.
uniform vec2 uTileOffset;
uniform vec2 uTileScale;

// Aspect of the whole image, not of this tile.
uniform float uAspect;

// 1 when the source is the camera's own JPEG — an image that has already been
// rendered — rather than a RAW that still needs to be.
uniform float uFinishedSource;

${COMMON}

const float BAND_CENTER[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 285.0, 325.0);

vec3 whiteBalance(vec3 c, float temp, float tint) {
  float t = temp / 100.0;
  float g = tint / 100.0;
  vec3 gain = vec3(1.0 + 0.45 * t + 0.12 * g,
                   1.0 - 0.10 * g,
                   1.0 - 0.40 * t + 0.12 * g);
  gain = max(gain, vec3(0.02));
  // Renormalise so temperature changes colour without doubling as exposure.
  return c * gain / max(dot(gain, LUMA), 1e-4);
}

// Fujifilm RAWs decoded with camera white balance and no auto-brightening sit
// roughly 1.8 stops below where the camera's own JPEG places middle grey —
// sensor headroom the manufacturer leaves for highlight recovery. Every RAW
// developer applies a base rendering to bring that back; without one the
// editor opens every photo dark and flat, and the user reaches for shadow
// lifts to compensate, which is what produces a hazy result.
const float BASELINE_GAIN = 3.5;

// Narkowicz ACES filmic fit. Supplies the toe and shoulder that make a linear
// scene look like a photograph: contrast through the midtones, highlights that
// roll off instead of clipping flat.
//
// It is calibrated for RAW, which decodes about 1.8 stops below the camera's
// own rendering — hence the gain. A camera JPEG is already a finished
// photograph that has been through the camera's tone curve, so putting it
// through this one as well lifts it another 52 levels and washes it out. When
// the edit is built on the JPEG the curve steps aside entirely, and
// linear -> display is then an exact round trip back to the file the camera
// wrote. Which is the whole point of choosing to keep it.
vec3 baseCurve(vec3 x) {
  vec3 linear = max(x, 0.0);
  vec3 scene = linear * BASELINE_GAIN;
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  vec3 filmic = clamp((scene * (a * scene + b)) / (scene * (c * scene + d) + e), 0.0, 1.0);
  return mix(filmic, clamp(linear, 0.0, 1.0), uFinishedSource);
}

vec3 applyContrast(vec3 c, float amount) {
  float k = amount / 100.0;
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 s = x * x * (3.0 - 2.0 * x);
  return k >= 0.0 ? mix(x, s, k) : mix(x, 2.0 * x - s, -k);
}

/*
 * Shadows and highlights as *gamma* adjustments, not additive offsets.
 *
 * The obvious formulation, c += k * weight(c) * (1 - c), is a trap: darker
 * pixels get both a larger weight and a larger (1 - c) term, so every tone
 * below the pivot converges on the same value. At shadows +36 it flattened a
 * frame from a 13..63 range to 98..103 — a uniform grey. That is the haze.
 *
 * A gamma adjustment is monotonic and expands the region it lifts, so shadow
 * detail separates instead of collapsing.
 */
vec3 applyToneRegions(vec3 c, float hi, float sh, float wh, float bl) {
  c = clamp(c, 0.0, 1.0);
  float l = luma(c);

  if (sh != 0.0) {
    float k = sh / 100.0;
    float weight = 1.0 - smoothstep(0.0, 0.6, l);
    vec3 gammaed = pow(c, vec3(k > 0.0 ? 1.0 / (1.0 + k * 1.3) : 1.0 - k * 1.3));
    c = mix(c, gammaed, weight);
  }

  if (hi != 0.0) {
    float k = hi / 100.0;
    float weight = smoothstep(0.35, 1.0, l);
    vec3 gammaed = pow(c, vec3(k > 0.0 ? 1.0 / (1.0 + k * 1.3) : 1.0 - k * 1.3));
    c = mix(c, gammaed, weight);
  }

  // Whites and blacks are endpoint moves rather than regional ones — that is
  // what those controls mean, and it is what lets a recipe set a deliberate
  // black point instead of fogging the frame.
  if (bl != 0.0) {
    float k = (bl / 100.0) * 0.18;
    c = k > 0.0 ? c * (1.0 - k) + k : clamp((c + k) / (1.0 + k), 0.0, 1.0);
  }

  if (wh != 0.0) {
    float k = (wh / 100.0) * 0.25;
    c = clamp(c / max(1.0 - k, 0.2), 0.0, 1.0);
  }

  return clamp(c, 0.0, 1.0);
}

vec3 applyCurve(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  return vec3(texture(uCurve, vec2(x.r, 0.5)).r,
              texture(uCurve, vec2(x.g, 0.5)).r,
              texture(uCurve, vec2(x.b, 0.5)).r);
}

vec3 applyHSL(vec3 c) {
  vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
  float hueDeg = hsv.x * 360.0;

  float hueShift = 0.0;
  float satScale = 0.0;
  float lumScale = 0.0;
  float total = 0.0;

  for (int i = 0; i < 8; i++) {
    float d = abs(hueDeg - BAND_CENTER[i]);
    d = min(d, 360.0 - d);
    float w = 1.0 - smoothstep(0.0, 45.0, d);
    if (w <= 0.0) continue;
    hueShift += w * uHslHue[i];
    satScale += w * uHslSat[i];
    lumScale += w * uHslLum[i];
    total += w;
  }
  if (total <= 0.0) return c;

  hueShift /= total;
  satScale /= total;
  lumScale /= total;

  // Bands only bite where there is colour to work with.
  float strength = smoothstep(0.02, 0.25, hsv.y);
  hsv.x = fract(hsv.x + (hueShift / 360.0) * 0.25 * strength);
  hsv.y = clamp(hsv.y * (1.0 + (satScale / 100.0) * strength), 0.0, 1.0);
  hsv.z = clamp(hsv.z * (1.0 + (lumScale / 100.0) * 0.6 * strength), 0.0, 1.0);
  return hsv2rgb(hsv);
}

vec3 applyGrading(vec3 c) {
  float l = luma(clamp(c, 0.0, 1.0));
  float ws = 1.0 - smoothstep(0.0, 0.5, l);
  float wh = smoothstep(0.5, 1.0, l);
  float wm = max(1.0 - ws - wh, 0.0);
  float blend = uGradeBlend / 100.0;

  vec3 result = c;
  vec3 zones[3];
  zones[0] = uGradeShadows;
  zones[1] = uGradeMidtones;
  zones[2] = uGradeHighlights;
  float weights[3];
  weights[0] = ws;
  weights[1] = wm;
  weights[2] = wh;

  // How much colour the pixel already carries. Grading leans on near-neutral
  // tones and eases off where the photograph already has its own colour —
  // without this, a dusk sky's natural mauve-to-pink gradation gets stamped
  // flat into a single graded hue, which reads as "everything turned up to
  // maximum" and amplifies subtle gradation into visible banding.
  float existing = rgb2hsv(clamp(c, 0.0, 1.0)).y;
  float room = mix(1.0, 0.3, smoothstep(0.12, 0.5, existing));

  for (int i = 0; i < 3; i++) {
    vec3 z = zones[i];
    if (z.y <= 0.0 && z.z == 0.0) continue;
    vec3 tintColor = hsv2rgb(vec3(z.x / 360.0, 1.0, 1.0));
    // Chroma-only push: subtracting the tint's own luminance keeps grading a
    // colour move rather than a brightness one.
    vec3 push = (tintColor - vec3(luma(tintColor))) * (z.y / 100.0) * 0.75 * room;
    result += weights[i] * blend * push;
    result += weights[i] * blend * (z.z / 100.0) * 0.25;
  }
  return result;
}

vec3 applySaturation(vec3 c, float vib, float sat) {
  vec3 x = clamp(c, 0.0, 1.0);
  float l = luma(x);
  vec3 hsv = rgb2hsv(x);

  // Vibrance leans on muted colours and eases off around skin tones so faces
  // do not go orange before the rest of the frame has moved.
  float hueDeg = hsv.x * 360.0;
  float skinDist = min(abs(hueDeg - 25.0), 360.0 - abs(hueDeg - 25.0));
  float skinGuard = 1.0 - 0.65 * (1.0 - smoothstep(0.0, 35.0, skinDist));
  float vibAmount = (vib / 100.0) * (1.0 - hsv.y) * skinGuard;

  float k = 1.0 + vibAmount + sat / 100.0;
  return mix(vec3(l), c, max(k, 0.0));
}

vec3 applyDehaze(vec3 c, float amount) {
  if (amount == 0.0) return c;
  float k = (amount / 100.0) * 0.35;
  float dark = min(c.r, min(c.g, c.b));
  vec3 lifted = (c - k * dark) / max(1.0 - k, 0.2);
  float l = luma(clamp(lifted, 0.0, 1.0));
  return mix(vec3(l), lifted, 1.0 + (amount / 100.0) * 0.15);
}

/**
 * Signed distance to a polygon: negative inside, positive outside.
 *
 * Distance rather than a plain inside/outside test, because a hard-edged mask
 * on a photograph looks like a cut-out. Having the distance lets the edge be
 * feathered by a real width.
 */
float polygonDistance(int mask, vec2 p, int count) {
  vec2 first = texelFetch(uPolyPoints, ivec2(0, mask), 0).xy;
  float d = dot(p - first, p - first);
  float sign = 1.0;

  for (int i = 0; i < ${MAX_POLYGON_POINTS}; i++) {
    if (i >= count) break;
    int j = (i == 0) ? count - 1 : i - 1;

    vec2 pi = texelFetch(uPolyPoints, ivec2(i, mask), 0).xy;
    vec2 pj = texelFetch(uPolyPoints, ivec2(j, mask), 0).xy;

    vec2 e = pj - pi;
    vec2 w = p - pi;
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-9), 0.0, 1.0);
    d = min(d, dot(b, b));

    // Winding test: an odd number of crossings means the point is inside.
    bvec3 c = bvec3(p.y >= pi.y, p.y < pj.y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) sign = -sign;
  }

  return sign * sqrt(d);
}

float maskWeight(int i, vec2 uv, float refLuma) {
  float w = 0.0;
  int kind = uMaskKind[i];
  vec4 g = uMaskGeom[i];
  float feather = mix(0.02, 1.0, clamp(uMaskFeather[i] / 100.0, 0.0, 1.0));

  if (kind == 0) {
    // Radial. Distances are corrected for aspect so a circle stays a circle.
    vec2 p = (uv - g.xy) * vec2(uAspect, 1.0);
    float a = radians(uMaskAngle[i]);
    vec2 r = vec2(p.x * cos(a) + p.y * sin(a), -p.x * sin(a) + p.y * cos(a));
    float d = length(vec2(r.x / max(g.z * uAspect, 1e-4), r.y / max(g.w, 1e-4)));
    w = 1.0 - smoothstep(1.0 - feather, 1.0, d);
  } else if (kind == 1) {
    // Linear gradient. Angle 0 fades downward from the top of the frame.
    float a = radians(uMaskAngle[i]);
    vec2 dir = vec2(sin(a), cos(a));
    float t = dot(uv - g.xy, dir) / max(g.w, 1e-4);
    w = 1.0 - smoothstep(-0.5 * feather, 0.5 * feather, t);
  } else if (kind == 3) {
    // Whole frame; the luminance range below is what gives it shape.
    w = 1.0;
  } else if (kind == 4) {
    int count = uPolyCount[i];
    if (count >= 3) {
      // Measured in aspect-corrected space so the feather is the same width all
      // the way round, rather than wider on the long axis.
      vec2 p = uv * vec2(uAspect, 1.0);
      float d = polygonDistance(i, p, count);
      float band = max(feather * 0.25, 0.002);
      w = 1.0 - smoothstep(-band, band, d);
    }
  } else {
    w = texture(uBrushMasks, vec3(uv, float(i))).r;
  }

  if (uMaskLumaOn[i] > 0.5) {
    vec3 lr = uMaskLuma[i];
    float soft = max(lr.z, 1e-3);
    w *= smoothstep(lr.x - soft, lr.x + soft, refLuma)
       * (1.0 - smoothstep(lr.y - soft, lr.y + soft, refLuma));
  }

  if (uMaskInvert[i] > 0.5) w = 1.0 - w;
  return clamp(w, 0.0, 1.0) * clamp(uMaskOpacity[i] / 100.0, 0.0, 1.0);
}

void main() {
  // Local UV within whatever is being rendered, y measured from the top so it
  // matches how the source rows are stored and how mask coordinates are quoted.
  vec2 localUV = uFlipSource ? vec2(vUV.x, 1.0 - vUV.y) : vUV;
  vec3 src = texture(uSource, localUV).rgb;

  // Position in the whole photograph — what mask geometry is defined against.
  vec2 imageUV = uTileOffset + localUV * uTileScale;

  // Reference luminance for luminance-range masks: the frame as the base
  // rendering shows it, so a range selection means the same thing the user sees
  // and does not chase its own tail as masked adjustments change brightness.
  float refLuma = luma(toDisplay(baseCurve(src * exp2(uGlobalA0.x))));

  vec4 a0 = uGlobalA0;
  vec4 a1 = uGlobalA1;
  vec4 a2 = uGlobalA2;

  float coverage = 0.0;
  for (int i = 0; i < uMaskCount; i++) {
    float w = maskWeight(i, imageUV, refLuma);
    if (w <= 0.0) continue;
    a0 += w * uMaskA0[i];
    a1 += w * uMaskA1[i];
    a2 += w * uMaskA2[i];
    coverage = max(coverage, w);
  }

  if (uShowMask == 1) {
    fragColor = vec4(vec3(coverage), 1.0);
    return;
  }

  // --- linear light ---
  vec3 c = whiteBalance(src, a1.z, a1.w);
  c *= exp2(a0.x);
  c = baseCurve(c);

  // --- display domain ---
  c = toDisplay(c);
  c = applyToneRegions(c, a0.z, a0.w, a1.x, a1.y);
  c = applyContrast(c, a0.y);
  c = applyCurve(c);
  c = applyDehaze(c, a2.w);
  c = applyHSL(c);
  c = applyGrading(c);
  c = applySaturation(c, a2.x, a2.y);

  // Clarity is carried into pass 4, which can read neighbouring pixels.
  fragColor = vec4(clamp(c, 0.0, 1.0), clamp(a2.z / 100.0, -1.0, 1.0) * 0.5 + 0.5);
}
`;

/** Separable blur, run at quarter resolution to reach a wide radius cheaply. */
export const BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uSource;
uniform vec2 uDirection;
uniform float uRadius;

void main() {
  const float weights[5] = float[5](0.2270270, 0.1945946, 0.1216216, 0.0540541, 0.0162162);
  vec4 sum = texture(uSource, vUV) * weights[0];
  for (int i = 1; i < 5; i++) {
    vec2 offset = uDirection * uRadius * float(i);
    sum += texture(uSource, vUV + offset) * weights[i];
    sum += texture(uSource, vUV - offset) * weights[i];
  }
  fragColor = sum;
}
`;

/**
 * Pass 4 — neighbourhood effects and output.
 *
 * Radii scale with `uRadiusScale` so a clarity or sharpening setting means the
 * same thing on the 2400px preview and the 40MP export.
 */
export const FINISH_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uSharp;
uniform sampler2D uBlurred;
uniform vec2 uTexel;
uniform float uRadiusScale;
uniform float uSharpen;
uniform float uDenoise;
uniform float uVignette;
uniform float uGrain;
uniform float uAspect;
uniform float uGrainSeed;

// As in the point pass: vignette and grain are positioned against the whole
// photograph, so an export tile must know where it sits.
uniform vec2 uTileOffset;
uniform vec2 uTileScale;

${COMMON}

void main() {
  vec4 sharpSample = texture(uSharp, vUV);
  vec3 c = sharpSample.rgb;
  float clarity = (sharpSample.a - 0.5) * 2.0;

  vec3 blurred = texture(uBlurred, vUV).rgb;

  // Local contrast, held back in the deepest shadows and brightest highlights
  // where it only produces halos.
  if (abs(clarity) > 0.001) {
    float l = luma(c);
    float protect = smoothstep(0.03, 0.25, l) * (1.0 - smoothstep(0.80, 0.99, l));
    c += (c - blurred) * clarity * 1.2 * protect;
  }

  // Edge-aware denoise: blend toward a small average only where the
  // neighbourhood is already similar, so detail survives.
  if (uDenoise > 0.0) {
    vec2 step1 = uTexel * uRadiusScale;
    vec3 n = texture(uSharp, vUV + vec2(step1.x, 0.0)).rgb
           + texture(uSharp, vUV - vec2(step1.x, 0.0)).rgb
           + texture(uSharp, vUV + vec2(0.0, step1.y)).rgb
           + texture(uSharp, vUV - vec2(0.0, step1.y)).rgb;
    vec3 average = n * 0.25;
    float difference = abs(luma(average) - luma(c));
    float similar = 1.0 - smoothstep(0.0, 0.08, difference);
    c = mix(c, average, (uDenoise / 100.0) * 0.85 * similar);
  }

  // Unsharp mask against a tight cross, after denoise so it does not amplify
  // the noise denoise just removed.
  if (uSharpen > 0.0) {
    vec2 step1 = uTexel * uRadiusScale;
    vec3 n = texture(uSharp, vUV + vec2(step1.x, 0.0)).rgb
           + texture(uSharp, vUV - vec2(step1.x, 0.0)).rgb
           + texture(uSharp, vUV + vec2(0.0, step1.y)).rgb
           + texture(uSharp, vUV - vec2(0.0, step1.y)).rgb;
    vec3 tight = n * 0.25;
    c += (c - tight) * (uSharpen / 100.0) * 1.1;
  }

  vec2 imageUV = uTileOffset + vec2(vUV.x, 1.0 - vUV.y) * uTileScale;

  if (uVignette != 0.0) {
    vec2 p = (imageUV - 0.5) * vec2(uAspect, 1.0);
    float d = length(p) / 0.72;
    float v = 1.0 - smoothstep(0.35, 1.15, d) * (uVignette / 100.0);
    c *= clamp(v, 0.0, 2.0);
  }

  if (uGrain > 0.0) {
    float n = hash21(imageUV * vec2(1920.0, 1080.0) + uGrainSeed) - 0.5;
    // Grain reads as film only when it stays out of the extremes.
    float shape = 1.0 - abs(luma(c) - 0.45) * 1.4;
    c += n * (uGrain / 100.0) * 0.06 * max(shape, 0.0);
  }

  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;
