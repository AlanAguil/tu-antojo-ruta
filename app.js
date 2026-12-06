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

// Solo Safari en iOS tiene la propiedad navigator.standalone (false si no está instalada)
if ('standalone' in navigator && !navigator.standalone) {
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
