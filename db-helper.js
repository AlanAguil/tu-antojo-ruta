// Módulo 2: Motor de Persistencia (IndexedDB + Patrón Outbox)
// Se carga en la página y en el Service Worker (importScripts), por eso no usa el DOM.

const DB_NAME = 'tuantojo-ruta-db';
const DB_VERSION = 2;
const STORE_CATALOGOS = 'catalogos';
const STORE_OUTBOX = 'outbox_visitas';
const STORE_BITACORA = 'bitacora_local';

const ESTADOS = {
  PENDIENTE: 'pendiente',
  SINCRONIZADO: 'sincronizado',
  ERROR: 'error',
  // El servidor respondió 4xx: reenviarla daría el mismo resultado, así que ya no se reintenta
  RECHAZADO: 'rechazado'
};

// Campo que identifica a cada elemento según el tipo de catálogo
const ID_CATALOGO = {
  establecimientos: 'idTienda',
  productos: 'sku'
};

// Promesa de la conexión abierta: todas las operaciones comparten una sola conexión
let conexionDB = null;

function abrirDB() {
  if (conexionDB) {
    return conexionDB;
  }

  conexionDB = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    // Se ejecuta solo si la BD es nueva o sube de versión
    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      // La versión 1 guardaba el estado en 'estado'; se recrea el outbox con 'estatusSync'
      if (event.oldVersion < 2 && db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.deleteObjectStore(STORE_OUTBOX);
      }

      if (!db.objectStoreNames.contains(STORE_CATALOGOS)) {
        // Llave compuesta [tipo, id]: un solo store guarda tiendas y productos
        const catalogos = db.createObjectStore(STORE_CATALOGOS, { keyPath: ['tipo', 'id'] });
        catalogos.createIndex('por_tipo', 'tipo', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const outbox = db.createObjectStore(STORE_OUTBOX, { keyPath: 'folioLocal' });
        outbox.createIndex('por_estatusSync', 'estatusSync', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_BITACORA)) {
        db.createObjectStore(STORE_BITACORA, { keyPath: 'id', autoIncrement: true });
      }
    };

    request.onsuccess = (event) => {
      const db = event.target.result;
      // Si otra pestaña o el SW suben la versión, se cierra esta conexión para no bloquearla;
      // la siguiente operación abre una nueva
      db.onversionchange = () => {
        db.close();
        conexionDB = null;
      };
      // El navegador puede cerrar la conexión por su cuenta (por ejemplo, al borrar los datos del sitio)
      db.onclose = () => {
        conexionDB = null;
      };
      resolve(db);
    };
    request.onerror = (event) => {
      conexionDB = null;
      reject(event.target.error);
    };
    request.onblocked = () => {
      conexionDB = null;
      reject(new Error('La base de datos está abierta con una versión anterior. Cierra las otras pestañas.'));
    };
  });

  return conexionDB;
}

// Un abort (por ejemplo, cuota de almacenamiento llena) no dispara onerror, por eso se maneja aparte
function rechazarAlAbortar(tx, reject) {
  tx.onabort = (event) => reject(event.target.error || new Error('La transacción se canceló'));
}

// Se usa dentro de una transacción que ya incluye STORE_BITACORA
function anotarEnBitacora(tx, folioLocal, evento, detalle) {
  tx.objectStore(STORE_BITACORA).add({
    folioLocal: folioLocal || null,
    evento: evento,
    detalle: detalle || null,
    fecha: new Date().toISOString()
  });
}

// Catálogos

function guardarCatalogo(tipo, elementos) {
  if (!ID_CATALOGO[tipo]) {
    return Promise.reject(new Error(`Tipo de catálogo no válido: ${tipo}`));
  }

  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_CATALOGOS], 'readwrite');
      const store = tx.objectStore(STORE_CATALOGOS);
      const campoId = ID_CATALOGO[tipo];

      // Se borra el catálogo anterior de ese tipo y después se guarda el nuevo
      const reqCursor = store.index('por_tipo').openCursor(IDBKeyRange.only(tipo));

      reqCursor.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
          return;
        }

        for (let i = 0; i < elementos.length; i++) {
          const id = elementos[i][campoId];
          if (id === undefined || id === null) {
            reject(new Error(`Elemento de ${tipo} sin ${campoId} (posición ${i})`));
            // abort() revierte el borrado y se conserva el catálogo anterior
            tx.abort();
            return;
          }
          store.put({ tipo: tipo, id: id, datos: elementos[i] });
        }
      };

      tx.oncomplete = () => resolve(elementos.length);
      tx.onerror = (event) => reject(event.target.error);
      rechazarAlAbortar(tx, reject);
    });
  });
}

function obtenerCatalogo(tipo) {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_CATALOGOS], 'readonly');
      const store = tx.objectStore(STORE_CATALOGOS);
      const req = store.index('por_tipo').getAll(tipo);

      req.onsuccess = (event) => resolve(event.target.result.map((registro) => registro.datos));
      req.onerror = (event) => reject(event.target.error);
    });
  });
}

// Outbox de visitas

function generarFolio() {
  const tiempo = Date.now().toString(36).toUpperCase();
  const aleatorio = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `V-${tiempo}-${aleatorio}`;
}

function guardarRegistro(datos, estado) {
  const registro = Object.assign({}, datos);
  registro.folioLocal = registro.folioLocal || generarFolio();
  registro.fechaCreacion = registro.fechaCreacion || new Date().toISOString();
  registro.estatusSync = estado;
  registro.fechaSincronizacion = estado === ESTADOS.SINCRONIZADO ? new Date().toISOString() : null;

  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_OUTBOX, STORE_BITACORA], 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);

      // add() y no put(): un folio repetido falla en lugar de sobrescribir la visita
      store.add(registro);
      anotarEnBitacora(tx, registro.folioLocal, estado, null);

      tx.oncomplete = () => resolve(registro);
      tx.onerror = (event) => reject(event.target.error);
      rechazarAlAbortar(tx, reject);
    });
  });
}

// Sin red: la visita entra a la cola como 'pendiente'
function encolarVisita(visita) {
  return guardarRegistro(visita, ESTADOS.PENDIENTE);
}

// Con red y POST exitoso: la visita se guarda directamente como 'sincronizado'
function registrarVisitaSincronizada(visita) {
  return guardarRegistro(visita, ESTADOS.SINCRONIZADO);
}

// El servidor la rechazó al cerrarla: se conserva como evidencia, pero no entra a la cola
function registrarVisitaRechazada(visita) {
  return guardarRegistro(visita, ESTADOS.RECHAZADO);
}

// Sin estado regresa todas las visitas
function obtenerTodosLosRegistros(estado) {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_OUTBOX], 'readonly');
      const store = tx.objectStore(STORE_OUTBOX);
      const req = estado ? store.index('por_estatusSync').getAll(estado) : store.getAll();

      req.onsuccess = (event) => resolve(event.target.result);
      req.onerror = (event) => reject(event.target.error);
    });
  });
}

// Incluye las visitas en 'error' para reintentarlas; las 'rechazado' no se reintentan
function obtenerPendientes() {
  return Promise.all([
    obtenerTodosLosRegistros(ESTADOS.PENDIENTE),
    obtenerTodosLosRegistros(ESTADOS.ERROR)
  ]).then((listas) => listas[0].concat(listas[1]));
}

function actualizarEstadoRegistro(folioLocal, nuevoEstado, mensajeError, respuestaServidor) {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_OUTBOX, STORE_BITACORA], 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);

      const reqGet = store.get(folioLocal);

      reqGet.onsuccess = (event) => {
        const registro = event.target.result;
        if (!registro) {
          reject(new Error(`No se encontró la visita con folio: ${folioLocal}`));
          return;
        }

        // RN-07: una visita sincronizada ya no cambia; así el sync y el respaldo
        // 'online' no la registran dos veces
        if (registro.estatusSync === ESTADOS.SINCRONIZADO) {
          return;
        }

        registro.estatusSync = nuevoEstado;
        if (nuevoEstado === ESTADOS.SINCRONIZADO) {
          registro.fechaSincronizacion = new Date().toISOString();
          if (respuestaServidor) {
            registro.respuestaServidor = respuestaServidor;
          }
        }

        store.put(registro);
        anotarEnBitacora(tx, folioLocal, nuevoEstado, mensajeError ? { mensaje: String(mensajeError) } : null);
      };

      tx.oncomplete = () => resolve(true);
      tx.onerror = (event) => reject(event.target.error);
      rechazarAlAbortar(tx, reject);
    });
  });
}

// Guarda también la respuesta del servidor, igual que el envío directo
function marcarSincronizada(folioLocal, respuestaServidor) {
  return actualizarEstadoRegistro(folioLocal, ESTADOS.SINCRONIZADO, null, respuestaServidor);
}

function marcarError(folioLocal, mensaje) {
  return actualizarEstadoRegistro(folioLocal, ESTADOS.ERROR, mensaje);
}

function marcarRechazada(folioLocal, mensaje) {
  return actualizarEstadoRegistro(folioLocal, ESTADOS.RECHAZADO, mensaje);
}

// RN-07: única forma de quitar de la bandeja las visitas sincronizadas
function purgarSincronizados() {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_OUTBOX, STORE_BITACORA], 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      let eliminadas = 0;

      const reqCursor = store.index('por_estatusSync').openCursor(IDBKeyRange.only(ESTADOS.SINCRONIZADO));

      reqCursor.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          cursor.delete();
          eliminadas++;
          cursor.continue();
          return;
        }
        anotarEnBitacora(tx, null, 'purga_sincronizados', { eliminadas: eliminadas });
      };

      tx.oncomplete = () => resolve(eliminadas);
      tx.onerror = (event) => reject(event.target.error);
      rechazarAlAbortar(tx, reject);
    });
  });
}

// Bitácora

// Anota un evento propio de otro módulo (por ejemplo, 'visita_completada' del Módulo 4)
function registrarEvento(folioLocal, evento, detalle) {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BITACORA], 'readwrite');
      anotarEnBitacora(tx, folioLocal, evento, detalle);

      tx.oncomplete = () => resolve(true);
      tx.onerror = (event) => reject(event.target.error);
      rechazarAlAbortar(tx, reject);
    });
  });
}

function obtenerBitacora() {
  return abrirDB().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BITACORA], 'readonly');
      const req = tx.objectStore(STORE_BITACORA).getAll();

      req.onsuccess = (event) => resolve(event.target.result);
      req.onerror = (event) => reject(event.target.error);
    });
  });
}

// app.js y sw.js usan el motor a través de DBHelper
const DBHelper = {
  guardarCatalogo: guardarCatalogo,
  obtenerCatalogo: obtenerCatalogo,

  generarFolio: generarFolio,
  encolarVisita: encolarVisita,
  registrarVisitaSincronizada: registrarVisitaSincronizada,
  registrarVisitaRechazada: registrarVisitaRechazada,
  obtenerVisitas: obtenerTodosLosRegistros,
  obtenerPendientes: obtenerPendientes,
  marcarSincronizada: marcarSincronizada,
  marcarError: marcarError,
  marcarRechazada: marcarRechazada,
  purgarSincronizados: purgarSincronizados,

  registrarEvento: registrarEvento,
  obtenerBitacora: obtenerBitacora
};
