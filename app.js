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
  // Sensores giroscopio
  sensorHasData: false,
  alpha: 0,
  beta: 90,
  gamma: 0,
  screenOrientation: 0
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
// MOTOR DE VISIÓN ARTIFICIAL ÓPTICA (LUCAS-KANADE + SIMILARIDAD)
// Rastrea puntos característicos reales en la pared (esquinas, cinta, textura)
// para calcular traslación (dx, dy), escala y rotación 2D/3D en tiempo real.
// =========================================================
class OpticalWallTracker {
  constructor() {
    this.procW = 240;
    this.procH = 320;
    this.offCanvas = document.createElement("canvas");
    this.offCanvas.width = this.procW;
    this.offCanvas.height = this.procH;
    this.offCtx = this.offCanvas.getContext("2d", { willReadFrequently: true });

    this.prevGray = null;
    this.currGray = null;
    this.points = []; // { x, y, life }
    this.active = false;
    this.trackingQuality = 0;

    // Transformación acumulada en coordenadas normalizadas de pantalla
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
    this.rotation = 0;
  }

  resetTransform() {
    this.normX = 0;
    this.normY = 0;
    this.scale = 1;
    this.rotation = 0;
    this.points = [];
    this.prevGray = null;
  }

  extractGrayscale(video) {
    if (!video || video.readyState < 2) return null;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const aspect = vw / vh;
    this.procW = 220;
    this.procH = Math.max(160, Math.round(this.procW / aspect));
    if (this.offCanvas.width !== this.procW || this.offCanvas.height !== this.procH) {
      this.offCanvas.width = this.procW;
      this.offCanvas.height = this.procH;
    }
    this.offCtx.drawImage(video, 0, 0, this.procW, this.procH);
    const imgData = this.offCtx.getImageData(0, 0, this.procW, this.procH).data;
    const gray = new Uint8Array(this.procW * this.procH);
    for (let i = 0, j = 0; i < imgData.length; i += 4, j++) {
      // Luminancia rápida
      gray[j] = (imgData[i] * 77 + imgData[i + 1] * 150 + imgData[i + 2] * 29) >> 8;
    }
    return gray;
  }

  // Detector de esquinas tipo Shi-Tomasi / Harris rápido
  detectFeatures(gray, existingPoints = [], maxPoints = 48) {
    const w = this.procW;
    const h = this.procH;
    const margin = 18;
    const step = 10;
    const candidates = [];

    for (let y = margin; y < h - margin; y += step) {
      for (let x = margin; x < w - margin; x += step) {
        // Verificar distancia mínima con puntos existentes
        let tooClose = false;
        for (let p of existingPoints) {
          if (Math.abs(p.x - x) < 14 && Math.abs(p.y - y) < 14) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        // Calcular respuesta de esquina en ventana 3x3
        let ixx = 0, iyy = 0, ixy = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const row = (y + dy) * w;
          const rowUp = (y + dy - 1) * w;
          const rowDn = (y + dy + 1) * w;
          for (let dx = -2; dx <= 2; dx++) {
            const idx = row + x + dx;
            const gx = gray[idx + 1] - gray[idx - 1];
            const gy = gray[rowDn + x + dx] - gray[rowUp + x + dx];
            ixx += gx * gx;
            iyy += gy * gy;
            ixy += gx * gy;
          }
        }
        const trace = ixx + iyy;
        const det = ixx * iyy - ixy * ixy;
        const score = det - 0.05 * trace * trace;
        if (score > 18000) {
          candidates.push({ x, y, score, life: 1 });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const result = existingPoints.slice();
    for (let c of candidates) {
      if (result.length >= maxPoints) break;
      let tooClose = false;
      for (let r of result) {
        if (Math.hypot(r.x - c.x, r.y - c.y) < 15) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        result.push({ x: c.x, y: c.y, life: 1 });
      }
    }
    return result;
  }

  // Flujo Óptico Piramidal / Iterativo Lucas-Kanade por parche
  trackPointLK(prev, curr, px, py) {
    const w = this.procW;
    const h = this.procH;
    const halfWin = 5;
    let vx = 0;
    let vy = 0;

    // 3 niveles de paso grueso a fino para movimientos rápidos de mano
    const steps = [4, 2, 1];
    for (let s of steps) {
      let bestErr = Infinity;
      let bestDx = 0;
      let bestDy = 0;

      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          const tx = Math.round(px + vx + ox * s);
          const ty = Math.round(py + vy + oy * s);
          if (tx < halfWin + 2 || tx >= w - halfWin - 2 || ty < halfWin + 2 || ty >= h - halfWin - 2) {
            continue;
          }

          let err = 0;
          for (let wy = -halfWin; wy <= halfWin; wy += 2) {
            const pRow = (Math.round(py) + wy) * w;
            const cRow = (ty + wy) * w;
            for (let wx = -halfWin; wx <= halfWin; wx += 2) {
              const diff = prev[pRow + Math.round(px) + wx] - curr[cRow + tx + wx];
              err += diff * diff;
            }
          }

          if (err < bestErr) {
            bestErr = err;
            bestDx = ox * s;
            bestDy = oy * s;
          }
        }
      }
      vx += bestDx;
      vy += bestDy;
    }

    const nx = px + vx;
    const ny = py + vy;
    if (nx < 8 || nx >= w - 8 || ny < 8 || ny >= h - 8) return null;

    // Verificar consistencia fotométrica del parche
    let ssd = 0;
    let count = 0;
    for (let wy = -halfWin; wy <= halfWin; wy += 2) {
      const pRow = (Math.round(py) + wy) * w;
      const cRow = (Math.round(ny) + wy) * w;
      for (let wx = -halfWin; wx <= halfWin; wx += 2) {
        const d = prev[pRow + Math.round(px) + wx] - curr[cRow + Math.round(nx) + wx];
        ssd += Math.abs(d);
        count++;
      }
    }
    if (ssd / count > 24) return null;

    return { x: nx, y: ny };
  }

  update(video, applyMotion = true) {
    const gray = this.extractGrayscale(video);
    if (!gray) return;

    if (!this.prevGray) {
      this.prevGray = gray;
      this.points = this.detectFeatures(gray, [], 48);
      this.trackingQuality = this.points.length;
      return;
    }

    const trackedPairs = [];
    const survivingPoints = [];

    for (let pt of this.points) {
      const nextPt = this.trackPointLK(this.prevGray, gray, pt.x, pt.y);
      if (nextPt) {
        trackedPairs.push({ p0: pt, p1: nextPt });
        survivingPoints.push({ x: nextPt.x, y: nextPt.y, life: pt.life + 1 });
      }
    }

    // Estimación robusta de movimiento (Traslación + Escala + Rotación) con rechazo de outliers
    if (trackedPairs.length >= 4) {
      // 1. Mediana de desplazamientos para filtrar puntos erráticos
      const dxs = trackedPairs.map(p => p.p1.x - p.p0.x).sort((a, b) => a - b);
      const dys = trackedPairs.map(p => p.p1.y - p.p0.y).sort((a, b) => a - b);
      const medDx = dxs[Math.floor(dxs.length / 2)];
      const medDy = dys[Math.floor(dys.length / 2)];

      const inliers = trackedPairs.filter(p => {
        const ex = (p.p1.x - p.p0.x) - medDx;
        const ey = (p.p1.y - p.p0.y) - medDy;
        return Math.hypot(ex, ey) < 4.5;
      });

      this.trackingQuality = inliers.length;

      if (applyMotion && inliers.length >= 4) {
        // Centroide antes y después
        let c0x = 0, c0y = 0, c1x = 0, c1y = 0;
        for (let pair of inliers) {
          c0x += pair.p0.x;
          c0y += pair.p0.y;
          c1x += pair.p1.x;
          c1y += pair.p1.y;
        }
        c0x /= inliers.length;
        c0y /= inliers.length;
        c1x /= inliers.length;
        c1y /= inliers.length;

        // Estimación de escala y rotación relativa al centroide
        let numScale = 0, denScale = 0;
        let numRot = 0, denRot = 0;

        for (let pair of inliers) {
          const x0 = pair.p0.x - c0x;
          const y0 = pair.p0.y - c0y;
          const x1 = pair.p1.x - c1x;
          const y1 = pair.p1.y - c1y;

          const d0Sq = x0 * x0 + y0 * y0;
          if (d0Sq > 16) {
            numScale += (x0 * x1 + y0 * y1);
            denScale += d0Sq;
            numRot += (x0 * y1 - y0 * x1);
            denRot += (x0 * x1 + y0 * y1);
          }
        }

        let dScale = 1;
        let dAngle = 0;
        if (denScale > 100) {
          const rawScale = numScale / denScale;
          // Suavizado para evitar vibración por ruido de sensor de imagen
          if (Math.abs(rawScale - 1) > 0.002 && Math.abs(rawScale - 1) < 0.15) {
            dScale = 1 + (rawScale - 1) * 0.75;
          }
        }
        if (Math.abs(denRot) > 100) {
          const rawAngle = Math.atan2(numRot, denRot);
          if (Math.abs(rawAngle) > 0.002 && Math.abs(rawAngle) < 0.2) {
            dAngle = rawAngle * 0.8;
          }
        }

        // Actualizar posición normalizada en pantalla
        const dxNorm = (c1x - c0x) / this.procW;
        const dyNorm = (c1y - c0y) / this.procH;

        // Rotar y escalar el desplazamiento acumulado respecto al centro de vista
        const cosA = Math.cos(dAngle);
        const sinA = Math.sin(dAngle);
        const rx = this.normX * cosA - this.normY * sinA;
        const ry = this.normX * sinA + this.normY * cosA;

        this.normX = rx * dScale + dxNorm;
        this.normY = ry * dScale + dyNorm;
        this.scale = Math.max(0.25, Math.min(5.0, this.scale * dScale));
        this.rotation += dAngle;
      }
    } else {
      this.trackingQuality = trackedPairs.length;
    }

    // Reponer puntos nuevos si bajaron de 32 para rastreo continuo ilimitado
    if (survivingPoints.length < 32) {
      this.points = this.detectFeatures(gray, survivingPoints, 48);
    } else {
      this.points = survivingPoints;
    }

    this.prevGray = gray;
  }

  drawDebugOverlay(ctx, canvasW, canvasH) {
    ctx.clearRect(0, 0, canvasW, canvasH);
    if (!this.points.length) return;

    const sx = canvasW / this.procW;
    const sy = canvasH / this.procH;

    for (let pt of this.points) {
      const x = pt.x * sx;
      const y = pt.y * sy;
      const isMature = pt.life > 4;

      ctx.beginPath();
      ctx.arc(x, y, isMature ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = isMature ? "rgba(34, 197, 94, 0.85)" : "rgba(56, 189, 248, 0.65)";
      ctx.fill();

      if (isMature) {
        ctx.strokeStyle = "rgba(34, 197, 94, 0.35)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 7, y - 7, 14, 14);
      }
    }
  }
}

const opticalTracker = new OpticalWallTracker();

// =========================================================
// ESCENA 3D THREE.JS (PARA RENDERIZADO DEL BOCETO EN PERSPECTIVA)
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

// Retícula WebXR
const reticleGeo = new THREE.RingGeometry(0.08, 0.115, 44);
reticleGeo.rotateX(-Math.PI / 2);
const reticle = new THREE.Mesh(
  reticleGeo,
  new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// Visor guía previo al anclaje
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

// Grupo del boceto 3D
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

// 4 esquinas de anclaje estilo Da Vinci Eye / Sketchar
const artBorderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(1.2, 1.2));
const artBorderMat = new THREE.LineBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.7 });
const artBorder = new THREE.LineSegments(artBorderGeo, artBorderMat);
artMesh.add(artBorder);

// Ajustes manuales del usuario sobre el boceto anclado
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

// =========================================================
// FUSIÓN DE GIROSCOPIO (INCLINACIÓN 3D) + RASTREO ÓPTICO CV
// =========================================================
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

async function startOpticalCVMode() {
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
    opticalTracker.resetTransform();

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
    el.modeBadge.textContent = "Óptico CV + 3D";

    artGroup.visible = false;
    reticle.visible = false;
    setStatus("Apunta a una pared con textura o marcas y toca la pantalla para anclar.", "opt-start");
  } catch (err) {
    setStatus("Permite acceso a la cámara y verifica que estás en Chrome/Safari con HTTPS.");
  }
}

function anchorOpticalArt() {
  if (state.mode !== "optical" || state.locked) return;
  opticalTracker.resetTransform();
  resetUserOffset();
  refBeta = state.beta;
  refGamma = state.gamma;
  hasRefTilt = state.sensorHasData;

  anchorGroup.matrix.identity();
  artGroup.position.set(0, 0, 0);
  artGroup.quaternion.identity();
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(0, 0, 0);

  artGroup.visible = true;
  spatialTrackerGroup.visible = false;
  state.xrPlaced = true;
  setStatus("Anclado ópticamente al muro. Muévete: los puntos verdes mantienen el boceto fijo.");
}

function updateOpticalCVLoop() {
  const cvCtx = el.cvCanvas.getContext("2d");
  // Siempre actualizar rastreo óptico en tiempo real
  opticalTracker.update(el.video, state.xrPlaced);

  // Dibujar puntos rastreados (estilo Da Vinci Eye / Sketchar) cuando no está bloqueado para calcar
  if (!state.locked) {
    opticalTracker.drawDebugOverlay(cvCtx, el.cvCanvas.width, el.cvCanvas.height);
  } else {
    cvCtx.clearRect(0, 0, el.cvCanvas.width, el.cvCanvas.height);
  }

  // Proyectar coordenadas normalizadas del rastreador óptico al plano 3D de la cámara
  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const viewHeight = 2 * Math.tan(fovRad / 2) * camera.position.z;
  const viewWidth = viewHeight * camera.aspect;

  if (!state.xrPlaced) {
    spatialTrackerGroup.position.set(0, 0, 0);
    spatialTrackerGroup.rotation.set(0, 0, 0);
    spatialTrackerGroup.visible = !state.locked;

    const q = opticalTracker.trackingQuality;
    if (q >= 12) {
      setStatus(`Puntos visuales detectados (${q}). Toca la pantalla o «🎯 Re-anclar» para fijar.`, "opt-good");
    } else {
      setStatus("Busca una zona con textura, líneas o pega cinta en la pared para mejor anclaje.", "opt-low");
    }
  } else {
    spatialTrackerGroup.visible = false;

    const worldX = opticalTracker.normX * viewWidth + userOffset.x;
    const worldY = -opticalTracker.normY * viewHeight + userOffset.y;
    const totalScale = opticalTracker.scale * userOffset.scale;
    const totalRotZ = -opticalTracker.rotation + userOffset.rotZ;

    artGroup.position.set(worldX, worldY, 0);
    artGroup.scale.set(totalScale, totalScale, 1);

    // Perspectiva 3D sutil según inclinación del teléfono respecto al ángulo inicial
    let tiltX = 0;
    let tiltY = 0;
    if (state.sensorHasData && hasRefTilt) {
      const dBeta = THREE.MathUtils.clamp(state.beta - refBeta, -35, 35);
      const dGamma = THREE.MathUtils.clamp(state.gamma - refGamma, -35, 35);
      tiltX = THREE.MathUtils.degToRad(dBeta * 0.55);
      tiltY = THREE.MathUtils.degToRad(-dGamma * 0.55);
    }

    artMesh.rotation.set(tiltX, tiltY, totalRotZ);
  }
}

el.xrContainer.addEventListener("pointerdown", () => {
  if (state.mode === "optical" && !state.locked && !state.xrPlaced) {
    anchorOpticalArt();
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

// =========================================================
// BUCLE PRINCIPAL DE RENDERIZADO
// =========================================================
renderer.setAnimationLoop((timestamp, frame) => {
  if (state.mode === "optical") {
    updateOpticalCVLoop();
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
    anchorOpticalArt();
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

// Botones de inicio
el.btnStartOptical.addEventListener("click", startOpticalCVMode);

el.btnStartXr.addEventListener("click", async () => {
  if (isIOS || !navigator.xr || !navigator.xr.isSessionSupported) {
    setStatus("Este teléfono no tiene ARCore. Usa el botón verde «Motor Óptico CV + Sensores».");
    return;
  }
  const supported = await navigator.xr.isSessionSupported("immersive-ar");
  if (!supported) {
    setStatus("Tu Xiaomi no tiene certificación ARCore. Usa el botón verde «Motor Óptico CV + Sensores».");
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
    setStatus("No se pudo iniciar WebXR. Usa el botón verde «Motor Óptico CV + Sensores».");
  }
});

el.btnStartCam.addEventListener("click", startCameraFallback);

// Controles comunes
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
  setStatus(state.locked ? "Controles bloqueados (rastreo óptico sigue activo)." : "Modo ajuste activo.");
});

document.getElementById("btn-reset").addEventListener("click", () => {
  state.locked = false;
  state.lastStatusKey = "";
  el.btnLock.textContent = "🔓 Ajustar";
  el.btnLock.classList.remove("active");

  if (state.mode === "optical") {
    artGroup.visible = false;
    state.xrPlaced = false;
    opticalTracker.resetTransform();
    resetUserOffset();
    setStatus("Boceto soltado. Apunta al área deseada y toca la pantalla para anclar.", "reset-opt");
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
