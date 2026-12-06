// ---------------------------------------------------------------------------
// Módulo 1: instalabilidad y registro del Service Worker
// ---------------------------------------------------------------------------

let eventoInstalacionDiferido = null;

// Android/Chrome: guardar el evento y mostrar el botón de instalación propio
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
      // El evento diferido solo se puede usar una vez
      eventoInstalacionDiferido = null;
    });
});

// Ocultar el botón si la app se instala por otro medio
window.addEventListener('appinstalled', () => {
  document.getElementById('btn-instalar').hidden = true;
});

// iOS (Safari): mostrar instrucciones manuales si aún no está instalada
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

// Registro del Service Worker (ruta relativa para GitHub Pages)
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
