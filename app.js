import * as THREE from "three";
import { ARButton } from "three/addons/webxr/ARButton.js";

const state = {
  mode: null, // "xr" | "camera"
  locked: false,
  opacity: 0.6,
  inverted: false,
  // Estado para modo cámara (2D)
  camX: 0,
  camY: 0,
  camScale: 1,
  camRot: 0,
  // Estado para modo WebXR (3D)
  xrPlaced: false,
  hitTestSource: null,
  hitTestRequested: false,
  localRefSpace: null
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
  btnInvert: document.getElementById("btn-invert")
};

function setStatus(msg) {
  el.status.textContent = msg;
}

// ==========================================
// 1. CONFIGURACIÓN THREE.JS & WEBXR
// ==========================================
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
el.xrContainer.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 1.5));

// Retículo de detección de superficie
const reticleGeo = new THREE.RingGeometry(0.055, 0.075, 36);
reticleGeo.rotateX(-Math.PI / 2);
const reticle = new THREE.Mesh(
  reticleGeo,
  new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// Grupo y plano del boceto 3D
const artGroup = new THREE.Group();
artGroup.visible = false;
scene.add(artGroup);

const textureLoader = new THREE.TextureLoader();
const artMaterial = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: state.opacity,
  side: THREE.DoubleSide,
  depthWrite: false
});

const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), artMaterial);
// Orientar plano paralelo a la superficie detectada por el retículo
artMesh.rotation.x = -Math.PI / 2;
artGroup.add(artMesh);

function applyTextureAspect(tex) {
  tex.colorSpace = THREE.SRGBColorSpace;
  artMaterial.map = tex;
  artMaterial.needsUpdate = true;

  if (tex.image && tex.image.width && tex.image.height) {
    const aspect = tex.image.width / tex.image.height;
    artMesh.geometry.dispose();
    if (aspect >= 1) {
      artMesh.geometry = new THREE.PlaneGeometry(1, 1 / aspect);
    } else {
      artMesh.geometry = new THREE.PlaneGeometry(aspect, 1);
    }
  }
}

textureLoader.load("boceto.png", applyTextureAspect);

// Botón nativo de Three.js (oculto, disparado por nuestro botón)
const hiddenArBtn = ARButton.createButton(renderer, {
  requiredFeatures: ["hit-test"],
  optionalFeatures: ["dom-overlay"],
  domOverlay: { root: document.body }
});
hiddenArBtn.style.display = "none";
document.body.appendChild(hiddenArBtn);

renderer.xr.addEventListener("sessionstart", async () => {
  const session = renderer.xr.getSession();
  state.localRefSpace = await session.requestReferenceSpace("local");
  state.hitTestRequested = false;
  state.xrPlaced = false;
  setStatus("Mueve el teléfono lentamente frente a la pared (con buena luz) hasta ver el aro verde.");
});

renderer.xr.addEventListener("sessionend", () => {
  if (state.hitTestSource) {
    state.hitTestSource.cancel();
    state.hitTestSource = null;
  }
  state.hitTestRequested = false;
  reticle.visible = false;
  artGroup.visible = false;
  el.startScreen.classList.remove("hidden");
  el.controls.classList.add("hidden");
  setStatus("Sesión AR finalizada.");
});

renderer.setAnimationLoop((timestamp, frame) => {
  if (state.mode === "xr" && frame && renderer.xr.isPresenting) {
    const session = renderer.xr.getSession();

    if (!state.hitTestRequested) {
      state.hitTestRequested = true;
      session.requestReferenceSpace("viewer")
        .then((viewerSpace) => session.requestHitTestSource({ space: viewerSpace }))
        .then((source) => { state.hitTestSource = source; })
        .catch(() => setStatus("Error al iniciar hit-test en este navegador."));
    }

    if (state.hitTestSource && state.localRefSpace) {
      const hits = frame.getHitTestResults(state.hitTestSource);
      if (hits.length > 0) {
        const pose = hits[0].getPose(state.localRefSpace);
        if (pose) {
          reticle.visible = !state.locked;
          reticle.matrix.fromArray(pose.transform.matrix);
          if (!state.xrPlaced) {
            setStatus("Superficie detectada. Toca la pantalla para fijar el boceto.");
          }
        }
      } else {
        reticle.visible = false;
      }
    }
  }
  renderer.render(scene, camera);
});

// Colocar boceto en 3D al tocar la pantalla
renderer.domElement.addEventListener("click", () => {
  if (state.mode !== "xr" || state.locked || !reticle.visible) return;

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  reticle.matrix.decompose(pos, quat, scl);

  // Elevar 3mm sobre la normal de la superficie para evitar parpadeo (z-fighting)
  const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
  pos.addScaledVector(normal, 0.003);

  artGroup.position.copy(pos);
  artGroup.quaternion.copy(quat);
  artGroup.scale.set(1, 1, 1);
  artMesh.position.set(0, 0, 0);
  artMesh.rotation.set(-Math.PI / 2, 0, 0);
  artGroup.visible = true;
  state.xrPlaced = true;

  setStatus("Boceto anclado en 3D. Ajusta escala, posición o pulsa Fijar.");
});

// ==========================================
// 2. MODO CALCO RÁPIDO (CÁMARA 2D UNIVERSAL)
// ==========================================
async function startCameraFallback() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    el.video.srcObject = stream;
    await el.video.play();

    state.mode = "camera";
    el.startScreen.classList.add("hidden");
    el.controls.classList.remove("hidden");
    el.hudFallback.classList.remove("hidden");
    el.xrContainer.classList.add("hidden");
    el.modeBadge.textContent = "Calco Rápido";
    updateFallbackTransform();
    setStatus("Arrastra con 1 dedo o pellizca con 2 dedos para encuadrar en tu muro.");
  } catch (err) {
    setStatus("No se pudo acceder a la cámara. Revisa los permisos del navegador y usa HTTPS.");
  }
}

function updateFallbackTransform() {
  el.sketchImg.style.transform = `translate(${state.camX}px, ${state.camY}px) scale(${state.camScale}) rotate(${state.camRot}deg)`;
  el.sketchImg.style.opacity = state.opacity;
  el.sketchImg.style.filter = state.inverted ? "invert(1)" : "none";
}

// Gestos táctiles (arrastrar + pellizco para escalar/rotar) en modo cámara
let activePointers = new Map();
let prevPinchDist = null;
let prevPinchAngle = null;
let lastSinglePos = null;

el.hudFallback.addEventListener("pointerdown", (e) => {
  if (state.locked) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (activePointers.size === 1) {
    lastSinglePos = { x: e.clientX, y: e.clientY };
  } else if (activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    prevPinchAngle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  }
});

el.hudFallback.addEventListener("pointermove", (e) => {
  if (state.locked || !activePointers.has(e.pointerId)) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 1 && lastSinglePos) {
    state.camX += e.clientX - lastSinglePos.x;
    state.camY += e.clientY - lastSinglePos.y;
    lastSinglePos = { x: e.clientX, y: e.clientY };
    updateFallbackTransform();
  } else if (activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);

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
});

function clearPointer(e) {
  activePointers.delete(e.pointerId);
  if (activePointers.size < 2) {
    prevPinchDist = null;
    prevPinchAngle = null;
  }
  if (activePointers.size === 1) {
    const remaining = Array.from(activePointers.values())[0];
    lastSinglePos = { x: remaining.x, y: remaining.y };
  } else {
    lastSinglePos = null;
  }
}

el.hudFallback.addEventListener("pointerup", clearPointer);
el.hudFallback.addEventListener("pointercancel", clearPointer);

// ==========================================
// 3. CONTROLES DE INTERFAZ UNIFICADOS
// ==========================================
document.getElementById("btn-start-xr").addEventListener("click", async () => {
  if (!navigator.xr || !navigator.xr.isSessionSupported) {
    setStatus("Tu navegador no soporta WebXR. Usa «Modo Calco Rápido».");
    return;
  }
  const supported = await navigator.xr.isSessionSupported("immersive-ar");
  if (!supported) {
    setStatus("AR Espacial no disponible aquí (requiere Android + ARCore). Prueba «Modo Calco Rápido».");
    return;
  }
  state.mode = "xr";
  el.startScreen.classList.add("hidden");
  el.controls.classList.remove("hidden");
  el.modeBadge.textContent = "AR Espacial 3D";
  hiddenArBtn.click();
});

document.getElementById("btn-start-cam").addEventListener("click", startCameraFallback);

document.getElementById("btn-load").addEventListener("click", () => el.fileInput.click());

el.fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  el.sketchImg.src = url;
  textureLoader.load(url, (tex) => {
    applyTextureAspect(tex);
    setStatus(`Dibujo cargado: ${file.name}`);
  });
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
    artMesh.position.x += dx * 0.03;
    artMesh.position.z -= dy * 0.03;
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
  setStatus(state.locked ? "Posición bloqueada." : "Modo ajuste activo.");
});

document.getElementById("btn-reset").addEventListener("click", () => {
  state.locked = false;
  el.btnLock.textContent = "🔓 Ajustar";
  el.btnLock.classList.remove("active");

  if (state.mode === "xr") {
    artGroup.visible = false;
    state.xrPlaced = false;
    setStatus("Apunta a la pared y toca para volver a colocar el boceto.");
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
