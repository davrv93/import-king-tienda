import { describe, it, expect } from 'vitest';
import {
  isNotaVenta,
  isSunatSendable,
  isPendienteSunat,
  SUNAT_SENDABLE_CODES,
  PENDING_SUNAT_STATUSES,
} from '../core/docTypes.js';

/* Regresión del fallo reportado por Botica Lima: la pantalla de facturación
   anunciaba 21.656 pendientes (20.209 notas de venta + comprobantes ya
   declarados en validado_local) y el detalle no traía ninguno. Estas pruebas
   fijan el criterio que ahora comparten backend (App\Support\SunatDocTypes) y
   frontend, para que no puedan volver a separarse. */

describe('isNotaVenta', () => {
  it('reconoce los dos nombres históricos de la nota de venta', () => {
    expect(isNotaVenta('nota_venta')).toBe(true);
    expect(isNotaVenta('nota')).toBe(true);
  });

  it('no confunde la nota de crédito/débito con una nota de venta', () => {
    expect(isNotaVenta('nota_credito')).toBe(false);
    expect(isNotaVenta('nota_debito')).toBe(false);
    expect(isNotaVenta('boleta')).toBe(false);
    expect(isNotaVenta(undefined)).toBe(false);
  });
});

describe('isSunatSendable', () => {
  it('solo son enviables factura, boleta y notas de crédito/débito', () => {
    expect(SUNAT_SENDABLE_CODES).toEqual(['01', '03', '07', '08']);
    expect(isSunatSendable({ document_type: 'boleta', sunat_code: '03' })).toBe(true);
    expect(isSunatSendable({ document_type: 'factura', sunat_code: '01' })).toBe(true);
    expect(isSunatSendable({ document_type: 'nota_credito', sunat_code: '07' })).toBe(true);
    expect(isSunatSendable({ document_type: 'guia_remision', sunat_code: '09' })).toBe(false);
  });

  it('la nota de venta nunca es enviable, venga como venga el código', () => {
    expect(isSunatSendable({ document_type: 'nota_venta', sunat_code: 'NV' })).toBe(false);
    // Fila vieja del bug de sunatCode: 'nota' guardada con código de boleta.
    expect(isSunatSendable({ document_type: 'nota', sunat_code: '03' })).toBe(false);
  });
});

describe('isPendienteSunat', () => {
  it('validado_local no es pendiente: es un comprobante ya declarado', () => {
    expect(PENDING_SUNAT_STATUSES).not.toContain('validado_local');
    expect(isPendienteSunat({ document_type: 'boleta', sunat_code: '03', sunat_status: 'validado_local' })).toBe(false);
  });

  it('una boleta sin enviar sí está pendiente', () => {
    expect(isPendienteSunat({ document_type: 'boleta', sunat_code: '03', sunat_status: 'pendiente_envio' })).toBe(true);
    expect(isPendienteSunat({ document_type: 'boleta', sunat_code: '03', sunat_status: '' })).toBe(true);
  });

  it('una nota de venta jamás está pendiente, aunque su estado diga pendiente_envio', () => {
    expect(isPendienteSunat({ document_type: 'nota', sunat_code: 'NV', sunat_status: 'pendiente_envio' })).toBe(false);
    expect(isPendienteSunat({ document_type: 'nota_venta', sunat_code: 'NV', sunat_status: 'pendiente_envio' })).toBe(false);
  });

  it('el flag que resuelve el backend manda sobre el cálculo local', () => {
    expect(isPendienteSunat({ document_type: 'boleta', sunat_code: '03', sunat_status: 'pendiente_envio', sunat_pendiente: false })).toBe(false);
    expect(isPendienteSunat({ document_type: 'boleta', sunat_code: '03', sunat_status: 'aceptado', sunat_pendiente: true })).toBe(true);
  });
});
