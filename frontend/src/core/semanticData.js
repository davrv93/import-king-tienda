// Dataset semántico del asistente (~825 KB): se descarga bajo demanda, la
// primera vez que alguien abre el chat o entra a la sección semántica de
// reportes, para no cargarlo en el arranque de la app.
let data = null;
let promise = null;

export function getSemanticData() {
  return data;
}

export function loadSemanticData() {
  if (!promise) {
    promise = import('../data/semanticDispatcherData.json').then((mod) => {
      data = mod.default || mod;
      return data;
    });
  }
  return promise;
}
