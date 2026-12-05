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
// MOTOR DE ANCLAJE POR FIGURA / MARCA EN EL MURO
// - Detecta automáticamente una figura oscura de alto contraste en la pared
//   (como el marcador-pared.png impreso o una diana/cruz pegada en el muro).
// - Calcula su centro, tamaño aparente (escala por distancia) y orientación.
// - Si no hay figura oscura definida, permite anclar por parche de textura en el centro.
// =========================================================
class WallMarkerTracker {
  constructor() {
    this.procW = 240;
    this.procH = 180;
    this.offCanvas = document.createElement("canvas");
    this.offCanvas.width = this.procW;
    this.offCanvas.height = this.procH;
    this.offCtx = this.offCanvas.getContext("2d", { willReadFrequently: true });

    this.markerDetected = false;
    this.markerCenterX = 0.5; // normalizado 0..1
    this.markerCenterY = 0.5; // normalizado 0..1
    this.markerSizeNorm = 0.25;
    this.baseMarkerSize = 0.25;

    // Anclaje relativo al marcador cuando el usuario toca la pantalla
    this.isAnchored = false;
    this.anchorMarkerX = 0.5;
    this.anchorMarkerY = 0.5;
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;

    // Respaldo de parche si se ancla sin figura de alto contraste
    this.fallbackPatch = null;
    this.patchSize = 29;
    this.currPatchX = 120;
    this.currPatchY = 90;
    this.anchorPatchX = 120;
    this.anchorPatchY = 90;
  }

  reset() {
    this.isAnchored = false;
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
    this.fallbackPatch = null;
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

  // Busca una figura oscura compacta sobre fondo claro (marcador impreso o cinta negra en pared)
  detectDarkMarker(gray) {
    const w = this.procW;
    const h = this.procH;

    // Calcular umbral adaptativo simple basado en percentil medio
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

        // BFS acotado para encontrar componente oscura conectada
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

        // Filtrar figuras con forma de marcador/diana/cuadro (no líneas finas ni bordes gigantes de habitación)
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

  captureFallbackPatch(gray) {
    const cx = Math.floor(this.procW * 0.5);
    const cy = Math.floor(this.procH * 0.5);
    const half = Math.floor(this.patchSize / 2);
    const patch = new Float32Array(this.patchSize * this.patchSize);
    let sum = 0;
    let idx = 0;
    for (let wy = -half; wy <= half; wy++) {
      const row = (cy + wy) * this.procW;
      for (let wx = -half; wx <= half; wx++) {
        const val = gray[row + cx + wx];
        patch[idx++] = val;
        sum += val;
      }
    }
    const mean = sum / patch.length;
    for (let i = 0; i < patch.length; i++) patch[i] -= mean;
    this.fallbackPatch = patch;
    this.anchorPatchX = cx;
    this.anchorPatchY = cy;
    this.currPatchX = cx;
    this.currPatchY = cy;
  }

  locateFallbackPatch(gray) {
    if (!this.fallbackPatch) return null;
    const half = Math.floor(this.patchSize / 2);
    const radius = 48;
    const startX = Math.max(half + 1, Math.round(this.currPatchX - radius));
    const endX = Math.min(this.procW - half - 2, Math.round(this.currPatchX + radius));
    const startY = Math.max(half + 1, Math.round(this.currPatchY - radius));
    const endY = Math.min(this.procH - half - 2, Math.round(this.currPatchY + radius));

    let patchNormSq = 0;
    for (let i = 0; i < this.fallbackPatch.length; i++) {
      patchNormSq += this.fallbackPatch[i] * this.fallbackPatch[i];
    }
    if (patchNormSq < 400) return null;

    let bestScore = -1;
    let bestX = this.currPatchX;
    let bestY = this.currPatchY;

    for (let sy = startY; sy <= endY; sy += 2) {
      for (let sx = startX; sx <= endX; sx += 2) {
        let sum = 0, count = 0;
        for (let wy = -half; wy <= half; wy += 2) {
          const row = (sy + wy) * this.procW;
          for (let wx = -half; wx <= half; wx += 2) {
            sum += gray[row + sx + wx];
            count++;
          }
        }
        const mean = sum / count;
        let num = 0, winNormSq = 0, pIdx = 0;
        for (let wy = -half; wy <= half; wy += 2) {
          const row = (sy + wy) * this.procW;
          for (let wx = -half; wx <= half; wx += 2) {
            const pVal = this.fallbackPatch[pIdx];
            const wVal = gray[row + sx + wx] - mean;
            num += pVal * wVal;
            winNormSq += wVal * wVal;
            pIdx += 2;
          }
          pIdx += this.patchSize;
        }
        const denom = Math.sqrt(patchNormSq * winNormSq);
        if (denom > 1e-5) {
          const score = num / denom;
          if (score > bestScore) {
            bestScore = score;
            bestX = sx;
            bestY = sy;
          }
        }
      }
    }

    if (bestScore < 0.45) return null;
    return { x: bestX, y: bestY };
  }

  anchorNow(video) {
    const gray = this.extractGrayscale(video);
    if (!gray) return false;

    const detected = this.detectDarkMarker(gray);
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
    this.isAnchored = true;

    if (detected) {
      this.markerDetected = true;
      this.anchorMarkerX = detected.nx;
      this.anchorMarkerY = detected.ny;
      this.markerCenterX = detected.nx;
      this.markerCenterY = detected.ny;
      this.baseMarkerSize = Math.max(0.04, detected.sizeNorm);
      this.markerSizeNorm = this.baseMarkerSize;
      this.fallbackPatch = null;
      return "marker";
    } else {
      this.markerDetected = false;
      this.captureFallbackPatch(gray);
      return "patch";
    }
  }

  update(video) {
    const gray = this.extractGrayscale(video);
    if (!gray) return;

    const detected = this.detectDarkMarker(gray);
    if (detected) {
      this.markerDetected = true;
      this.markerCenterX = this.markerCenterX * 0.35 + detected.nx * 0.65;
      this.markerCenterY = this.markerCenterY * 0.35 + detected.ny * 0.65;
      this.markerSizeNorm = detected.sizeNorm;
      this.lastRect = detected.rect;

      if (this.isAnchored) {
        this.normX = this.markerCenterX - this.anchorMarkerX;
        this.normY = this.markerCenterY - this.anchorMarkerY;
        const ratio = this.markerSizeNorm / Math.max(0.04, this.baseMarkerSize);
        this.scale = THREE.MathUtils.clamp(ratio, 0.45, 2.8);
      }
    } else {
      this.markerDetected = false;
      if (this.isAnchored && this.fallbackPatch) {
        const match = this.locateFallbackPatch(gray);
        if (match) {
          this.currPatchX = this.currPatchX * 0.35 + match.x * 0.65;
          this.currPatchY = this.currPatchY * 0.35 + match.y * 0.65;
          this.normX = (this.currPatchX - this.anchorPatchX) / this.procW;
          this.normY = (this.currPatchY - this.anchorPatchY) / this.procH;
        }
      }
    }
  }

  drawOverlay(ctx, canvasW, canvasH) {
    ctx.clearRect(0, 0, canvasW, canvasH);

    // Recuadro guía central cuando aún no se ha fijado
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

    // Resaltar figura/marca detectada en la pared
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
    } else if (this.isAnchored && this.fallbackPatch) {
      const ax = (this.currPatchX / this.procW) * canvasW;
      const ay = (this.currPatchY / this.procH) * canvasH;
      ctx.save();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ax, ay, 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}

const markerTracker = new WallMarkerTracker();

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

let refBeta = 90;
let refGamma = 0;
let hasRefTilt = false;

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

async function startMarkerMode() {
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
    hasRefTilt = false;
    resetUserOffset();
    markerTracker.reset();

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
    el.modeBadge.textContent = "Figura / Marca";

    artGroup.visible = false;
    reticle.visible = false;
    setStatus("Pega «marcador-pared.png» o una figura oscura en el muro, enfócala y toca la pantalla.", "mk-start");
  } catch (err) {
    setStatus("Permite acceso a la cámara y verifica que estás en Chrome/Safari con HTTPS.");
  }
}

function anchorMarkerArt() {
  if (state.mode !== "optical" || state.locked) return;

  resetUserOffset();
  refBeta = state.beta;
  refGamma = state.gamma;
  hasRefTilt = state.sensorHasData;

  const anchorType = markerTracker.anchorNow(el.video);

  anchorGroup.matrix.identity();
  artGroup.position.set(0, 0, 0);
  artGroup.quaternion.identity();
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(0, 0, 0);

  artGroup.visible = true;
  spatialTrackerGroup.visible = false;
  state.xrPlaced = true;

  if (anchorType === "marker") {
    setStatus("¡Anclado a la figura en el muro! Mueve el teléfono o aléjate/acércate.");
  } else {
    setStatus("Anclado al punto del muro. Pega «marcador-pared.png» para mayor precisión.");
  }
}

function updateMarkerLoop() {
  const cvCtx = el.cvCanvas.getContext("2d");
  markerTracker.update(el.video);
  markerTracker.drawOverlay(cvCtx, el.cvCanvas.width, el.cvCanvas.height);

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const viewHeight = 2 * Math.tan(fovRad / 2) * camera.position.z;
  const viewWidth = viewHeight * camera.aspect;

  if (!state.xrPlaced) {
    spatialTrackerGroup.position.set(0, 0, 0);
    spatialTrackerGroup.rotation.set(0, 0, 0);
    spatialTrackerGroup.visible = !state.locked;

    if (markerTracker.markerDetected) {
      setStatus("Figura detectada en verde. Toca la pantalla o «🎯 Re-anclar» para fijar.", "mk-found");
    } else {
      setStatus("Apunta a la figura pegada en el muro (o cinta/diana oscura) y toca la pantalla.", "mk-search");
    }
  } else {
    spatialTrackerGroup.visible = false;

    const worldX = markerTracker.normX * viewWidth + userOffset.x;
    const worldY = -markerTracker.normY * viewHeight + userOffset.y;
    const totalScale = markerTracker.scale * userOffset.scale;

    artGroup.position.set(worldX, worldY, 0);
    artGroup.scale.set(totalScale, totalScale, 1);

    let tiltX = 0;
    let tiltY = 0;
    if (state.sensorHasData && hasRefTilt) {
      const dBeta = THREE.MathUtils.clamp(state.beta - refBeta, -35, 35);
      const dGamma = THREE.MathUtils.clamp(state.gamma - refGamma, -35, 35);
      tiltX = THREE.MathUtils.degToRad(dBeta * 0.55);
      tiltY = THREE.MathUtils.degToRad(-dGamma * 0.55);
    }

    artMesh.rotation.set(tiltX, tiltY, userOffset.rotZ);
  }
}

el.xrContainer.addEventListener("pointerdown", () => {
  if (state.mode === "optical" && !state.locked && !state.xrPlaced) {
    anchorMarkerArt();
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
    updateMarkerLoop();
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
    anchorMarkerArt();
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

el.btnStartOptical.addEventListener("click", startMarkerMode);

el.btnStartXr.addEventListener("click", async () => {
  if (isIOS || !navigator.xr || !navigator.xr.isSessionSupported) {
    setStatus("Este teléfono no tiene ARCore. Usa el botón verde «Anclaje por Figura / Marca en Muro».");
    return;
  }
  const supported = await navigator.xr.isSessionSupported("immersive-ar");
  if (!supported) {
    setStatus("Tu Xiaomi no tiene certificación ARCore. Usa el botón verde «Anclaje por Figura / Marca en Muro».");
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
    setStatus("No se pudo iniciar WebXR. Usa el botón verde «Anclaje por Figura / Marca en Muro».");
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
  setStatus(state.locked ? "Controles bloqueados (ancla en figura activa)." : "Modo ajuste activo.");
});

document.getElementById("btn-reset").addEventListener("click", () => {
  state.locked = false;
  state.lastStatusKey = "";
  el.btnLock.textContent = "🔓 Ajustar";
  el.btnLock.classList.remove("active");

  if (state.mode === "optical") {
    artGroup.visible = false;
    state.xrPlaced = false;
    markerTracker.reset();
    resetUserOffset();
    setStatus("Ancla soltada. Enfoca la figura en el muro y toca la pantalla.", "reset-opt");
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
