import * as THREE from 'three';

/**
 * v4 Feature #7: Physical Circle-of-Confusion (CoC) Optical Depth-of-Field & Rack-Focus Bokeh Pass.
 * Renders the 3D scene into a high-precision offscreen Color + Hardware DepthTexture target,
 * then applies a 24-tap Vogel golden-spiral optical bokeh gather weighted by physical lens CoC
 * (`focalLengthMm`, `apertureFStop`, `focusDistanceM`).
 */
export class OpticalDofBokehRenderer {
  private rt: THREE.WebGLRenderTarget | null = null;
  private quadScene: THREE.Scene;
  private quadCam: THREE.OrthographicCamera;
  private mat: THREE.ShaderMaterial;
  private curW = 0;
  private curH = 0;

  constructor() {
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new THREE.Scene();

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null },
        tDepth: { value: null },
        uResolution: { value: new THREE.Vector2(1280, 720) },
        uNear: { value: 0.08 },
        uFar: { value: 800.0 },
        uFocusDistM: { value: 3.5 },
        uFocalMm: { value: 50.0 },
        uFStop: { value: 2.0 },
        uMaxBlurPx: { value: 18.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform vec2 uResolution;
        uniform float uNear;
        uniform float uFar;
        uniform float uFocusDistM;
        uniform float uFocalMm;
        uniform float uFStop;
        uniform float uMaxBlurPx;

        float linearizeDepth(float depthSample) {
          float zNdc = depthSample * 2.0 - 1.0;
          return (2.0 * uNear * uFar) / (uFar + uNear - zNdc * (uFar - uNear));
        }

        // Physical thin-lens Circle of Confusion radius in pixels
        float computeCocPx(float depthM) {
          float fM = uFocalMm * 0.001;
          float s = max(uFocusDistM, fM + 0.05);
          float apertureM = fM / max(0.7, uFStop);
          // CoC on 24mm vertical 35mm sensor -> scaled to output vertical pixel height
          float cocSensorM = abs(depthM - s) / max(0.08, depthM) * (apertureM * fM / (s - fM));
          float cocPx = (cocSensorM / 0.024) * uResolution.y;
          return clamp(cocPx, 0.0, uMaxBlurPx);
        }

        void main() {
          vec4 centerCol = texture2D(tColor, vUv);
          float centerDepthM = linearizeDepth(texture2D(tDepth, vUv).x);
          float centerCoc = computeCocPx(centerDepthM);

          vec2 texel = 1.0 / uResolution;
          vec3 acc = centerCol.rgb;
          float totalW = 1.0;

          // 24-tap Golden-Angle Vogel spiral disk for creamy cinema bokeh
          const int TAPS = 24;
          const float GOLDEN_ANGLE = 2.39996323;

          for (int i = 1; i <= TAPS; i++) {
            float fi = float(i);
            float rNorm = sqrt(fi / float(TAPS));
            float theta = fi * GOLDEN_ANGLE;
            vec2 dir = vec2(cos(theta), sin(theta));

            // Probe up to max(centerCoc, foreground halo probe) so blurry foreground bleeds naturally over sharp background
            float probeRadius = mix(centerCoc, uMaxBlurPx * 0.72, 0.35) * rNorm;
            if (probeRadius < 0.45) continue;

            vec2 sampleUv = clamp(vUv + dir * texel * probeRadius, vec2(0.001), vec2(0.999));
            float sDepthM = linearizeDepth(texture2D(tDepth, sampleUv).x);
            float sCoc = computeCocPx(sDepthM);

            // Prevent sharp background pixels from bleeding onto sharp foreground edges
            bool sampleIsForeground = sDepthM < centerDepthM - 0.08;
            float allowedCoc = sampleIsForeground ? sCoc : min(centerCoc, sCoc + 1.25);
            float w = smoothstep(probeRadius - 1.2, probeRadius + 0.6, allowedCoc + 0.8);
            if (w <= 0.001) continue;

            vec3 sCol = texture2D(tColor, sampleUv).rgb;
            // Subtle highlight bokeh bloom lift
            float luma = dot(sCol, vec3(0.2126, 0.7152, 0.0722));
            float highlightBoost = 1.0 + smoothstep(0.75, 1.35, luma) * 0.35;
            acc += sCol * w * highlightBoost;
            totalW += w * highlightBoost;
          }

          gl_FragColor = vec4(acc / max(0.001, totalW), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quadScene.add(quad);
  }

  private ensureTarget(width: number, height: number): THREE.WebGLRenderTarget {
    if (this.rt && this.curW === width && this.curH === height) {
      return this.rt;
    }
    if (this.rt) {
      this.rt.depthTexture?.dispose();
      this.rt.dispose();
    }
    const depthTex = new THREE.DepthTexture(width, height);
    depthTex.type = THREE.UnsignedIntType;

    this.rt = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      colorSpace: THREE.SRGBColorSpace,
      depthBuffer: true,
      depthTexture: depthTex,
    });
    this.curW = width;
    this.curH = height;
    return this.rt;
  }

  renderWithBokeh(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    params: {
      width: number;
      height: number;
      focalLengthMm: number;
      apertureFStop: number;
      focusDistanceM: number;
    }
  ): void {
    const w = Math.max(2, Math.floor(params.width));
    const h = Math.max(2, Math.floor(params.height));
    const rt = this.ensureTarget(w, h);

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    renderer.setRenderTarget(prevTarget);

    this.mat.uniforms.tColor.value = rt.texture;
    this.mat.uniforms.tDepth.value = rt.depthTexture;
    this.mat.uniforms.uResolution.value.set(w, h);
    this.mat.uniforms.uNear.value = camera.near;
    this.mat.uniforms.uFar.value = camera.far;
    this.mat.uniforms.uFocusDistM.value = Math.max(0.18, params.focusDistanceM);
    this.mat.uniforms.uFocalMm.value = Math.max(12, params.focalLengthMm);
    this.mat.uniforms.uFStop.value = Math.max(0.95, params.apertureFStop);
    this.mat.uniforms.uMaxBlurPx.value = Math.min(28, Math.max(10, h * 0.024));

    const prevTone = renderer.toneMapping;
    // Tone mapping was already applied during scene->rt render (`SRGBColorSpace`)
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.render(this.quadScene, this.quadCam);
    renderer.toneMapping = prevTone;
  }

  releaseTarget(): void {
    if (this.rt) {
      this.rt.depthTexture?.dispose();
      this.rt.dispose();
      this.rt = null;
      this.curW = 0;
      this.curH = 0;
    }
  }

  dispose(): void {
    this.releaseTarget();
    this.mat.dispose();
  }
}
