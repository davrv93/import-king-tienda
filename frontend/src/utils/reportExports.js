/**
 * Utilidades para exportación de reportes
 */

export async function exportToCsv(data, headers, filename) {
  let csv = headers.join(',') + '\n';

  data.forEach(row => {
    const values = headers.map(header => {
      const value = row[header] || '';
      const escaped = String(value).replace(/"/g, '""');
      return `"${escaped}"`;
    });
    csv += values.join(',') + '\n';
  });

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export async function exportToJson(data, filename) {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function formatReceiptForExport(receipt) {
  return {
    comprobante: receipt.sale_number,
    cliente: receipt.customer_name,
    paciente: receipt.patient_name || '',
    medicinas: receipt.medicines_count,
    fecha: new Date(receipt.created_at).toLocaleDateString('es-PE'),
  };
}

export function getReportFilename(prefix = 'reporte') {
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const time = now.toTimeString().split(' ')[0].replace(/:/g, '');
  return `${prefix}_${date}_${time}`;
}
