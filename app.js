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
  // Desde iPadOS 13 Safari se presenta como Mac; se distingue porque tiene pantalla táctil
  const ipadComoMac = /macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || ipadComoMac;
}

function estaInstalada() {
  return window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
}

if (esIos() && !estaInstalada()) {
  document.getElementById('aviso-ios').hidden = false;
}

// Gestión de cuota: arriba de este porcentaje se avisa al preventista que libere espacio
const UMBRAL_ALMACENAMIENTO = 0.8;

function formatoMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

// Muestra cuánto ocupan las cachés e IndexedDB (fotos incluidas) contra la cuota del navegador
function mostrarUsoAlmacenamiento() {
  const info = document.getElementById('info-almacenamiento');

  if (!navigator.storage || !navigator.storage.estimate) {
    info.hidden = true;
    return Promise.resolve();
  }

  return navigator.storage.estimate()
    .then((estimacion) => {
      const proporcion = estimacion.quota ? estimacion.usage / estimacion.quota : 0;
      const casiLleno = proporcion >= UMBRAL_ALMACENAMIENTO;

      info.textContent = `Almacenamiento: ${formatoMB(estimacion.usage)} de ${formatoMB(estimacion.quota)} ` +
        `(${Math.round(proporcion * 100)} %).` +
        (casiLleno ? ' Casi lleno: sincroniza y usa "Purgar Historial Sincronizado".' : '');
      info.className = casiLleno ? 'almacenamiento-lleno' : '';
      info.hidden = false;
    })
    .catch(() => {
      info.hidden = true;
    });
}

// Sin almacenamiento persistente el navegador puede borrar IndexedDB (con visitas pendientes) si
// le falta espacio. Solo se pide con la app instalada: ahí Chrome lo concede sin preguntar
function solicitarAlmacenamientoPersistente() {
  if (!navigator.storage || !navigator.storage.persist || !estaInstalada()) {
    return Promise.resolve(false);
  }

  return navigator.storage.persisted()
    .then((yaPersistente) => yaPersistente || navigator.storage.persist())
    .then((persistente) => {
      console.log('Almacenamiento persistente:', persistente ? 'concedido' : 'no concedido');
      return persistente;
    })
    .catch(() => false);
}

solicitarAlmacenamientoPersistente();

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

        // Rehacer las opciones borra la selección; se restaura al final
        const seleccionAnterior = selectTienda.value;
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

        selectTienda.value = buscarTiendaActiva(seleccionAnterior) ? seleccionAnterior : '';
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
const btnSincronizar = document.getElementById('btn-sincronizar');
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

      // Cada cambio en la bandeja (visita nueva, sincronización, purga) cambia el espacio usado
      return mostrarUsoAlmacenamiento();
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

// Con señal débil (barras sin datos) un fetch puede tardar minutos; pasado este tiempo se cancela
// y la visita se encola como si no hubiera red
const TIEMPO_LIMITE_POST_MS = 10000;

function enviarVisitaAlServidor(visita) {
  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), TIEMPO_LIMITE_POST_MS);

  return fetch(ENDPOINT_VISITAS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(armarCuerpoVisita(visita)),
    signal: controlador.signal
  })
    .then((respuesta) => {
      // 409: el servidor ya tenía ese folio (un envío anterior sí llegó)
      if (respuesta.status === 409) {
        return { duplicado: true };
      }
      if (!respuesta.ok) {
        const error = new Error(`Error HTTP ${respuesta.status} al enviar la visita ${visita.folioLocal}`);
        error.status = respuesta.status;
        throw error;
      }
      return respuesta.json();
    })
    .catch((error) => {
      if (error.name === 'AbortError') {
        throw new Error(`El servidor no respondió en ${TIEMPO_LIMITE_POST_MS / 1000} s`);
      }
      throw error;
    })
    .finally(() => clearTimeout(temporizador));
}

// 4xx: el servidor recibió la visita y no la acepta; reenviarla daría lo mismo.
// 408 (tiempo agotado) y 429 (demasiadas peticiones) sí se pueden reintentar
function esRechazoDelServidor(error) {
  return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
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
      (error) => {
        if (esRechazoDelServidor(error)) {
          // Se guarda como evidencia, fuera de la cola de reintentos
          console.warn('[Outbox] El servidor rechazó la visita:', error.message);
          visitaConFolio.motivoRechazo = error.message;
          return DBHelper.registrarVisitaRechazada(visitaConFolio);
        }

        console.warn('[Outbox] Sin conexión o sin respuesta. Encolando en IndexedDB...', error.message);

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
    .then(
      (respuestaServidor) => {
        return DBHelper.marcarSincronizada(visita.folioLocal, respuestaServidor);
      },
      // Solo los fallos del envío marcan 'error'; una visita que el servidor ya recibió no
      (error) => {
        console.warn('[Outbox] Falló el envío de', visita.folioLocal, error.message);

        const marcar = esRechazoDelServidor(error) ? DBHelper.marcarRechazada : DBHelper.marcarError;
        return marcar(visita.folioLocal, error.message)
          .catch(() => { });
      }
    )
    .catch((error) => {
      // El POST llegó pero no se pudo marcar: sigue pendiente y el servidor ignora el folio repetido
      console.warn('[Outbox] No se pudo marcar', visita.folioLocal, error.message);
    });
}

// Chrome deja de reintentar un sync que falló varias veces; si quedan pendientes se registra otra vez
function reintentarSyncSiHayPendientes() {
  return DBHelper.obtenerPendientes()
    .then((pendientes) => {
      if (pendientes.length > 0) {
        return registrarSyncVisitas();
      }
    })
    .catch((error) => {
      console.warn('[Outbox] No se pudo volver a registrar el sync:', error);
    });
}

// Página -> SW con postMessage. Sin SyncManager (Safari/iOS) se usa el respaldo de la página,
// así solo un contexto hace el barrido en cada navegador
function solicitarSincronizacion() {
  if (!navigator.onLine) {
    mensajeSync.textContent = 'Sin conexión: las visitas se enviarán cuando vuelva la red.';
    return Promise.resolve();
  }

  if (!soportaBackgroundSync()) {
    return sincronizarPendientesFallback();
  }

  mensajeSync.textContent = 'Sincronizando...';
  return navigator.serviceWorker.ready
    .then((registro) => {
      registro.active.postMessage({ tipo: 'SINCRONIZAR_AHORA' });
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
      mensajeSync.textContent = `Sincronización en segundo plano: ${event.data.enviadas} enviada(s), ` +
        `${event.data.fallidas} con error, ${event.data.rechazadas || 0} rechazada(s) por el servidor.`;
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
      // El Módulo 4 vuelve a pintar tiendas y productos con mostrarCatalogos()
      console.log('[Catálogos] Catálogos guardados en IndexedDB.');
    })
    .catch((error) => {
      console.warn('[Catálogos] No se pudieron actualizar, se usa lo guardado:', error.message);
    });
}

window.addEventListener('online', () => {
  actualizarIndicadorRed();
  window.cargarCatalogosModulo4();

  if (!soportaBackgroundSync()) {
    console.log('[Outbox] Navegador sin SyncManager. Ejecutando respaldo por evento online...');
    sincronizarPendientesFallback();
  } else {
    reintentarSyncSiHayPendientes();
  }
});

window.addEventListener('offline', actualizarIndicadorRed);

btnSincronizar.addEventListener('click', () => {
  solicitarSincronizacion()
    .catch((error) => {
      console.error('[Outbox] No se pudo pedir la sincronización:', error);
    });
});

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

if (navigator.onLine && !soportaBackgroundSync()) {
  sincronizarPendientesFallback();
} else if (navigator.onLine) {
  reintentarSyncSiHayPendientes();
}

// ===== Modulo 4: Pedido, cierre de visita y panel de supervision =====
(function () {
  const EVENTO_VISITA = 'visita_completada';

  let productos = [];
  let tiendas = [];
  let carrito = {}; // { sku: cantidad }. No guarda precios: se calculan siempre (RN-03)
  let cerrandoVisita = false;

  const selectRol = document.getElementById('select-rol');
  const selectTienda = document.getElementById('select-tienda');
  const selectProducto = document.getElementById('select-producto');
  const imgProducto = document.getElementById('img-producto');
  const infoProducto = document.getElementById('info-producto');
  const inputCantidad = document.getElementById('input-cantidad');
  const listaPedido = document.getElementById('lista-pedido');
  const totalPedido = document.getElementById('total-pedido');
  const selectMetodoPago = document.getElementById('select-metodo-pago');
  const avisoCredito = document.getElementById('aviso-credito');
  const mensajePedido = document.getElementById('mensaje-pedido');
  const btnCerrarVisita = document.getElementById('btn-cerrar-visita');

  function formatoMoneda(monto) {
    return '$' + monto.toFixed(2);
  }

  function buscarTienda(idTienda) {
    return tiendas.find((t) => String(t.idTienda) === String(idTienda)) || null;
  }

  function nombreProducto(sku) {
    const producto = productos.find((p) => p.sku === sku);
    return producto ? producto.nombre : sku;
  }

  function crearElemento(etiqueta, texto) {
    const elemento = document.createElement(etiqueta);
    elemento.textContent = texto;
    return elemento;
  }

  // La bitácora pertenece al Módulo 2: se usa solo a través de DBHelper
  function registrarVisitaEnBitacora(folioLocal, resumen) {
    return DBHelper.registrarEvento(folioLocal, EVENTO_VISITA, resumen);
  }

  function mostrarCatalogos() {
    return Promise.all([
      DBHelper.obtenerCatalogo('establecimientos'),
      DBHelper.obtenerCatalogo('productos')
    ])
      .then((catalogos) => {
        tiendas = catalogos[0];
        productos = catalogos[1];
        depurarCarrito();
        llenarProductos();
        return cargarTiendasModulo3();
      })
      .then(renderizarPedido);
  }

  // Primero se pinta lo guardado en IndexedDB y, con red, se refresca sin hacer esperar
  function cargarCatalogos() {
    return mostrarCatalogos()
      .then(() => {
        if (navigator.onLine) {
          sincronizarCatalogos()
            .then(mostrarCatalogos)
            .catch((error) => {
              console.warn('[Modulo 4] No se pudo refrescar el catálogo:', error);
            });
        }
      });
  }

  // Si un producto desaparece del catálogo nuevo se quita del pedido, para poder recalcularlo
  function depurarCarrito() {
    Object.keys(carrito).forEach((sku) => {
      if (!productos.find((p) => p.sku === sku)) {
        delete carrito[sku];
      }
    });
  }

  function llenarProductos() {
    selectProducto.length = 1;
    productos.forEach((producto) => {
      const opcion = crearElemento('option', producto.nombre);
      opcion.value = producto.sku;
      selectProducto.appendChild(opcion);
    });
  }

  function pedidoActual() {
    const pedido = calcularPedido(carrito, productos);
    pedido.metodoPago = selectMetodoPago.value;
    return pedido;
  }

  function revisarCredito(total) {
    const tienda = buscarTienda(selectTienda.value);
    // El crédito sigue bloqueado mientras no haya una tienda con límite que revisar
    const permitido = creditoPermitido(total, tienda);

    selectMetodoPago.querySelector('option[value="credito"]').disabled = !permitido;
    if (!permitido && selectMetodoPago.value === 'credito') {
      selectMetodoPago.value = 'contado';
    }
    avisoCredito.hidden = permitido;

    if (!permitido) {
      avisoCredito.textContent = tienda
        ? 'Crédito bloqueado: el total ' + formatoMoneda(total) +
          ' excede el límite de ' + formatoMoneda(Number(tienda.limiteCredito || 0)) +
          '. Cambia a contado o reduce partidas.'
        : 'Selecciona una tienda para habilitar el pago a crédito.';
    }
  }

  function renderizarPedido() {
    const pedido = pedidoActual();
    listaPedido.innerHTML = '';

    pedido.items.forEach((item) => {
      const li = crearElemento('li', item.cantidad + ' x ' + nombreProducto(item.sku) + ' @ ' +
        formatoMoneda(item.precioAplicado) + ' = ' + formatoMoneda(item.subtotal) + ' ');
      const btnQuitar = crearElemento('button', 'Quitar');
      btnQuitar.type = 'button';
      btnQuitar.addEventListener('click', () => {
        delete carrito[item.sku];
        renderizarPedido();
      });
      li.appendChild(btnQuitar);
      listaPedido.appendChild(li);
    });

    totalPedido.textContent = formatoMoneda(pedido.totalPedido);
    revisarCredito(pedido.totalPedido);
  }

  selectProducto.addEventListener('change', () => {
    const producto = productos.find((p) => p.sku === selectProducto.value);

    imgProducto.hidden = !producto || !producto.imagenUrl;
    infoProducto.textContent = '';

    if (producto) {
      if (producto.imagenUrl) {
        imgProducto.src = producto.imagenUrl;
      }
      infoProducto.textContent = 'Unitario ' + formatoMoneda(producto.precioUnitario) +
        ' · Mayoreo ' + formatoMoneda(producto.precioMayoreo) + ' desde ' +
        producto.minimoMayoreo + ' · Existencia ' + producto.stockDisponible;
    }
  });

  document.getElementById('btn-agregar-producto').addEventListener('click', () => {
    const producto = productos.find((p) => p.sku === selectProducto.value);
    if (!producto) {
      mensajePedido.textContent = 'Selecciona un producto.';
      return;
    }

    const cantidad = Number(inputCantidad.value);
    // Si el producto ya estaba, se suman las cantidades y así puede alcanzar el mayoreo
    const acumulada = (carrito[producto.sku] || 0) + cantidad;
    const error = validarCantidad(producto, cantidad) || validarCantidad(producto, acumulada);

    if (error) {
      mensajePedido.textContent = error;
      return;
    }

    carrito[producto.sku] = acumulada;
    inputCantidad.value = '1';
    mensajePedido.textContent = '';
    renderizarPedido();
  });

  // El límite de crédito depende de la tienda elegida
  selectTienda.addEventListener('change', renderizarPedido);
  // El Plan B cambia la tienda por código y eso no dispara 'change'
  document.getElementById('form-plan-b').addEventListener('submit', renderizarPedido);

  /* ---------- Cierre de visita ---------- */

  // Foto fija de la visita para la bitácora: sobrevive a "Purgar Historial Sincronizado"
  function resumirVisita(visita, tienda) {
    const pedido = visita.pedido;

    return {
      idTienda: visita.idTienda,
      nombreTienda: tienda.nombreTienda,
      totalPedido: pedido ? pedido.totalPedido : 0,
      metodoPago: pedido ? pedido.metodoPago : null,
      items: pedido ? pedido.items : [],
      validacionGeocerca: visita.registroVisita.validacionGeocerca,
      estadoExhibidor: visita.observacionAnaquel.estadoExhibidor,
      requiereMantenimiento: visita.observacionAnaquel.requiereMantenimiento
    };
  }

  function reiniciarPedido() {
    carrito = {};
    selectProducto.value = '';
    selectMetodoPago.value = 'contado';
    inputCantidad.value = '1';
    imgProducto.hidden = true;
    infoProducto.textContent = '';
    renderizarPedido();
  }

  function cerrarVisita() {
    let tienda = null;
    let visita = null;

    // 1. RN-01, RN-02 y RN-05 las valida el Módulo 3
    return obtenerDatosVisitaModulo3()
      .then((datos) => {
        // La tienda válida es la del registro de presencia, no la del selector
        tienda = buscarTienda(datos.registroVisita.idTienda);
        if (!tienda) {
          throw new Error('La tienda de la visita no está en el catálogo local.');
        }

        // 2. RN-03: se recalcula con el catálogo al momento de cerrar
        const pedido = pedidoActual();
        // 3. RN-04 y mínimo de compra
        const errores = validarPedido(pedido, tienda);
        if (errores.length > 0) {
          throw new Error(errores.join(' '));
        }

        const folioLocal = datos.registroVisita.idVisita;
        const fechaCreacion = new Date().toISOString();

        visita = {
          folioLocal: folioLocal,
          idTienda: tienda.idTienda,
          fechaCreacion: fechaCreacion,
          pedido: pedido.items.length === 0 ? null : Object.assign(
            { folioLocal: folioLocal, idTienda: tienda.idTienda, fechaCreacion: fechaCreacion },
            pedido
          ),
          observacionAnaquel: datos.observacionAnaquel,
          registroVisita: datos.registroVisita
        };

        // 4. Módulo 3: intenta el POST y, si no hay red, encola en el Outbox
        return enviarVisita(visita);
      })
      .then((registro) => {
        // 5. Bitácora de visitas completadas. La visita ya quedó guardada: si la bitácora falla
        // no se reporta error, porque el usuario intentaría cerrar la misma visita otra vez
        return registrarVisitaEnBitacora(registro.folioLocal, resumirVisita(visita, tienda))
          .catch((error) => {
            console.warn('[Modulo 4] No se pudo anotar la visita en la bitácora:', error);
          })
          .then(() => registro);
      });
  }

  btnCerrarVisita.addEventListener('click', () => {
    if (cerrandoVisita) {
      return; // Evita guardar dos veces con un doble toque
    }

    cerrandoVisita = true;
    btnCerrarVisita.disabled = true;
    mensajePedido.textContent = 'Guardando visita...';

    cerrarVisita()
      .then((registro) => {
        reiniciarPedido();
        reiniciarModulo3();
        if (registro.estatusSync === 'rechazado') {
          // Quedó guardada como evidencia, pero no se reintentará: hay que avisar a la oficina
          mensajePedido.textContent = 'Visita ' + registro.folioLocal + ' rechazada por el servidor (' +
            registro.motivoRechazo + '). Quedó guardada en la bandeja; repórtala a la oficina.';
        } else {
          mensajePedido.textContent = 'Visita ' + registro.folioLocal + ' guardada (' + registro.estatusSync + ').';
        }
        return renderizarPanel();
      })
      .catch((error) => {
        mensajePedido.textContent = error.message;
      })
      .finally(() => {
        cerrandoVisita = false;
        btnCerrarVisita.disabled = false;
      });
  });

  /* ---------- Panel de supervisión ---------- */

  function contarEnOutbox(outbox, estado) {
    return outbox.filter((v) => v.estatusSync === estado).length;
  }

  function pintarIndicadores(indicadores, outbox) {
    const activas = tiendas.filter((t) => t.activo === true).length;
    const filas = [
      ['Visitas completadas', indicadores.visitas],
      ['Cobertura de tiendas', indicadores.tiendasVisitadas + ' de ' + activas],
      ['Pedidos levantados', indicadores.pedidos],
      ['Venta total', formatoMoneda(indicadores.montoTotal)],
      ['Venta de contado', formatoMoneda(indicadores.montoContado)],
      ['Venta a crédito', formatoMoneda(indicadores.montoCredito)],
      ['Ticket promedio', formatoMoneda(indicadores.ticketPromedio)],
      ['Visitas en sitio', indicadores.enSitio],
      ['Fuera de rango', indicadores.fueraRango],
      ['Registro manual', indicadores.manual],
      ['Anaqueles vacíos o invadidos', indicadores.anaquelCritico],
      ['Requieren mantenimiento', indicadores.mantenimiento],
      ['Pendientes de enviar (total)', contarEnOutbox(outbox, 'pendiente')],
      ['Con error de envío (total)', contarEnOutbox(outbox, 'error')],
      ['Rechazadas por el servidor (total)', contarEnOutbox(outbox, 'rechazado')]
    ];

    const contenedor = document.getElementById('indicadores');
    contenedor.innerHTML = '';

    filas.forEach((fila) => {
      const tarjeta = document.createElement('div');
      tarjeta.className = 'indicador';
      tarjeta.appendChild(crearElemento('strong', String(fila[1])));
      tarjeta.appendChild(crearElemento('span', fila[0]));
      contenedor.appendChild(tarjeta);
    });
  }

  function pintarConsolidado(piezasPorSku) {
    const lista = document.getElementById('lista-consolidado');
    lista.innerHTML = '';

    Object.keys(piezasPorSku).forEach((sku) => {
      lista.appendChild(crearElemento('li', nombreProducto(sku) + ': ' + piezasPorSku[sku]));
    });
  }

  function pintarBitacora(visitas, outbox) {
    const lista = document.getElementById('lista-bitacora');
    lista.innerHTML = '';

    visitas.forEach((visita) => {
      const enOutbox = outbox.find((v) => v.folioLocal === visita.folio);
      // Si ya no está en el outbox fue purgada, y solo se purgan las sincronizadas
      const estado = enOutbox ? enOutbox.estatusSync : 'sincronizado';
      const hora = new Date(visita.fecha).toLocaleTimeString();
      const li = crearElemento('li', hora + ' · ' + visita.nombreTienda + ' · ' +
        formatoMoneda(visita.totalPedido) + ' ' + (visita.metodoPago || 'sin pedido') + ' · ' +
        visita.validacionGeocerca + ' · anaquel ' + visita.estadoExhibidor + ' · ' + estado);
      li.className = 'estado-' + estado;
      lista.appendChild(li);
    });

    if (visitas.length === 0) {
      lista.appendChild(crearElemento('li', 'Aún no hay visitas completadas hoy.'));
    }
  }

  /* ---------- Historial del servidor ---------- */

  function describirVisitaServidor(visita) {
    const tienda = buscarTienda(visita.idTienda);
    const nombre = tienda ? tienda.nombreTienda : 'Tienda ' + visita.idTienda;
    const total = visita.pedido ? formatoMoneda(visita.pedido.totalPedido) : 'sin pedido';

    return new Date(visita.fechaCreacion).toLocaleString() + ' · ' + nombre + ' · ' + total;
  }

  function pintarHistorial(visitas) {
    const lista = document.getElementById('lista-historial');
    lista.innerHTML = '';

    visitas.slice().reverse().forEach((visita) => {
      lista.appendChild(crearElemento('li', describirVisitaServidor(visita)));
    });

    if (visitas.length === 0) {
      lista.appendChild(crearElemento('li', 'El servidor aún no tiene visitas.'));
    }
  }

  // El Service Worker atiende este GET con Network First: sin red entrega la última copia
  function cargarHistorial() {
    const mensajeHistorial = document.getElementById('mensaje-historial');

    return fetch(ENDPOINT_VISITAS)
      .then((respuesta) => {
        if (!respuesta.ok) {
          throw new Error(`Error HTTP ${respuesta.status} al consultar el historial`);
        }
        return respuesta.json();
      })
      .then((visitas) => {
        pintarHistorial(visitas);
        mensajeHistorial.textContent = navigator.onLine ? '' : 'Sin conexión: se muestra la última copia guardada.';
      })
      .catch((error) => {
        console.warn('[Historial] No disponible:', error.message);
        document.getElementById('lista-historial').innerHTML = '';
        mensajeHistorial.textContent = 'El historial no está disponible sin conexión.';
      });
  }

  function renderizarPanel() {
    cargarHistorial(); // No se espera, para no retrasar el panel local

    return Promise.all([
      DBHelper.obtenerBitacora(),
      DBHelper.obtenerVisitas()
    ])
      .then((resultados) => {
        const visitasHoy = resultados[0]
          .filter((e) => e.evento === EVENTO_VISITA && esDeHoy(e.fecha))
          .map((e) => Object.assign({ folio: e.folioLocal, fecha: e.fecha }, e.detalle));
        // Una visita rechazada por el servidor no llegó a la oficina: no suma a la venta ni al surtido,
        // aunque sigue apareciendo en la bitácora con su estado
        const foliosRechazados = new Set(resultados[1]
          .filter((v) => v.estatusSync === 'rechazado')
          .map((v) => v.folioLocal));
        const indicadores = calcularIndicadores(visitasHoy.filter((v) => !foliosRechazados.has(v.folio)));

        pintarIndicadores(indicadores, resultados[1]);
        pintarConsolidado(indicadores.productos);
        pintarBitacora(visitasHoy, resultados[1]);
      })
      .catch((error) => {
        console.error('[Modulo 4] No se pudo armar el panel:', error);
      });
  }

  /* ---------- Selector de rol ---------- */

  function aplicarRol(rol) {
    const esSupervisor = rol === 'supervisor';

    ['vista-inicio-visita', 'vista-anaquel', 'vista-pedido'].forEach((id) => {
      document.getElementById(id).hidden = esSupervisor;
    });
    document.getElementById('vista-supervision').hidden = !esSupervisor;

    if (esSupervisor) {
      document.getElementById('btn-apagar-camara').click(); // No dejar el sensor encendido
      renderizarPanel();
    }
  }

  selectRol.addEventListener('change', () => {
    localStorage.setItem('rol', selectRol.value);
    aplicarRol(selectRol.value);
  });

  document.getElementById('btn-actualizar-panel').addEventListener('click', renderizarPanel);

  // El Service Worker avisa cuando sincroniza en segundo plano
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.tipo === 'OUTBOX_SINCRONIZADO') {
        renderizarPanel();
      }
    });
  }

  selectRol.value = localStorage.getItem('rol') || 'preventista';

  // Al volver la red, el handler 'online' recarga también los catálogos de este módulo
  window.cargarCatalogosModulo4 = cargarCatalogos;

  cargarCatalogos()
    .then(() => {
      aplicarRol(selectRol.value);
    })
    .catch((error) => {
      console.error('[Modulo 4] Error al iniciar:', error);
      mensajePedido.textContent = 'No se pudieron cargar los catálogos.';
    });
})();