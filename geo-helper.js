// geo-helper.js - Módulo reutilizable de geolocalización en Vanilla JS
// Módulo 3 (parte 2): GPS y geocerca de la visita (RN-01 y RN-02)

// RN-02: solo se valida la geocerca con una lectura de precisión <= 50 m
const PRECISION_MAXIMA_METROS = 50;
// RN-02: más de 150 m entre el preventista y la tienda marca la visita como fuera_rango
const RADIO_GEOCERCA_METROS = 150;

function traducirErrorGeolocalizacion(error) {
  switch (error.code) {
    case 1: // error.PERMISSION_DENIED
      return 'Permiso de ubicación denegado. Puedes ingresar tu zona manualmente.';
    case 2: // error.POSITION_UNAVAILABLE
      return 'No fue posible determinar tu ubicación (señal GPS o Wi-Fi no disponible).';
    case 3: // error.TIMEOUT
      return 'Se agotó el tiempo de espera intentando obtener las coordenadas.';
    default:
      return 'Ocurrió un error inesperado al consultar la ubicación.';
  }
}

function obtenerUbicacionActual(opcionesPersonalizadas) {
  const opciones = Object.assign(
    {
      enableHighAccuracy: true,
      timeout: 8000,
      // 0: siempre una lectura nueva. Una lectura guardada podría venir de la tienda anterior
      maximumAge: 0
    },
    opcionesPersonalizadas
  );

  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('Este navegador no soporta la API de Geolocalización.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (posicion) => {
        resolve({
          latitud: posicion.coords.latitude,
          longitud: posicion.coords.longitude,
          precisionMetros: Math.round(posicion.coords.accuracy),
          timestamp: posicion.timestamp
        });
      },
      (error) => {
        reject(new Error(traducirErrorGeolocalizacion(error)));
      },
      opciones
    );
  });
}

function consultarEstadoPermisoGeo() {
  if (!('permissions' in navigator)) {
    return Promise.resolve('prompt');
  }

  return navigator.permissions.query({ name: 'geolocation' })
    .then((resultado) => resultado.state) // 'granted', 'denied' o 'prompt'
    .catch(() => 'prompt');
}

// Distancia en metros entre dos coordenadas (fórmula de Haversine, radio terrestre de 6,371 km)
function calcularDistanciaMetros(lat1, lng1, lat2, lng2) {
  const radioTierra = 6371000;
  const aRadianes = (grados) => grados * Math.PI / 180;

  const deltaLat = aRadianes(lat2 - lat1);
  const deltaLng = aRadianes(lng2 - lng1);

  const a = Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
    Math.cos(aRadianes(lat1)) * Math.cos(aRadianes(lat2)) *
    Math.sin(deltaLng / 2) * Math.sin(deltaLng / 2);

  return Math.round(radioTierra * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// RN-02: compara la ubicación del preventista con latitudRef / longitudRef de la tienda
function validarGeocerca(ubicacion, tienda) {
  // Se pregunta "¿cumple?" y no "¿falla?": si el dato falta (NaN) la lectura no se acepta
  if (!(ubicacion.precisionMetros <= PRECISION_MAXIMA_METROS)) {
    // Lectura imprecisa: no sirve como evidencia, se trata como falla de GPS (Plan B, RN-01)
    return { precisionSuficiente: false, distanciaMetros: null, validacionGeocerca: null };
  }

  const distanciaMetros = calcularDistanciaMetros(
    ubicacion.latitud, ubicacion.longitud,
    tienda.latitudRef, tienda.longitudRef
  );

  return {
    precisionSuficiente: true,
    distanciaMetros: distanciaMetros,
    // Si la tienda no trae coordenadas la distancia es NaN y la visita queda fuera_rango (exige motivo)
    validacionGeocerca: distanciaMetros <= RADIO_GEOCERCA_METROS ? 'en_sitio' : 'fuera_rango'
  };
}
