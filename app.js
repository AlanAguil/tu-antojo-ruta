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

const ENDPOINT_VISITAS = 'https://jsonplaceholder.typicode.com/posts';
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
        li.textContent = `${visita.folioLocal} - Tienda ${visita.idTienda} - ${visita.estado} - ${hora}`;
        li.className = `estado-${visita.estado}`;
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

window.addEventListener('online', () => {
  actualizarIndicadorRed();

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

if (navigator.onLine && !soportaBackgroundSync()) {
  sincronizarPendientesFallback();
}
