MURAL AR — PROTOTIPO
======================

1) Pon index.html y boceto.png en un hosting HTTPS.
2) Abre la dirección desde un Android compatible con ARCore y Chrome.
3) Pulsa Iniciar AR.
4) Mueve el teléfono lentamente hasta que detecte una pared.
5) Toca la pared en la pantalla.
6) Carga tu dibujo con "Cargar dibujo".
7) Ajusta tamaño, posición y opacidad.
8) Pulsa "Fijado" para bloquear el ajuste.

IMPORTANTE
----------
Este prototipo usa WebXR hit-test. No todos los teléfonos/navegadores soportan
WebXR inmersivo. Para producción conviene convertirlo después en app Android
nativa con ARCore/Unity o implementar una ruta alternativa para iPhone.

Para probar localmente desde un PC:
- usa un servidor HTTPS; WebXR normalmente requiere contexto seguro.
- la forma más fácil para empezar es subir estos dos archivos a un hosting HTTPS.

El dibujo se carga como PNG/JPG/WebP. El archivo boceto.png incluido es solo
un marcador de prueba: reemplázalo por tu dibujo.
