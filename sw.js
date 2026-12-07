const CACHE_SHELL = 'app-shell-v1';
const CACHE_CATALOGOS = 'catalogos-v1';
const CACHE_IMAGENES = 'imagenes-v1';
const CACHE_HISTORIAL = 'historial-v1';
const LIMITE_IMAGENES = 30; 
const TTL_ESTABLECIMIENTOS = 24 * 60 * 60; 
const TTL_PRODUCTOS = 12 * 60 * 60; 
const TTL_IMAGENES = 12 * 60 * 60; 
const TTL_HISTORIAL = 24 * 60 * 60; 

const PRECACHE_URLS = [
    './index.html',
    './styles.css',
    './manifest.json',
    './db-helper.js',
    './geo-helper.js',
    './camera-helper.js',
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
        event.respondWith(cacheFirstTTL(event.request, CACHE_CATALOGOS, TTL_ESTABLECIMIENTOS));
        return;
    }

    if (url.pathname.includes('/api/productos')) {
        event.respondWith(cacheFirstTTL(event.request, CACHE_CATALOGOS, TTL_PRODUCTOS));
        return;
    }

    // Imágenes: Cache First con TTL y FIFO
    if (url.pathname.includes('/imagenes/')) {
        event.respondWith(cacheFirstTTL(event.request, CACHE_IMAGENES, TTL_IMAGENES));
        return;
    }

    // Historial Network First
    if (url.pathname.includes('/api/historial')) {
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
        .then((cachedResponse) => cachedResponse || fetch(request));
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

function cacheFirstTTL(request, nombreCache, ttlSegundos) {
    return caches.match(request)
        .then((respuestaCache) => {
            if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
                return respuestaCache;
            }

            console.log('[SW] Recurso no disponible o expirado. Solicitando a la red:', request.url);

            return fetch(request)
                .then((respuestaRed) => {
                    if (respuestaRed.status !== 200) {
                        return respuestaRed;
                    }
                    // Inyectar timestamp antes de almacenar en la Cache API
                    return crearRespuestaConTimestamp(respuestaRed)
                        .then((respuestaConTimestamp) => {
                            return caches.open(nombreCache)
                                .then((cache) => {
                                    cache.put(request, respuestaConTimestamp.clone());
                                    if (nombreCache === CACHE_IMAGENES) {
                                        limpiarCacheLimitado(nombreCache, LIMITE_IMAGENES);
                                    }
                                    return respuestaConTimestamp;
                                });
                        });
                })
                .catch(() => {
                    // Fallback si no hay red y no hay datos guardados
                    return new Response(
                        JSON.stringify({
                            error: true,
                            mensaje: 'La conexión falló y los datos locales no existen.'
                        }),
                        { status: 404, headers: { 'Content-Type': 'application/json' } }
                    );
                });
        });
}

function networkFirst(request, nombreCache, ttlSegundos) {
    return fetch(request)
        .then((respuestaRed) => {
            if (respuestaRed.status === 200) {
                return crearRespuestaConTimestamp(respuestaRed)
                    .then((respuestaConTimestamp) => {
                        return caches.open(nombreCache)
                            .then((cache) => {
                                cache.put(request, respuestaConTimestamp.clone());
                                return respuestaConTimestamp;
                            });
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
                        { headers: { 'Content-Type': 'application/json' } }
                    );
                });
        });
}
