import * as THREE from "three";
import { ARButton } from "three/addons/webxr/ARButton.js";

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
  btnInvert: document.getElementById("btn-invert"),
  btnStartXr: document.getElementById("btn-start-xr"),
  btnStartCam: document.getElementById("btn-start-cam")
};

function setStatus(msg) {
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

const reticleGeo = new THREE.RingGeometry(0.055, 0.075, 36);
reticleGeo.rotateX(-Math.PI / 2);
const reticle = new THREE.Mesh(
  reticleGeo,
  new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

const artGroup = new THREE.Group();
artGroup.visible = false;
scene.add(artGroup);

const artMaterial = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: state.opacity,
  side: THREE.DoubleSide,
  depthWrite: false
});

const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), artMaterial);
artMesh.rotation.x = -Math.PI / 2;
artGroup.add(artMesh);

function createResizedCanvasFromImage(imgElement, maxDim = 2048) {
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
    artMesh.geometry = new THREE.PlaneGeometry(1, 1 / aspect);
  } else {
    artMesh.geometry = new THREE.PlaneGeometry(aspect, 1);
  }
}

function loadImageUniversal(sourceUrl, label = "boceto") {
  const tempImg = new Image();
  tempImg.crossOrigin = "anonymous";

  tempImg.onload = () => {
    try {
      const { canvas, width, height } = createResizedCanvasFromImage(tempImg, 2048);
      el.sketchImg.src = canvas.toDataURL("image/png");
      updateFallbackTransform();
      applyCanvasTo3D(canvas, width, height);
      setStatus(`Dibujo cargado: ${label}`);
    } catch (err) {
      setStatus(`No se pudo procesar la imagen (${label}). Prueba otro archivo.`);
    }
  };

  tempImg.onerror = () => {
    if (sourceUrl === "boceto.png") {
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
      setStatus("Boceto inicial listo. Pulsa «Cargar dibujo» para subir el tuyo.");
    } else {
      setStatus(`Error al abrir "${label}". Usa formato PNG o JPG.`);
    }
  };

  tempImg.src = sourceUrl;
}

loadImageUniversal("boceto.png", "boceto.png");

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

renderer.domElement.addEventListener("click", () => {
  if (state.mode !== "xr" || state.locked || !reticle.visible) return;

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  reticle.matrix.decompose(pos, quat, scl);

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
  state.mode = "xr";
  el.startScreen.classList.add("hidden");
  el.controls.classList.remove("hidden");
  el.modeBadge.textContent = "AR Espacial 3D";
  hiddenArBtn.click();
});

el.btnStartCam.addEventListener("click", startCameraFallback);

document.getElementById("btn-load").addEventListener("click", () => {
  el.fileInput.click();
});

el.fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  setStatus(`Cargando ${file.name}...`);
  const reader = new FileReader();
  reader.onload = (ev) => {
    if (ev.target?.result) {
      loadImageUniversal(ev.target.result, file.name);
    }
  };
  reader.onerror = () => {
    setStatus(`No se pudo leer el archivo ${file.name}.`);
  };
  reader.readAsDataURL(file);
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
