// Definición de contenedores versionados y límites
const CACHE_SHELL = 'app-shell-v1';
const CACHE_CATALOGOS = 'catalogos-v1';
const CACHE_IMAGENES = 'imagenes-v1';
const CACHE_HISTORIAL = 'historial-v1';
const LIMITE_ELEMENTOS = 30; // Límite máximo de elementos en cachés dinámicas (FIFO)
const TTL_ESTABLECIMIENTOS = 24 * 60 * 60; // 24 horas en segundos
const TTL_PRODUCTOS = 12 * 60 * 60; // 12 horas en segundos
const TTL_IMAGENES = 12 * 60 * 60; // 12 horas en segundos
const TTL_HISTORIAL = 24 * 60 * 60; // 24 horas en segundos

// App Shell: vistas, estilos, iconos y módulos JS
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

// Precache del App Shell en la instalación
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

    // Catálogos: Cache First con TTL
    if (url.pathname.includes('/api/establecimientos')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_CATALOGOS, TTL_ESTABLECIMIENTOS));
        return;
    }

    if (url.pathname.includes('/api/productos')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_CATALOGOS, TTL_PRODUCTOS));
        return;
    }

    // Imágenes: Cache First con TTL y FIFO
    if (event.request.destination === 'image' && url.pathname.includes('/imagenes/')) {
        event.respondWith(cacheFirstEvolucionado(event.request, CACHE_IMAGENES, TTL_IMAGENES));
        return;
    }

    // Historial: Network First
    if (url.pathname.includes('/api/historial')) {
        event.respondWith(networkFirstEvolucionado(event.request, CACHE_HISTORIAL, TTL_HISTORIAL));
        return;
    }

    // App Shell: Cache First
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
    // 1. Copiar las cabeceras originales de la respuesta
    const nuevasCabeceras = new Headers(respuestaOriginal.headers);

    // 2. Inyectar nuestra cabecera personalizada con la fecha/hora actual
    nuevasCabeceras.append('x-sw-timestamp', Date.now().toString());

    // 3. Leer el cuerpo de la respuesta como Blob y reconstruir el objeto Response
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

    // Extraer nuestra cabecera personalizada
    const timestampGuardado = respuesta.headers.get('x-sw-timestamp');
    if (!timestampGuardado) return false; // Si no tiene el timestamp inyectado, se considera obsoleta

    const fechaGuardada = parseInt(timestampGuardado, 10);
    const fechaActual = Date.now();
    const diferenciaSegundos = (fechaActual - fechaGuardada) / 1000;

    console.log(`[SW] Edad del recurso inyectado: ${diferenciaSegundos.toFixed(1)}s (Máximo permitido: ${maxSegundos}s)`);

    return diferenciaSegundos < maxSegundos;
}

function cacheFirstEvolucionado(request, nombreCache, ttlSegundos) {
    return caches.match(request)
        .then((respuestaCache) => {
            // 1. Evaluar si existe en caché y si aún está fresca según el TTL inyectado
            if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
                return respuestaCache;
            }

            console.log('[SW] Recurso no disponible o expirado. Solicitando a la red:', request.url);

            // 2. Si falló la caché o expiró, salir a la red
            return fetch(request)
                .then((respuestaRed) => {
                    // Solo se guardan respuestas correctas (evita guardar 404 o 500)
                    if (respuestaRed.status !== 200) {
                        return respuestaRed;
                    }

                    // Inyectar timestamp antes de almacenar en la Cache API
                    return crearRespuestaConTimestamp(respuestaRed)
                        .then((respuestaConTimestamp) => {
                            return caches.open(nombreCache)
                                .then((cache) => {
                                    cache.put(request, respuestaConTimestamp.clone());
                                    // Aplicar restricción de tamaño en la caché
                                    limpiarCacheLimitado(nombreCache, LIMITE_ELEMENTOS);
                                    return respuestaConTimestamp;
                                });
                        });
                })
                .catch(() => {
                    // Sin red: se entrega lo guardado aunque haya vencido, o error 503 en JSON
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
                // Transformar la respuesta inyectando el timestamp
                return crearRespuestaConTimestamp(respuestaRed)
                    .then((respuestaConTimestamp) => {
                        return caches.open(nombreCache)
                            .then((cache) => {
                                cache.put(request, respuestaConTimestamp.clone());
                                // Aplicar restricción de tamaño en la caché dinámica
                                limpiarCacheLimitado(nombreCache, LIMITE_ELEMENTOS);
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
                    // Validar existencia Y frescura del timestamp inyectado
                    if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
                        return respuestaCache;
                    }

                    // Fallback si no hay red y los datos cacheados expiraron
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
