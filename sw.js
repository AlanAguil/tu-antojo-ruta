// ---------------------------------------------------------------------------
// Módulo 1: App Shell, estrategias de caché, TTL y limpieza FIFO
// (la sincronización en segundo plano la agrega el módulo 3)
// ---------------------------------------------------------------------------

// Cachés versionadas
const CACHE_SHELL = 'app-shell-v1';
const CACHE_CATALOGOS = 'catalogos-v1';
const CACHE_IMAGENES = 'imagenes-v1';
const CACHE_HISTORIAL = 'historial-v1';

// Límites y tiempos de vida
const LIMITE_IMAGENES = 30;
const TTL_ESTABLECIMIENTOS = 24 * 60 * 60; // 24 horas en segundos
const TTL_PRODUCTOS = 12 * 60 * 60;        // 12 horas en segundos
const TTL_IMAGENES = 12 * 60 * 60;         // 12 horas en segundos

// App Shell: vistas, estilos, iconos y módulos JS
const ARCHIVOS_SHELL = [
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

// ---------------------------------------------------------------------------
// Ciclo de vida
// ---------------------------------------------------------------------------

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL)
      .then((cache) => cache.addAll(ARCHIVOS_SHELL))
      .then(() => self.skipWaiting())
  );
});

// Limpia las cachés obsoletas con Promise.all()
self.addEventListener('activate', (event) => {
  const listaBlanca = [CACHE_SHELL, CACHE_CATALOGOS, CACHE_IMAGENES, CACHE_HISTORIAL];

  event.waitUntil(
    caches.keys()
      .then((nombresCaches) => {
        return Promise.all(
          nombresCaches.map((nombreCache) => {
            if (!listaBlanca.includes(nombreCache)) {
              return caches.delete(nombreCache);
            }
          })
        );
      })
      .then(() => self.clients.claim())
  );
});

// ---------------------------------------------------------------------------
// Enrutado de peticiones
// ---------------------------------------------------------------------------

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  if (url.pathname.includes('/api/establecimientos')) {
    event.respondWith(cacheFirstConTtl(event.request, CACHE_CATALOGOS, TTL_ESTABLECIMIENTOS));
    return;
  }

  if (url.pathname.includes('/api/productos')) {
    event.respondWith(cacheFirstConTtl(event.request, CACHE_CATALOGOS, TTL_PRODUCTOS));
    return;
  }

  if (event.request.destination === 'image' && url.pathname.includes('/imagenes/')) {
    event.respondWith(cacheFirstConTtl(event.request, CACHE_IMAGENES, TTL_IMAGENES));
    return;
  }

  if (url.pathname.includes('/api/historial')) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  // Resto de rutas del mismo origen: App Shell
  if (url.origin === location.origin) {
    event.respondWith(cacheFirst(event.request));
  }
});

// ---------------------------------------------------------------------------
// Estrategias
// ---------------------------------------------------------------------------

// Cache First simple para el App Shell
function cacheFirst(request) {
  return caches.match(request)
    .then((respuestaCache) => respuestaCache || fetch(request));
}

// Cache First con TTL (x-sw-timestamp). Si venció, se refresca desde la red.
function cacheFirstConTtl(request, nombreCache, ttlSegundos) {
  return caches.match(request)
    .then((respuestaCache) => {
      if (respuestaCache && esRespuestaFresca(respuestaCache, ttlSegundos)) {
        return respuestaCache;
      }

      return fetch(request)
        .then((respuestaRed) => {
          return crearRespuestaConTimestamp(respuestaRed)
            .then((respuestaConTimestamp) => {
              return caches.open(nombreCache)
                .then((cache) => {
                  cache.put(request, respuestaConTimestamp.clone());
                  if (nombreCache === CACHE_IMAGENES) {
                    limpiarCacheLimitado(CACHE_IMAGENES, LIMITE_IMAGENES);
                  }
                  return respuestaConTimestamp;
                });
            });
        })
        .catch(() => {
          // Sin red: se usa lo guardado aunque haya vencido
          return respuestaCache || new Response('', { status: 503 });
        });
    });
}

// Network First para el historial
function networkFirst(request) {
  return fetch(request)
    .then((respuestaRed) => {
      return caches.open(CACHE_HISTORIAL)
        .then((cache) => {
          cache.put(request, respuestaRed.clone());
          return respuestaRed;
        });
    })
    .catch(() => {
      return caches.match(request)
        .then((respuestaCache) => {
          if (respuestaCache) {
            return respuestaCache;
          }

          return new Response(
            JSON.stringify({ ok: false, mensaje: 'Sin conexión' }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        });
    });
}

// ---------------------------------------------------------------------------
// Utilidades de TTL y FIFO
// ---------------------------------------------------------------------------

// Copia la respuesta agregando la cabecera x-sw-timestamp con la hora actual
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

// Compara la edad del recurso contra su tiempo de vida
function esRespuestaFresca(respuesta, maxSegundos) {
  const timestampGuardado = respuesta.headers.get('x-sw-timestamp');
  if (!timestampGuardado) {
    return false;
  }

  const edadSegundos = (Date.now() - parseInt(timestampGuardado, 10)) / 1000;
  return edadSegundos < maxSegundos;
}

// FIFO: elimina el elemento más antiguo mientras se pase del máximo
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
