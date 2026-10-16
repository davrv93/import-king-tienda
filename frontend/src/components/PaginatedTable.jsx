import React from 'react';
import { Button } from '../core/shared.jsx';

/**
 * Componente reutilizable de tabla paginada
 * @param {Object} props
 * @param {Array} props.data - Filas de datos
 * @param {Array} props.columns - Definición de columnas: [{key, label, width?, align?, render?}]
 * @param {Number} props.currentPage - Página actual
 * @param {Number} props.totalPages - Total de páginas
 * @param {Function} props.onPageChange - Callback para cambio de página
 * @param {Boolean} props.loading - Si está cargando
 * @param {Function} props.onRowClick - Callback para click en fila (opcional)
 * @param {String} props.emptyMessage - Mensaje cuando no hay datos
 */
export default function PaginatedTable({
  data = [],
  columns = [],
  currentPage = 1,
  totalPages = 1,
  onPageChange = () => {},
  loading = false,
  onRowClick = null,
  emptyMessage = 'Sin datos',
}) {
  return (
    <>
      {/* Tabla */}
      <div className="panel" style={{ padding: 0, overflow: 'hidden', marginBottom: 16 }}>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
            Cargando...
          </div>
        ) : data.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>📋</div>
            <p>{emptyMessage}</p>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="std-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--panel-2)', borderBottom: '1.5px solid var(--line)' }}>
                  {columns.map((col) => (
                    <th
                      key={col.key}
                      style={{
                        padding: '12px 16px',
                        textAlign: col.align || 'left',
                        fontWeight: 700,
                        fontSize: 12,
                        width: col.width,
                      }}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.map((row, idx) => (
                  <tr
                    key={row.id || idx}
                    style={{
                      borderBottom: '1px solid var(--line)',
                      cursor: onRowClick ? 'pointer' : 'default',
                      background: onRowClick ? 'transparent' : undefined,
                    }}
                    onClick={() => onRowClick?.(row)}
                  >
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        style={{
                          padding: '12px 16px',
                          textAlign: col.align || 'left',
                          fontSize: 13,
                        }}
                      >
                        {col.render ? col.render(row[col.key], row) : row[col.key]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Paginación */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, alignItems: 'center', marginBottom: 20 }}>
          <Button
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage === 1}
            size="sm"
          >
            ← Anterior
          </Button>
          <div style={{ fontSize: 12, color: 'var(--muted)', minWidth: 100, textAlign: 'center' }}>
            Página {currentPage} de {totalPages}
          </div>
          <Button
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage === totalPages}
            size="sm"
          >
            Siguiente →
          </Button>
        </div>
      )}
    </>
  );
}
