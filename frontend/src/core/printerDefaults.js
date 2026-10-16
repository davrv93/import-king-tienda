// Constante compartida entre core/shared.jsx y escpos.js. Vive en su propio
// archivo (sin dependencias) para que escpos.js pueda importarla sin crear
// un ciclo con core/shared.jsx (que ya importa desde escpos.js).
export const DEFAULT_PRINTER_URL = 'http://localhost:9100/print';
