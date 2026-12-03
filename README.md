# 🎨 Mural AR Studio

Aplicación web progresiva (PWA) para proyectar, escalar y calcar bocetos sobre muros usando la cámara del teléfono.

## Archivos incluidos
- `index.html`: Estructura principal e interfaz móvil.
- `styles.css`: Estilos responsivos con soporte para áreas seguras en móvil.
- `app.js`: Motor dual con **AR Espacial 3D (WebXR + Three.js)** y **Modo Calco Rápido (cámara en vivo con gestos táctiles)**.
- `manifest.json`: Configuración para instalar como app en pantalla de inicio.
- `boceto.png`: Imagen inicial de muestra (reemplázala o carga tus propios archivos desde el botón **Cargar dibujo**).

## Cómo ejecutarlo correctamente

⚠️ **Importante:** Los navegadores bloquean la cámara y WebXR si abres `index.html` directamente con doble clic (`file://`). Debes servirlo por **HTTPS** o `localhost`.

### Opción 1: Subirlo gratis a Internet (recomendado para probar en el celular)
1. Sube toda la carpeta a **Netlify Drop** (`app.netlify.com/drop`), **Vercel** o **GitHub Pages**.
2. Abre el enlace HTTPS generado desde tu teléfono.

### Opción 2: Probar en tu PC en red local
Si tienes Python instalado, abre una terminal dentro de esta carpeta y ejecuta:
```bash
python -m http.server 8080
```
Luego abre `http://localhost:8080` (para usarlo en el celular desde la red local necesitarás un túnel HTTPS como `ngrok` o `cloudflared`).

## Modos de uso
1. **Iniciar AR Espacial (WebXR):** Ancla el dibujo en el espacio 3D sobre la pared. Requiere **Android con ARCore y Google Chrome**, además de una pared con algo de textura o iluminación para que el sensor detecte el plano.
2. **Modo Calco Rápido (Cámara):** Funciona en **cualquier teléfono (iPhone o Android)**. Superpone el boceto sobre la cámara en vivo permitiendo moverlo con un dedo, escalarlo y rotarlo pellizcando con dos dedos, e invertir colores si pintas sobre fondo oscuro.
