// camera-helper.js - Módulo reutilizable de cámara en Vanilla JS
// Módulo 3 (parte 2): evidencia fotográfica del anaquel (RN-05 y RN-06)

// RN-06: la foto se reduce a 800 px de ancho como máximo y se exporta en JPEG con calidad 0.7
const ANCHO_MAXIMO_FOTO = 800;
const CALIDAD_JPEG = 0.7;

let streamActual = null;
let modoCamaraActual = 'environment'; // 'environment' = trasera | 'user' = frontal
// Cuenta las solicitudes de cámara: si se apaga o se pide otra mientras una sigue abriendo, la anterior se descarta
let solicitudCamara = 0;

// Libera el sensor: en móviles no se puede abrir otra cámara mientras una sigue transmitiendo
function detenerCamaraActiva() {
  solicitudCamara++;
  if (streamActual) {
    streamActual.getTracks().forEach((track) => {
      track.stop();
    });
    streamActual = null;
  }
}

function traducirErrorCamara(error) {
  if (error.name === 'NotAllowedError') {
    return 'Permiso denegado. Habilita el acceso a la cámara en los ajustes de tu navegador.';
  }
  if (error.name === 'NotFoundError') {
    return 'No se detectó el sensor de cámara solicitado en este dispositivo.';
  }
  return `Error al acceder al hardware: ${error.message}`;
}

function iniciarCamara(modo, visorVideo) {
  detenerCamaraActiva();
  const solicitud = solicitudCamara;

  if (!('mediaDevices' in navigator) || !navigator.mediaDevices.getUserMedia) {
    return Promise.reject(new Error('Este navegador no soporta el acceso a la cámara.'));
  }

  const restricciones = {
    video: { facingMode: modo },
    audio: false
  };

  return navigator.mediaDevices.getUserMedia(restricciones)
    .then(
      (stream) => {
        if (solicitud !== solicitudCamara) {
          // Llegó tarde: la cámara se apagó o se pidió otra. Se libera para no dejar el sensor encendido
          stream.getTracks().forEach((track) => {
            track.stop();
          });
          throw new Error('La cámara se apagó antes de encender.');
        }

        streamActual = stream;
        modoCamaraActual = modo;
        visorVideo.srcObject = stream;
        return stream;
      },
      (error) => {
        throw new Error(traducirErrorCamara(error));
      }
    );
}

// Invierte trasera / frontal; iniciarCamara() detiene primero los tracks activos
function alternarCamara(visorVideo) {
  const nuevoModo = modoCamaraActual === 'environment' ? 'user' : 'environment';
  return iniciarCamara(nuevoModo, visorVideo);
}

function apagarCamara(visorVideo) {
  detenerCamaraActiva();
  visorVideo.srcObject = null;
}

// RN-06: dibuja el cuadro actual del video en el <canvas> oculto y lo exporta comprimido
function capturarFotoComprimida(visorVideo, canvasOculto) {
  return new Promise((resolve, reject) => {
    if (!streamActual || !visorVideo.videoWidth) {
      reject(new Error('La cámara no está encendida.'));
      return;
    }

    const ancho = Math.min(visorVideo.videoWidth, ANCHO_MAXIMO_FOTO);
    const alto = Math.round(visorVideo.videoHeight * ancho / visorVideo.videoWidth);

    canvasOculto.width = ancho;
    canvasOculto.height = alto;
    canvasOculto.getContext('2d').drawImage(visorVideo, 0, 0, ancho, alto);

    resolve(canvasOculto.toDataURL('image/jpeg', CALIDAD_JPEG));
  });
}
