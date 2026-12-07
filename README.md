# TuAntojo Ruta

PWA de Preventa, Logística y Auditoría de Punto de Venta (offline-first, JavaScript Vanilla).

Asignatura: Desarrollo de Aplicaciones Web Progresivas (PWA)

## Equipo y módulos

| Módulo | Responsable | Archivos principales |
|---|---|---|
| 1 – Arquitectura Base, Cache API e Instalabilidad | Laura Lizet Pérez Bosques | `index.html`, `manifest.json`, `sw.js`, `app.js`, `styles.css`, `icons/` |
| 2 – Motor de Persistencia (IndexedDB + Outbox) | Ximena Pulido Gutiérrez | `db-helper.js` |
| 3 (parte 1) – Background Sync API | Alan Yahir Canchola Aguilar | `sw.js` (evento `sync`), `app.js` |
| 3 (parte 2) – Cámara y GPS | Axel Solano Castillo | `camera-helper.js`, `geo-helper.js` |
| 4 – Lógica de Negocio y Panel de Supervisión | Angel Gustavo Ortuño Rogel | `app.js` |

## Restricciones del proyecto

1. 100% JavaScript Vanilla: sin frameworks ni librerías de PWA o base de datos (Workbox, Dexie, idb, PouchDB).
2. Cero `async` / `await`: solo `new Promise()`, `.then()`, `.catch()` y `Promise.all()`.
3. Despliegue en GitHub Pages bajo HTTPS con rutas relativas (`./`).

## Estructura del proyecto

```
tu-antojo-ruta/
├── index.html         App Shell
├── manifest.json      Instalabilidad (Android / iOS)
├── sw.js              Service Worker: estrategias de caché
├── app.js             Instalación, aviso iOS y registro del Service Worker
├── db-helper.js       Módulo 2: IndexedDB + Outbox
├── geo-helper.js      Módulo 3: geolocalización (pendiente)
├── camera-helper.js   Módulo 3: cámara (pendiente)
├── styles.css
└── icons/             icon-192.png, icon-512.png
```

## Módulo 1 – Arquitectura Base, Cache API e Instalabilidad

Responsable: Laura Lizet Pérez Bosques

### App Shell (`index.html`)

- Carga `styles.css` y los módulos JS en orden: `db-helper.js`, `geo-helper.js`, `camera-helper.js`, `app.js`.
- Enlaza `manifest.json` y define `theme-color` (`#c0392b`).
- Soporte iOS: `<link rel="apple-touch-icon">`, `apple-mobile-web-app-capable` y `apple-mobile-web-app-title`.
- Incluye la etiqueta `<video autoplay playsinline muted>` que usará el módulo de cámara (`playsinline` evita que iOS abra el video en pantalla completa).

### Manifest (`manifest.json`)

| Propiedad | Valor |
|---|---|
| `name` / `short_name` | TuAntojo Ruta / TuAntojo |
| `start_url` | `./index.html` |
| `scope` | `./` |
| `display` | `standalone` |
| `orientation` | `portrait` |
| `theme_color` / `background_color` | `#c0392b` / `#ffffff` |
| `icons` | PNG 192x192 (`any maskable`) y 512x512 |

### Instalación (`app.js`)

- **Android / Chrome:** captura `beforeinstallprompt`, guarda el evento y muestra el botón propio
  "Instalar App". Al aceptar o al dispararse `appinstalled`, el botón se oculta.
- **iOS / Safari:** `esIos()` detecta iPhone, iPad o iPod por el `userAgent`, y `estaInstalada()`
  revisa `navigator.standalone` o `matchMedia('(display-mode: standalone)')`. Si es iOS y la app no
  está instalada, muestra las instrucciones manuales: Compartir → Agregar a inicio.
- Registra `./sw.js` en el evento `load` usando `.then()` / `.catch()`.

### Estrategias de caché (`sw.js`)

| Caché | Recursos (ruta que contiene) | Estrategia (función) | TTL | Límite |
|---|---|---|---|---|
| `app-shell-v1` | Vistas, estilos, iconos y módulos JS (precaché) | Cache First (`cacheFirst`) | — | — |
| `catalogos-v1` | `/api/establecimientos` | Cache First con TTL (`cacheFirstEvolucionado`) | 24 h | — |
| `catalogos-v1` | `/api/productos` | Cache First con TTL (`cacheFirstEvolucionado`) | 12 h | — |
| `imagenes-v1` | `/imagenes/` con `request.destination === 'image'` | Cache First con TTL + FIFO (`cacheFirstEvolucionado`) | 12 h | 30 elementos |
| `historial-v1` | `/api/historial` | Network First (`networkFirstEvolucionado`) | 24 h (respaldo) | — |

- **Instalación:** `install` precachea el App Shell (`PRECACHE_URLS`) y llama a `skipWaiting()`.
- **Control de versiones:** `activate` borra con `Promise.all()` toda caché que no esté en la lista
  blanca y después llama a `clients.claim()`. Para publicar una versión nueva basta con cambiar el
  sufijo (`-v1` → `-v2`).
- **TTL con `x-sw-timestamp`:** antes de guardar una respuesta, `crearRespuestaConTimestamp()` la
  reconstruye agregando la cabecera `x-sw-timestamp` con `Date.now()`. `esRespuestaFresca()` compara
  esa marca contra el TTL; si expiró (o no tiene marca) se vuelve a pedir a la red.
- **FIFO:** `limpiarCacheLimitado()` elimina la entrada más antigua (`keys[0]`) hasta dejar la caché
  de imágenes en 30 elementos. Solo se aplica a `imagenes-v1`.
- **Solo respuestas 200:** las respuestas 404 o 500 no se guardan en caché.
- **Sin red (Cache First):** si la copia en caché expiró pero no hay red, se entrega esa copia
  vencida; si no existe ninguna, se regresa un JSON `{ error: true, mensaje: 'Servicio no disponible sin red' }`
  con estado 503.
- **Sin red (Network First):** se usa la copia en caché solo si sigue dentro de su TTL; si no, se
  regresa un JSON `{ error: true, mensaje: ... }` en lugar de fallar.
- Solo se interceptan peticiones `GET`; los `POST` del Outbox pasan directo a la red.

## Módulo 2 – Motor de Persistencia (IndexedDB + Patrón Outbox)

Responsable: Ximena Pulido Gutiérrez · Archivo: `db-helper.js`

Mini-wrapper propio sobre IndexedDB, sin librerías y sin `async/await`. Toda la asincronía usa
`new Promise()`, `.then()`, `.catch()` y `Promise.all()`. Expone el objeto global `DBHelper`,
que funciona tanto en la página como en el Service Worker (`importScripts('./db-helper.js')`).

### Base de datos

- Nombre: `tuantojo-ruta-db` · Versión: `1`
- El esquema se crea en `onupgradeneeded`.
- Cada operación se resuelve en `tx.oncomplete` y se rechaza en `tx.onerror` / `tx.onabort`,
  así la promesa solo se cumple cuando los datos ya quedaron escritos.

| Store | keyPath | Índices | Contenido |
|---|---|---|---|
| `catalogos` | `[tipo, id]` | `por_tipo` | Establecimientos (`id = idTienda`) y productos (`id = sku`) para trabajar sin red |
| `outbox_visitas` | `folioLocal` | `por_estado`, `por_tienda`, `por_fecha` | Visitas completas (pedido, observación de anaquel, registro de visita) con su estado de sincronización |
| `bitacora_local` | `id` (autoIncrement) | `por_folio`, `por_fecha` | Registro de eventos: encolada, editada, error_envio, sincronizada, purga… |

### Estados de una visita

```
           encolarVisita()                marcarSincronizada()
 (nueva) ─────────────────► pendiente ─────────────────────────► sincronizado
                              │  ▲                                    ▲
               marcarError()  │  │ actualizarVisita()                 │
                              ▼  │                                    │
                             error ───────────────────────────────────┘
                                         marcarSincronizada()

 registrarVisitaSincronizada()  → entra directo como sincronizado (POST exitoso con red)
 purgarSincronizados()          → única forma de borrar visitas sincronizadas (RN-07)
```

- **RN-07 (inmutabilidad):** `actualizarVisita()` y `eliminarVisita()` rechazan con
  `RegistroInmutableError` si la visita ya está `sincronizado`.
- **Sin duplicados:** `marcarSincronizada()` es idempotente; si la visita ya estaba sincronizada
  regresa `{ cambio: false }` y no la vuelve a registrar.
- Un folio repetido no sobrescribe una visita existente (`add()` en lugar de `put()`).

### API de `DBHelper`

| Función | Regresa | Uso |
|---|---|---|
| `guardarCatalogo(tipo, elementos)` | número guardado | Reemplaza el catálogo `'establecimientos'` o `'productos'` |
| `obtenerCatalogo(tipo)` | arreglo | Lista del catálogo |
| `obtenerElementoCatalogo(tipo, id)` | objeto o `null` | Una tienda (por `idTienda`) o un producto (por `sku`) |
| `encolarVisita(visita)` | visita | Guarda como `pendiente` (sin red) |
| `registrarVisitaSincronizada(visita)` | visita | Guarda como `sincronizado` (POST exitoso) |
| `obtenerPendientes()` | arreglo | `pendiente` + `error`, de la más antigua a la más nueva |
| `obtenerVisitas(estado?)` / `obtenerVisita(folio)` | arreglo / objeto | Consultas de la bandeja |
| `actualizarVisita(folio, cambios)` / `eliminarVisita(folio)` | visita / `true` | Solo para visitas no sincronizadas |
| `marcarSincronizada(folio, respuesta?)` | `{ visita, cambio }` | Tras un envío exitoso |
| `marcarError(folio, mensaje)` | `{ visita, cambio }` | Tras un envío fallido (suma `intentos`) |
| `purgarSincronizados()` | número eliminado | Botón "Purgar Historial Sincronizado" |
| `contarPorEstado()` | `{ pendiente, sincronizado, error }` | Indicadores para la interfaz |
| `obtenerBitacora(folio?)` / `registrarEvento(folio, evento, detalle)` | arreglo / `true` | Bitácora local |

### Ejemplo

```js
DBHelper.encolarVisita({
  idTienda: 7,
  pedido: { items: [], totalPedido: 0, metodoPago: 'contado' },
  observacionAnaquel: { estadoExhibidor: 'optimo' },
  registroVisita: { coordenadas: { lat: 0, lng: 0, precisionMetros: 20 } }
})
  .then((visita) => console.log('En cola:', visita.folioLocal))
  .catch((error) => console.error(error));
```
