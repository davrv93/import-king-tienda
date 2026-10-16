import React, { useState, useRef, useEffect } from 'react';
import { GeminiRAGService } from '../services/geminiRAGService.jsx';
import { RateLimitService } from '../services/rateLimitService.jsx';
import { getActiveVertical } from '../verticals/index.js';

// Saludo según el rubro: la farmacia conserva el texto clínico histórico;
// market presenta al analista de negocio (sin terminología farmacéutica).
const GEMINI_CHAT_GREETING = getActiveVertical().assistant.clinical === false
  ? `👋 ¡Hola! Soy ${getActiveVertical().assistant.name}. Pregúntame por ventas, stock, tendencias o reportes de tu tienda.`
  : '👋 Hola! Soy tu asistente inteligente. Cuéntame tus síntomas o preguntas farmacéuticas y te ayudaré.';

export function GeminiRAGChat({ open, onClose, onSendToPos, toast }) {
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content: GEMINI_CHAT_GREETING,
      type: 'greeting'
    }
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedProducts, setSelectedProducts] = useState([]);
  const [rateLimit, setRateLimit] = useState(() => RateLimitService.getStatus());
  const [resetCountdown, setResetCountdown] = useState(0);
  const messagesEndRef = useRef(null);
  const countdownRef = useRef(null);

  // Actualizar rate limit cuando se abre
  useEffect(() => {
    if (open) {
      setRateLimit(RateLimitService.getStatus());
    }
  }, [open]);

  // Countdown para reset
  useEffect(() => {
    if (!rateLimit.isLimited) {
      if (countdownRef.current) {
        clearInterval(countdownRef.current);
      }
      return;
    }

    const updateCountdown = () => {
      const seconds = RateLimitService.getSecondsUntilReset();
      setResetCountdown(seconds);

      if (seconds <= 0) {
        setRateLimit(RateLimitService.getStatus());
        if (countdownRef.current) {
          clearInterval(countdownRef.current);
        }
      }
    };

    updateCountdown();
    countdownRef.current = setInterval(updateCountdown, 1000);

    return () => {
      if (countdownRef.current) {
        clearInterval(countdownRef.current);
      }
    };
  }, [rateLimit.isLimited]);

  // Scroll a último mensaje
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSendMessage = async (e) => {
    e.preventDefault();
    if (!input.trim() || loading) return;

    // Verificar rate limit
    const currentLimit = RateLimitService.getStatus();
    if (currentLimit.isLimited) {
      toast?.(`Límite de consultas alcanzado. Intenta en ${RateLimitService.getSecondsUntilReset()}s`, 'warning');
      return;
    }

    // Registrar consulta en rate limit
    const newLimit = RateLimitService.recordQuery();
    setRateLimit(newLimit);

    // Agregar mensaje del usuario
    const userMessage = {
      role: 'user',
      content: input,
      type: 'message'
    };
    setMessages(prev => [...prev, userMessage]);
    setInput('');
    setLoading(true);

    try {
      // Procesar con RAG (Paso A-D automáticos en backend)
      const response = await GeminiRAGService.processConsultation(userMessage.content);
      const formatted = GeminiRAGService.formatResponse(response);

      // Agregar respuesta
      setMessages(prev => [...prev, formatted]);

      // Si hay productos, mostrarlos
      if (formatted.products && formatted.products.length > 0) {
        setSelectedProducts([]);
      }

      // Notificar
      if (response.warning) {
        toast?.(response.warning, 'warning');
      }
    } catch (error) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: '❌ Error procesando tu consulta. Intenta nuevamente.',
        type: 'error'
      }]);
      toast?.(error.message, 'danger');
    } finally {
      setLoading(false);
    }
  };

  const handleSendProductsToPos = async () => {
    if (selectedProducts.length === 0) {
      toast?.('Selecciona al menos un producto', 'warning');
      return;
    }

    try {
      const result = await GeminiRAGService.sendToPOS(selectedProducts);
      if (result.success) {
        toast?.(`${result.products.length} producto(s) enviado(s) al POS ✓`, 'success');
        onSendToPos?.(result.products);
        setSelectedProducts([]);
        onClose?.();
      } else {
        toast?.(result.error, 'danger');
      }
    } catch (error) {
      toast?.(error.message, 'danger');
    }
  };

  if (!open) return null;

  // Obtener últimos productos de la respuesta
  const lastAssistantMessage = messages.findLast(m => m.role === 'assistant' && m.products);
  const products = lastAssistantMessage?.products || [];

  return (
    <div style={{
      position: 'fixed',
      bottom: 0,
      right: 0,
      width: '100%',
      maxWidth: 500,
      height: '100vh',
      maxHeight: '90vh',
      background: 'var(--surface)',
      borderLeft: '1.5px solid var(--line)',
      display: 'flex',
      flexDirection: 'column',
      zIndex: 10000,
      boxShadow: '-4px 0 12px rgba(0,0,0,0.1)'
    }}>
      {/* Header con Contador de Rate Limit */}
      <div style={{
        padding: 14,
        borderBottom: '1.5px solid var(--line)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'var(--panel)',
        gap: 12
      }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>🤖 Asistente Inteligente</div>

          {/* Contador Visual */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12
          }}>
            <span style={{ color: 'var(--muted)' }}>Consultas:</span>
            <div style={{
              display: 'flex',
              gap: 4,
            }}>
              {[...Array(3)].map((_, i) => (
                <div
                  key={i}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: i < rateLimit.queriesRemaining
                      ? 'var(--success)'
                      : 'var(--danger)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 10,
                    fontWeight: 700,
                    color: '#fff',
                    transition: 'all .3s'
                  }}
                  title={i < rateLimit.queriesRemaining ? 'Disponible' : 'Usado'}
                >
                  {i < rateLimit.queriesRemaining ? '✓' : '✕'}
                </div>
              ))}
            </div>
            <span style={{
              fontWeight: 600,
              color: rateLimit.isLimited ? 'var(--danger)' : 'var(--success)'
            }}>
              {rateLimit.queriesRemaining}/{3}
            </span>

            {/* Countdown si está limitado */}
            {rateLimit.isLimited && (
              <span style={{
                marginLeft: 'auto',
                padding: '2px 8px',
                background: 'var(--danger)',
                color: '#fff',
                borderRadius: 4,
                fontSize: 11,
                fontWeight: 700,
                animation: 'pulse 1s infinite'
              }}>
                ⏱️ {resetCountdown}s
              </span>
            )}
          </div>
        </div>

        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            fontSize: 20,
            color: 'var(--muted)',
            padding: 0,
            minWidth: 24
          }}
        >
          ✕
        </button>
      </div>

      {/* Mensajes */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }}>
        {messages.map((msg, i) => (
          <div
            key={i}
            style={{
              display: 'flex',
              justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start'
            }}
          >
            <div
              style={{
                maxWidth: '85%',
                padding: '10px 14px',
                borderRadius: 10,
                fontSize: 13,
                lineHeight: 1.5,
                background: msg.role === 'user' ? 'var(--primary)' : 'var(--panel-2)',
                color: msg.role === 'user' ? '#fff' : 'var(--fg)',
                wordBreak: 'break-word',
                whiteSpace: 'pre-wrap'
              }}
            >
              {msg.content}
            </div>
          </div>
        ))}

        {loading && (
          <div style={{ display: 'flex', gap: 4, padding: '10px 14px' }}>
            <div style={{ width: 8, height: 8, background: 'var(--primary)', borderRadius: '50%', animation: 'pulse .8s infinite' }} />
            <div style={{ width: 8, height: 8, background: 'var(--primary)', borderRadius: '50%', animation: 'pulse .8s infinite', animationDelay: '.2s' }} />
            <div style={{ width: 8, height: 8, background: 'var(--primary)', borderRadius: '50%', animation: 'pulse .8s infinite', animationDelay: '.4s' }} />
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Productos */}
      {products.length > 0 && (
        <div style={{
          padding: 12,
          borderTop: '1.5px solid var(--line)',
          borderBottom: '1.5px solid var(--line)',
          background: 'var(--panel-2)',
          maxHeight: 200,
          overflowY: 'auto'
        }}>
          <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 8, color: 'var(--muted)' }}>
            💊 Productos disponibles
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {products.map(product => (
              <label
                key={product.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  padding: '8px 10px',
                  background: 'var(--surface)',
                  borderRadius: 6,
                  cursor: 'pointer',
                  fontSize: 12,
                  gap: 8
                }}
              >
                <input
                  type="checkbox"
                  checked={selectedProducts.includes(product.id)}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedProducts(prev => [...prev, product.id]);
                    } else {
                      setSelectedProducts(prev => prev.filter(id => id !== product.id));
                    }
                  }}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600 }}>{product.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Stock: {product.stock} | S/ {product.price}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Estado Limitado */}
      {rateLimit.isLimited && (
        <div style={{
          padding: 10,
          background: 'var(--danger-bg)',
          borderBottom: '1.5px solid var(--danger)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 12,
          color: 'var(--danger-text)'
        }}>
          <span>⚠️</span>
          <span>Has alcanzado el límite de 3 consultas por minuto. Espera {resetCountdown}s para continuar.</span>
        </div>
      )}

      {/* Input */}
      <form
        onSubmit={handleSendMessage}
        style={{
          display: 'flex',
          gap: 8,
          padding: 12,
          borderTop: '1.5px solid var(--line)',
          background: 'var(--panel)',
          opacity: rateLimit.isLimited ? 0.5 : 1,
          pointerEvents: rateLimit.isLimited ? 'none' : 'auto'
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={rateLimit.isLimited ? `Espera ${resetCountdown}s...` : 'Describe tus síntomas...'}
          disabled={loading || rateLimit.isLimited}
          style={{
            flex: 1,
            padding: '10px 12px',
            border: `1.5px solid ${rateLimit.isLimited ? 'var(--danger)' : 'var(--line)'}`,
            borderRadius: 8,
            fontSize: 13,
            outline: 'none',
            opacity: loading || rateLimit.isLimited ? 0.6 : 1
          }}
        />
        <button
          type="submit"
          disabled={loading || !input.trim() || rateLimit.isLimited}
          style={{
            padding: '10px 14px',
            background: rateLimit.isLimited ? 'var(--danger)' : 'var(--primary)',
            color: '#fff',
            border: 'none',
            borderRadius: 8,
            cursor: loading || rateLimit.isLimited ? 'not-allowed' : 'pointer',
            fontWeight: 700,
            fontSize: 13,
            opacity: loading || !input.trim() || rateLimit.isLimited ? 0.5 : 1
          }}
          title={rateLimit.isLimited ? `Espera ${resetCountdown}s` : ''}
        >
          {loading ? '⟳' : rateLimit.isLimited ? '🔒' : '→'}
        </button>
      </form>

      {/* Botón enviar al POS */}
      {selectedProducts.length > 0 && (
        <div style={{
          padding: 12,
          background: 'var(--success-bg)',
          borderTop: '1.5px solid var(--success)'
        }}>
          <button
            onClick={handleSendProductsToPos}
            style={{
              width: '100%',
              padding: '10px',
              background: 'var(--success)',
              color: '#fff',
              border: 'none',
              borderRadius: 8,
              fontWeight: 700,
              cursor: 'pointer',
              fontSize: 13
            }}
          >
            🛒 Enviar {selectedProducts.length} producto(s) al POS
          </button>
        </div>
      )}
    </div>
  );
}
