/*
 * db-helper.js — Módulo 2: Motor de Persistencia (IndexedDB + Patrón Outbox)
 * TuAntojo Ruta
 *
 * Mini-wrapper propio sobre IndexedDB:
 *   - 100% JavaScript Vanilla, sin librerías (sin Dexie, idb, PouchDB…).
 *   - Cero async/await: todo se construye con new Promise(), .then() y .catch().
 *   - Las operaciones se resuelven en tx.oncomplete (no en request.onsuccess),
 *     así la promesa solo se cumple cuando los datos ya quedaron escritos.
 *
 * Funciona tanto en la página (window) como dentro del Service Worker
 * (importScripts('./db-helper.js')), porque usa `self` y no toca el DOM.
 *
 * Stores:
 *   - catalogos       → establecimientos y productos para trabajar offline.
 *   - outbox_visitas  → visitas (pedido + anaquel + registro de visita) con estado.
 *   - bitacora_local  → registro de eventos (auditoría de cada cambio de estado).
 *
 * Estados de una visita: 'pendiente' → 'sincronizado'
 *                        'pendiente' → 'error' → 'pendiente' / 'sincronizado'
 * RN-07: una visita 'sincronizado' no se puede editar ni eliminar individualmente;
 *        solo se limpia con purgarSincronizados() ("Purgar Historial Sincronizado").
 */
(function (global) {
  'use strict';

  var DB_NOMBRE = 'tuantojo-ruta-db';
  var DB_VERSION = 1;

  var STORES = Object.freeze({
    CATALOGOS: 'catalogos',
    OUTBOX: 'outbox_visitas',
    BITACORA: 'bitacora_local'
  });

  var ESTADOS = Object.freeze({
    PENDIENTE: 'pendiente',
    SINCRONIZADO: 'sincronizado',
    ERROR: 'error'
  });

  // Campo que identifica a cada elemento según el tipo de catálogo
  var ID_CATALOGO = Object.freeze({
    establecimientos: 'idTienda',
    productos: 'sku'
  });

  // Promesa de conexión compartida: se abre la base una sola vez
  var conexion = null;

  /* ------------------------------------------------------------------ */
  /* Núcleo del wrapper                                                  */
  /* ------------------------------------------------------------------ */

  function crearEsquema(db) {
    if (!db.objectStoreNames.contains(STORES.CATALOGOS)) {
      // Clave compuesta [tipo, id] → un solo store para varios catálogos
      var catalogos = db.createObjectStore(STORES.CATALOGOS, { keyPath: ['tipo', 'id'] });
      catalogos.createIndex('por_tipo', 'tipo', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.OUTBOX)) {
      var outbox = db.createObjectStore(STORES.OUTBOX, { keyPath: 'folioLocal' });
      outbox.createIndex('por_estado', 'estado', { unique: false });
      outbox.createIndex('por_tienda', 'idTienda', { unique: false });
      outbox.createIndex('por_fecha', 'fechaCreacion', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.BITACORA)) {
      var bitacora = db.createObjectStore(STORES.BITACORA, { keyPath: 'id', autoIncrement: true });
      bitacora.createIndex('por_folio', 'folioLocal', { unique: false });
      bitacora.createIndex('por_fecha', 'fecha', { unique: false });
    }
  }

  function abrir() {
    if (conexion) {
      return conexion;
    }

    conexion = new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB no está disponible en este navegador.'));
        return;
      }

      var peticion = global.indexedDB.open(DB_NOMBRE, DB_VERSION);

      // Se ejecuta la primera vez o cuando sube DB_VERSION
      peticion.onupgradeneeded = function (evento) {
        crearEsquema(evento.target.result);
      };

      peticion.onsuccess = function (evento) {
        var db = evento.target.result;

        // Si otra pestaña abre una versión nueva, cerramos para no bloquearla
        db.onversionchange = function () {
          db.close();
          conexion = null;
        };

        resolve(db);
      };

      peticion.onerror = function () {
        conexion = null;
        reject(peticion.error);
      };

      peticion.onblocked = function () {
        console.warn('[DB] Apertura bloqueada: cierra las otras pestañas de TuAntojo Ruta.');
      };
    });

    return conexion;
  }

  /*
   * Ejecuta `trabajo(tx, fijarResultado, abortar)` dentro de una transacción.
   * La promesa se resuelve en tx.oncomplete con el valor fijado,
   * y se rechaza en tx.onerror / tx.onabort.
   */
  function transaccion(nombresStores, modo, trabajo) {
    return abrir().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        var resultado;
        var errorPropio = null;

        try {
          tx = db.transaction(nombresStores, modo);
        } catch (err) {
          reject(err);
          return;
        }

        tx.oncomplete = function () {
          resolve(resultado);
        };

        tx.onerror = function () {
          reject(errorPropio || tx.error);
        };

        tx.onabort = function () {
          reject(errorPropio || tx.error || new Error('Transacción abortada.'));
        };

        function fijarResultado(valor) {
          resultado = valor;
        }

        function abortar(err) {
          errorPropio = err;
          try {
            tx.abort();
          } catch (e) {
            reject(err);
          }
        }

        try {
          trabajo(tx, fijarResultado, abortar);
        } catch (err) {
          abortar(err);
        }
      });
    });
  }

  // Recorre un cursor y llama a `alElemento(cursor)` por cada registro
  function recorrer(fuente, rango, alElemento, alTerminar) {
    var peticion = fuente.openCursor(rango);
    peticion.onsuccess = function () {
      var cursor = peticion.result;
      if (cursor) {
        alElemento(cursor);
        cursor.continue();
      } else if (alTerminar) {
        alTerminar();
      }
    };
  }

  function ahoraISO() {
    return new Date().toISOString();
  }

  function copiar(objeto) {
    return Object.assign({}, objeto);
  }

  function errorInmutable(folioLocal) {
    var err = new Error('RN-07: la visita ' + folioLocal +
      ' ya está sincronizada y no puede editarse ni eliminarse. Usa "Purgar Historial Sincronizado".');
    err.name = 'RegistroInmutableError';
    return err;
  }

  function errorNoEncontrada(folioLocal) {
    var err = new Error('No existe la visita ' + folioLocal + ' en la bandeja.');
    err.name = 'NoEncontradoError';
    return err;
  }

  // Agrega un evento a la bitácora dentro de una transacción ya abierta
  function anotar(tx, folioLocal, evento, detalle) {
    tx.objectStore(STORES.BITACORA).add({
      folioLocal: folioLocal || null,
      evento: evento,
      detalle: detalle || null,
      fecha: ahoraISO()
    });
  }

  /* ------------------------------------------------------------------ */
  /* Catálogos (establecimientos y productos)                            */
  /* ------------------------------------------------------------------ */

  function validarTipo(tipo) {
    if (!ID_CATALOGO[tipo]) {
      throw new Error('Tipo de catálogo no válido: ' + tipo +
        '. Usa "establecimientos" o "productos".');
    }
  }

  // Reemplaza por completo el catálogo de un tipo (en una sola transacción)
  function guardarCatalogo(tipo, elementos) {
    return new Promise(function (resolve) {
      validarTipo(tipo);
      resolve();
    }).then(function () {
      var campoId = ID_CATALOGO[tipo];
      var guardadoEn = ahoraISO();

      return transaccion([STORES.CATALOGOS], 'readwrite', function (tx, fijar, abortar) {
        var store = tx.objectStore(STORES.CATALOGOS);
        var indice = store.index('por_tipo');

        recorrer(indice, global.IDBKeyRange.only(tipo), function (cursor) {
          cursor.delete();
        }, function () {
          for (var i = 0; i < elementos.length; i++) {
            var id = elementos[i][campoId];
            if (id === undefined || id === null) {
              abortar(new Error('Elemento de ' + tipo + ' sin ' + campoId + ' (posición ' + i + ').'));
              return;
            }
            store.put({ tipo: tipo, id: id, guardadoEn: guardadoEn, datos: elementos[i] });
          }
          fijar(elementos.length);
        });
      });
    });
  }

  function obtenerCatalogo(tipo) {
    return new Promise(function (resolve) {
      validarTipo(tipo);
      resolve();
    }).then(function () {
      return transaccion([STORES.CATALOGOS], 'readonly', function (tx, fijar) {
        var peticion = tx.objectStore(STORES.CATALOGOS).index('por_tipo').getAll(tipo);
        peticion.onsuccess = function () {
          fijar(peticion.result.map(function (registro) {
            return registro.datos;
          }));
        };
      });
    });
  }

  function obtenerElementoCatalogo(tipo, id) {
    return new Promise(function (resolve) {
      validarTipo(tipo);
      resolve();
    }).then(function () {
      return transaccion([STORES.CATALOGOS], 'readonly', function (tx, fijar) {
        var peticion = tx.objectStore(STORES.CATALOGOS).get([tipo, id]);
        peticion.onsuccess = function () {
          fijar(peticion.result ? peticion.result.datos : null);
        };
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Outbox de visitas                                                   */
  /* ------------------------------------------------------------------ */

  function generarFolio() {
    return 'V-' + Date.now().toString(36).toUpperCase() + '-' +
      Math.random().toString(36).slice(2, 7).toUpperCase();
  }

  function prepararVisita(visita, estado) {
    var registro = copiar(visita);
    registro.folioLocal = registro.folioLocal || generarFolio();
    registro.fechaCreacion = registro.fechaCreacion || ahoraISO();
    registro.estado = estado;
    registro.intentos = 0;
    registro.ultimoError = null;
    registro.fechaSincronizacion = estado === ESTADOS.SINCRONIZADO ? ahoraISO() : null;
    return registro;
  }

  function insertarVisita(visita, estado, evento) {
    return new Promise(function (resolve) {
      if (!visita || visita.idTienda === undefined || visita.idTienda === null) {
        throw new Error('La visita necesita al menos idTienda.');
      }
      resolve(prepararVisita(visita, estado));
    }).then(function (registro) {
      return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar) {
        // add() (no put) para que un folio repetido falle en vez de sobrescribir
        tx.objectStore(STORES.OUTBOX).add(registro);
        anotar(tx, registro.folioLocal, evento, { idTienda: registro.idTienda });
        fijar(registro);
      });
    });
  }

  // Sin red: la visita entra a la cola como 'pendiente'
  function encolarVisita(visita) {
    return insertarVisita(visita, ESTADOS.PENDIENTE, 'encolada');
  }

  // Con red y POST exitoso: se guarda directamente como 'sincronizado'
  function registrarVisitaSincronizada(visita) {
    return insertarVisita(visita, ESTADOS.SINCRONIZADO, 'sincronizada_en_linea');
  }

  function obtenerVisita(folioLocal) {
    return transaccion([STORES.OUTBOX], 'readonly', function (tx, fijar) {
      var peticion = tx.objectStore(STORES.OUTBOX).get(folioLocal);
      peticion.onsuccess = function () {
        fijar(peticion.result || null);
      };
    });
  }

  function ordenarPorFecha(visitas) {
    return visitas.sort(function (a, b) {
      return a.fechaCreacion < b.fechaCreacion ? -1 : a.fechaCreacion > b.fechaCreacion ? 1 : 0;
    });
  }

  // Todas las visitas, o solo las de un estado
  function obtenerVisitas(estado) {
    return transaccion([STORES.OUTBOX], 'readonly', function (tx, fijar) {
      var store = tx.objectStore(STORES.OUTBOX);
      var peticion = estado ? store.index('por_estado').getAll(estado) : store.getAll();
      peticion.onsuccess = function () {
        fijar(ordenarPorFecha(peticion.result));
      };
    });
  }

  // Lo que falta por enviar: 'pendiente' + 'error' (reintentos), de la más antigua a la más nueva
  function obtenerPendientes() {
    return Promise.all([
      obtenerVisitas(ESTADOS.PENDIENTE),
      obtenerVisitas(ESTADOS.ERROR)
    ]).then(function (listas) {
      return ordenarPorFecha(listas[0].concat(listas[1]));
    });
  }

  // Edita una visita no sincronizada (RN-07). Si estaba en 'error', vuelve a 'pendiente'.
  function actualizarVisita(folioLocal, cambios) {
    return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(STORES.OUTBOX);
      var peticion = store.get(folioLocal);

      peticion.onsuccess = function () {
        var actual = peticion.result;
        if (!actual) {
          abortar(errorNoEncontrada(folioLocal));
          return;
        }
        if (actual.estado === ESTADOS.SINCRONIZADO) {
          abortar(errorInmutable(folioLocal));
          return;
        }

        var nueva = Object.assign(copiar(actual), cambios || {});
        // Campos que controla el motor y no se pueden cambiar desde fuera
        nueva.folioLocal = actual.folioLocal;
        nueva.fechaCreacion = actual.fechaCreacion;
        nueva.estado = ESTADOS.PENDIENTE;
        nueva.intentos = actual.intentos;
        nueva.fechaSincronizacion = null;

        store.put(nueva);
        anotar(tx, folioLocal, 'editada', { campos: Object.keys(cambios || {}) });
        fijar(nueva);
      };
    });
  }

  // Elimina una visita no sincronizada (RN-07)
  function eliminarVisita(folioLocal) {
    return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(STORES.OUTBOX);
      var peticion = store.get(folioLocal);

      peticion.onsuccess = function () {
        var actual = peticion.result;
        if (!actual) {
          abortar(errorNoEncontrada(folioLocal));
          return;
        }
        if (actual.estado === ESTADOS.SINCRONIZADO) {
          abortar(errorInmutable(folioLocal));
          return;
        }
        store.delete(folioLocal);
        anotar(tx, folioLocal, 'eliminada', null);
        fijar(true);
      };
    });
  }

  /*
   * Marca una visita como 'sincronizado' tras un POST exitoso.
   * Es idempotente: si ya estaba sincronizada no cambia nada y regresa cambio:false.
   * Así, si el evento sync y el respaldo 'online' intentan marcar la misma visita,
   * solo el primero la registra.
   */
  function marcarSincronizada(folioLocal, respuestaServidor) {
    return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(STORES.OUTBOX);
      var peticion = store.get(folioLocal);

      peticion.onsuccess = function () {
        var actual = peticion.result;
        if (!actual) {
          abortar(errorNoEncontrada(folioLocal));
          return;
        }
        if (actual.estado === ESTADOS.SINCRONIZADO) {
          fijar({ visita: actual, cambio: false });
          return;
        }

        var nueva = copiar(actual);
        nueva.estado = ESTADOS.SINCRONIZADO;
        nueva.fechaSincronizacion = ahoraISO();
        nueva.ultimoError = null;
        if (respuestaServidor !== undefined) {
          nueva.respuestaServidor = respuestaServidor;
        }

        store.put(nueva);
        anotar(tx, folioLocal, 'sincronizada', { intentos: nueva.intentos });
        fijar({ visita: nueva, cambio: true });
      };
    });
  }

  // Marca un intento de envío fallido. No toca visitas ya sincronizadas.
  function marcarError(folioLocal, mensaje) {
    return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(STORES.OUTBOX);
      var peticion = store.get(folioLocal);

      peticion.onsuccess = function () {
        var actual = peticion.result;
        if (!actual) {
          abortar(errorNoEncontrada(folioLocal));
          return;
        }
        if (actual.estado === ESTADOS.SINCRONIZADO) {
          fijar({ visita: actual, cambio: false });
          return;
        }

        var nueva = copiar(actual);
        nueva.estado = ESTADOS.ERROR;
        nueva.intentos = (actual.intentos || 0) + 1;
        nueva.ultimoError = String(mensaje || 'Error desconocido');

        store.put(nueva);
        anotar(tx, folioLocal, 'error_envio', { intentos: nueva.intentos, mensaje: nueva.ultimoError });
        fijar({ visita: nueva, cambio: true });
      };
    });
  }

  // "Purgar Historial Sincronizado": única forma de quitar visitas sincronizadas (RN-07)
  function purgarSincronizados() {
    return transaccion([STORES.OUTBOX, STORES.BITACORA], 'readwrite', function (tx, fijar) {
      var indice = tx.objectStore(STORES.OUTBOX).index('por_estado');
      var total = 0;

      recorrer(indice, global.IDBKeyRange.only(ESTADOS.SINCRONIZADO), function (cursor) {
        cursor.delete();
        total++;
      }, function () {
        anotar(tx, null, 'purga_sincronizados', { eliminadas: total });
        fijar(total);
      });
    });
  }

  // Resumen para la interfaz / panel de supervisión
  function contarPorEstado() {
    return transaccion([STORES.OUTBOX], 'readonly', function (tx, fijar) {
      var indice = tx.objectStore(STORES.OUTBOX).index('por_estado');
      var conteo = { pendiente: 0, sincronizado: 0, error: 0 };
      var claves = [ESTADOS.PENDIENTE, ESTADOS.SINCRONIZADO, ESTADOS.ERROR];
      var restantes = claves.length;

      claves.forEach(function (estado) {
        var peticion = indice.count(estado);
        peticion.onsuccess = function () {
          conteo[estado] = peticion.result;
          restantes--;
          if (restantes === 0) {
            fijar(conteo);
          }
        };
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Bitácora local                                                      */
  /* ------------------------------------------------------------------ */

  function registrarEvento(folioLocal, evento, detalle) {
    return transaccion([STORES.BITACORA], 'readwrite', function (tx, fijar) {
      anotar(tx, folioLocal, evento, detalle);
      fijar(true);
    });
  }

  // Bitácora completa o solo la de un folio, en orden cronológico
  function obtenerBitacora(folioLocal) {
    return transaccion([STORES.BITACORA], 'readonly', function (tx, fijar) {
      var store = tx.objectStore(STORES.BITACORA);
      var peticion = folioLocal ? store.index('por_folio').getAll(folioLocal) : store.getAll();
      peticion.onsuccess = function () {
        fijar(peticion.result);
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* API pública                                                         */
  /* ------------------------------------------------------------------ */

  global.DBHelper = Object.freeze({
    NOMBRE: DB_NOMBRE,
    VERSION: DB_VERSION,
    STORES: STORES,
    ESTADOS: ESTADOS,

    abrir: abrir,

    // Catálogos
    guardarCatalogo: guardarCatalogo,
    obtenerCatalogo: obtenerCatalogo,
    obtenerElementoCatalogo: obtenerElementoCatalogo,

    // Outbox
    generarFolio: generarFolio,
    encolarVisita: encolarVisita,
    registrarVisitaSincronizada: registrarVisitaSincronizada,
    obtenerVisita: obtenerVisita,
    obtenerVisitas: obtenerVisitas,
    obtenerPendientes: obtenerPendientes,
    actualizarVisita: actualizarVisita,
    eliminarVisita: eliminarVisita,
    marcarSincronizada: marcarSincronizada,
    marcarError: marcarError,
    purgarSincronizados: purgarSincronizados,
    contarPorEstado: contarPorEstado,

    // Bitácora
    registrarEvento: registrarEvento,
    obtenerBitacora: obtenerBitacora
  });
})(typeof self !== 'undefined' ? self : this);
