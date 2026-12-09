importScripts('./db-helper.js');

const URL_API = 'https://tu-antojo-ruta-api.duckdns.org/api';
const ENDPOINT_VISITAS = `${URL_API}/visitas`;

const CACHE_SHELL = 'app-shell-v11';
const CACHE_CATALOGOS = 'catalogos-v11';
const CACHE_IMAGENES = 'imagenes-v11';
const CACHE_HISTORIAL = 'historial-v11';
const LIMITE_IMAGENES = 30; 
const TTL_ESTABLECIMIENTOS = 24 * 60 * 60; 
const TTL_PRODUCTOS = 12 * 60 * 60; 
const TTL_IMAGENES = 12 * 60 * 60; 
const TTL_HISTORIAL = 24 * 60 * 60; 

const PRECACHE_URLS = [
    './',
    './index.html',
    './styles.css',
    './manifest.json',
    './db-helper.js',
    './geo-helper.js',
    './camera-helper.js',
    './reglas-negocio.js',
    './app.js',
    './icons/icon-192.png',
    './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_SHELL)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    const listaBlanca = [CACHE_SHELL, CACHE_CATALOGOS, CACHE_IMAGENES, CACHE_HISTORIAL];

    event.waitUntil(
        caches.keys()
            .then((nombresCaches) => {
                return Promise.all(
                    nombresCaches.map((nombreCache) => {
                        if (!listaBlanca.includes(nombreCache)) {
                            console.log('[SW] Purgando contenedor obsoleto:', nombreCache);
                            return caches.delete(nombreCache);
                        }
                    })
                );
            })
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') {
        return;
    }

    const url = new URL(event.request.url);

    if (url.pathname.includes('/api/establecimientos')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_CATALOGOS, TTL_ESTABLECIMIENTOS));
        return;
    }

    if (url.pathname.includes('/api/productos')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_CATALOGOS, TTL_PRODUCTOS));
        return;
    }


    if (event.request.destination === 'image' && url.pathname.includes('/imagenes/')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_IMAGENES, TTL_IMAGENES));
        return;
    }

    // Historial de visitas Network First (solo GET; los POST pasan directo a la red)
    if (url.pathname.includes('/api/visitas')) {
        event.respondWith(networkFirstEvolucionado(event.request, CACHE_HISTORIAL, TTL_HISTORIAL));
        return;
    }

    // App Shell Cache First
    if (url.origin === location.origin) {
        event.respondWith(cacheFirst(event.request));
    }
});

// Cache First simple del App Shell
function cacheFirst(request) {
    return caches.match(request)
        .then((cachedResponse) => cachedResponse || fetch(request))
        .catch(() => {
            // Sin red y sin copia: una navegación (por ejemplo, index.html?origen=pwa) recibe el App Shell
            if (request.mode === 'navigate') {
                return caches.match('./index.html', { ignoreSearch: true });
            }
            return Response.error();
        });
}

function limpiarCacheLimitado(nombreCache, maxElementos) {
    return caches.open(nombreCache)
        .then((cache) => {
            return cache.keys()
                .then((keys) => {
                    if (keys.length > maxElementos) {
                        return cache.delete(keys[0])
                            .then(() => limpiarCacheLimitado(nombreCache, maxElementos));
                    }
                });
        });
}

function crearRespuestaConTimestamp(respuestaOriginal) {
    const nuevasCabeceras = new Headers(respuestaOriginal.headers);

    nuevasCabeceras.append('x-sw-timestamp', Date.now().toString());

    return respuestaOriginal.blob()
        .then((cuerpoBlob) => {
            return new Response(cuerpoBlob, {
                status: respuestaOriginal.status,
                statusText: respuestaOriginal.statusText,
                headers: nuevasCabeceras
            });
        });
}

function esRespuestaFresca(respuesta, maxSegundos) {
    if (!respuesta) return false;

    const timestampGuardado = respuesta.headers.get('x-sw-timestamp');
    if (!timestampGuardado) return false; 

    const fechaGuardada = parseInt(timestampGuardado, 10);
    const fechaActual = Date.now();
    const diferenciaSegundos = (fechaActual - fechaGuardada) / 1000;

    console.log(`[SW] Edad del recurso inyectado: ${diferenciaSegundos.toFixed(1)}s (Máximo permitido: ${maxSegundos}s)`);

    return diferenciaSegundos < maxSegundos;
}

function cacheFirstEvolucionado(request, nombreCache, ttlSegundos) {
    return caches.match(request)
        .then((respuestaCache) => {
            if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
                return respuestaCache;
            }

            console.log('[SW] Recurso no disponible o expirado. Solicitando a la red:', request.url);

            return fetch(request)
                .then((respuestaRed) => {
                    if (respuestaRed.status !== 200) {
                        // Un 404 o 500 no se guarda; si hay una copia vencida es mejor que el error
                        return respuestaCache || respuestaRed;
                    }

                    return crearRespuestaConTimestamp(respuestaRed)
                        .then((respuestaConTimestamp) => {
                            return caches.open(nombreCache)
                                .then((cache) => cache.put(request, respuestaConTimestamp.clone()))
                                .then(() => {
                                    // FIFO después de guardar, para contar también la imagen nueva
                                    if (nombreCache === CACHE_IMAGENES) {
                                        return limpiarCacheLimitado(nombreCache, LIMITE_IMAGENES);
                                    }
                                })
                                .then(() => respuestaConTimestamp);
                        });
                })
                .catch(() => {
                    return respuestaCache || new Response(
                        JSON.stringify({
                            error: true,
                            mensaje: 'Servicio no disponible sin red'
                        }),
                        {
                            status: 503,
                            headers: { 'Content-Type': 'application/json' }
                        }
                    );
                });
        });
}

function networkFirstEvolucionado(request, nombreCache, ttlSegundos) {
    return fetch(request)
        .then((respuestaRed) => {
            if (respuestaRed.status === 200) {
                return crearRespuestaConTimestamp(respuestaRed)
                    .then((respuestaConTimestamp) => {
                        return caches.open(nombreCache)
                            .then((cache) => cache.put(request, respuestaConTimestamp.clone()))
                            .then(() => respuestaConTimestamp);
                    });
            }
            return respuestaRed;
        })
        .catch(() => {
            console.warn('[SW] Falla de red. Verificando respaldo en caché con TTL inyectado...');

            return caches.match(request)
                .then((respuestaCache) => {
                    if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
                        return respuestaCache;
                    }

                    return new Response(
                        JSON.stringify({
                            error: true,
                            mensaje: "La conexión falló y los datos locales han expirado o no existen."
                        }),
                        {
                            status: 503,
                            headers: { 'Content-Type': 'application/json' }
                        }
                    );
                });
        });
}


const ETIQUETA_SYNC = 'sync-visitas';
let sincronizandoPendientesSW = false;

// Un envío colgado no debe dejar el evento sync abierto indefinidamente
const TIEMPO_LIMITE_POST_MS = 10000;

// Resultado de cada visita en el barrido
const RESULTADO_ENVIO = {
    ENVIADA: 'enviada',
    FALLIDA: 'fallida',     // Se reintenta: sin red, tiempo agotado o error 5xx
    RECHAZADA: 'rechazada'  // 4xx: el servidor no la acepta, ya no se reintenta
};

function notificarClientesActualizacion(resultado) {
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientes) => {
            clientes.forEach((cliente) => {
                cliente.postMessage({
                    tipo: 'OUTBOX_SINCRONIZADO',
                    enviadas: resultado.enviadas,
                    fallidas: resultado.fallidas,
                    rechazadas: resultado.rechazadas,
                    timestamp: Date.now()
                });
            });
        });
}

// Igual que esRechazoDelServidor() de app.js: 408 y 429 sí se pueden reintentar
function esRechazoDelServidorSW(error) {
    return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

function enviarYMarcarVisitaSW(visita) {
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), TIEMPO_LIMITE_POST_MS);

    return fetch(ENDPOINT_VISITAS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            folioLocal: visita.folioLocal,
            idTienda: visita.idTienda,
            fechaCreacion: visita.fechaCreacion,
            pedido: visita.pedido || null,
            observacionAnaquel: visita.observacionAnaquel || null,
            registroVisita: visita.registroVisita || null
        }),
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
        .finally(() => clearTimeout(temporizador))
        .then(
            (respuestaServidor) => {
                return DBHelper.marcarSincronizada(visita.folioLocal, respuestaServidor)
                    .then(() => RESULTADO_ENVIO.ENVIADA);
            },
            // Solo los fallos del envío marcan 'error' o 'rechazado'; una visita que el servidor ya recibió no
            (error) => {
                const mensaje = error.name === 'AbortError'
                    ? `El servidor no respondió en ${TIEMPO_LIMITE_POST_MS / 1000} s`
                    : error.message;
                console.warn('[SW-Sync] Falló el envío de', visita.folioLocal, mensaje);

                if (esRechazoDelServidorSW(error)) {
                    return DBHelper.marcarRechazada(visita.folioLocal, mensaje)
                        .then(() => RESULTADO_ENVIO.RECHAZADA)
                        .catch(() => RESULTADO_ENVIO.FALLIDA);
                }

                return DBHelper.marcarError(visita.folioLocal, mensaje)
                    .then(() => RESULTADO_ENVIO.FALLIDA)
                    .catch(() => RESULTADO_ENVIO.FALLIDA);
            }
        )
        .catch((error) => {
            // El POST llegó pero no se pudo marcar: sigue pendiente y el servidor ignora el folio repetido
            console.warn('[SW-Sync] No se pudo marcar', visita.folioLocal, error.message);
            return RESULTADO_ENVIO.FALLIDA;
        });
}

function contarResultados(resultados, tipo) {
    return resultados.filter((resultado) => resultado === tipo).length;
}

function sincronizarPendientesSW() {
    if (sincronizandoPendientesSW) {
        console.log('[SW-Sync] Ya hay una sincronización en curso.');
        return Promise.resolve({ enviadas: 0, fallidas: 0, rechazadas: 0 });
    }

    sincronizandoPendientesSW = true;
    console.log('[SW-Sync] Ejecutando barrido de visitas pendientes...');

    return DBHelper.obtenerPendientes()
        .then((pendientes) => {
            if (pendientes.length === 0) {
                console.log('[SW-Sync] Cola limpia. Nada por sincronizar.');
                return { enviadas: 0, fallidas: 0, rechazadas: 0 };
            }

            return Promise.all(pendientes.map(enviarYMarcarVisitaSW))
                .then((resultados) => {
                    return {
                        enviadas: contarResultados(resultados, RESULTADO_ENVIO.ENVIADA),
                        fallidas: contarResultados(resultados, RESULTADO_ENVIO.FALLIDA),
                        rechazadas: contarResultados(resultados, RESULTADO_ENVIO.RECHAZADA)
                    };
                });
        })
        .finally(() => {
            sincronizandoPendientesSW = false;
        });
}

self.addEventListener('sync', (event) => {
    console.log('[SW-Sync] Evento sync disparado con etiqueta:', event.tag);

    if (event.tag === ETIQUETA_SYNC) {
        event.waitUntil(
            sincronizarPendientesSW()
                .then((resultado) => {
                    return notificarClientesActualizacion(resultado)
                        .then(() => {
                            // Solo las fallidas piden reintento; las rechazadas ya no se reenvían
                            if (resultado.fallidas > 0) {
                                throw new Error('Quedaron visitas sin enviar');
                            }
                        });
                })
        );
    }
});

// Página -> SW: el botón "Sincronizar ahora" pide un barrido con postMessage
self.addEventListener('message', (event) => {
    if (event.data && event.data.tipo === 'SINCRONIZAR_AHORA') {
        console.log('[SW-Sync] La página pidió sincronizar ahora.');
        event.waitUntil(
            sincronizarPendientesSW()
                .then(notificarClientesActualizacion)
        );
    }
});
