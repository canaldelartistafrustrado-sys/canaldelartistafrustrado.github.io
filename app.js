import * as THREE from "three";

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const state = {
  mode: null, // "optical" | "xr" | "camera"
  locked: false,
  opacity: 0.6,
  inverted: false,
  camX: 0,
  camY: 0,
  camScale: 1,
  camRot: 0,
  xrPlaced: false,
  hitTestSource: null,
  hitTestRequested: false,
  localRefSpace: null,
  anchor: null,
  pendingAnchor: null,
  lastStatusKey: "",
  sensorHasData: false,
  alpha: 0,
  beta: 90,
  gamma: 0
};

const el = {
  status: document.getElementById("status-bar"),
  startScreen: document.getElementById("start-screen"),
  controls: document.getElementById("controls"),
  modeBadge: document.getElementById("mode-badge"),
  xrContainer: document.getElementById("xr-container"),
  video: document.getElementById("fallback-video"),
  cvCanvas: document.getElementById("cv-canvas"),
  hudFallback: document.getElementById("hud-fallback"),
  sketchImg: document.getElementById("fallback-sketch"),
  fileInput: document.getElementById("file-input"),
  opacityRange: document.getElementById("opacity-range"),
  opacityVal: document.getElementById("opacity-val"),
  btnLock: document.getElementById("btn-lock"),
  btnInvert: document.getElementById("btn-invert"),
  btnStartOptical: document.getElementById("btn-start-optical"),
  btnStartXr: document.getElementById("btn-start-xr"),
  btnStartCam: document.getElementById("btn-start-cam"),
  btnPlaceFront: document.getElementById("btn-place-front")
};

function setStatus(msg, key = null) {
  if (key && key === state.lastStatusKey) return;
  state.lastStatusKey = key || "";
  el.status.textContent = msg;
}

// =========================================================
// MOTOR HÍBRIDO DE ANCLAJE AL MURO:
// 1. Giroscopio (orientación angular): cuando giras o inclinas el
//    teléfono, un punto fijo en la pared se desplaza en pantalla
//    en dirección contraria al giro del teléfono.
//    - Si giras a la derecha (alpha baja o gamma sube), el punto del
//      muro se mueve hacia la IZQUIERDA en la cámara.
//    - Si inclinas hacia arriba (beta sube), el punto del muro baja.
// 2. Figura en la pared (marcador-pared.png): corrige posición y
//    escala cuando está visible para evitar deriva del giroscopio.
// =========================================================
class GyroAndMarkerAnchor {
  constructor() {
    this.procW = 240;
    this.procH = 180;
    this.offCanvas = document.createElement("canvas");
    this.offCanvas.width = this.procW;
    this.offCanvas.height = this.procH;
    this.offCtx = this.offCanvas.getContext("2d", { willReadFrequently: true });

    this.isAnchored = false;
    this.markerDetected = false;
    this.lastRect = null;
    this.markerCenterX = 0.5;
    this.markerCenterY = 0.5;
    this.baseMarkerSize = 0.25;

    // Orientación de referencia al anclar
    this.refAlpha = null;
    this.refBeta = 90;
    this.refGamma = 0;
    this.hasGyroRef = false;

    // Coordenadas normalizadas del ancla en pantalla (-0.5..0.5)
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
  }

  reset() {
    this.isAnchored = false;
    this.markerDetected = false;
    this.lastRect = null;
    this.refAlpha = null;
    this.hasGyroRef = false;
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
  }

  extractGrayscale(video) {
    if (!video || video.readyState < 2) return null;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const aspect = vw / vh;
    this.procW = 240;
    this.procH = Math.max(150, Math.round(this.procW / aspect));
    if (this.offCanvas.width !== this.procW || this.offCanvas.height !== this.procH) {
      this.offCanvas.width = this.procW;
      this.offCanvas.height = this.procH;
    }
    this.offCtx.drawImage(video, 0, 0, this.procW, this.procH);
    const imgData = this.offCtx.getImageData(0, 0, this.procW, this.procH).data;
    const gray = new Uint8Array(this.procW * this.procH);
    for (let i = 0, j = 0; i < imgData.length; i += 4, j++) {
      gray[j] = (imgData[i] * 77 + imgData[i + 1] * 150 + imgData[i + 2] * 29) >> 8;
    }
    return gray;
  }

  detectDarkMarker(gray) {
    const w = this.procW;
    const h = this.procH;

    let sum = 0;
    for (let i = 0; i < gray.length; i += 4) sum += gray[i];
    const avg = sum / (gray.length / 4);
    const darkThreshold = Math.max(45, Math.min(115, avg * 0.58));

    const visited = new Uint8Array(w * h);
    let bestBlob = null;

    for (let y = 8; y < h - 8; y += 2) {
      for (let x = 8; x < w - 8; x += 2) {
        const idx = y * w + x;
        if (visited[idx] || gray[idx] >= darkThreshold) continue;

        const queue = [idx];
        visited[idx] = 1;
        let qHead = 0;
        let count = 0;
        let minX = x, maxX = x, minY = y, maxY = y;
        let sumX = 0, sumY = 0;

        while (qHead < queue.length && queue.length < 2600) {
          const cur = queue[qHead++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          count++;
          sumX += cx;
          sumY += cy;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const neighbors = [cur - 1, cur + 1, cur - w, cur + w];
          for (let n of neighbors) {
            if (n >= 0 && n < gray.length && !visited[n] && gray[n] < darkThreshold) {
              visited[n] = 1;
              queue.push(n);
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const area = bw * bh;
        const aspect = bw / Math.max(1, bh);

        if (count >= 28 && bw >= 10 && bh >= 10 && bw < w * 0.65 && bh < h * 0.65 && aspect > 0.45 && aspect < 2.2) {
          const fillRatio = count / Math.max(1, area);
          if (fillRatio > 0.16) {
            const score = count * (1.2 - Math.abs(1 - aspect) * 0.4);
            if (!bestBlob || score > bestBlob.score) {
              bestBlob = {
                cx: sumX / count,
                cy: sumY / count,
                minX, minY, maxX, maxY,
                bw, bh,
                count,
                score
              };
            }
          }
        }
      }
    }

    if (!bestBlob) return null;

    return {
      nx: bestBlob.cx / w,
      ny: bestBlob.cy / h,
      sizeNorm: Math.max(bestBlob.bw / w, bestBlob.bh / h),
      rect: {
        x: bestBlob.minX / w,
        y: bestBlob.minY / h,
        w: bestBlob.bw / w,
        h: bestBlob.bh / h
      }
    };
  }

  // Diferencia angular con wrap-around 0..360°
  angleDiffDeg(a, b) {
    let diff = ((a - b + 540) % 360) - 180;
    return diff;
  }

  anchorNow(video, sensorState) {
    const gray = this.extractGrayscale(video);
    this.isAnchored = true;
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;

    if (sensorState && sensorState.sensorHasData) {
      this.refAlpha = sensorState.alpha;
      this.refBeta = sensorState.beta;
      this.refGamma = sensorState.gamma;
      this.hasGyroRef = true;
    } else {
      this.hasGyroRef = false;
    }

    const detected = gray ? this.detectDarkMarker(gray) : null;
    if (detected) {
      this.markerDetected = true;
      this.markerCenterX = detected.nx;
      this.markerCenterY = detected.ny;
      this.lastRect = detected.rect;
      this.baseMarkerSize = Math.max(0.04, detected.sizeNorm);
      return "marker+gyro";
    } else {
      this.markerDetected = false;
      this.lastRect = null;
      return "gyro";
    }
  }

  update(video, sensorState) {
    const gray = this.extractGrayscale(video);
    const detected = gray ? this.detectDarkMarker(gray) : null;

    if (detected) {
      this.markerDetected = true;
      this.markerCenterX = this.markerCenterX * 0.35 + detected.nx * 0.65;
      this.markerCenterY = this.markerCenterY * 0.35 + detected.ny * 0.65;
      this.lastRect = detected.rect;
    } else {
      this.markerDetected = false;
      this.lastRect = null;
    }

    if (!this.isAnchored) return;

    // 1. Calcular posición por giroscopio (si hay datos de sensores)
    let gyroNormX = 0;
    let gyroNormY = 0;
    if (sensorState && sensorState.sensorHasData && this.hasGyroRef) {
      const dAlpha = this.refAlpha !== null ? this.angleDiffDeg(sensorState.alpha, this.refAlpha) : 0;
      const dBeta = THREE.MathUtils.clamp(sensorState.beta - this.refBeta, -60, 60);
      const dGamma = THREE.MathUtils.clamp(sensorState.gamma - this.refGamma, -60, 60);

      // Giro horizontal: combinar dAlpha y dGamma (en modo vertical, inclinar a los lados cambia gamma)
      const horizDeg = Math.abs(dGamma) > Math.abs(dAlpha) * 0.5 ? dGamma : -dAlpha;
      const vertDeg = dBeta;

      // Aproximación angular respecto al FOV horizontal (~50° en retrato) y vertical (~65°)
      gyroNormX = THREE.MathUtils.clamp(-horizDeg / 50, -0.45, 0.45);
      gyroNormY = THREE.MathUtils.clamp(vertDeg / 65, -0.45, 0.45);
    }

    // 2. Si se ve la figura en el muro, usarla para anclar directamente y recalibrar el giroscopio
    if (detected) {
      const targetX = detected.nx - 0.5;
      const targetY = detected.ny - 0.5;
      this.normX = this.normX * 0.3 + targetX * 0.7;
      this.normY = this.normY * 0.3 + targetY * 0.7;

      const ratio = detected.sizeNorm / Math.max(0.04, this.baseMarkerSize);
      this.scale = THREE.MathUtils.clamp(this.scale * 0.5 + ratio * 0.5, 0.45, 2.8);

      // Re-sincronizar referencia de giroscopio con la figura visible
      if (sensorState && sensorState.sensorHasData) {
        this.refAlpha = sensorState.alpha;
        this.refBeta = sensorState.beta;
        this.refGamma = sensorState.gamma;
        this.hasGyroRef = true;
      }
    } else {
      // Sin figura visible: mantener el punto de la pared usando el giroscopio
      this.normX = this.normX * 0.35 + gyroNormX * 0.65;
      this.normY = this.normY * 0.35 + gyroNormY * 0.65;
    }
  }

  drawOverlay(ctx, canvasW, canvasH) {
    ctx.clearRect(0, 0, canvasW, canvasH);

    if (!this.isAnchored) {
      const boxW = Math.min(canvasW, canvasH) * 0.44;
      const boxH = boxW;
      const bx = (canvasW - boxW) * 0.5;
      const by = (canvasH - boxH) * 0.5;

      ctx.save();
      ctx.strokeStyle = this.markerDetected ? "#22c55e" : "rgba(255, 255, 255, 0.55)";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 8]);
      ctx.strokeRect(bx, by, boxW, boxH);
      ctx.restore();
    }

    if (this.markerDetected && this.lastRect) {
      const rx = this.lastRect.x * canvasW;
      const ry = this.lastRect.y * canvasH;
      const rw = this.lastRect.w * canvasW;
      const rh = this.lastRect.h * canvasH;
      const cx = this.markerCenterX * canvasW;
      const cy = this.markerCenterY * canvasH;

      ctx.save();
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(rx - 4, ry - 4, rw + 8, rh + 8);

      ctx.beginPath();
      ctx.moveTo(cx - 14, cy);
      ctx.lineTo(cx + 14, cy);
      ctx.moveTo(cx, cy - 14);
      ctx.lineTo(cx, cy + 14);
      ctx.stroke();
      ctx.restore();
    }
  }
}

const wallTracker = new GyroAndMarkerAnchor();

// =========================================================
// ESCENA 3D THREE.JS
// =========================================================
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.01, 30);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
el.xrContainer.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 1.5));

const reticleGeo = new THREE.RingGeometry(0.08, 0.115, 44);
reticleGeo.rotateX(-Math.PI / 2);
const reticle = new THREE.Mesh(
  reticleGeo,
  new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

const spatialTrackerGroup = new THREE.Group();
spatialTrackerGroup.visible = false;

const gridHelper = new THREE.GridHelper(1.25, 8, 0x22c55e, 0x38bdf8);
gridHelper.rotation.x = Math.PI / 2;
gridHelper.material.transparent = true;
gridHelper.material.opacity = 0.6;
spatialTrackerGroup.add(gridHelper);

const targetRingGeo = new THREE.RingGeometry(0.14, 0.175, 44);
const targetRingMat = new THREE.MeshBasicMaterial({
  color: 0x22c55e,
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.95
});
spatialTrackerGroup.add(new THREE.Mesh(targetRingGeo, targetRingMat));
scene.add(spatialTrackerGroup);

const artGroup = new THREE.Group();
artGroup.visible = false;
const anchorGroup = new THREE.Group();
anchorGroup.matrixAutoUpdate = false;
scene.add(anchorGroup);
anchorGroup.add(artGroup);

const artMaterial = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: state.opacity,
  side: THREE.DoubleSide,
  depthWrite: false
});

const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), artMaterial);
artGroup.add(artMesh);

const artBorderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(1.2, 1.2));
const artBorderMat = new THREE.LineBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.75 });
const artBorder = new THREE.LineSegments(artBorderGeo, artBorderMat);
artMesh.add(artBorder);

const userOffset = {
  x: 0,
  y: 0,
  scale: 1,
  rotZ: 0
};

function resetUserOffset() {
  userOffset.x = 0;
  userOffset.y = 0;
  userOffset.scale = 1;
  userOffset.rotZ = 0;
}

function createResizedCanvasFromImage(imgElement, maxDim = 1280) {
  const natW = imgElement.naturalWidth || imgElement.width || 1024;
  const natH = imgElement.naturalHeight || imgElement.height || 1024;
  let targetW = natW;
  let targetH = natH;

  if (natW > maxDim || natH > maxDim) {
    if (natW >= natH) {
      targetW = maxDim;
      targetH = Math.round((natH * maxDim) / natW);
    } else {
      targetH = maxDim;
      targetW = Math.round((natW * maxDim) / natH);
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(imgElement, 0, 0, targetW, targetH);
  return { canvas, width: targetW, height: targetH };
}

function applyCanvasTo3D(canvas, width, height) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  if (artMaterial.map) {
    artMaterial.map.dispose();
  }
  artMaterial.map = tex;
  artMaterial.needsUpdate = true;

  const aspect = width / height;
  artMesh.geometry.dispose();
  artBorder.geometry.dispose();

  const w = aspect >= 1 ? 1.2 : 1.2 * aspect;
  const h = aspect >= 1 ? 1.2 / aspect : 1.2;

  artMesh.geometry = new THREE.PlaneGeometry(w, h);
  artBorder.geometry = new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, h));
}

function loadImageUniversal(sourceUrl, label = "boceto", revokeAfter = false) {
  const tempImg = new Image();
  if (/^https?:\/\//i.test(sourceUrl)) {
    tempImg.crossOrigin = "anonymous";
  }

  tempImg.onload = () => {
    try {
      const { canvas, width, height } = createResizedCanvasFromImage(tempImg, 1280);
      el.sketchImg.src = canvas.toDataURL("image/png");
      updateFallbackTransform();
      applyCanvasTo3D(canvas, width, height);
      setStatus(`Dibujo cargado: ${label}`);
    } catch (err) {
      el.sketchImg.src = sourceUrl;
      updateFallbackTransform();
      setStatus(`Dibujo cargado: ${label}`);
    } finally {
      if (revokeAfter) {
        setTimeout(() => URL.revokeObjectURL(sourceUrl), 2000);
      }
    }
  };

  tempImg.onerror = () => {
    if (revokeAfter) {
      URL.revokeObjectURL(sourceUrl);
    }
    const fallbackCanvas = document.createElement("canvas");
    fallbackCanvas.width = 800;
    fallbackCanvas.height = 800;
    const ctx = fallbackCanvas.getContext("2d");
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 12;
    ctx.strokeRect(40, 40, 720, 720);
    ctx.beginPath();
    ctx.moveTo(40, 40);
    ctx.lineTo(760, 760);
    ctx.moveTo(760, 40);
    ctx.lineTo(40, 760);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(400, 400, 150, 0, Math.PI * 2);
    ctx.stroke();

    el.sketchImg.src = fallbackCanvas.toDataURL("image/png");
    applyCanvasTo3D(fallbackCanvas, 800, 800);
    setStatus(sourceUrl === "boceto.png"
      ? "Boceto inicial listo. Toca «Cargar dibujo» para elegir tu imagen."
      : `No se pudo abrir "${label}". Prueba PNG o JPG.`);
  };

  tempImg.src = sourceUrl;
}

loadImageUniversal("boceto.png", "boceto.png");

function onDeviceOrientation(event) {
  if (event.alpha === null && event.beta === null && event.gamma === null) return;
  state.sensorHasData = true;
  state.alpha = event.alpha || 0;
  state.beta = event.beta !== null ? event.beta : 90;
  state.gamma = event.gamma || 0;
}

async function startLiveCameraStream() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Navegador sin acceso a cámara. Abre en Chrome o Safari con HTTPS.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false
  });
  el.video.setAttribute("playsinline", "");
  el.video.setAttribute("webkit-playsinline", "");
  el.video.muted = true;
  el.video.srcObject = stream;
  await el.video.play();
}

async function startGyroMarkerMode() {
  try {
    if (typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        await DeviceOrientationEvent.requestPermission();
      } catch (_) {}
    }

    await startLiveCameraStream();

    window.addEventListener("deviceorientationabsolute", onDeviceOrientation, true);
    window.addEventListener("deviceorientation", onDeviceOrientation, true);

    state.mode = "optical";
    state.xrPlaced = false;
    state.locked = false;
    state.lastStatusKey = "";
    resetUserOffset();
    wallTracker.reset();

    camera.position.set(0, 0, 2.0);
    camera.lookAt(0, 0, 0);

    el.cvCanvas.width = window.innerWidth;
    el.cvCanvas.height = window.innerHeight;

    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.hudFallback.classList.add("hidden");
    el.xrContainer.classList.remove("hidden");
    el.video.classList.remove("hidden");
    el.cvCanvas.classList.remove("hidden");
    el.modeBadge.textContent = "Gyro + Figura";

    artGroup.visible = false;
    reticle.visible = false;
    setStatus("Apunta a la pared o a «marcador-pared.png» y toca la pantalla para fijar.", "gm-start");
  } catch (err) {
    setStatus("Permite acceso a la cámara y verifica que estás en Chrome/Safari con HTTPS.");
  }
}

function anchorGyroMarkerArt() {
  if (state.mode !== "optical" || state.locked) return;

  resetUserOffset();
  const resType = wallTracker.anchorNow(el.video, state);

  anchorGroup.matrix.identity();
  artGroup.position.set(0, 0, 0);
  artGroup.quaternion.identity();
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(0, 0, 0);

  artGroup.visible = true;
  spatialTrackerGroup.visible = false;
  state.xrPlaced = true;

  if (resType === "marker+gyro") {
    setStatus("¡Anclado a la figura + giroscopio! Mueve el teléfono o aléjate/acércate.");
  } else if (state.sensorHasData) {
    setStatus("¡Anclado con giroscopio! Al girar el teléfono el boceto permanece en su punto del muro.");
  } else {
    setStatus("Anclado. Si el giroscopio no responde en este navegador, usa «marcador-pared.png» o Calco 2D.");
  }
}

function updateGyroMarkerLoop() {
  const cvCtx = el.cvCanvas.getContext("2d");
  wallTracker.update(el.video, state);
  wallTracker.drawOverlay(cvCtx, el.cvCanvas.width, el.cvCanvas.height);

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const viewHeight = 2 * Math.tan(fovRad / 2) * camera.position.z;
  const viewWidth = viewHeight * camera.aspect;

  if (!state.xrPlaced) {
    spatialTrackerGroup.position.set(0, 0, 0);
    spatialTrackerGroup.rotation.set(0, 0, 0);
    spatialTrackerGroup.visible = !state.locked;
    setStatus("Toca la pantalla o «🎯 Re-anclar» para fijar el boceto en el muro.", "gm-aim");
  } else {
    spatialTrackerGroup.visible = false;

    const worldX = wallTracker.normX * viewWidth + userOffset.x;
    const worldY = -wallTracker.normY * viewHeight + userOffset.y;
    const totalScale = wallTracker.scale * userOffset.scale;

    artGroup.position.set(worldX, worldY, 0);
    artGroup.scale.set(totalScale, totalScale, 1);
    artMesh.rotation.set(0, 0, userOffset.rotZ);
  }
}

el.xrContainer.addEventListener("pointerdown", () => {
  if (state.mode === "optical" && !state.locked && !state.xrPlaced) {
    anchorGyroMarkerArt();
  }
});

// =========================================================
// MODO WEBXR NATIVO (PARA TELÉFONOS CERTIFICADOS CON ARCORE)
// =========================================================
function placeArt(pos, quat) {
  anchorGroup.matrix.identity();
  artGroup.position.copy(pos);
  artGroup.quaternion.copy(quat);
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(0, 0, 0);
  artGroup.visible = true;
  spatialTrackerGroup.visible = false;
  state.xrPlaced = true;
  clearAnchor();
  state.pendingAnchor = { pos: pos.clone(), quat: quat.clone() };
}

function clearAnchor() {
  if (state.anchor) {
    try { state.anchor.delete(); } catch (_) {}
    state.anchor = null;
  }
  state.pendingAnchor = null;
}

function placeArtAtSpatialTracker() {
  if (state.mode !== "xr" || state.locked) return;
  if (spatialTrackerGroup.visible) {
    placeArt(spatialTrackerGroup.position.clone(), spatialTrackerGroup.quaternion.clone());
    setStatus("Boceto fijado en el plano espacial 3D. Ajusta y pulsa Fijar.");
  } else {
    const xrCam = renderer.xr.getCamera(camera);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    xrCam.getWorldPosition(pos);
    xrCam.getWorldQuaternion(quat);
    pos.add(new THREE.Vector3(0, 0, -1.6).applyQuaternion(quat));
    placeArt(pos, quat);
  }
}

function placeArtAtReticle() {
  if (state.mode !== "xr" || state.locked || !reticle.visible) return;
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  reticle.matrix.decompose(pos, quat, scl);

  const xrCam = renderer.xr.getCamera(camera);
  const camPos = new THREE.Vector3();
  const camQuat = new THREE.Quaternion();
  xrCam.getWorldPosition(camPos);
  xrCam.getWorldQuaternion(camQuat);

  const n = new THREE.Vector3(0, 1, 0).applyQuaternion(quat).normalize();
  if (n.dot(camPos.clone().sub(pos)) < 0) n.negate();

  const up = Math.abs(n.y) < 0.7
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(0, 1, 0).applyQuaternion(camQuat);
  const y = up.addScaledVector(n, -up.dot(n)).normalize();
  const x = new THREE.Vector3().crossVectors(y, n);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, n));

  pos.addScaledVector(n, 0.003);
  placeArt(pos, q);
  setStatus("Boceto colocado sobre superficie. Esperando anclaje...");
}

function updateSpatialTrackerXR(distance = 1.5) {
  if (state.locked || state.xrPlaced || reticle.visible) {
    spatialTrackerGroup.visible = false;
    return;
  }
  const xrCam = renderer.xr.getCamera(camera);
  const camPos = new THREE.Vector3();
  const camQuat = new THREE.Quaternion();
  xrCam.getWorldPosition(camPos);
  xrCam.getWorldQuaternion(camQuat);

  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camQuat);
  const targetPos = camPos.clone().addScaledVector(forward, distance);

  const horizForward = new THREE.Vector3(forward.x, 0, forward.z);
  if (horizForward.lengthSq() > 0.001) {
    horizForward.normalize();
    spatialTrackerGroup.position.copy(targetPos);
    spatialTrackerGroup.lookAt(targetPos.clone().sub(horizForward));
  } else {
    spatialTrackerGroup.position.copy(targetPos);
    spatialTrackerGroup.quaternion.copy(camQuat);
  }
  spatialTrackerGroup.visible = true;
}

function updateAnchor(frame, refSpace) {
  const p = state.pendingAnchor;
  if (p) {
    state.pendingAnchor = null;
    if (frame.createAnchor) {
      const t = new XRRigidTransform(
        { x: p.pos.x, y: p.pos.y, z: p.pos.z },
        { x: p.quat.x, y: p.quat.y, z: p.quat.z, w: p.quat.w }
      );
      frame.createAnchor(t, refSpace)
        .then((a) => {
          if (state.pendingAnchor) { a.delete(); return; }
          state.anchor = a;
          setStatus("Boceto anclado en 3D. Ajusta y pulsa Fijar.");
        })
        .catch(() => setStatus("Colocado en espacio 3D; ajusta y pulsa Fijar."));
    }
  }
  if (state.anchor) {
    const pose = frame.getPose(state.anchor.anchorSpace, refSpace);
    if (pose) {
      anchorGroup.matrix.fromArray(pose.transform.matrix);
      artGroup.position.set(0, 0, 0);
      artGroup.quaternion.identity();
    }
  }
}

async function startXRSession() {
  const session = await navigator.xr.requestSession("immersive-ar", {
    optionalFeatures: ["hit-test", "anchors", "dom-overlay"],
    domOverlay: { root: document.body }
  });
  renderer.xr.setReferenceSpaceType("local");
  await renderer.xr.setSession(session);
  state.localRefSpace = await session.requestReferenceSpace("local");
  session.addEventListener("select", () => {
    if (state.mode !== "xr" || state.locked) return;
    if (reticle.visible) placeArtAtReticle();
    else if (!state.xrPlaced) placeArtAtSpatialTracker();
  });
}

renderer.xr.addEventListener("sessionstart", async () => {
  document.documentElement.classList.add("xr-active");
  const session = renderer.xr.getSession();
  if (session && !state.localRefSpace) {
    state.localRefSpace = await session.requestReferenceSpace("local");
  }
  state.hitTestRequested = false;
  state.xrPlaced = false;
  state.lastStatusKey = "";
  clearAnchor();
  setStatus("WebXR activo: apunta al muro y toca la pantalla.", "xr-start");
});

renderer.xr.addEventListener("sessionend", () => {
  document.documentElement.classList.remove("xr-active");
  if (state.hitTestSource) {
    state.hitTestSource.cancel();
    state.hitTestSource = null;
  }
  clearAnchor();
  state.mode = null;
  state.hitTestRequested = false;
  state.localRefSpace = null;
  state.lastStatusKey = "";
  reticle.visible = false;
  spatialTrackerGroup.visible = false;
  artGroup.visible = false;
  el.startScreen.classList.remove("hidden");
  el.controls.classList.add("hidden");
  setStatus("Sesión AR finalizada.");
});

el.controls.addEventListener("beforexrselect", (e) => e.preventDefault());

renderer.setAnimationLoop((timestamp, frame) => {
  if (state.mode === "optical") {
    updateGyroMarkerLoop();
  } else if (state.mode === "xr" && frame && renderer.xr.isPresenting) {
    const session = renderer.xr.getSession();
    const refSpace = state.localRefSpace || renderer.xr.getReferenceSpace();

    if (!state.hitTestRequested && session.requestHitTestSource) {
      state.hitTestRequested = true;
      session.requestReferenceSpace("viewer")
        .then((viewerSpace) => session.requestHitTestSource({ space: viewerSpace }))
        .then((source) => { state.hitTestSource = source; })
        .catch(() => { state.hitTestSource = null; });
    }

    let foundSurface = false;
    if (state.hitTestSource && refSpace) {
      const hits = frame.getHitTestResults(state.hitTestSource);
      const pose = hits.length ? hits[0].getPose(refSpace) : null;
      if (pose) {
        foundSurface = true;
        reticle.visible = !state.locked;
        reticle.matrix.fromArray(pose.transform.matrix);
      } else {
        reticle.visible = false;
      }
    } else {
      reticle.visible = false;
    }

    if (!foundSurface && !state.xrPlaced && !state.locked) {
      updateSpatialTrackerXR(1.5);
    } else {
      spatialTrackerGroup.visible = false;
    }

    if (refSpace) updateAnchor(frame, refSpace);
  }
  renderer.render(scene, camera);
});

el.btnPlaceFront.addEventListener("click", () => {
  if (state.mode === "optical") {
    state.locked = false;
    el.btnLock.textContent = "🔓 Ajustar";
    el.btnLock.classList.remove("active");
    anchorGyroMarkerArt();
  } else if (state.mode === "xr") {
    state.locked = false;
    el.btnLock.textContent = "🔓 Ajustar";
    el.btnLock.classList.remove("active");
    placeArtAtSpatialTracker();
  } else {
    state.camX = 0;
    state.camY = 0;
    state.camScale = 1;
    state.camRot = 0;
    updateFallbackTransform();
    setStatus("Boceto centrado frente a la cámara.");
  }
});

// =========================================================
// MODO CALCO 2D POR GESTOS
// =========================================================
async function startCameraFallback() {
  try {
    await startLiveCameraStream();
    state.mode = "camera";
    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.hudFallback.classList.remove("hidden");
    el.xrContainer.classList.add("hidden");
    el.cvCanvas.classList.add("hidden");
    el.modeBadge.textContent = "Calco 2D";
    updateFallbackTransform();
    setStatus("Arrastra con 1 dedo o pellizca con 2 dedos para encuadrar en tu muro.");
  } catch (err) {
    setStatus("Permite el acceso a la cámara y verifica que uses HTTPS.");
  }
}

function updateFallbackTransform() {
  const transformValue = `translate3d(${state.camX}px, ${state.camY}px, 0) scale(${state.camScale}) rotate(${state.camRot}deg)`;
  el.sketchImg.style.webkitTransform = transformValue;
  el.sketchImg.style.transform = transformValue;
  el.sketchImg.style.opacity = state.opacity;
  const filterValue = state.inverted ? "invert(1)" : "none";
  el.sketchImg.style.webkitFilter = filterValue;
  el.sketchImg.style.filter = filterValue;
}

let prevPinchDist = null;
let prevPinchAngle = null;
let lastSinglePos = null;

function handleTouchStart(e) {
  if (state.locked) return;
  if (e.touches.length === 1) {
    lastSinglePos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    prevPinchDist = null;
    prevPinchAngle = null;
  } else if (e.touches.length >= 2) {
    e.preventDefault();
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    prevPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    prevPinchAngle = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);
    lastSinglePos = null;
  }
}

function handleTouchMove(e) {
  if (state.locked) return;
  if (e.touches.length === 1 && lastSinglePos) {
    e.preventDefault();
    const t0 = e.touches[0];
    state.camX += t0.clientX - lastSinglePos.x;
    state.camY += t0.clientY - lastSinglePos.y;
    lastSinglePos = { x: t0.clientX, y: t0.clientY };
    updateFallbackTransform();
  } else if (e.touches.length >= 2) {
    e.preventDefault();
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const angle = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);

    if (prevPinchDist) {
      state.camScale = Math.max(0.1, Math.min(8, state.camScale * (dist / prevPinchDist)));
    }
    if (prevPinchAngle !== null) {
      state.camRot += (angle - prevPinchAngle) * (180 / Math.PI);
    }
    prevPinchDist = dist;
    prevPinchAngle = angle;
    updateFallbackTransform();
  }
}

function handleTouchEnd(e) {
  if (e.touches.length === 1) {
    lastSinglePos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    prevPinchDist = null;
    prevPinchAngle = null;
  } else if (e.touches.length === 0) {
    lastSinglePos = null;
    prevPinchDist = null;
    prevPinchAngle = null;
  }
}

el.hudFallback.addEventListener("touchstart", handleTouchStart, { passive: false });
el.hudFallback.addEventListener("touchmove", handleTouchMove, { passive: false });
el.hudFallback.addEventListener("touchend", handleTouchEnd);
el.hudFallback.addEventListener("touchcancel", handleTouchEnd);

el.btnStartOptical.addEventListener("click", startGyroMarkerMode);

el.btnStartXr.addEventListener("click", async () => {
  if (isIOS || !navigator.xr || !navigator.xr.isSessionSupported) {
    setStatus("Este teléfono no tiene ARCore. Usa el botón verde «Ancla Giroscopio + Figura».");
    return;
  }
  const supported = await navigator.xr.isSessionSupported("immersive-ar");
  if (!supported) {
    setStatus("Tu Xiaomi no tiene certificación ARCore. Usa el botón verde «Ancla Giroscopio + Figura».");
    return;
  }
  try {
    await startXRSession();
    state.mode = "xr";
    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.modeBadge.textContent = "WebXR ARCore";
  } catch (err) {
    state.mode = null;
    setStatus("No se pudo iniciar WebXR. Usa el botón verde «Ancla Giroscopio + Figura».");
  }
});

el.btnStartCam.addEventListener("click", startCameraFallback);

function handleSelectedFile(file) {
  if (!file) return;
  setStatus(`Cargando ${file.name}...`);
  const objectUrl = URL.createObjectURL(file);
  loadImageUniversal(objectUrl, file.name, true);
}

el.fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  handleSelectedFile(file);
  e.target.value = "";
});

el.opacityRange.addEventListener("input", (e) => {
  state.opacity = Number(e.target.value);
  el.opacityVal.textContent = `${Math.round(state.opacity * 100)}%`;
  artMaterial.opacity = state.opacity;
  updateFallbackTransform();
});

el.btnInvert.addEventListener("click", () => {
  state.inverted = !state.inverted;
  el.btnInvert.classList.toggle("active", state.inverted);
  updateFallbackTransform();
});

document.getElementById("btn-bigger").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "optical") userOffset.scale *= 1.1;
  if (state.mode === "xr" && artGroup.visible) artGroup.scale.multiplyScalar(1.1);
  if (state.mode === "camera") { state.camScale *= 1.1; updateFallbackTransform(); }
});

document.getElementById("btn-smaller").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "optical") userOffset.scale *= 0.9;
  if (state.mode === "xr" && artGroup.visible) artGroup.scale.multiplyScalar(0.9);
  if (state.mode === "camera") { state.camScale *= 0.9; updateFallbackTransform(); }
});

document.getElementById("btn-rot-l").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "optical") userOffset.rotZ += Math.PI / 36;
  if (state.mode === "xr" && artGroup.visible) artMesh.rotation.z += Math.PI / 36;
  if (state.mode === "camera") { state.camRot -= 5; updateFallbackTransform(); }
});

document.getElementById("btn-rot-r").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "optical") userOffset.rotZ -= Math.PI / 36;
  if (state.mode === "xr" && artGroup.visible) artMesh.rotation.z -= Math.PI / 36;
  if (state.mode === "camera") { state.camRot += 5; updateFallbackTransform(); }
});

function nudge(dx, dy) {
  if (state.locked) return;
  if (state.mode === "optical") {
    userOffset.x += dx * 0.05;
    userOffset.y += dy * 0.05;
  }
  if (state.mode === "xr" && artGroup.visible) {
    artMesh.position.x += dx * 0.04;
    artMesh.position.y += dy * 0.04;
  }
  if (state.mode === "camera") {
    state.camX += dx * 12;
    state.camY -= dy * 12;
    updateFallbackTransform();
  }
}

document.getElementById("btn-left").addEventListener("click", () => nudge(-1, 0));
document.getElementById("btn-right").addEventListener("click", () => nudge(1, 0));
document.getElementById("btn-up").addEventListener("click", () => nudge(0, 1));
document.getElementById("btn-down").addEventListener("click", () => nudge(0, -1));

el.btnLock.addEventListener("click", () => {
  state.locked = !state.locked;
  el.btnLock.textContent = state.locked ? "🔒 Fijado" : "🔓 Ajustar";
  el.btnLock.classList.toggle("active", state.locked);
  spatialTrackerGroup.visible = false;
  setStatus(state.locked ? "Controles bloqueados (ancla activa)." : "Modo ajuste activo.");
});

document.getElementById("btn-reset").addEventListener("click", () => {
  state.locked = false;
  state.lastStatusKey = "";
  el.btnLock.textContent = "🔓 Ajustar";
  el.btnLock.classList.remove("active");

  if (state.mode === "optical") {
    artGroup.visible = false;
    state.xrPlaced = false;
    wallTracker.reset();
    resetUserOffset();
    setStatus("Ancla soltada. Apunta al muro y toca la pantalla para fijar.", "reset-opt");
  } else if (state.mode === "xr") {
    artGroup.visible = false;
    state.xrPlaced = false;
    clearAnchor();
    setStatus("Visor espacial 3D listo: toca la pantalla.", "reset-3d");
  } else {
    state.camX = 0;
    state.camY = 0;
    state.camScale = 1;
    state.camRot = 0;
    updateFallbackTransform();
    setStatus("Posición centrada.");
  }
});

document.getElementById("btn-hide").addEventListener("click", () => {
  el.controls.classList.add("hidden");
  if (document.getElementById("show-controls-fab")) return;

  const fab = document.createElement("button");
  fab.id = "show-controls-fab";
  fab.type = "button";
  fab.addEventListener("beforexrselect", (e) => e.preventDefault());
  fab.textContent = "⚙ Controles";
  fab.addEventListener("click", () => {
    el.controls.classList.remove("hidden");
    fab.remove();
  });
  document.body.appendChild(fab);
});

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  el.cvCanvas.width = window.innerWidth;
  el.cvCanvas.height = window.innerHeight;
});
