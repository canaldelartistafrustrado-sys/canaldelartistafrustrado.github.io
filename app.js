import * as THREE from "three";

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const state = {
  mode: null,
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
  lastStatusKey: ""
};

const el = {
  status: document.getElementById("status-bar"),
  startScreen: document.getElementById("start-screen"),
  controls: document.getElementById("controls"),
  modeBadge: document.getElementById("mode-badge"),
  xrContainer: document.getElementById("xr-container"),
  video: document.getElementById("fallback-video"),
  hudFallback: document.getElementById("hud-fallback"),
  sketchImg: document.getElementById("fallback-sketch"),
  fileInput: document.getElementById("file-input"),
  opacityRange: document.getElementById("opacity-range"),
  opacityVal: document.getElementById("opacity-val"),
  btnLock: document.getElementById("btn-lock"),
  btnInvert: document.getElementById("btn-invert"),
  btnStartXr: document.getElementById("btn-start-xr"),
  btnStartCam: document.getElementById("btn-start-cam"),
  btnPlaceFront: document.getElementById("btn-place-front")
};

function setStatus(msg, key = null) {
  if (key && key === state.lastStatusKey) return;
  if (key) state.lastStatusKey = key;
  else state.lastStatusKey = "";
  el.status.textContent = msg;
}

if (isIOS) {
  el.btnStartCam.classList.remove("secondary");
  el.btnStartCam.classList.add("primary");
  el.btnStartXr.classList.remove("primary");
  el.btnStartXr.classList.add("secondary");
  el.btnStartXr.textContent = "AR Espacial WebXR (Solo Android)";
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
el.xrContainer.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 1.5));

// Aro verde de superficie detectada por hit-test
const reticleGeo = new THREE.RingGeometry(0.08, 0.11, 40);
reticleGeo.rotateX(-Math.PI / 2);
const reticle = new THREE.Mesh(
  reticleGeo,
  new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// Indicador espacial 3D visible frente a la cámara cuando aún no hay plano o para previsualizar espacio 3D
const spaceProbeGroup = new THREE.Group();
spaceProbeGroup.visible = false;

const probeRingGeo = new THREE.RingGeometry(0.11, 0.135, 36);
const probeRingMat = new THREE.MeshBasicMaterial({
  color: 0x38bdf8,
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.9
});
spaceProbeGroup.add(new THREE.Mesh(probeRingGeo, probeRingMat));

const probeFrameGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(0.45, 0.45));
const probeFrameMat = new THREE.LineBasicMaterial({
  color: 0x4ade80,
  transparent: true,
  opacity: 0.75
});
spaceProbeGroup.add(new THREE.LineSegments(probeFrameGeo, probeFrameMat));

const probeAxes = new THREE.AxesHelper(0.18);
spaceProbeGroup.add(probeAxes);
scene.add(spaceProbeGroup);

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
  if (aspect >= 1) {
    artMesh.geometry = new THREE.PlaneGeometry(1.2, 1.2 / aspect);
  } else {
    artMesh.geometry = new THREE.PlaneGeometry(1.2 * aspect, 1.2);
  }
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

function placeArt(pos, quat) {
  anchorGroup.matrix.identity();
  artGroup.position.copy(pos);
  artGroup.quaternion.copy(quat);
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(0, 0, 0);
  artGroup.visible = true;
  spaceProbeGroup.visible = false;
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

function placeArtInFrontOfCamera(distance = 1.6) {
  if (state.mode !== "xr" || state.locked) return;
  const xrCam = renderer.xr.getCamera(camera);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  xrCam.getWorldPosition(pos);
  xrCam.getWorldQuaternion(quat);
  pos.add(new THREE.Vector3(0, 0, -distance).applyQuaternion(quat));
  placeArt(pos, quat);
  setStatus("Boceto colocado en el espacio 3D. Ajusta y pulsa Fijar.");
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

function updateSpaceProbe(distance = 1.4) {
  if (state.locked || state.xrPlaced || reticle.visible) {
    spaceProbeGroup.visible = false;
    return;
  }
  const xrCam = renderer.xr.getCamera(camera);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  xrCam.getWorldPosition(pos);
  xrCam.getWorldQuaternion(quat);
  pos.add(new THREE.Vector3(0, 0, -distance).applyQuaternion(quat));
  spaceProbeGroup.position.copy(pos);
  spaceProbeGroup.quaternion.copy(quat);
  spaceProbeGroup.visible = true;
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
        .catch(() => setStatus("Colocado en 3D; ajusta y pulsa Fijar."));
    } else {
      setStatus("Colocado en 3D; ajusta y pulsa Fijar.");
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
    requiredFeatures: ["hit-test"],
    optionalFeatures: ["anchors", "dom-overlay"],
    domOverlay: { root: document.body }
  });
  renderer.xr.setReferenceSpaceType("local");
  await renderer.xr.setSession(session);
  state.localRefSpace = await session.requestReferenceSpace("local");
  session.addEventListener("select", () => {
    if (state.mode !== "xr" || state.locked) return;
    if (reticle.visible) placeArtAtReticle();
    else if (!state.xrPlaced) placeArtInFrontOfCamera(1.6);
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
  setStatus("Espacio 3D activo: mueve para buscar aro verde o toca la pantalla / «📍 Frente».", "xr-start");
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
  spaceProbeGroup.visible = false;
  artGroup.visible = false;
  el.startScreen.classList.remove("hidden");
  el.controls.classList.add("hidden");
  setStatus("Sesión AR finalizada.");
});

el.controls.addEventListener("beforexrselect", (e) => e.preventDefault());

renderer.setAnimationLoop((timestamp, frame) => {
  if (state.mode === "xr" && frame && renderer.xr.isPresenting) {
    const session = renderer.xr.getSession();
    const refSpace = state.localRefSpace || renderer.xr.getReferenceSpace();

    if (!state.hitTestRequested) {
      state.hitTestRequested = true;
      session.requestReferenceSpace("viewer")
        .then((viewerSpace) => session.requestHitTestSource({ space: viewerSpace }))
        .then((source) => { state.hitTestSource = source; })
        .catch(() => {
          setStatus("Sin hit-test en este dispositivo; usa el indicador 3D o «📍 Frente».", "no-hit");
        });
    }

    let foundSurface = false;
    if (state.hitTestSource && refSpace) {
      const hits = frame.getHitTestResults(state.hitTestSource);
      const pose = hits.length ? hits[0].getPose(refSpace) : null;
      if (pose) {
        foundSurface = true;
        reticle.visible = !state.locked;
        reticle.matrix.fromArray(pose.transform.matrix);
        if (!state.xrPlaced) {
          setStatus("Superficie detectada (aro verde). Toca la pantalla para colocar.", "surface-found");
        }
      } else {
        reticle.visible = false;
      }
    } else {
      reticle.visible = false;
    }

    if (!foundSurface && !state.xrPlaced && !state.locked) {
      updateSpaceProbe(1.4);
      setStatus("Indicador espacial 3D activo: toca la pantalla o «📍 Frente» para colocar.", "probe-active");
    } else {
      spaceProbeGroup.visible = false;
    }

    if (refSpace) updateAnchor(frame, refSpace);
  } else {
    spaceProbeGroup.visible = false;
  }
  renderer.render(scene, camera);
});

el.btnPlaceFront.addEventListener("click", () => {
  if (state.mode === "xr") {
    state.locked = false;
    el.btnLock.textContent = "🔓 Ajustar";
    el.btnLock.classList.remove("active");
    placeArtInFrontOfCamera(1.6);
  } else {
    state.camX = 0;
    state.camY = 0;
    state.camScale = 1;
    state.camRot = 0;
    updateFallbackTransform();
    setStatus("Boceto centrado frente a la cámara.");
  }
});

async function startCameraFallback() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("Este navegador no permite acceso a la cámara. Abre el enlace en Safari o Chrome con HTTPS.");
    return;
  }

  try {
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false
      });
    } catch (_) {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false
      });
    }

    el.video.setAttribute("playsinline", "");
    el.video.setAttribute("webkit-playsinline", "");
    el.video.muted = true;
    el.video.srcObject = stream;
    await el.video.play();

    state.mode = "camera";
    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.hudFallback.classList.remove("hidden");
    el.xrContainer.classList.add("hidden");
    el.modeBadge.textContent = isIOS ? "Calco iPhone" : "Calco Rápido";
    updateFallbackTransform();
    setStatus("Arrastra con 1 dedo o pellizca con 2 dedos para encuadrar en tu muro.");
  } catch (err) {
    setStatus("Permite el acceso a la cámara en Ajustes > Safari/Navegador y verifica que uses HTTPS.");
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

el.btnStartXr.addEventListener("click", async () => {
  if (isIOS) {
    setStatus("En iPhone usa «Modo Calco Rápido» (Safari no soporta WebXR inmersivo; usa la cámara en vivo).");
    return;
  }
  if (!navigator.xr || !navigator.xr.isSessionSupported) {
    setStatus("Tu navegador no soporta WebXR. Usa «Modo Calco Rápido».");
    return;
  }
  const supported = await navigator.xr.isSessionSupported("immersive-ar");
  if (!supported) {
    setStatus("AR Espacial no disponible aquí (requiere Android + ARCore). Prueba «Modo Calco Rápido».");
    return;
  }
  try {
    await startXRSession();
    state.mode = "xr";
    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.modeBadge.textContent = "AR Espacial 3D";
  } catch (err) {
    state.mode = null;
    setStatus("No se pudo iniciar AR: " + (err && err.message ? err.message : err));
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
  if (state.mode === "xr" && artGroup.visible) artGroup.scale.multiplyScalar(1.1);
  if (state.mode === "camera") { state.camScale *= 1.1; updateFallbackTransform(); }
});

document.getElementById("btn-smaller").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "xr" && artGroup.visible) artGroup.scale.multiplyScalar(0.9);
  if (state.mode === "camera") { state.camScale *= 0.9; updateFallbackTransform(); }
});

document.getElementById("btn-rot-l").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "xr" && artGroup.visible) artMesh.rotation.z += Math.PI / 36;
  if (state.mode === "camera") { state.camRot -= 5; updateFallbackTransform(); }
});

document.getElementById("btn-rot-r").addEventListener("click", () => {
  if (state.locked) return;
  if (state.mode === "xr" && artGroup.visible) artMesh.rotation.z -= Math.PI / 36;
  if (state.mode === "camera") { state.camRot += 5; updateFallbackTransform(); }
});

function nudge(dx, dy) {
  if (state.locked) return;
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
  spaceProbeGroup.visible = false;
  setStatus(state.locked ? "Posición bloqueada." : "Modo ajuste activo.");
});

document.getElementById("btn-reset").addEventListener("click", () => {
  state.locked = false;
  state.lastStatusKey = "";
  el.btnLock.textContent = "🔓 Ajustar";
  el.btnLock.classList.remove("active");

  if (state.mode === "xr") {
    artGroup.visible = false;
    state.xrPlaced = false;
    clearAnchor();
    setStatus("Indicador espacial 3D listo: toca la pantalla o «📍 Frente».", "reset-xr");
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
});
