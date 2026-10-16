// Ruta de la ÚNICA lista de clientes que guarda la precarga offline (ver
// core/clientesOffline.js). Va sola en este módulo para que la precarga y la
// disponibilidad offline (que están en la entrada) no arrastren a index-*.js
// las funciones de clientesOffline.js, que solo usan las vistas.
export const CLIENTES_PRECARGA_PATH = '/customers?status=activo&limit=1000';
