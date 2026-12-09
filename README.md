# TuAntojo Ruta

PWA de Preventa, Logística y Auditoría de Punto de Venta (offline-first, JavaScript Vanilla).

Asignatura: Desarrollo de Aplicaciones Web Progresivas (PWA)

## Equipo y módulos

| Módulo | Responsable | Usuario en GitHub | Archivos principales |
|---|---|---|---|
| 1 – Arquitectura Base, Cache API e Instalabilidad | Laura Lizet Pérez Bosques | `Laurapb0` | `index.html`, `manifest.json`, `sw.js`, `app.js`, `styles.css`, `icons/` |
| 2 – Motor de Persistencia (IndexedDB + Outbox) | Ximena Pulido Gutiérrez | `XimenaPulido` | `db-helper.js` |
| 3 (parte 1) – Background Sync API | Alan Yahir Canchola Aguilar | `AlanAguil` | `sw.js` (eventos `sync` y `message`), `app.js` |
| 3 (parte 2) – Cámara y GPS | Axel Solano Castillo | `theisoluck` | `camera-helper.js`, `geo-helper.js` |
| 4 – Lógica de Negocio y Panel de Supervisión | Angel Gustavo Ortuño Rogel | `AngelGUst` | `reglas-negocio.js`, `app.js` |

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
├── app.js             Instalación, aviso iOS, Service Worker, Outbox, cámara/GPS y panel
├── db-helper.js       Módulo 2: IndexedDB + Outbox
├── geo-helper.js      Módulo 3: geolocalización y geocerca
├── camera-helper.js   Módulo 3: cámara y compresión de foto
├── reglas-negocio.js  Módulo 4: precios, crédito e indicadores
├── styles.css
├── icons/             icon-192.png, icon-512.png
├── imagenes/          Fotos de productos (caché de imágenes con FIFO)
└── screenshots/       Capturas del manifest (instalación enriquecida)
```

## Módulo 1 – Arquitectura Base, Cache API e Instalabilidad

Responsable: Laura Lizet Pérez Bosques

### App Shell (`index.html`)

- Carga `styles.css` y los módulos JS en orden: `db-helper.js`, `geo-helper.js`, `camera-helper.js`, `reglas-negocio.js`, `app.js`.
- Enlaza `manifest.json` y define `theme-color` (`#c0392b`).
- Soporte iOS: `<link rel="apple-touch-icon">`, `apple-mobile-web-app-capable` y `apple-mobile-web-app-title`.
  También `mobile-web-app-capable`, que Chrome pide para no marcar como obsoleta la etiqueta de Apple.
- Incluye la etiqueta `<video autoplay playsinline muted>` que usa el módulo de cámara (`playsinline` evita que iOS abra el video en pantalla completa).

### Manifest (`manifest.json`)

| Propiedad | Valor |
|---|---|
| `name` / `short_name` | TuAntojo Ruta / TuAntojo |
| `start_url` | `./index.html` |
| `scope` | `./` |
| `display` | `standalone` |
| `orientation` | `portrait` |
| `theme_color` / `background_color` | `#c0392b` / `#ffffff` |
| `id` | `./` |
| `icons` | PNG 192x192 y 512x512 (`any`) |
| `screenshots` | `movil.png` (`narrow`, 500x1082) y `escritorio.png` (`wide`, 1280x800) |

### Instalación (`app.js`)

- **Android / Chrome:** captura `beforeinstallprompt`, guarda el evento y muestra el botón propio
  "Instalar App". Al aceptar o al dispararse `appinstalled`, el botón se oculta.
- **iOS / Safari:** `esIos()` detecta iPhone, iPad o iPod por el `userAgent`; como desde iPadOS 13
  Safari se presenta como Mac, también cuenta como iPad un "Macintosh" con pantalla táctil
  (`navigator.maxTouchPoints > 1`). `estaInstalada()`
  revisa `navigator.standalone` o `matchMedia('(display-mode: standalone)')`. Si es iOS y la app no
  está instalada, muestra las instrucciones manuales: Compartir → Agregar a inicio.
- Registra `./sw.js` en el evento `load` usando `.then()` / `.catch()`.

### Estrategias de caché (`sw.js`)

| Caché | Recursos (ruta que contiene) | Estrategia (función) | TTL | Límite |
|---|---|---|---|---|
| `app-shell-v11` | Vistas, estilos, iconos y módulos JS (precaché) | Cache First (`cacheFirst`) | — | — |
| `catalogos-v11` | `/api/establecimientos` | Cache First con TTL (`cacheFirstEvolucionado`) | 24 h | — |
| `catalogos-v11` | `/api/productos` | Cache First con TTL (`cacheFirstEvolucionado`) | 12 h | — |
| `imagenes-v11` | `/imagenes/` con `request.destination === 'image'` | Cache First con TTL + FIFO (`cacheFirstEvolucionado`) | 12 h | 30 elementos |
| `historial-v11` | `GET /api/visitas` | Network First (`networkFirstEvolucionado`) | 24 h (respaldo) | — |

- **Instalación:** `install` precachea el App Shell (`PRECACHE_URLS`) y llama a `skipWaiting()`.
- **Control de versiones:** `activate` borra con `Promise.all()` toda caché que no esté en la lista
  blanca y después llama a `clients.claim()`. Para publicar una versión nueva basta con cambiar el
  sufijo (`-v10` → `-v11`). Como el App Shell es Cache First, sin este cambio los teléfonos seguirían
  usando los archivos JS viejos.
- **TTL con `x-sw-timestamp`:** antes de guardar una respuesta, `crearRespuestaConTimestamp()` la
  reconstruye agregando la cabecera `x-sw-timestamp` con `Date.now()`. `esRespuestaFresca()` compara
  esa marca contra el TTL; si expiró (o no tiene marca) se vuelve a pedir a la red.
- **FIFO:** después de guardar una imagen, `limpiarCacheLimitado()` elimina la entrada más antigua
  (`keys[0]`) hasta dejar la caché de imágenes en 30 elementos. Solo se aplica a `imagenes-v11`.
- **Solo respuestas 200:** las respuestas 404 o 500 no se guardan en caché. Si el servidor responde
  con error y hay una copia vencida, se entrega la copia en lugar del error.
- **Sin red (Cache First):** si la copia en caché expiró pero no hay red, se entrega esa copia
  vencida; si no existe ninguna, se regresa un JSON `{ error: true, mensaje: 'Servicio no disponible sin red' }`
  con estado 503.
- **Sin red (App Shell):** una navegación a una URL que no está en caché (por ejemplo, con parámetros)
  recibe `index.html`; cualquier otro recurso faltante regresa `Response.error()`.
- **Sin red (Network First):** se usa la copia en caché solo si sigue dentro de su TTL; si no, se
  regresa un JSON `{ error: true, mensaje: ... }` con estado 503.
- Solo se interceptan peticiones `GET`; los `POST` del Outbox pasan directo a la red.

### Gestión de cuota (`app.js`)

- **Uso visible:** `mostrarUsoAlmacenamiento()` consulta `navigator.storage.estimate()` (cachés +
  IndexedDB, fotos incluidas) y lo muestra en la tarjeta de Sincronización cada vez que cambia la
  bandeja. Arriba del 80 % avisa que conviene sincronizar y purgar el historial.
- **Almacenamiento persistente:** con la app instalada, `solicitarAlmacenamientoPersistente()` llama
  a `navigator.storage.persist()`. Sin esto el navegador puede borrar IndexedDB, con visitas pendientes
  incluidas, cuando le falta espacio. Solo se pide instalada porque ahí Chrome lo concede sin preguntar.
- **Límites de crecimiento:** FIFO de 30 imágenes en la caché, fotos comprimidas (RN-06) y purga
  manual de las visitas sincronizadas (RN-07). Si aun así se llena, IndexedDB aborta la transacción y
  `tx.onabort` rechaza la promesa (Módulo 2).

## Módulo 2 – Motor de Persistencia (IndexedDB + Patrón Outbox)

Responsable: Ximena Pulido Gutiérrez · Archivo: `db-helper.js`

Mini-wrapper propio sobre IndexedDB, sin librerías y sin `async/await`. Toda la asincronía usa
`new Promise()`, `.then()`, `.catch()` y `Promise.all()`. Expone el objeto global `DBHelper`,
que funciona tanto en la página como en el Service Worker (`importScripts('./db-helper.js')`).

### Base de datos

- Nombre: `tuantojo-ruta-db` · Versión: `2`
- El esquema se crea en `onupgradeneeded`. Al pasar de la versión 1 a la 2 se recrea `outbox_visitas`,
  porque el campo de sincronización cambió de `estado` a `estatusSync`.
- Cada función obtiene la base con `abrirDB()` y envuelve su transacción en un `new Promise()`.
  `abrirDB()` guarda la promesa de la conexión (`conexionDB`) y todas las operaciones la reutilizan;
  si la conexión se cierra (`onversionchange`, `onclose`) o falla al abrir, se olvida y la siguiente
  operación abre una nueva.
- Las escrituras se resuelven en `tx.oncomplete` (la promesa solo se cumple cuando los datos ya
  quedaron escritos) y las lecturas en `req.onsuccess`. Los errores se rechazan en `tx.onerror` / `req.onerror`.
- `rechazarAlAbortar()` agrega `tx.onabort` a cada escritura. Un aborto (por ejemplo, cuota de
  almacenamiento llena) no dispara `onerror`; sin este manejador la promesa nunca terminaría.
- `onversionchange` cierra la conexión si otra pestaña o el SW abren una versión nueva de la base,
  y `onblocked` rechaza la apertura en lugar de quedarse esperando.

| Store | keyPath | Índices | Contenido |
|---|---|---|---|
| `catalogos` | `[tipo, id]` | `por_tipo` | Establecimientos (`id = idTienda`) y productos (`id = sku`) para trabajar sin red |
| `outbox_visitas` | `folioLocal` | `por_estatusSync` | Visitas completas (pedido, observación de anaquel, registro de visita) con su `estatusSync` |
| `bitacora_local` | `id` (autoIncrement) | — | Registro de cada cambio de estado (pendiente, sincronizado, error, rechazado, purga_sincronizados) y de cada visita cerrada (`visita_completada`, Módulo 4) |

### Estados de una visita (`estatusSync`)

El campo se llama `estatusSync`, como en la entidad `RegistroVisita` del documento. Además de
`pendiente` y `sincronizado`, admite `error`, que el alcance del Módulo 2 exige manejar, y
`rechazado`, para las visitas que el servidor no acepta (respuesta 4xx).

```
           encolarVisita()                marcarSincronizada()
 (nueva) ─────────────────► pendiente ─────────────────────────► sincronizado
                              │   │                                   ▲
               marcarError()  │   │ marcarRechazada()                 │
                              ▼   ▼                                   │
                          error   rechazado (ya no se reintenta)      │
                            └─────────────────────────────────────────┘
                                         marcarSincronizada()

 registrarVisitaSincronizada()  → entra directo como sincronizado (POST exitoso con red)
 registrarVisitaRechazada()     → entra directo como rechazado (el servidor respondió 4xx al cerrar)
 purgarSincronizados()          → única forma de borrar visitas sincronizadas (RN-07)
```

- **`error` contra `rechazado`:** `error` es un fallo que puede resolverse solo (sin red, tiempo
  agotado, error 5xx) y `obtenerPendientes()` lo vuelve a intentar. `rechazado` es una respuesta
  4xx del servidor: reenviar la misma visita daría el mismo resultado, así que queda en la bandeja
  como evidencia y no se reintenta.

- **RN-07 (inmutabilidad):** no existe ninguna función para editar o eliminar una visita
  individualmente, y `actualizarEstadoRegistro()` no modifica una visita cuyo `estatusSync` ya es `sincronizado`.
  La única forma de quitarlas es `purgarSincronizados()`.
- **Sin duplicados:** como una visita sincronizada ya no cambia, el evento `sync` y el respaldo
  `online` no la registran dos veces.
- Un folio repetido no sobrescribe una visita existente (`add()` en lugar de `put()`).

### API de `DBHelper`

| Función | Regresa | Uso |
|---|---|---|
| `guardarCatalogo(tipo, elementos)` | número guardado | Reemplaza el catálogo `'establecimientos'` o `'productos'` |
| `obtenerCatalogo(tipo)` | arreglo | Lista del catálogo |
| `generarFolio()` | texto | Folio local único para una visita |
| `encolarVisita(visita)` | visita | Guarda como `pendiente` (sin red) |
| `registrarVisitaSincronizada(visita)` | visita | Guarda como `sincronizado` (POST exitoso) |
| `registrarVisitaRechazada(visita)` | visita | Guarda como `rechazado` (el servidor respondió 4xx) |
| `obtenerVisitas(estado?)` | arreglo | Visitas de la bandeja; sin estado regresa todas |
| `obtenerPendientes()` | arreglo | Visitas en `pendiente` y `error`, para reintentar el envío |
| `marcarSincronizada(folio, respuestaServidor)` | `true` | Tras un envío exitoso; guarda la respuesta del servidor |
| `marcarError(folio, mensaje)` | `true` | Tras un envío fallido; el mensaje queda en la bitácora |
| `marcarRechazada(folio, mensaje)` | `true` | Tras una respuesta 4xx; deja de reintentarse |
| `purgarSincronizados()` | número eliminado | Botón "Purgar Historial Sincronizado" |
| `registrarEvento(folio, evento, detalle)` | `true` | Anota en `bitacora_local` un evento de otro módulo |
| `obtenerBitacora()` | arreglo | Todos los eventos de la bitácora (panel del Módulo 4) |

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

## Módulo 3 – Sincronización, cámara y GPS

- **Sincronización:** al cerrar la visita se intenta un `POST` a la API. Con respuesta correcta se guarda
  como `sincronizado`. Si falla, se guarda como `pendiente` y se registra la etiqueta `sync-visitas`.
- **Evento `sync` (`sw.js`):** procesa los pendientes con la pestaña cerrada y avisa a la página con
  `postMessage` (`OUTBOX_SINCRONIZADO`). Un indicador evita dos barridos a la vez.
- **`postMessage` en los dos sentidos:** el botón "Sincronizar ahora" manda `SINCRONIZAR_AHORA` de la
  página al SW; el SW hace el barrido y responde con `OUTBOX_SINCRONIZADO`. Sin `SyncManager` el botón
  usa el respaldo de la página, así solo un contexto envía en cada navegador.
- **Reintento del `sync`:** Chrome deja de reintentar una etiqueta después de varios fallos. Al abrir la
  app y al volver la red, si quedan pendientes se registra `sync-visitas` otra vez.
- **Error contra envío:** solo un fallo del `POST` marca la visita como `error`. Si el servidor la recibió
  pero no se pudo marcar en IndexedDB, sigue pendiente y el servidor ignora el folio repetido.
- **Tiempo límite del `POST` (10 s):** con señal débil (barras sin datos) un `fetch` puede tardar
  minutos. Un `AbortController` lo cancela a los 10 s: al cerrar la visita, se encola como si no
  hubiera red; en el barrido, la visita queda en `error` y se reintenta.
- **Rechazos del servidor (4xx):** una respuesta 4xx (salvo 408 y 429) significa que el servidor no
  acepta la visita y reenviarla daría lo mismo. Se marca `rechazado`, sale de la cola y no hace que el
  `sync` falle. Un 409 (folio que el servidor ya tenía) cuenta como enviada. El aviso
  `OUTBOX_SINCRONIZADO` incluye `enviadas`, `fallidas` y `rechazadas`.
- **Respaldo sin `SyncManager` (Safari/iOS):** el evento `online` ejecuta `sincronizarPendientesFallback()`.
  Una visita sincronizada ya no cambia (RN-07) y el servidor ignora folios repetidos, así que no hay envíos duplicados.
- **GPS (`geo-helper.js`):** pre-permiso antes del cuadro nativo, geocerca con Haversine (RN-02) y Plan B manual (RN-01).
  Usa `maximumAge: 0` para que cada visita lleve una lectura nueva y no una guardada de la tienda anterior.
- **Cámara (`camera-helper.js`):** pre-permiso, `track.stop()` al apagar o alternar, y foto reducida a 800 px en JPEG 0.7 (RN-06).

## Módulo 4 – Lógica de negocio y panel de supervisión

- `reglas-negocio.js`: precio por volumen (RN-03), límite de crédito (RN-04), pedido mínimo e indicadores del día.
- La bitácora de visitas se lee y escribe solo con `DBHelper.registrarEvento()` y `DBHelper.obtenerBitacora()`.
- Si un producto desaparece del catálogo nuevo, se quita del pedido en curso para poder recalcularlo.
- Los catálogos se descargan de la API y se guardan en IndexedDB. Sin red se usa la copia local.
- El rol Supervisor muestra indicadores, surtido consolidado y bitácora de visitas del día.
- Las visitas `rechazado` (el servidor respondió 4xx) se cuentan aparte en el panel y no suman a la
  venta ni al surtido, porque no llegaron a la oficina; en la bitácora siguen apareciendo con su estado.
  Si el rechazo ocurre al cerrar la visita, el mensaje muestra el motivo y pide reportarla a la oficina.
- El panel también lista el historial guardado en el servidor (`GET /api/visitas`), servido con Network First.
