/*
    Reel Studio - WebGL2 compositor

    Draws one frame from a list of layers. Each layer is a texture (video
    frame, image, or a 2D canvas holding text, a shape or generated art)
    placed with a transform and run through one shader that applies the
    effect, filter, colour adjustments and animation masks. Layers with a
    blend mode other than Normal are composited in a second pass, and a
    transition renders both clips into their own buffers before mixing
    them. Everything happens on the GPU; RS.render falls back to Canvas 2D
    when WebGL2 is missing.
*/
(function () {
    var VS_LAYER = [
        "#version 300 es",
        "in vec2 aPos;",
        "uniform vec2 uRes, uCenter, uSize, uFlip;",
        "uniform float uRot;",
        "uniform vec4 uCrop;",
        "out vec2 vUv; out vec2 vLocal;",
        "void main(){",
        "  vec2 p = (aPos - 0.5) * uSize;",
        "  float c = cos(uRot), s = sin(uRot);",
        "  p = vec2(p.x*c - p.y*s, p.x*s + p.y*c) + uCenter;",
        "  vec2 clip = p / uRes * 2.0 - 1.0;",
        "  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);",
        "  vec2 l = aPos;",
        "  if (uFlip.x < 0.0) l.x = 1.0 - l.x;",
        "  if (uFlip.y < 0.0) l.y = 1.0 - l.y;",
        "  vLocal = aPos;",
        "  vUv = vec2(mix(uCrop.x, 1.0 - uCrop.z, l.x), mix(uCrop.y, 1.0 - uCrop.w, l.y));",
        "}"
    ].join("\n");

    var COMMON = [
        "float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }",
        "float hash1(float n){ return fract(sin(n)*43758.5453123); }",
        "float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);",
        "  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }",
        "float fbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }",
        "float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }",
        "vec3 hueRotate(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a);",
        "  return c*ca + cross(k, c)*sin(a) + k*dot(k, c)*(1.0-ca); }"
    ].join("\n");

    var FS_LAYER = [
        "#version 300 es",
        "precision highp float;",
        "in vec2 vUv; in vec2 vLocal;",
        "uniform sampler2D uTex;",
        "uniform vec2 uTexSize, uOutRes, uFxPos;",
        "uniform float uTime, uDur, uSeed, uOpacity;",
        "uniform float uExposure, uContrast, uSaturation, uTemperature, uTint, uFade, uVignette, uGrain, uBW, uSepia, uHue, uDuo, uFilterAmt;",
        "uniform vec3 uDuoA, uDuoB, uKey;",
        "uniform vec4 uOverlay, uCropIn;",
        "uniform int uFx, uMask;",
        "uniform float uFxSpeed, uFxInt, uFxRev, uKeyThr, uRemoveWhite, uBlur, uMaskP;",
        "uniform vec2 uSize; uniform float uRadius;",
        "out vec4 outColor;",
        COMMON,
        "vec4 tex(vec2 uv){ return texture(uTex, uv); }",
        "vec4 blurTex(vec2 uv, float r){",
        "  vec4 acc = vec4(0.0);",
        "  for (int i = 0; i < 28; i++) {",
        "    float a = float(i) * 2.39996; float rr = sqrt((float(i)+0.5) / 28.0) * r;",
        "    vec4 c = texture(uTex, uv + vec2(cos(a), sin(a)) * rr / uTexSize);",
        "    acc += vec4(c.rgb * c.a, c.a);",
        "  }",
        "  acc /= 28.0;",
        "  return acc.a > 0.0001 ? vec4(acc.rgb / acc.a, acc.a) : vec4(0.0);",
        "}",
        "vec2 inCrop(vec2 uv){ return vec2(mix(uCropIn.x, 1.0-uCropIn.z, uv.x), mix(uCropIn.y, 1.0-uCropIn.w, uv.y)); }",
        "vec2 toUnit(vec2 uv){ return vec2((uv.x-uCropIn.x)/max(0.001,1.0-uCropIn.x-uCropIn.z), (uv.y-uCropIn.y)/max(0.001,1.0-uCropIn.y-uCropIn.w)); }",
        "void main(){",
        "  vec2 uv = vUv;",
        "  float t = uTime * uFxSpeed;",
        "  float dir = uFxRev > 0.5 ? -1.0 : 1.0;",
        "  vec2 u = toUnit(uv);",
        //UV changing effects
        "  if (uFx == 8) { float z = 1.0 + 0.6 * smoothstep(0.0, 0.35, t); u = uFxPos + (u - uFxPos) / z; }",
        "  else if (uFx == 9) { float k = clamp(uTime / max(0.1, uDur), 0.0, 1.0); if (dir < 0.0) k = 1.0 - k; float z = 1.0 + 0.3 * k * uFxSpeed; u = uFxPos + (u - uFxPos) / z; }",
        "  else if (uFx == 10) { float k = clamp(uTime / max(0.1, uDur), 0.0, 1.0); vec2 c = 0.5 + 0.18*vec2(sin(uSeed*7.1 + k*1.3), cos(uSeed*3.7 + k*1.1)); float z = 1.15 + 0.25*k*uFxSpeed; u = c + (u - 0.5) / z; }",
        "  else if (uFx == 19) { u += 0.012 * uFxInt * vec2(sin(u.y*38.0 + t*2.5), cos(u.x*34.0 + t*2.0)) + 0.01*uFxInt*vec2(noise(u*9.0+t), noise(u*9.0-t)); }",
        "  else if (uFx == 4) { float line = floor(u.y * 240.0); u.x += (hash1(line + floor(t * 24.0)) - 0.5) * 0.006 + sin(u.y*12.0 + t*6.0)*0.002; if (fract(t*0.37) > 0.92 && abs(u.y - fract(t*0.9)) < 0.03) u.x += 0.03; }",
        "  else if (uFx == 16) { float fr = floor(t * 10.0); vec2 b = floor(u * vec2(6.0, 22.0)); float r = hash(b.yy + fr); if (r > 0.82) u.x += (r - 0.82) * 0.9 * uFxInt * (hash1(fr + b.y) - 0.5) * 2.0; }",
        "  else if (uFx == 21 || uFx == 28) { float n = uFx == 21 ? mix(120.0, 40.0, uFxInt) : mix(160.0, 14.0, uFxInt); vec2 cells = vec2(n, n * uTexSize.y / uTexSize.x); u = (floor(u * cells) + 0.5) / cells; }",
        "  else if (uFx == 25) { vec2 p = u - 0.5; float a = atan(p.y, p.x) + t * 0.4 * dir; float seg = 6.2831853 / 6.0; a = mod(a, seg); a = abs(a - seg * 0.5); u = 0.5 + vec2(cos(a), sin(a)) * length(p); }",
        "  else if (uFx == 22) { u = fract(u * vec2(3.0, 3.0) + vec2(0.0, t * 0.25 * dir)); }",
        "  else if (uFx == 23) { vec2 p = u - 0.5; float z = fract(t * 0.15); u = fract(p * mix(3.0, 1.5, z) + 0.5); }",
        "  uv = inCrop(u);",
        "  vec4 c;",
        "  if (uBlur > 0.01) c = blurTex(uv, uBlur);",
        "  else if (uFx == 13) c = blurTex(uv, 4.0 + uFxInt * 40.0);",
        "  else c = tex(uv);",
        "  if (u.x < 0.0 || u.x > 1.0 || u.y < 0.0 || u.y > 1.0) c = vec4(0.0);",
        //Colour effects
        "  if (uFx == 1) { float f = pow(max(0.0, sin(t * 3.14159 * 1.5)), 14.0); c.rgb = mix(c.rgb, vec3(1.0), f * 0.9); }",
        "  else if (uFx == 4) { vec2 o = vec2(0.004, 0.0); c.r = tex(uv + o).r; c.b = tex(uv - o).b; c.rgb *= 0.88 + 0.12 * sin(u.y * uTexSize.y * 1.6); c.rgb += (hash(u * 500.0 + t) - 0.5) * 0.12; c.rgb = mix(c.rgb, vec3(luma(c.rgb)), 0.25); }",
        "  else if (uFx == 6) { c.rgb = vec3(c.r * 1.05 + 0.12, c.g * 0.75 + 0.02, c.b * 1.15 + 0.2); c.rgb = hueRotate(c.rgb, -0.25); c.rgb *= 0.92 + 0.08 * sin(u.y * 600.0); }",
        "  else if (uFx == 7) { vec2 o = vec2(0.004 + 0.012 * uFxInt * (0.7 + 0.3 * sin(t * 3.0)), 0.0); vec4 r = tex(uv + o), b = tex(uv - o); c = vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a))); }",
        "  else if (uFx == 11) { vec3 k = uKey; float cbK = -0.169*k.r - 0.331*k.g + 0.5*k.b, crK = 0.5*k.r - 0.419*k.g - 0.081*k.b;",
        "    float cb = -0.169*c.r - 0.331*c.g + 0.5*c.b, cr = 0.5*c.r - 0.419*c.g - 0.081*c.b; float d = distance(vec2(cb, cr), vec2(cbK, crK));",
        "    float thr = 0.05 + uKeyThr * 0.25; c.a *= smoothstep(thr, thr + 0.08, d); if (k.g > k.r && k.g > k.b) c.g = min(c.g, max(c.r, c.b) * 1.05); }",
        "  else if (uFx == 12) { float l = luma(c.rgb); float thr = 0.05 + uKeyThr * 0.5; c.a *= uRemoveWhite > 0.5 ? 1.0 - smoothstep(1.0 - thr - 0.12, 1.0 - thr, l) : smoothstep(thr, thr + 0.12, l); }",
        "  else if (uFx == 15) { float l = luma(c.rgb); c.rgb = mix(c.rgb, c.rgb * vec3(0.85, 1.0, 1.1), 1.0 - l); c.rgb = mix(c.rgb, c.rgb * vec3(1.12, 1.0, 0.85), l); c.rgb = (c.rgb - 0.5) * 1.12 + 0.5;",
        "    c.rgb += (hash(u * 700.0 + fract(t)) - 0.5) * 0.08; if (vLocal.y < 0.1 || vLocal.y > 0.9) c = vec4(0.0, 0.0, 0.0, 1.0); }",
        "  else if (uFx == 16) { float fr = floor(t * 10.0); if (hash1(fr * 1.7) > 0.6) { vec2 o = vec2(0.01 * uFxInt, 0.0); c.r = tex(uv + o).r; c.b = tex(uv - o).b; } }",
        "  else if (uFx == 17) { vec3 light = vec3(0.0); for (int i = 0; i < 3; i++) { float fi = float(i);",
        "      vec2 p = 0.5 + 0.35 * vec2(sin(t * (0.9 + fi * 0.3) + fi * 2.1), cos(t * (0.7 + fi * 0.4) + fi));",
        "      vec3 col = fi < 0.5 ? vec3(1.0, 0.2, 0.6) : (fi < 1.5 ? vec3(0.2, 0.6, 1.0) : vec3(1.0, 0.9, 0.2));",
        "      light += col * smoothstep(0.35, 0.0, distance(u, p)); }",
        "    c.rgb = c.rgb * (0.45 + light * 1.4); }",
        "  else if (uFx == 18) { c.rgb = hueRotate(c.rgb, t * 1.2 * dir); }",
        "  else if (uFx == 19) { c.rgb += 0.08 * uFxInt * smoothstep(0.6, 1.0, noise(u * 7.0 + t * 0.3)); }",
        "  else if (uFx == 20) { vec2 px = 1.0 / uTexSize;",
        "    float lx = luma(tex(uv + vec2(px.x, 0.0)).rgb) - luma(tex(uv - vec2(px.x, 0.0)).rgb);",
        "    float ly = luma(tex(uv + vec2(0.0, px.y)).rgb) - luma(tex(uv - vec2(0.0, px.y)).rgb);",
        "    float e = smoothstep(0.08, 0.3, length(vec2(lx, ly)));",
        "    c.rgb = floor(c.rgb * 5.0 + 0.5) / 5.0; c.rgb = mix(c.rgb, c.rgb * 1.15, 0.5);",
        "    vec2 g = fract(u * uTexSize / 6.0) - 0.5; float dotv = step(length(g), 0.45 * (1.0 - luma(c.rgb)));",
        "    c.rgb *= 1.0 - dotv * 0.25; c.rgb *= 1.0 - e; }",
        "  else if (uFx == 21) { c.rgb = floor(c.rgb * 4.0 + 0.5) / 4.0; c.rgb *= 0.9 + 0.1 * step(0.5, fract(vLocal.y * uOutRes.y * 0.25)); }",
        "  else if (uFx == 24) { float s = fbm(u * 3.0 + vec2(t * 0.12, -t * 0.08)); c.rgb = mix(c.rgb, vec3(0.82), smoothstep(0.35, 0.85, s) * 0.75 * (0.4 + uFxInt)); c.rgb = mix(c.rgb, vec3(luma(c.rgb)), 0.3); }",
        "  else if (uFx == 26) { vec3 b = blurTex(uv, 18.0).rgb; c.rgb += max(b - 0.5, 0.0) * 2.2 * (0.3 + uFxInt); }",
        "  else if (uFx == 27) { vec4 b = blurTex(uv, 6.0 + uFxInt * 12.0); c.rgb = mix(c.rgb, 1.0 - (1.0 - c.rgb) * (1.0 - b.rgb), 0.55 * (0.4 + uFxInt)); }",
        //Filter and colour adjustment
        "  vec3 col = c.rgb;",
        "  vec3 f = col * pow(2.0, uExposure);",
        "  f += vec3(uTemperature, uTint * 0.6, -uTemperature) * 0.12;",
        "  f = (f - 0.5) * (1.0 + uContrast) + 0.5;",
        "  float l = luma(f);",
        "  f = mix(vec3(l), f, 1.0 + uSaturation);",
        "  if (abs(uHue) > 0.0001) f = hueRotate(f, uHue * 6.2831853);",
        "  l = clamp(luma(f), 0.0, 1.0);",
        "  f = mix(f, vec3(l), uBW);",
        "  vec3 sep = vec3(dot(f, vec3(0.393, 0.769, 0.189)), dot(f, vec3(0.349, 0.686, 0.168)), dot(f, vec3(0.272, 0.534, 0.131)));",
        "  f = mix(f, sep, uSepia);",
        "  f = mix(f, mix(uDuoA, uDuoB, l), uDuo);",
        "  f = mix(f, uOverlay.rgb, uOverlay.a);",
        "  f = f * (1.0 - uFade * 0.55) + uFade * 0.22;",
        "  f *= 1.0 - uVignette * smoothstep(0.3, 0.85, distance(vLocal, vec2(0.5)));",
        "  f += (hash(vLocal * uOutRes + fract(uTime * 7.3) * 91.0) - 0.5) * uGrain * 0.3;",
        "  col = mix(col, clamp(f, 0.0, 1.0), uFilterAmt);",
        //Animation masks
        "  float a = c.a * uOpacity;",
        "  if (uMask == 1) a *= smoothstep(uMaskP + 0.001, uMaskP - 0.03, vLocal.x);",
        "  else if (uMask == 2) a *= step(abs(vLocal.x - 0.5) * 2.0, uMaskP);",
        "  else if (uMask == 3) { vec2 tl = floor(vLocal * vec2(7.0, 5.0)); a *= step(hash(tl + uSeed), uMaskP); }",
        "  else if (uMask == 4) a *= step(1.0 - vLocal.y, uMaskP);",
        "  else if (uMask == 5) { col = mix(col, vec3(1.0), (1.0 - step(1.0 - vLocal.y, uMaskP)) * 0.0); a *= mix(0.35, 1.0, step(1.0 - vLocal.y, uMaskP)); }",
        //Rounded corners: signed distance to a rounded rectangle, in output pixels, antialiased over one pixel
        "  if (uRadius > 0.0) {",
        "    float rr = uRadius * min(uSize.x, uSize.y); vec2 hp = uSize * 0.5;",
        "    vec2 q = abs(vLocal * uSize - hp) - hp + rr;",
        "    a *= clamp(0.5 - (length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rr), 0.0, 1.0);",
        "  }",
        "  outColor = vec4(clamp(col, 0.0, 1.0) * a, a);",
        "}"
    ].join("\n");

    var VS_FULL = "#version 300 es\nin vec2 aPos; void main(){ gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0); }";

    var FS_BLIT = [
        "#version 300 es", "precision highp float;",
        "uniform sampler2D uSrc; uniform vec2 uRes; uniform float uAlpha; out vec4 o;",
        "void main(){ o = texture(uSrc, gl_FragCoord.xy / uRes) * uAlpha; }"
    ].join("\n");

    var FS_COMPOSITE = [
        "#version 300 es", "precision highp float;",
        "uniform sampler2D uDst, uSrc; uniform vec2 uRes; uniform int uMode; out vec4 o;",
        "vec3 soft(vec3 b, vec3 s){ return mix(b - (1.0 - 2.0*s)*b*(1.0-b), b + (2.0*s - 1.0)*(sqrt(b) - b), step(0.5, s)); }",
        "vec3 overlay(vec3 b, vec3 s){ return mix(2.0*b*s, 1.0 - 2.0*(1.0-b)*(1.0-s), step(0.5, b)); }",
        "void main(){",
        "  vec2 uv = gl_FragCoord.xy / uRes;",
        "  vec4 d = texture(uDst, uv), s = texture(uSrc, uv);",
        "  vec3 dc = d.a > 0.0 ? d.rgb / d.a : vec3(0.0), sc = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);",
        "  vec3 b = sc;",
        "  if (uMode == 1) b = dc * sc;",
        "  else if (uMode == 2) b = 1.0 - (1.0 - dc) * (1.0 - sc);",
        "  else if (uMode == 3) b = overlay(dc, sc);",
        "  else if (uMode == 4) b = min(dc, sc);",
        "  else if (uMode == 5) b = max(dc, sc);",
        "  else if (uMode == 6) b = min(vec3(1.0), dc / max(vec3(0.001), 1.0 - sc));",
        "  else if (uMode == 7) b = 1.0 - min(vec3(1.0), (1.0 - dc) / max(vec3(0.001), sc));",
        "  else if (uMode == 8) b = overlay(sc, dc);",
        "  else if (uMode == 9) b = soft(dc, sc);",
        "  else if (uMode == 10) b = abs(dc - sc);",
        "  else if (uMode == 11) b = dc + sc - 2.0 * dc * sc;",
        "  else if (uMode == 12) b = min(vec3(1.0), dc + sc);",
        "  vec3 rgb = s.a * (1.0 - d.a) * sc + s.a * d.a * b + (1.0 - s.a) * d.rgb;",
        "  o = vec4(rgb, s.a + d.a * (1.0 - s.a));",
        "}"
    ].join("\n");

    var FS_TRANS = [
        "#version 300 es", "precision highp float;",
        "uniform sampler2D uA, uB; uniform vec2 uRes; uniform float uP, uSeed; uniform int uType; out vec4 o;",
        COMMON,
        //st: top-left origin coordinates; samplers take GL coordinates
        "vec4 A(vec2 st){ if (st.x < 0.0 || st.x > 1.0 || st.y < 0.0 || st.y > 1.0) return vec4(0.0); return texture(uA, vec2(st.x, 1.0 - st.y)); }",
        "vec4 B(vec2 st){ if (st.x < 0.0 || st.x > 1.0 || st.y < 0.0 || st.y > 1.0) return vec4(0.0); return texture(uB, vec2(st.x, 1.0 - st.y)); }",
        "vec4 blurA(vec2 st, float r){ vec4 acc = vec4(0.0); for (int i = 0; i < 20; i++) { float a = float(i) * 2.39996; float rr = sqrt((float(i)+0.5)/20.0) * r; acc += A(st + vec2(cos(a), sin(a)) * rr / uRes); } return acc / 20.0; }",
        "vec4 blurB(vec2 st, float r){ vec4 acc = vec4(0.0); for (int i = 0; i < 20; i++) { float a = float(i) * 2.39996; float rr = sqrt((float(i)+0.5)/20.0) * r; acc += B(st + vec2(cos(a), sin(a)) * rr / uRes); } return acc / 20.0; }",
        "float heart(vec2 p){ p.y = -p.y + 0.15; p *= 1.3; float a = atan(p.x, p.y) / 3.14159; float r = length(p); float h = abs(a); float d = (13.0*h - 22.0*h*h + 10.0*h*h*h) / (6.0 - 5.0*h); return r - d * 0.5; }",
        "float star(vec2 p, float n, float inner){ float a = atan(p.y, p.x); float r = length(p); float k = 3.14159 / n; float m = mod(a, 2.0*k) - k; float e = mix(inner, 1.0, abs(m) / k); return r - e; }",
        "void main(){",
        "  vec2 uv = gl_FragCoord.xy / uRes; vec2 st = vec2(uv.x, 1.0 - uv.y);",
        "  float p = clamp(uP, 0.0, 1.0); float asp = uRes.x / uRes.y;",
        "  vec4 a = A(st), b = B(st); vec4 r = mix(a, b, p);",
        "  if (uType == 2) { float k = sin(p * 3.14159); r = mix(blurA(st, k * 30.0), blurB(st, k * 30.0), p); }",
        "  else if (uType == 3) { float n = fbm(st * 4.0 + uSeed); float th = p * 1.3 - 0.15; float m = smoothstep(th - 0.08, th, n); vec3 burn = vec3(1.0, 0.55, 0.1) * smoothstep(0.12, 0.0, abs(n - th + 0.04)) * 2.0;",
        "    r = mix(b, a, m); r.rgb += burn * (1.0 - p) * r.a; }",
        "  else if (uType == 4) r = p < 0.5 ? a * (1.0 - p * 2.0) + vec4(0,0,0,1) * p * 2.0 : b * (p * 2.0 - 1.0) + vec4(0,0,0,1) * (2.0 - p * 2.0);",
        "  else if (uType == 5) r = p < 0.5 ? mix(a, vec4(1.0), p * 2.0) : mix(vec4(1.0), b, p * 2.0 - 1.0);",
        "  else if (uType == 6) { float band = floor(st.y * 10.0); float off = (mod(band, 2.0) < 1.0 ? 1.0 : -1.0); float pp = smoothstep(0.0, 1.0, p);",
        "    r = mod(band, 2.0) < 1.0 ? (st.x < pp ? B(st + vec2(1.0 - pp, 0.0)) : A(st - vec2(pp, 0.0))) : (st.x > 1.0 - pp ? B(st - vec2(1.0 - pp, 0.0)) : A(st + vec2(pp, 0.0))); }",
        "  else if (uType == 7) { vec2 tl = floor(st * vec2(8.0, 5.0)); r = hash(tl + uSeed) < p ? b : a; }",
        "  else if (uType >= 10 && uType <= 13) { float v = uType == 10 ? st.y : uType == 11 ? 1.0 - st.y : uType == 12 ? 1.0 - st.x : st.x; r = v < p ? b : a; }",
        "  else if (uType >= 14 && uType <= 17) { float v = uType == 14 ? st.y : uType == 15 ? 1.0 - st.y : uType == 16 ? 1.0 - st.x : st.x; r = mix(a, b, smoothstep(v - 0.2, v, p * 1.2)); }",
        "  else if (uType == 18) { float v = (st.x + st.y) * 0.5; r = mix(a, b, smoothstep(v - 0.2, v, p * 1.2)); }",
        "  else if (uType == 19) { r = fract(st.x * 10.0) < p ? b : a; }",
        "  else if (uType == 20) { r = abs(st.x - 0.5) * 2.0 < p ? b : a; }",
        "  else if (uType == 21) { r = abs(st.y - 0.5) * 2.0 < p ? b : a; }",
        "  else if (uType == 22) { vec2 q = (st - 0.5) * vec2(asp, 1.0); r = length(q) < p * length(vec2(asp, 1.0)) * 0.5 ? b : a; }",
        "  else if (uType == 23) { vec2 q = (st - 0.5) * vec2(asp, 1.0); float R = length(vec2(asp, 1.0)) * 0.5; r = p < 0.5 ? (length(q) < R * (1.0 - p * 2.0) ? a : vec4(0,0,0,1)) : (length(q) < R * (p * 2.0 - 1.0) ? b : vec4(0,0,0,1)); }",
        "  else if (uType == 24 || uType == 25) { vec2 q = abs(st - 0.5); float d = uType == 24 ? q.x + q.y * 0.6 : q.x * 0.6 + q.y; r = d < p * 1.1 ? b : a; }",
        "  else if (uType == 26) { float col = floor(st.x * 3.0); float pp = clamp(p * 1.6 - col * 0.3, 0.0, 1.0); r = st.y < pp ? b : a; }",
        "  else if (uType == 30) { float k = sin(p * 3.14159); r = mix(a, b, smoothstep(0.4, 0.6, p)); r.rgb += vec3(k * 0.9) * r.a; r = mix(r, blurA(st, k * 20.0) * (1.0 - p) + blurB(st, k * 20.0) * p + vec4(vec3(k * 0.6), 0.0), k * 0.5); }",
        "  else if (uType == 31) { vec2 q = floor(st * 2.0); vec2 dir2 = (q - 0.5) * 2.0; float pp = smoothstep(0.0, 1.0, p); r = B(st); vec4 aa = A(st + dir2 * pp * 0.5 * vec2(1.0, 1.0)); r = mix(r, aa, aa.a * step(pp, 0.999)); }",
        "  else if (uType == 32) { float pp = smoothstep(0.0, 1.0, p); vec2 q = (st - 0.5) * vec2(asp, 1.0); float ang = pp * 6.2831853; float z = 1.0 + sin(pp * 3.14159) * 1.5;",
        "    q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * q * z; vec2 s2 = q / vec2(asp, 1.0) + 0.5; r = pp < 0.5 ? A(s2) : B(s2); }",
        "  else if (uType == 33) { float pp = smoothstep(0.0, 1.0, p); vec4 aa = A((st - 0.5) / (1.0 + pp * 1.5) + 0.5); vec4 bb = B((st - 0.5) / (0.5 + pp * 0.5) + 0.5); r = mix(aa, bb, pp); }",
        "  else if (uType == 34) { float pp = smoothstep(0.0, 1.0, p); vec4 aa = A((st - 0.5) / max(0.05, 1.0 - pp * 0.7) + 0.5); vec4 bb = B((st - 0.5) * (1.0 + (1.0 - pp) * 1.5) + 0.5); r = mix(aa, bb, pp); }",
        "  else if (uType >= 40 && uType <= 43) { float pp = smoothstep(0.0, 1.0, p); vec2 d2 = uType == 40 ? vec2(0.0, 1.0) : uType == 41 ? vec2(0.0, -1.0) : uType == 42 ? vec2(-1.0, 0.0) : vec2(1.0, 0.0);",
        "    vec4 aa = A(st - d2 * pp); vec4 bb = B(st - d2 * (pp - 1.0)); r = aa + bb * (1.0 - aa.a); }",
        "  else if (uType == 50) { vec2 q = (st - 0.5) * vec2(asp, 1.0); float d = star(q / (p * 2.2 + 0.001), 12.0, 0.55); r = d < 0.0 ? b : a; float edge = smoothstep(0.08, 0.0, abs(d)); r.rgb = mix(r.rgb, vec3(1.0, 0.85, 0.1), edge * step(0.02, p) * step(p, 0.98)); }",
        "  else if (uType == 51) { vec2 q = (st - 0.5) * vec2(asp, 1.0); float d = heart(q / (p * 2.4 + 0.001)); r = d < 0.0 ? b : a; }",
        "  else if (uType == 52) { float n = fbm(st * 5.0 + uSeed * 3.0); vec2 q = (st - 0.5) * vec2(asp, 1.0); float m = length(q) * 0.8 + n * 0.6; r = m < p * 1.6 ? b : a; if (abs(m - p * 1.6) < 0.015) r = vec4(0.05, 0.05, 0.08, 1.0); }",
        "  else if (uType == 53) { float drip = noise(vec2(st.x * 18.0, uSeed)) * 0.5; float v = st.y + drip; r = v < p * 1.5 ? b : a; if (abs(v - p * 1.5) < 0.02) r.rgb = mix(r.rgb, vec3(0.6, 0.3, 1.0), 0.8); }",
        "  else if (uType == 60) { vec2 bl = floor(st * vec2(16.0, 10.0)); float h = hash(bl + floor(p * 12.0) + uSeed); r = h < p ? b : a; float sh = step(0.85, hash(bl.yy + floor(p * 20.0))) * sin(p * 3.14159);",
        "    if (sh > 0.0) { vec4 rr = h < p ? B(st + vec2(0.03, 0.0)) : A(st + vec2(0.03, 0.0)); r.r = rr.r; } }",
        "  else if (uType == 61) { float k = sin(p * 3.14159); vec2 off = vec2((noise(vec2(st.y * 30.0, p * 10.0)) - 0.5) * 0.15 * k, 0.0); r = mix(A(st + off), B(st - off), smoothstep(0.3, 0.7, p)); r.r = mix(A(st + off * 2.0), B(st + off * 2.0), p).r; }",
        "  else if (uType == 62) { float k = sin(p * 3.14159); float n = mix(400.0, 12.0, k); vec2 cells = vec2(n * asp, n); vec2 s2 = (floor(st * cells) + 0.5) / cells; r = p < 0.5 ? A(s2) : B(s2); }",
        "  else if (uType == 70) { float pp = smoothstep(0.0, 1.0, p); float edge = 1.0 - pp; vec4 rr;",
        "    if (st.x < edge) { float x = st.x / max(0.001, edge); float sq = mix(1.0, 0.8, pp); rr = A(vec2(x, (st.y - 0.5) / mix(1.0, sq, x) + 0.5)); rr.rgb *= 1.0 - pp * 0.5; }",
        "    else { float x = (st.x - edge) / max(0.001, pp); float sq = mix(0.8, 1.0, pp); rr = B(vec2(x, (st.y - 0.5) / mix(sq, 1.0, x) + 0.5)); rr.rgb *= 0.5 + pp * 0.5; }",
        "    r = rr; }",
        "  else if (uType == 71) { float pp = smoothstep(0.0, 1.0, p); float s = cos(pp * 3.14159); float x = (st.x - 0.5) / max(0.001, abs(s)) + 0.5; r = s > 0.0 ? A(vec2(x, st.y)) : B(vec2(x, st.y)); r.rgb *= 0.6 + 0.4 * abs(s); }",
        "  else if (uType == 72) { float pp = p * 1.4; float d = (st.x + (1.0 - st.y)) * 0.5 - (1.0 - pp); if (d > 0.0) { r = b; } else if (d > -0.08) { vec2 m = st + vec2(-d, d) * 2.0; r = A(m); r.rgb = mix(r.rgb, vec3(0.95), 0.6); } else { r = a; } }",
        "  o = r;",
        "}"
    ].join("\n");

    var BLEND_CODE = { "Normal": 0, "Multiply": 1, "Screen": 2, "Overlay": 3, "Darken": 4, "Lighten": 5, "Color dodge": 6, "Color burn": 7,
        "Hard light": 8, "Soft light": 9, "Difference": 10, "Exclusion": 11, "Add": 12 };

    function GLCompositor(canvas) {
        var gl = canvas.getContext("webgl2", { alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
        if (!gl) { throw new Error("WebGL2 unavailable"); }
        this.gl = gl;
        this.canvas = canvas;
        this.textures = new Map();
        this.w = 0; this.h = 0;
        this.progs = {
            layer: prog(gl, VS_LAYER, FS_LAYER),
            blit: prog(gl, VS_FULL, FS_BLIT),
            comp: prog(gl, VS_FULL, FS_COMPOSITE),
            trans: prog(gl, VS_FULL, FS_TRANS)
        };
        var vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        var vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        Object.keys(this.progs).forEach(function (k) {
            var loc = gl.getAttribLocation(this.progs[k].p, "aPos");
            if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0); }
        }, this);
        this.vao = vao;
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        this.targets = {};
    }

    function shader(gl, type, src) {
        var s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            var log = gl.getShaderInfoLog(s);
            throw new Error("Shader compile failed: " + log);
        }
        return s;
    }
    function prog(gl, vs, fs) {
        var p = gl.createProgram();
        gl.attachShader(p, shader(gl, gl.VERTEX_SHADER, vs));
        gl.attachShader(p, shader(gl, gl.FRAGMENT_SHADER, fs));
        gl.bindAttribLocation(p, 0, "aPos");
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { throw new Error("Program link failed: " + gl.getProgramInfoLog(p)); }
        var u = {};
        var n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < n; i++) {
            var info = gl.getActiveUniform(p, i);
            u[info.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(p, info.name);
        }
        return { p: p, u: u };
    }

    GLCompositor.prototype.target = function (name) {
        var gl = this.gl, t = this.targets[name];
        if (t && t.w === this.w && t.h === this.h) { return t; }
        if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
        var tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.w, this.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        var fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        t = this.targets[name] = { tex: tex, fb: fb, w: this.w, h: this.h };
        return t;
    };

    GLCompositor.prototype.resize = function (w, h) {
        w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
        if (this.canvas.width !== w) { this.canvas.width = w; }
        if (this.canvas.height !== h) { this.canvas.height = h; }
        this.w = w; this.h = h;
    };

    /* Upload (or reuse) the texture of a source element */
    GLCompositor.prototype.texture = function (src, dynamic) {
        var gl = this.gl;
        var e = this.textures.get(src);
        var ver = src._rsv || 0;
        if (!e) {
            var tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            e = { tex: tex, ver: -1, used: 0 };
            this.textures.set(src, e);
        }
        e.used = this.frame;
        var isVideo = typeof HTMLVideoElement !== "undefined" && src instanceof HTMLVideoElement;
        if (isVideo && src.readyState < 2) { return e.ver === -1 ? null : e.tex; }
        if (dynamic || e.ver !== ver) {
            gl.bindTexture(gl.TEXTURE_2D, e.tex);
            try {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
                e.ver = ver;
            } catch (err) {
                //Video not ready or cross-origin: keep the previous frame
            }
        }
        return e.tex;
    };
    GLCompositor.prototype.gc = function () {
        var gl = this.gl, f = this.frame;
        this.textures.forEach(function (e, k) {
            if (f - e.used > 240) { gl.deleteTexture(e.tex); this.textures.delete(k); }
        }, this);
    };

    GLCompositor.prototype.begin = function (bg) {
        var gl = this.gl;
        this.frame = (this.frame || 0) + 1;
        this.cur = "accA";
        var t = this.target("accA");
        this.target("accB");
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
        gl.viewport(0, 0, this.w, this.h);
        var c = hexRGB(bg || "#000000");
        gl.clearColor(c[0], c[1], c[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindVertexArray(this.vao);
    };

    function hexRGB(h) {
        var m = /^#?([0-9a-f]{6})$/i.exec(h || "");
        if (!m) { return [0, 0, 0]; }
        var n = parseInt(m[1], 16);
        return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
    }
    RS.hexRGB = hexRGB;

    /* Draw a layer into the frame buffer `fb` (or the current accumulator) */
    GLCompositor.prototype.drawLayerTo = function (fbName, L, clear) {
        var gl = this.gl, P = this.progs.layer, u = P.u;
        var t = this.target(fbName);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
        gl.viewport(0, 0, this.w, this.h);
        if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
        gl.useProgram(P.p);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0);
        var tex = this.texture(L.src, L.dynamic);
        if (!tex) { return; }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(u.uTex, 0);
        gl.uniform2f(u.uRes, this.w, this.h);
        gl.uniform2f(u.uOutRes, this.w, this.h);
        gl.uniform2f(u.uCenter, L.cx, L.cy);
        gl.uniform2f(u.uSize, L.w, L.h);
        gl.uniform1f(u.uRot, L.rot || 0);
        gl.uniform2f(u.uFlip, L.flipH ? -1 : 1, L.flipV ? -1 : 1);
        var cr = L.crop || { l: 0, t: 0, r: 0, b: 0 };
        gl.uniform4f(u.uCrop, cr.l, cr.t, cr.r, cr.b);
        gl.uniform4f(u.uCropIn, cr.l, cr.t, cr.r, cr.b);
        gl.uniform2f(u.uTexSize, L.sw || 1, L.sh || 1);
        gl.uniform1f(u.uTime, L.time || 0);
        gl.uniform1f(u.uDur, L.dur || 1);
        gl.uniform1f(u.uSeed, L.seed || 0);
        gl.uniform1f(u.uOpacity, L.opacity === undefined ? 1 : L.opacity);
        gl.uniform1f(u.uRadius, RS.clamp(L.radius || 0, 0, 0.5));
        var c = L.color || {};
        gl.uniform1f(u.uExposure, c.exposure || 0);
        gl.uniform1f(u.uContrast, c.contrast || 0);
        gl.uniform1f(u.uSaturation, c.saturation || 0);
        gl.uniform1f(u.uTemperature, c.temperature || 0);
        gl.uniform1f(u.uTint, c.tint || 0);
        gl.uniform1f(u.uFade, c.fade || 0);
        gl.uniform1f(u.uVignette, c.vignette || 0);
        gl.uniform1f(u.uGrain, c.grain || 0);
        gl.uniform1f(u.uBW, c.bw || 0);
        gl.uniform1f(u.uSepia, c.sepia || 0);
        gl.uniform1f(u.uHue, c.hue || 0);
        gl.uniform1f(u.uDuo, c.duoA ? (c.duo === undefined ? 1 : c.duo) : 0);
        var da = c.duoA || [0, 0, 0], db = c.duoB || [1, 1, 1];
        gl.uniform3f(u.uDuoA, da[0], da[1], da[2]);
        gl.uniform3f(u.uDuoB, db[0], db[1], db[2]);
        var ov = c.overlay || [0, 0, 0, 0];
        gl.uniform4f(u.uOverlay, ov[0], ov[1], ov[2], ov[3]);
        gl.uniform1f(u.uFilterAmt, c.amount === undefined ? 1 : c.amount);
        var fx = L.fx || {};
        gl.uniform1i(u.uFx, fx.code || 0);
        gl.uniform1f(u.uFxSpeed, fx.speed || 1);
        gl.uniform1f(u.uFxInt, fx.intensity === undefined ? 0.5 : fx.intensity);
        gl.uniform1f(u.uFxRev, fx.reverse ? 1 : 0);
        var pos = fx.pos || [0.5, 0.5];
        gl.uniform2f(u.uFxPos, pos[0], pos[1]);
        var key = hexRGB(fx.keycolor || "#00d000");
        gl.uniform3f(u.uKey, key[0], key[1], key[2]);
        gl.uniform1f(u.uKeyThr, fx.threshold === undefined ? 0.35 : fx.threshold);
        gl.uniform1f(u.uRemoveWhite, fx.removeWhite ? 1 : 0);
        gl.uniform1f(u.uBlur, L.blur || 0);
        gl.uniform1i(u.uMask, L.mask || 0);
        gl.uniform1f(u.uMaskP, L.maskP === undefined ? 1 : L.maskP);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    GLCompositor.prototype.fullPass = function (progName, setup, outName) {
        var gl = this.gl, P = this.progs[progName];
        var t = this.target(outName);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
        gl.viewport(0, 0, this.w, this.h);
        gl.useProgram(P.p);
        gl.uniform2f(P.u.uRes, this.w, this.h);
        setup(gl, P.u);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    /* Composite a full frame layer texture (premultiplied) onto the accumulator */
    GLCompositor.prototype.compositeTarget = function (srcName, blend) {
        var gl = this.gl, self = this;
        var mode = BLEND_CODE[blend || "Normal"] || 0;
        if (mode === 0) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            this.fullPass("blit", function (g, u) {
                g.activeTexture(g.TEXTURE0);
                g.bindTexture(g.TEXTURE_2D, self.target(srcName).tex);
                g.uniform1i(u.uSrc, 0);
                g.uniform1f(u.uAlpha, 1);
            }, this.cur);
            return;
        }
        var other = this.cur === "accA" ? "accB" : "accA";
        gl.disable(gl.BLEND);
        this.fullPass("comp", function (g, u) {
            g.activeTexture(g.TEXTURE0);
            g.bindTexture(g.TEXTURE_2D, self.target(self.cur).tex);
            g.uniform1i(u.uDst, 0);
            g.activeTexture(g.TEXTURE1);
            g.bindTexture(g.TEXTURE_2D, self.target(srcName).tex);
            g.uniform1i(u.uSrc, 1);
            g.uniform1i(u.uMode, mode);
            g.activeTexture(g.TEXTURE0);
        }, other);
        this.cur = other;
    };

    GLCompositor.prototype.layer = function (L) {
        if (!L.blend || L.blend === "Normal") {
            this.drawLayerTo(this.cur, L, false);
        } else {
            this.drawLayerTo("layer", L, true);
            this.compositeTarget("layer", L.blend);
        }
    };

    /* Render two layer lists into their own buffers and mix them with a transition */
    GLCompositor.prototype.transition = function (layersA, layersB, type, p, seed, blend) {
        var gl = this.gl, self = this;
        var tA = this.target("trA"), tB = this.target("trB");
        [[tA, layersA, "trA"], [tB, layersB, "trB"]].forEach(function (x) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, x[0].fb);
            gl.viewport(0, 0, self.w, self.h);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            x[1].forEach(function (L) { self.drawLayerTo(x[2], L, false); });
        });
        gl.disable(gl.BLEND);
        this.fullPass("trans", function (g, u) {
            g.activeTexture(g.TEXTURE0);
            g.bindTexture(g.TEXTURE_2D, tA.tex);
            g.uniform1i(u.uA, 0);
            g.activeTexture(g.TEXTURE1);
            g.bindTexture(g.TEXTURE_2D, tB.tex);
            g.uniform1i(u.uB, 1);
            g.uniform1f(u.uP, p);
            g.uniform1f(u.uSeed, seed || 0);
            g.uniform1i(u.uType, type);
            g.activeTexture(g.TEXTURE0);
        }, "layer");
        this.compositeTarget("layer", blend);
    };

    /* Copy the finished frame to the canvas */
    GLCompositor.prototype.present = function () {
        var gl = this.gl, self = this;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.w, this.h);
        gl.disable(gl.BLEND);
        gl.useProgram(this.progs.blit.p);
        gl.uniform2f(this.progs.blit.u.uRes, this.w, this.h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, self.target(this.cur).tex);
        gl.uniform1i(this.progs.blit.u.uSrc, 0);
        gl.uniform1f(this.progs.blit.u.uAlpha, 1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (this.frame % 120 === 0) { this.gc(); }
    };

    /* RGBA pixels of the finished frame, top row first */
    GLCompositor.prototype.readPixels = function () {
        var gl = this.gl, w = this.w, h = this.h;
        var buf = new Uint8Array(w * h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.target(this.cur).fb);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        var out = new Uint8Array(w * h * 4), row = w * 4;
        for (var y = 0; y < h; y++) { out.set(buf.subarray((h - 1 - y) * row, (h - y) * row), y * row); }
        return out;
    };

    GLCompositor.prototype.forget = function (src) {
        var e = this.textures.get(src);
        if (e) { this.gl.deleteTexture(e.tex); this.textures.delete(src); }
    };

    RS.GLCompositor = GLCompositor;
    RS.BLEND_CODE = BLEND_CODE;
})();
