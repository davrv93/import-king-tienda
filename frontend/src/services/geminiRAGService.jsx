/**
 * Servicio de chat con Gemini + dispatcher semántico
 * Flujo: Gemini → Eule backend → Dispatcher local / datos reales
 * Fallback: si Gemini falla, el backend sigue devolviendo ruta y respuesta base
 */

import { apiFetch } from '../core/shared.jsx';

export class GeminiRAGService {
  /**
   * Procesar consulta con RAG
   * Paso A: Paciente escribe consulta
   * Paso B: Servidor busca en DuckDB
   * Paso C: Envía a Gemini con contexto
   * Paso D: Respuesta natural
   * Fallback: Dispatcher local si Gemini falla
   */
  static async processConsultation(query, patientData = null) {
    try {
      // Validar entrada
      if (!query || query.trim().length === 0) {
        return {
          success: false,
          error: 'La consulta no puede estar vacía'
        };
      }

      // Llamar Eule: Gemini clasifica y el backend dispara el dispatcher
      const response = await apiFetch('/eule/ask', {
        method: 'POST',
        body: JSON.stringify({
          query: query.trim(),
          patient_data: patientData,
          mode: 'chat',
        }),
        timeout: 45000 // 45 segundos para Gemini
      });

      // Procesar respuesta exitosa
      if (response.success) {
        // Paso D: Ya tenemos respuesta natural de Gemini
        return {
          success: true,
          text: response.text || response.response || '',
          products: response.products || [],
          source: response.source || 'gemini',
          warning: response.warning || null,
          chart: response.chart || null,
          actions: response.actions || [],
          reportCards: response.report_cards || [],
          decision: response.decision || null,
          route: response.route || null,
        };
      }

      // Si hay error pero no es timeout, retornar error
        return {
          success: false,
          error: response.error || 'Error procesando consulta',
          source: response.source
        };
    } catch (error) {
      // Capturar errores de conexión, timeout, etc.
      console.error('RAG Error:', error);

      // El servidor ya hace fallback, pero si falla completamente:
      return {
        success: false,
        error: 'No disponible. Intenta escribir la consulta otra vez.',
        source: 'error'
      };
    }
  }

  /**
   * Buscar medicamentos en stock
   */
  static async searchMedicines(query) {
    try {
      if (!query || query.length < 2) {
        return [];
      }

      const response = await apiFetch(`/rag/medicines?q=${encodeURIComponent(query)}`);
      return response.medicines || [];
    } catch (error) {
      console.error('Search medicines error:', error);
      return [];
    }
  }

  /**
   * Enviar productos al POS
   */
  static async sendToPOS(productIds) {
    try {
      if (!Array.isArray(productIds) || productIds.length === 0) {
        return {
          success: false,
          error: 'Selecciona al menos un producto'
        };
      }

      const response = await apiFetch('/rag/send-to-pos', {
        method: 'POST',
        body: JSON.stringify({
          product_ids: productIds
        })
      });

      return {
        success: response.success,
        products: response.products || [],
        message: response.message
      };
    } catch (error) {
      console.error('Send to POS error:', error);
      return {
        success: false,
        error: 'Error al enviar al POS'
      };
    }
  }

  /**
   * Extraer productos de la respuesta
   * Busca referencias a medicamentos en el texto
   */
  static extractProductsFromText(text) {
    const productPatterns = [
      /Paracetamol/gi,
      /Ibuprofeno/gi,
      /Amoxicilina/gi,
      /Cetirizina/gi,
      /Omeprazol/gi,
      /Dipirona/gi
    ];

    const foundProducts = [];
    for (const pattern of productPatterns) {
      if (pattern.test(text)) {
        foundProducts.push(pattern.source.replace(/\//g, ''));
        pattern.lastIndex = 0;
      }
    }

    return [...new Set(foundProducts)];
  }

  /**
   * Formato de respuesta para el chat
   */
  static formatResponse(ragResponse) {
    if (!ragResponse.success) {
      return {
        role: 'assistant',
        content: `❌ ${ragResponse.error}`,
        type: 'error',
        products: []
      };
    }

    const icon = ragResponse.source === 'gemini' ? '🤖' : '📚';
    const warning = ragResponse.warning ? `\n⚠️ ${ragResponse.warning}` : '';

    return {
      role: 'assistant',
      content: `${icon} ${ragResponse.text}${warning}`,
      type: 'response',
      products: ragResponse.products || [],
      source: ragResponse.source,
      chart: ragResponse.chart || null,
      actions: ragResponse.actions || [],
      reportCards: ragResponse.reportCards || [],
      decision: ragResponse.decision || null,
    };
  }
}
