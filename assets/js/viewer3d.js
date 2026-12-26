/* =====================================================================
   viewer3d.js — Production-Grade Studio PBR 3D Product Viewer
   Powered by Three.js (served locally from /vendor/three)
   Supports:
     - Real .glb / .gltf 3D models via GLTFLoader with studio IBL & shadows
     - Honest Archival 3D Gallery Stage for single-photo items (exact
       unedited, uncropped photo on the front + verified SKU/condition
       inspection spec plate on the back — zero invented geometry)
   ===================================================================== */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();

function detectSoftwareGl() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function makeContactShadowTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.06, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.34)');
  grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.12)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSpecBackTexture(item) {
  const w = 768;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Satin slate archival backing
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, w, h);

  // Subtle recessed border
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.28)';
  ctx.lineWidth = 4;
  ctx.strokeRect(44, 44, w - 88, h - 88);

  // Header brand
  ctx.fillStyle = '#7DD3FC';
  ctx.font = '600 28px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('ASAEG-O STORE', 84, 132);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 22px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillText('VERIFIED INSPECTION CARD', 84, 174);

  // Divider
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(84, 218, w - 168, 2);

  // Title (wrapped cleanly)
  ctx.fillStyle = '#F8FAFC';
  ctx.font = '700 42px "Plus Jakarta Sans", system-ui, sans-serif';
  const titleWords = String(item.title || 'Inspected Item').split(/\s+/);
  let line = '';
  let y = 304;
  let linesDrawn = 0;
  for (let i = 0; i < titleWords.length; i++) {
    const test = line ? line + ' ' + titleWords[i] : titleWords[i];
    if (ctx.measureText(test).width > w - 168 && line) {
      ctx.fillText(line, 84, y);
      line = titleWords[i];
      y += 54;
      linesDrawn++;
      if (linesDrawn >= 3) break;
    } else {
      line = test;
    }
  }
  if (line && linesDrawn < 3) ctx.fillText(line, 84, y);

  // Spec rows
  const specs = [
    ['SKU', item.id || '—'],
    ['CONDITION', item.condition || 'Inspected'],
    ['SOURCE', item.platform || 'Direct'],
    ['LISTED PRICE', item.priceLabel || ''],
    ['PHOTOGRAPH', 'Original unedited · Zero filters']
  ].filter((row) => row[1]);

  let sy = Math.max(520, y + 86);
  specs.forEach(([k, v]) => {
    ctx.fillStyle = '#64748B';
    ctx.font = '600 20px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillText(k, 84, sy);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '500 30px "DM Sans", system-ui, sans-serif';
    ctx.fillText(String(v).slice(0, 32), 84, sy + 40);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(84, sy + 64, w - 168, 2);
    sy += 96;
  });

  // Footer note (buyer-facing only)
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 21px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Inspected & graded by Asaeg-o Store.', 84, h - 118);
  ctx.fillText('Tap Full photo to examine every detail up close.', 84, h - 88);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeFallbackPlateTexture(title) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 180px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((title || 'A').charAt(0).toUpperCase(), size / 2, size / 2 - 16);
  ctx.fillStyle = '#64748B';
  ctx.font = '600 24px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Original photo unavailable', size / 2, size / 2 + 120);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildArchivalShowcaseGroup(imageTex, specTex, maxAniso, isSoftwareGl) {
  const group = new THREE.Group();
  const img = imageTex.image;
  const naturalW = (img && (img.naturalWidth || img.width)) || 4;
  const naturalH = (img && (img.naturalHeight || img.height)) || 3;
  const aspect = Math.max(0.45, Math.min(2.2, naturalW / naturalH));

  const maxH = 1.68;
  const maxW = 1.9;
  let innerW = maxH * aspect;
  let innerH = maxH;
  if (innerW > maxW) {
    innerW = maxW;
    innerH = innerW / aspect;
  }

  const matPadding = 0.14;
  const bezelPad = 0.055;
  const boardW = innerW + matPadding * 2;
  const boardH = innerH + matPadding * 2;
  const frameW = boardW + bezelPad * 2;
  const frameH = boardH + bezelPad * 2;
  const frameD = 0.09;

  // Materials with clear roughness/metalness contrast (>= 0.25 delta)
  const brushedAluminum = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.88,
    roughness: 0.26
  });
  const sapphireTrim = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    metalness: 0.72,
    roughness: 0.18
  });
  const mattePlinth = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.15,
    roughness: 0.72
  });
  const museumMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    metalness: 0.0,
    roughness: 0.92
  });

  // 1. Weighted base plinth (grounded at y = 0)
  const baseGeo = new THREE.CylinderGeometry(0.68, 0.74, 0.075, 48);
  const base = new THREE.Mesh(baseGeo, mattePlinth);
  base.position.y = 0.0375;
  base.receiveShadow = !isSoftwareGl;
  base.castShadow = !isSoftwareGl;
  group.add(base);

  // 2. Machined accent ring seated on plinth
  const ringGeo = new THREE.TorusGeometry(0.685, 0.0085, 12, 64);
  const ring = new THREE.Mesh(ringGeo, sapphireTrim);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.076;
  group.add(ring);

  // 3. Stanchion neck & collar
  const neckGeo = new THREE.CylinderGeometry(0.055, 0.075, 0.24, 24);
  const neck = new THREE.Mesh(neckGeo, brushedAluminum);
  neck.position.y = 0.19;
  neck.castShadow = !isSoftwareGl;
  group.add(neck);

  // 4. Outer frame housing (beveled box assembly)
  const frameCenterY = 0.31 + frameH / 2;
  const housingGeo = new THREE.BoxGeometry(frameW, frameH, frameD);
  const housing = new THREE.Mesh(housingGeo, brushedAluminum);
  housing.position.y = frameCenterY;
  housing.castShadow = !isSoftwareGl;
  housing.receiveShadow = !isSoftwareGl;
  group.add(housing);

  // 5. Recessed archival matte border on front
  const matGeo = new THREE.PlaneGeometry(boardW, boardH);
  const matPlane = new THREE.Mesh(matGeo, museumMat);
  matPlane.position.set(0, frameCenterY, frameD / 2 + 0.002);
  matPlane.material.polygonOffset = true;
  matPlane.material.polygonOffsetFactor = -1;
  matPlane.material.polygonOffsetUnits = -1;
  matPlane.receiveShadow = !isSoftwareGl;
  group.add(matPlane);

  // 6. Unedited, uncropped original product photo (exact SRGBColorSpace)
  imageTex.colorSpace = THREE.SRGBColorSpace;
  imageTex.anisotropy = maxAniso;
  const photoMat = new THREE.MeshStandardMaterial({
    map: imageTex,
    roughness: 0.78,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  const photoGeo = new THREE.PlaneGeometry(innerW, innerH);
  const photoPlane = new THREE.Mesh(photoGeo, photoMat);
  photoPlane.position.set(0, frameCenterY, frameD / 2 + 0.005);
  group.add(photoPlane);

  // 7. Rear Verified Inspection Spec Plate
  specTex.colorSpace = THREE.SRGBColorSpace;
  specTex.anisotropy = maxAniso;
  const backMat = new THREE.MeshStandardMaterial({
    map: specTex,
    roughness: 0.58,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });
  const backW = boardW;
  const backH = boardH;
  const backGeo = new THREE.PlaneGeometry(backW, backH);
  const backPlane = new THREE.Mesh(backGeo, backMat);
  backPlane.rotation.y = Math.PI;
  backPlane.position.set(0, frameCenterY, -frameD / 2 - 0.003);
  group.add(backPlane);

  return group;
}

function disposeObject(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => {
        Object.keys(m).forEach((k) => {
          const v = m[k];
          if (v && v.isTexture) v.dispose();
        });
        m.dispose();
      });
    }
  });
}

function makeEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function mountModelViewer(container, options) {
  const opts = options || {};
  const isSoftwareGl = detectSoftwareGl();
  let disposed = false;
  let frameId = 0;
  let renderBusy = false;
  let renderDirty = false;
  let lastTime = performance.now();
  let cameraTransition = null;
  let autoRotate = Boolean(opts.autoRotate && !reduceMotion && !isSoftwareGl);
  let dockCollapsed = false;

  container.replaceChildren();
  const root = makeEl('div', 'v3d-root');
  const stage = makeEl('div', 'v3d-stage');
  const statusEl = makeEl('div', 'v3d-status', opts.modelUrl ? 'Loading 3D model...' : 'Preparing 3D studio...');
  const barWrap = makeEl('div', 'v3d-progress');
  const barFill = makeEl('div', 'v3d-progress-fill');
  barWrap.appendChild(barFill);

  const badge = makeEl('div', 'v3d-badge', opts.modelUrl ? '3D View · Drag to rotate' : '3D Showcase · Drag to rotate');

  // Collapsible bottom control dock (zero side-panel clutter, solid rgba over WebGL)
  const dockWrap = makeEl('div', 'v3d-dock-wrap');
  const collapseBtn = makeEl('button', 'v3d-dock-toggle', 'Hide controls');
  collapseBtn.type = 'button';
  collapseBtn.setAttribute('aria-expanded', 'true');

  const dock = makeEl('div', 'v3d-dock');
  const presets = [
    ['3/4', 'iso'],
    ['Front', 'front'],
    ['Side', 'side'],
    ['Back', 'back'],
    ['Top', 'top']
  ];
  presets.forEach(([label, key]) => {
    const b = makeEl('button', 'v3d-btn', label);
    b.type = 'button';
    b.addEventListener('click', () => setCameraPreset(key));
    dock.appendChild(b);
  });

  const spinBtn = makeEl('button', 'v3d-btn', autoRotate ? 'Pause spin' : 'Auto-spin');
  spinBtn.type = 'button';
  spinBtn.setAttribute('aria-pressed', String(autoRotate));
  if (isSoftwareGl || reduceMotion) spinBtn.disabled = true;
  spinBtn.addEventListener('click', () => {
    autoRotate = !autoRotate;
    controls.autoRotate = autoRotate;
    spinBtn.textContent = autoRotate ? 'Pause spin' : 'Auto-spin';
    spinBtn.setAttribute('aria-pressed', String(autoRotate));
    if (autoRotate) requestRender();
  });
  dock.appendChild(spinBtn);

  if (typeof opts.onInspect === 'function' && opts.imageUrl) {
    const zoomBtn = makeEl('button', 'v3d-btn v3d-btn-accent', 'Full photo');
    zoomBtn.type = 'button';
    zoomBtn.addEventListener('click', () => opts.onInspect());
    dock.appendChild(zoomBtn);
  }

  collapseBtn.addEventListener('click', () => {
    dockCollapsed = !dockCollapsed;
    dock.hidden = dockCollapsed;
    collapseBtn.textContent = dockCollapsed ? 'Show controls' : 'Hide controls';
    collapseBtn.setAttribute('aria-expanded', String(!dockCollapsed));
  });

  dockWrap.append(collapseBtn, dock);
  root.append(stage, badge, statusEl, barWrap, dockWrap);
  container.appendChild(root);

  // Scene & Renderer
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf1f5f9);
  scene.fog = new THREE.Fog(0xf1f5f9, 7.5, 16);

  const initW = Math.max(240, stage.clientWidth || container.clientWidth || 480);
  const initH = Math.max(240, stage.clientHeight || container.clientHeight || 380);

  const camera = new THREE.PerspectiveCamera(34, initW / initH, 0.05, 40);
  camera.position.set(2.4, 1.55, 3.3);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance'
    });
  } catch {
    statusEl.textContent = 'WebGL 3D view is not available on this device.';
    barWrap.hidden = true;
    return { setCameraPreset() {}, reset() {}, dispose() { container.replaceChildren(); } };
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setSize(initW, initH);
  stage.appendChild(renderer.domElement);

  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  // Studio IBL reflections via RoomEnvironment
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  pmrem.dispose();

  // 3-point warm/cool studio lighting rig + optional RectAreaLight softboxes
  const hemi = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.9);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff5e8, 1.85);
  keyLight.position.set(3.6, 5.2, 4.1);
  if (!isSoftwareGl) {
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 16;
    const d = 2.6;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.02;
  }
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xbae6fd, 0.85);
  rimLight.position.set(-3.2, 2.8, -3.5);
  scene.add(rimLight);

  if (!isSoftwareGl) {
    RectAreaLightUniformsLib.init();
    const softLeft = new THREE.RectAreaLight(0xe0f2fe, 2.6, 2.8, 3.6);
    softLeft.position.set(-3.2, 2.2, 1.8);
    softLeft.lookAt(0, 1.0, 0);
    scene.add(softLeft);

    const softRight = new THREE.RectAreaLight(0xfff7ed, 2.0, 2.2, 2.8);
    softRight.position.set(3.0, 2.4, 1.6);
    softRight.lookAt(0, 1.0, 0);
    scene.add(softRight);
  }

  // Contact shadow grounding plane
  const shadowTex = makeContactShadowTexture();
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(3.2, 3.2),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.72 })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.001;
  scene.add(shadowPlane);

  // Controls
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.07;
  controls.enablePan = false;
  controls.minDistance = 1.4;
  controls.maxDistance = 8.5;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.autoRotate = autoRotate;
  controls.autoRotateSpeed = 1.8;
  controls.target.set(0, 1.0, 0);

  let activeModel = null;
  let modelCenterY = 1.0;
  let idealDist = 3.6;

  function afterDraw(cb) {
    const gl = renderer.getContext();
    if (!gl || !gl.fenceSync) {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (st === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function requestRender() {
    if (disposed) return;
    if (renderBusy) {
      renderDirty = true;
      return;
    }
    renderBusy = true;
    frameId = requestAnimationFrame(() => {
      renderDirty = false;
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      let keepAnimating = controls.autoRotate;
      if (cameraTransition) {
        const k = 7.5;
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _camGoalPos.x, k, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _camGoalPos.y, k, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _camGoalPos.z, k, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _camGoalTarget.x, k, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _camGoalTarget.y, k, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _camGoalTarget.z, k, dt);
        if (camera.position.distanceTo(_camGoalPos) < 0.015 && controls.target.distanceTo(_camGoalTarget) < 0.01) {
          camera.position.copy(_camGoalPos);
          controls.target.copy(_camGoalTarget);
          cameraTransition = null;
        } else {
          keepAnimating = true;
        }
      }

      const dampingChanged = controls.update();
      if (dampingChanged && controls.enableDamping) keepAnimating = true;

      renderer.render(scene, camera);

      const done = () => {
        renderBusy = false;
        if (renderDirty || keepAnimating) requestRender();
      };
      if (isSoftwareGl) afterDraw(done);
      else done();
    });
  }

  controls.addEventListener('start', () => {
    cameraTransition = null;
  });
  controls.addEventListener('change', requestRender);

  function setCameraPreset(preset) {
    const cy = modelCenterY;
    const d = idealDist;
    _camGoalTarget.set(0, cy, 0);
    switch (preset) {
      case 'front':
        _camGoalPos.set(0, cy + 0.12, d);
        break;
      case 'back':
        _camGoalPos.set(0, cy + 0.12, -d);
        break;
      case 'side':
        _camGoalPos.set(d, cy + 0.12, 0.05);
        break;
      case 'top':
        _camGoalPos.set(0.01, cy + d * 0.96, 0.25);
        break;
      case 'iso':
      default:
        _camGoalPos.set(d * 0.54, cy + d * 0.26, d * 0.8);
        break;
    }
    if (isSoftwareGl || reduceMotion) {
      camera.position.copy(_camGoalPos);
      controls.target.copy(_camGoalTarget);
      cameraTransition = null;
      requestRender();
    } else {
      cameraTransition = preset;
      requestRender();
    }
  }

  function frameModel(group) {
    _box.setFromObject(group);
    _box.getSize(_size);
    _box.getCenter(_center);

    // Normalize largest dimension to ~2.05 studio units and ground bottom at y=0
    const maxDim = Math.max(_size.x, _size.y, _size.z, 0.001);
    const scale = 2.05 / maxDim;
    group.scale.multiplyScalar(scale);

    _box.setFromObject(group);
    _box.getSize(_size);
    _box.getCenter(_center);
    group.position.x -= _center.x;
    group.position.z -= _center.z;
    group.position.y -= _box.min.y;

    _box.setFromObject(group);
    _box.getSize(_size);
    _box.getCenter(_center);

    modelCenterY = _center.y;
    const fitR = Math.max(_size.x, _size.y, _size.z) * 0.65;
    idealDist = Math.max(2.3, fitR / Math.sin(THREE.MathUtils.degToRad(camera.fov * 0.5)) * 1.18);
    controls.minDistance = Math.max(1.1, idealDist * 0.42);
    controls.maxDistance = idealDist * 2.5;

    const foot = Math.max(_size.x, _size.z, 1.0) * 1.65;
    shadowPlane.scale.set(foot / 3.2, foot / 3.2, 1);

    controls.target.set(0, modelCenterY, 0);
    camera.position.set(idealDist * 0.52, modelCenterY + idealDist * 0.24, idealDist * 0.82);
    camera.updateProjectionMatrix();
    controls.update();

    if (!isSoftwareGl && renderer.compile) {
      renderer.compile(scene, camera);
    }
    requestRender();
  }

  function mountGroup(group) {
    if (disposed) {
      disposeObject(group);
      return;
    }
    if (activeModel) {
      scene.remove(activeModel);
      disposeObject(activeModel);
    }
    activeModel = group;
    scene.add(group);
    frameModel(group);
    statusEl.hidden = true;
    barWrap.hidden = true;
  }

  function mountShowcaseFallback() {
    const specTex = makeSpecBackTexture(opts.item || {});
    if (!opts.imageUrl) {
      const grp = buildArchivalShowcaseGroup(makeFallbackPlateTexture(opts.item && opts.item.title), specTex, maxAniso, isSoftwareGl);
      mountGroup(grp);
      return;
    }
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    barFill.style.width = '45%';
    loader.load(
      opts.imageUrl,
      (tex) => {
        if (disposed) { tex.dispose(); specTex.dispose(); return; }
        barFill.style.width = '100%';
        const grp = buildArchivalShowcaseGroup(tex, specTex, maxAniso, isSoftwareGl);
        mountGroup(grp);
      },
      undefined,
      () => {
        if (disposed) { specTex.dispose(); return; }
        const grp = buildArchivalShowcaseGroup(makeFallbackPlateTexture(opts.item && opts.item.title), specTex, maxAniso, isSoftwareGl);
        mountGroup(grp);
      }
    );
  }

  if (opts.modelUrl) {
    const gltfLoader = new GLTFLoader();
    gltfLoader.setCrossOrigin('anonymous');
    gltfLoader.load(
      opts.modelUrl,
      (gltf) => {
        if (disposed) { disposeObject(gltf.scene); return; }
        gltf.scene.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = !isSoftwareGl;
            child.receiveShadow = !isSoftwareGl;
            if (child.material && child.material.envMapIntensity !== undefined) {
              child.material.envMapIntensity = 1.0;
            }
          }
        });
        barFill.style.width = '100%';
        mountGroup(gltf.scene);
        if (typeof opts.onLoaded === 'function') opts.onLoaded('glb');
      },
      (xhr) => {
        if (disposed) return;
        if (xhr.total > 0) {
          const pct = Math.min(95, Math.round((xhr.loaded / xhr.total) * 100));
          barFill.style.width = pct + '%';
          statusEl.textContent = 'Loading 3D model… ' + pct + '%';
        }
      },
      () => {
        if (disposed) return;
        statusEl.textContent = 'Opening 3D showcase…';
        badge.textContent = '3D Showcase · Drag to rotate';
        if (typeof opts.onError === 'function') opts.onError();
        mountShowcaseFallback();
      }
    );
  } else {
    mountShowcaseFallback();
  }

  // Responsive resizing
  const ro = new ResizeObserver(() => {
    if (disposed) return;
    const w = Math.max(200, stage.clientWidth);
    const h = Math.max(200, stage.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    requestRender();
  });
  ro.observe(stage);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frameId);
    clearTimeout(frameId);
    ro.disconnect();
    controls.dispose();
    if (activeModel) {
      scene.remove(activeModel);
      disposeObject(activeModel);
      activeModel = null;
    }
    disposeObject(shadowPlane);
    envTex.dispose();
    renderer.dispose();
    container.replaceChildren();
  }

  return {
    setCameraPreset,
    reset: () => setCameraPreset('iso'),
    dispose
  };
}

window.AsaegViewer3D = { mountModelViewer };
