/**
 * Servicio de Rate Limiting
 * 3 consultas por minuto por sesión
 */

export class RateLimitService {
  static RATE_LIMIT = 3; // consultas por minuto
  static TIME_WINDOW = 60000; // 60 segundos en ms
  static STORAGE_KEY = 'rag_rate_limit_session';

  /**
   * Obtener estado actual del rate limit
   */
  static getStatus() {
    try {
      const data = sessionStorage.getItem(this.STORAGE_KEY);
      const state = data ? JSON.parse(data) : { queries: [], sessionId: this.generateSessionId() };

      // Limpiar queries viejas (más de 1 minuto)
      const now = Date.now();
      state.queries = state.queries.filter(time => now - time < this.TIME_WINDOW);

      return {
        queriesUsed: state.queries.length,
        queriesRemaining: Math.max(0, this.RATE_LIMIT - state.queries.length),
        isLimited: state.queries.length >= this.RATE_LIMIT,
        nextResetTime: state.queries.length > 0 ? state.queries[0] + this.TIME_WINDOW : null,
        sessionId: state.sessionId
      };
    } catch (e) {
      return {
        queriesUsed: 0,
        queriesRemaining: this.RATE_LIMIT,
        isLimited: false,
        nextResetTime: null,
        sessionId: this.generateSessionId()
      };
    }
  }

  /**
   * Registrar nueva consulta
   */
  static recordQuery() {
    try {
      const data = sessionStorage.getItem(this.STORAGE_KEY);
      const state = data ? JSON.parse(data) : { queries: [], sessionId: this.generateSessionId() };

      // Limpiar queries viejas
      const now = Date.now();
      state.queries = state.queries.filter(time => now - time < this.TIME_WINDOW);

      // Agregar nueva consulta
      state.queries.push(now);

      sessionStorage.setItem(this.STORAGE_KEY, JSON.stringify(state));

      return this.getStatus();
    } catch (e) {
      return this.getStatus();
    }
  }

  /**
   * Calcular segundos hasta siguiente reset
   */
  static getSecondsUntilReset() {
    const status = this.getStatus();
    if (!status.nextResetTime) return 0;

    const secondsLeft = Math.ceil((status.nextResetTime - Date.now()) / 1000);
    return Math.max(0, secondsLeft);
  }

  /**
   * Generar ID de sesión único
   */
  static generateSessionId() {
    return `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Resetear rate limit (solo para testing)
   */
  static reset() {
    try {
      sessionStorage.removeItem(this.STORAGE_KEY);
    } catch (e) {
      // ignore
    }
  }
}
