const URL_API = 'https://tu-antojo-ruta-api.duckdns.org/api';
const ENDPOINT_VISITAS = `${URL_API}/visitas`;

let eventoInstalacionDiferido = null;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  eventoInstalacionDiferido = event;
  document.getElementById('btn-instalar').hidden = false;
});

document.getElementById('btn-instalar').addEventListener('click', () => {
  if (!eventoInstalacionDiferido) {
    return;
  }

  eventoInstalacionDiferido.prompt();

  eventoInstalacionDiferido.userChoice
    .then((resultado) => {
      if (resultado.outcome === 'accepted') {
        document.getElementById('btn-instalar').hidden = true;
      }
    })
    .finally(() => {
      eventoInstalacionDiferido = null;
    });
});

window.addEventListener('appinstalled', () => {
  document.getElementById('btn-instalar').hidden = true;
});

function esIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function estaInstalada() {
  return window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
}

if (esIos() && !estaInstalada()) {
  document.getElementById('aviso-ios').hidden = false;
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then((registro) => {
        console.log('Service Worker registrado, scope:', registro.scope);
      })
      .catch((error) => {
        console.error('Falló el registro del Service Worker:', error);
      });
  });
}

// ===== Modulo 3 parte 2: Camara y GPS =====
// Interfaz, pre-permiso y consumo de geo-helper.js y camera-helper.js.
// Va dentro de una funcion autoejecutable para que sus variables no choquen con las de otros modulos en app.js.
(function () {
  let tiendasActivas = [];
  let registroVisitaActual = null; // RN-01: evidencia de presencia (GPS o Plan B manual)
  let fotoEvidenciaActual = null;  // RN-05 / RN-06: foto JPEG comprimida en base64
  let intentoUbicacion = 0;        // Descarta lecturas de GPS que llegan tarde (cambio de tienda o nueva visita)

  // Inicio de visita
  const selectTienda = document.getElementById('select-tienda');
  const btnAdjuntarUbicacion = document.getElementById('btn-adjuntar-ubicacion');
  const btnConfirmarUbicacion = document.getElementById('btn-confirmar-ubicacion');
  const mensajeGeo = document.getElementById('mensaje-geo');
  const avisoPermisoGeo = document.getElementById('aviso-permiso-geo');
  const resultadoGeo = document.getElementById('resultado-geo');
  const planBGeo = document.getElementById('plan-b-geo');
  const instruccionPermisoGeo = document.getElementById('instruccion-permiso-geo');
  const formPlanB = document.getElementById('form-plan-b');
  const selectJustificacion = document.getElementById('select-justificacion');
  const inputCodigoTienda = document.getElementById('input-codigo-tienda');

  // Anaquel
  const selectEstadoExhibidor = document.getElementById('select-estado-exhibidor');
  const avisoFotoObligatoria = document.getElementById('aviso-foto-obligatoria');
  const inputComentarios = document.getElementById('input-comentarios');
  const checkMantenimiento = document.getElementById('check-mantenimiento');
  const avisoPermisoCamara = document.getElementById('aviso-permiso-camara');
  const visorVideo = document.getElementById('video-camara');
  const canvasCaptura = document.getElementById('canvas-captura');
  const fotoEvidencia = document.getElementById('foto-evidencia');
  const mensajeCamara = document.getElementById('mensaje-camara');

  function mostrarMensajeGeo(mensaje) {
    mensajeGeo.textContent = mensaje;
  }

  function mostrarMensajeCamara(mensaje) {
    mensajeCamara.textContent = mensaje;
  }

  // Llena el selector con las tiendas activas del catálogo local (IndexedDB, Módulo 2)
  function cargarTiendasModulo3() {
    return DBHelper.obtenerCatalogo('establecimientos')
      .then((tiendas) => {
        tiendasActivas = tiendas.filter((tienda) => tienda.activo === true);

        selectTienda.length = 1;
        selectTienda.options[0].textContent = tiendasActivas.length === 0
          ? 'Sin tiendas en el catálogo local'
          : 'Selecciona una tienda';

        tiendasActivas.forEach((tienda) => {
          const opcion = document.createElement('option');
          opcion.value = String(tienda.idTienda);
          opcion.textContent = tienda.nombreTienda;
          selectTienda.appendChild(opcion);
        });
      })
      .catch((error) => {
        console.error('[Modulo 3] No se pudo leer el catálogo de tiendas:', error);
        mostrarMensajeGeo('No se pudo leer el catálogo de tiendas guardado en el dispositivo.');
      });
  }

  // RN-01: el código del Plan B debe existir en el catálogo y estar activo
  function buscarTiendaActiva(codigo) {
    return tiendasActivas.find((tienda) => String(tienda.idTienda) === codigo) || null;
  }

  function tiendaSeleccionada() {
    return buscarTiendaActiva(selectTienda.value);
  }

  function reiniciarUbicacion() {
    intentoUbicacion++;
    registroVisitaActual = null;
    avisoPermisoGeo.hidden = true;
    resultadoGeo.hidden = true;
    planBGeo.hidden = true;
    instruccionPermisoGeo.hidden = true;
  }

  function habilitarPlanB() {
    planBGeo.hidden = false;
  }

  // Pinta las coordenadas y clasifica la calidad de la señal (Tema 6.3)
  function renderizarResultadoUbicacion(ubicacion) {
    document.getElementById('valor-latitud').textContent = ubicacion.latitud.toFixed(6);
    document.getElementById('valor-longitud').textContent = ubicacion.longitud.toFixed(6);
    document.getElementById('valor-precision').textContent = '± ' + ubicacion.precisionMetros + ' m';
    document.getElementById('valor-distancia').textContent = '-';
    document.getElementById('valor-geocerca').textContent = 'Sin validar';

    const badgePrecision = document.getElementById('badge-precision');
    if (ubicacion.precisionMetros < 30) {
      badgePrecision.textContent = 'Precisión GPS Alta';
      badgePrecision.className = 'badge precision-alta';
    } else {
      badgePrecision.textContent = 'Ubicación Aproximada (Wi-Fi / IP)';
      badgePrecision.className = 'badge precision-aproximada';
    }

    resultadoGeo.hidden = false;
  }

  // Lectura real de la ubicación; el Plan B se activa ante cualquier fallo
  function procesarUbicacionVisita() {
    const tienda = tiendaSeleccionada();
    if (!tienda) {
      mostrarMensajeGeo('Selecciona la tienda antes de adjuntar tu ubicación.');
      return Promise.resolve();
    }

    avisoPermisoGeo.hidden = true;
    mostrarMensajeGeo('Obteniendo coordenadas...');
    const intento = intentoUbicacion;

    return obtenerUbicacionActual()
      .then((ubicacion) => {
        if (intento !== intentoUbicacion) {
          return; // La tienda o la visita cambiaron mientras se esperaba al GPS
        }

        renderizarResultadoUbicacion(ubicacion);
        const geocerca = validarGeocerca(ubicacion, tienda);

        if (!geocerca.precisionSuficiente) {
          // RN-02: sin precisión <= 50 m no se puede validar la geocerca
          mostrarMensajeGeo('Precisión insuficiente (± ' + ubicacion.precisionMetros +
            ' m). Se requieren 50 m o menos: vuelve a intentarlo o usa el Plan B.');
          habilitarPlanB();
          return;
        }

        document.getElementById('valor-distancia').textContent = Number.isFinite(geocerca.distanciaMetros)
          ? geocerca.distanciaMetros + ' m'
          : 'Sin coordenadas registradas de la tienda';
        document.getElementById('valor-geocerca').textContent = geocerca.validacionGeocerca;

        registroVisitaActual = {
          idVisita: DBHelper.generarFolio(),
          idTienda: tienda.idTienda,
          coordenadas: {
            lat: ubicacion.latitud,
            lng: ubicacion.longitud,
            precisionMetros: ubicacion.precisionMetros
          },
          validacionGeocerca: geocerca.validacionGeocerca
        };

        if (geocerca.validacionGeocerca === 'fuera_rango') {
          mostrarMensajeGeo('Visita fuera de rango (más de 150 m de la tienda). Escribe el motivo en Comentarios.');
        } else {
          mostrarMensajeGeo('Ubicación registrada: en sitio.');
        }
      })
      .catch((error) => {
        if (intento !== intentoUbicacion) {
          return;
        }

        console.warn('[Geo] Fallback activado:', error.message);
        mostrarMensajeGeo(error.message);

        // Solo el permiso denegado necesita la instrucción para reactivarlo
        instruccionPermisoGeo.hidden = error.message.indexOf('denegado') === -1;
        habilitarPlanB();
      });
  }

  // Paso 1: el usuario pide adjuntar su ubicación; se consulta el estado del permiso
  btnAdjuntarUbicacion.addEventListener('click', () => {
    reiniciarUbicacion();

    if (!tiendaSeleccionada()) {
      mostrarMensajeGeo('Selecciona la tienda antes de adjuntar tu ubicación.');
      return;
    }

    mostrarMensajeGeo('Consultando el estado del permiso...');
    const intento = intentoUbicacion;

    consultarEstadoPermisoGeo()
      .then((estado) => {
        if (intento !== intentoUbicacion) {
          return;
        }

        if (estado === 'granted') {
          // Ya hay permiso: lectura directa
          return procesarUbicacionVisita();
        }

        if (estado === 'denied') {
          // Bloqueado: no se puede reabrir el diálogo nativo
          mostrarMensajeGeo('El permiso de ubicación está bloqueado en este navegador.');
          instruccionPermisoGeo.hidden = false;
          habilitarPlanB();
          return;
        }

        // 'prompt': primero se explica el motivo y se espera un clic directo
        mostrarMensajeGeo('Revisa el aviso antes de compartir tu ubicación.');
        avisoPermisoGeo.hidden = false;
      });
  });

  // Paso 2: clic directo del usuario sobre la tarjeta de pre-permiso
  btnConfirmarUbicacion.addEventListener('click', () => {
    procesarUbicacionVisita();
  });

  // Si cambia la tienda, la ubicación registrada ya no corresponde
  selectTienda.addEventListener('change', () => {
    reiniciarUbicacion();
    mostrarMensajeGeo('Sin ubicación adjunta.');
  });

  // Plan B (RN-01): justificación seleccionada y código de tienda válido
  formPlanB.addEventListener('submit', (event) => {
    event.preventDefault();

    const justificacion = selectJustificacion.value;
    const tienda = buscarTiendaActiva(inputCodigoTienda.value.trim());

    if (!justificacion) {
      mostrarMensajeGeo('Selecciona la justificación del registro manual.');
      return;
    }

    if (!tienda) {
      mostrarMensajeGeo('El código de tienda no existe o la tienda no está activa.');
      return;
    }

    registroVisitaActual = {
      idVisita: DBHelper.generarFolio(),
      idTienda: tienda.idTienda,
      coordenadas: null,
      validacionGeocerca: 'manual',
      justificacionManual: justificacion
    };

    selectTienda.value = String(tienda.idTienda);
    mostrarMensajeGeo('Visita registrada en modo manual (Plan B): ' + tienda.nombreTienda + '.');
  });

  // RN-05: 'vacio' e 'invadido' exigen fotografía
  function requiereFotoObligatoria(estadoExhibidor) {
    return estadoExhibidor === 'vacio' || estadoExhibidor === 'invadido';
  }

  selectEstadoExhibidor.addEventListener('change', () => {
    avisoFotoObligatoria.hidden = !requiereFotoObligatoria(selectEstadoExhibidor.value);
  });

  // Si otra solicitud ya dejó la cámara encendida, un error tardío no debe ocultar el video
  function mostrarErrorCamara(error) {
    if (streamActual) {
      return;
    }
    visorVideo.hidden = true;
    mostrarMensajeCamara(error.message);
  }

  // Cámara, paso 1: solo se muestra el aviso explicativo
  document.getElementById('btn-preparar-camara').addEventListener('click', () => {
    avisoPermisoCamara.hidden = false;
  });

  // Cámara, paso 2: el usuario confirma y se enciende el sensor
  document.getElementById('btn-confirmar-permiso-camara').addEventListener('click', () => {
    avisoPermisoCamara.hidden = true;

    // La tarjeta promete la cámara trasera, así que siempre se enciende primero esa
    iniciarCamara('environment', visorVideo)
      .then(() => {
        visorVideo.hidden = false;
        mostrarMensajeCamara('Cámara activa (Trasera)');
      })
      .catch(mostrarErrorCamara);
  });

  // Alternar solo con la cámara encendida, para no saltarse el pre-permiso
  document.getElementById('btn-alternar-camara').addEventListener('click', () => {
    if (!streamActual) {
      mostrarMensajeCamara('Primero enciende la cámara.');
      return;
    }

    alternarCamara(visorVideo)
      .then(() => {
        mostrarMensajeCamara(`Cámara activa (${modoCamaraActual === 'environment' ? 'Trasera' : 'Frontal'})`);
      })
      .catch(mostrarErrorCamara);
  });

  // Apaga la cámara y libera el sensor (track.stop())
  document.getElementById('btn-apagar-camara').addEventListener('click', () => {
    apagarCamara(visorVideo);
    visorVideo.hidden = true;
    mostrarMensajeCamara('Cámara apagada.');
  });

  // RN-06: la foto sale del canvas oculto ya comprimida
  document.getElementById('btn-capturar-foto').addEventListener('click', () => {
    capturarFotoComprimida(visorVideo, canvasCaptura)
      .then((fotoBase64) => {
        fotoEvidenciaActual = fotoBase64;
        fotoEvidencia.src = fotoBase64;
        fotoEvidencia.hidden = false;
        mostrarMensajeCamara('Foto capturada.');
      })
      .catch((error) => {
        mostrarMensajeCamara(error.message);
      });
  });

  // Entrega los datos del Módulo 3 al cierre de la visita, solo si cumplen RN-01, RN-02 y RN-05
  function obtenerDatosVisitaModulo3() {
    return new Promise((resolve, reject) => {
      const estadoExhibidor = selectEstadoExhibidor.value;
      const comentarios = inputComentarios.value.trim();

      if (!registroVisitaActual) {
        reject(new Error('RN-01: Falta registrar la ubicación o el Plan B manual.'));
        return;
      }

      if (!estadoExhibidor) {
        reject(new Error('Selecciona el estado del exhibidor.'));
        return;
      }

      if (registroVisitaActual.validacionGeocerca === 'fuera_rango' && !comentarios) {
        reject(new Error('RN-02: La visita está fuera de rango, escribe el motivo en comentarios.'));
        return;
      }

      if (requiereFotoObligatoria(estadoExhibidor) && !fotoEvidenciaActual) {
        reject(new Error('RN-05: El exhibidor está vacío o invadido, captura la fotografía.'));
        return;
      }

      resolve({
        registroVisita: Object.assign({}, registroVisitaActual),
        observacionAnaquel: {
          estadoExhibidor: estadoExhibidor,
          comentarios: comentarios,
          evidenciaFotoBase64: fotoEvidenciaActual,
          requiereMantenimiento: checkMantenimiento.checked
        }
      });
    });
  }

  // Deja las dos pantallas listas para la siguiente visita
  function reiniciarModulo3() {
    reiniciarUbicacion();
    apagarCamara(visorVideo);
    visorVideo.hidden = true;
    avisoPermisoCamara.hidden = true;
    fotoEvidenciaActual = null;
    fotoEvidencia.removeAttribute('src');
    fotoEvidencia.hidden = true;
    selectTienda.value = '';
    selectJustificacion.value = '';
    inputCodigoTienda.value = '';
    selectEstadoExhibidor.value = '';
    avisoFotoObligatoria.hidden = true;
    inputComentarios.value = '';
    checkMantenimiento.checked = false;
    mostrarMensajeGeo('Sin ubicación adjunta.');
    mostrarMensajeCamara('Cámara apagada.');
  }

  // Funciones que usan los demás módulos (cierre de visita y carga de catálogos)
  window.cargarTiendasModulo3 = cargarTiendasModulo3;
  window.obtenerDatosVisitaModulo3 = obtenerDatosVisitaModulo3;
  window.reiniciarModulo3 = reiniciarModulo3;

  cargarTiendasModulo3();
})();
// ===== Fin Modulo 3 parte 2 =====
const ETIQUETA_SYNC = 'sync-visitas';
const badgeRed = document.getElementById('badge-red');
const mensajeSync = document.getElementById('mensaje-sync');
const listaOutbox = document.getElementById('lista-outbox');
const btnPurgar = document.getElementById('btn-purgar');
let sincronizandoPendientesUI = false;

function soportaBackgroundSync() {
  return 'serviceWorker' in navigator && 'SyncManager' in window;
}

function actualizarIndicadorRed() {
  if (navigator.onLine) {
    badgeRed.textContent = 'En Línea';
    badgeRed.className = 'badge online';
  } else {
    badgeRed.textContent = 'Sin Conexión';
    badgeRed.className = 'badge offline';
  }
}

function renderizarBandeja() {
  return DBHelper.obtenerVisitas()
    .then((visitas) => {
      listaOutbox.innerHTML = '';

      visitas.forEach((visita) => {
        const li = document.createElement('li');
        const hora = new Date(visita.fechaCreacion).toLocaleTimeString();
        li.textContent = `${visita.folioLocal} - Tienda ${visita.idTienda} - ${visita.estatusSync} - ${hora}`;
        li.className = `estado-${visita.estatusSync}`;
        listaOutbox.appendChild(li);
      });
    })
    .catch((error) => {
      console.error('[Outbox] Error al renderizar la bandeja:', error);
    });
}

function armarCuerpoVisita(visita) {
  return {
    folioLocal: visita.folioLocal,
    idTienda: visita.idTienda,
    fechaCreacion: visita.fechaCreacion,
    pedido: visita.pedido || null,
    observacionAnaquel: visita.observacionAnaquel || null,
    registroVisita: visita.registroVisita || null
  };
}

function enviarVisitaAlServidor(visita) {
  return fetch(ENDPOINT_VISITAS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(armarCuerpoVisita(visita))
  })
    .then((respuesta) => {
      if (!respuesta.ok) {
        throw new Error(`Error HTTP ${respuesta.status} al enviar la visita ${visita.folioLocal}`);
      }
      return respuesta.json();
    });
}

function registrarSyncVisitas() {
  if (!soportaBackgroundSync()) {
    return Promise.resolve();
  }

  return navigator.serviceWorker.ready
    .then((registro) => {
      console.log('[Outbox] Registrando etiqueta', ETIQUETA_SYNC, 'en el SW...');
      return registro.sync.register(ETIQUETA_SYNC);
    });
}

function enviarVisita(visita) {
  const visitaConFolio = Object.assign({}, visita);
  visitaConFolio.folioLocal = visitaConFolio.folioLocal || DBHelper.generarFolio();
  visitaConFolio.fechaCreacion = visitaConFolio.fechaCreacion || new Date().toISOString();

  return enviarVisitaAlServidor(visitaConFolio)
    .then(
      (respuestaServidor) => {
        visitaConFolio.respuestaServidor = respuestaServidor;
        return DBHelper.registrarVisitaSincronizada(visitaConFolio);
      },
      () => {
        console.warn('[Outbox] Sin conexión. Encolando en IndexedDB...');

        return DBHelper.encolarVisita(visitaConFolio)
          .then((registro) => {
            return registrarSyncVisitas()
              .catch((error) => {
                console.warn('[Outbox] No se pudo registrar el sync:', error);
              })
              .then(() => registro);
          });
      }
    )
    .then((registro) => {
      return renderizarBandeja()
        .then(() => registro);
    });
}

function enviarYMarcarVisita(visita) {
  return enviarVisitaAlServidor(visita)
    .then((respuestaServidor) => {
      return DBHelper.marcarSincronizada(visita.folioLocal, respuestaServidor);
    })
    .catch((error) => {
      console.warn('[Outbox] Falló el envío de', visita.folioLocal, error.message);

      return DBHelper.marcarError(visita.folioLocal, error.message)
        .catch(() => {});
    });
}

function sincronizarPendientesFallback() {
  if (sincronizandoPendientesUI) {
    console.log('[Outbox] Ya hay una sincronización en curso.');
    return Promise.resolve();
  }

  sincronizandoPendientesUI = true;
  console.log('[Outbox] Conexión detectada. Buscando visitas pendientes...');

  return DBHelper.obtenerPendientes()
    .then((pendientes) => {
      if (pendientes.length === 0) {
        console.log('[Outbox] No hay visitas pendientes por sincronizar.');
        return;
      }

      return Promise.all(pendientes.map(enviarYMarcarVisita));
    })
    .then(() => renderizarBandeja())
    .catch((error) => {
      console.error('[Outbox] Error durante la sincronización de respaldo:', error);
    })
    .finally(() => {
      sincronizandoPendientesUI = false;
    });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data && event.data.tipo === 'OUTBOX_SINCRONIZADO') {
      console.log('[UI] Confirmación recibida del Service Worker. Actualizando bandeja...');
      mensajeSync.textContent = `Sincronización en segundo plano: ${event.data.enviadas} enviada(s), ${event.data.fallidas} con error.`;
      renderizarBandeja();
    }
  });
}

function descargarCatalogo(tipo) {
  return fetch(`${URL_API}/${tipo}`)
    .then((respuesta) => {
      if (!respuesta.ok) {
        throw new Error(`Error HTTP ${respuesta.status} al descargar ${tipo}`);
      }
      return respuesta.json();
    });
}

// Descarga los catálogos del servidor y los guarda en IndexedDB (Módulo 2)
function sincronizarCatalogos() {
  return Promise.all([
    descargarCatalogo('establecimientos'),
    descargarCatalogo('productos')
  ])
    .then((catalogos) => {
      return Promise.all([
        DBHelper.guardarCatalogo('establecimientos', catalogos[0]),
        DBHelper.guardarCatalogo('productos', catalogos[1])
      ]);
    })
    .then(() => {
      console.log('[Catálogos] Catálogos guardados en IndexedDB.');
      return window.cargarTiendasModulo3();
    })
    .catch((error) => {
      console.warn('[Catálogos] No se pudieron actualizar, se usa lo guardado:', error.message);
    });
}

window.addEventListener('online', () => {
  actualizarIndicadorRed();
  sincronizarCatalogos();

  if (!soportaBackgroundSync()) {
    console.log('[Outbox] Navegador sin SyncManager. Ejecutando respaldo por evento online...');
    sincronizarPendientesFallback();
  }
});

window.addEventListener('offline', actualizarIndicadorRed);

btnPurgar.addEventListener('click', () => {
  DBHelper.purgarSincronizados()
    .then((total) => {
      mensajeSync.textContent = `Historial purgado: ${total} visita(s) eliminada(s).`;
      return renderizarBandeja();
    })
    .catch((error) => {
      console.error('[Outbox] Error al purgar el historial:', error);
    });
});

actualizarIndicadorRed();
renderizarBandeja();

if (navigator.onLine) {
  sincronizarCatalogos();
}

if (navigator.onLine && !soportaBackgroundSync()) {
  sincronizarPendientesFallback();
}
