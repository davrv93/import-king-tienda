/**
 * Servicio de Análisis de Ventas para aprendizaje del Asistente de IA
 * Procesa histórico de ventas para extraer patrones, tendencias y hacer predicciones
 */

export class SalesAnalyticsService {
  /**
   * Analiza las ventas para extraer patrones de comportamiento
   */
  static analyzeSalesPatterns(sales = []) {
    if (!Array.isArray(sales) || sales.length === 0) {
      return { topProducts: [], hourPatterns: {}, dayPatterns: {}, trends: [], insights: [] };
    }

    // Top productos más vendidos
    const productSales = {};
    const productRevenue = {};
    sales.forEach(sale => {
      if (!sale.items) return;
      sale.items.forEach(item => {
        const key = item.name || item.product || 'Desconocido';
        productSales[key] = (productSales[key] || 0) + Number(item.qty || 0);
        productRevenue[key] = (productRevenue[key] || 0) + Number(item.total || 0);
      });
    });

    const topProducts = Object.entries(productSales)
      .map(([name, qty]) => ({ name, qty, revenue: productRevenue[name] || 0 }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);

    // Patrones por hora
    const hourPatterns = {};
    sales.forEach(sale => {
      const rawDate = sale.created_at || sale.fecha;
      if (!rawDate) return;
      const date = new Date(rawDate);
      if (isNaN(date.getTime())) return;
      const hour = date.getHours();
      if (!hourPatterns[hour]) hourPatterns[hour] = { count: 0, total: 0 };
      hourPatterns[hour].count += 1;
      hourPatterns[hour].total += Number(sale.total || 0);
    });

    // Patrones por día de semana
    const dayPatterns = {};
    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    sales.forEach(sale => {
      const rawDate = sale.created_at || sale.fecha;
      if (!rawDate) return;
      const date = new Date(rawDate);
      if (isNaN(date.getTime())) return;
      const day = dayNames[date.getDay()];
      if (!dayPatterns[day]) dayPatterns[day] = { count: 0, total: 0 };
      dayPatterns[day].count += 1;
      dayPatterns[day].total += Number(sale.total || 0);
    });

    // Análisis de tendencias
    const sortedSales = [...sales]
      .filter(s => s.created_at || s.fecha)
      .sort((a, b) =>
        new Date(a.created_at || a.fecha) - new Date(b.created_at || b.fecha)
      );

    const dailyTotals = {};
    sortedSales.forEach(sale => {
      const rawDate = sale.created_at || sale.fecha;
      if (!rawDate) return;
      const date = String(rawDate).split('T')[0];
      dailyTotals[date] = (dailyTotals[date] || 0) + Number(sale.total || 0);
    });

    const dates = Object.keys(dailyTotals).sort();
    const trends = dates.map((date, idx) => ({
      date,
      total: dailyTotals[date],
      avgPrev3Days: idx >= 3 ?
        (dailyTotals[dates[idx-3]] + dailyTotals[dates[idx-2]] + dailyTotals[dates[idx-1]]) / 3 :
        null
    }));

    // Insights
    const insights = [];
    if (topProducts.length > 0) {
      insights.push({
        type: 'top_product',
        text: `📈 Producto estrella: ${topProducts[0].name} con S/ ${topProducts[0].revenue.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} en ventas`,
        confidence: 0.95
      });
    }

    const busyHour = Object.entries(hourPatterns).sort(([,a], [,b]) => b.count - a.count)[0];
    if (busyHour) {
      insights.push({
        type: 'busy_hour',
        text: `⏰ Hora pico: ${busyHour[0]}:00 - ${busyHour[1].count} transacciones en promedio`,
        confidence: 0.85
      });
    }

    const busyDay = Object.entries(dayPatterns).sort(([,a], [,b]) => b.total - a.total)[0];
    if (busyDay) {
      insights.push({
        type: 'busy_day',
        text: `📅 Día más activo: ${busyDay[0]} con S/ ${busyDay[1].total.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} en promedio`,
        confidence: 0.8
      });
    }

    // Predicción de tendencia
    if (trends.length >= 3) {
      const recentTrend = trends.slice(-3).map(t => t.total);
      const isGrowing = recentTrend[2] > recentTrend[1] && recentTrend[1] > recentTrend[0];
      const isFalling = recentTrend[2] < recentTrend[1] && recentTrend[1] < recentTrend[0];

      if (isGrowing) {
        insights.push({
          type: 'trend_growing',
          text: `📊 Tendencia: Las ventas van en aumento (↗) en los últimos 3 días`,
          confidence: 0.8
        });
      } else if (isFalling) {
        insights.push({
          type: 'trend_falling',
          text: `📊 Tendencia: Las ventas van bajando (↙) - considera promotiones`,
          confidence: 0.8
        });
      }
    }

    return {
      topProducts,
      hourPatterns,
      dayPatterns,
      trends,
      insights,
      totalSales: sales.length,
      totalRevenue: sales.reduce((sum, s) => sum + Number(s.total || 0), 0),
      avgTicket: sales.reduce((sum, s) => sum + Number(s.total || 0), 0) / sales.length
    };
  }

  /**
   * Proporciona recomendaciones basadas en análisis
   */
  static getRecommendations(analysis) {
    const recommendations = [];

    if (analysis.totalSales < 10) {
      recommendations.push({
        priority: 'high',
        emoji: '🚀',
        text: 'Parece que recién empiezas. Aprende de las primeras ventas para mejorar tu estrategia.'
      });
    }

    if (analysis.topProducts.length > 0) {
      recommendations.push({
        priority: 'medium',
        emoji: '💎',
        text: `Destaca: "${analysis.topProducts[0].name}" es tu producto estrella. Mantén stock suficiente.`
      });
    }

    const hourlyAvg = Object.values(analysis.hourPatterns).map(h => h.count / analysis.totalSales);
    const maxHourPct = Math.max(...hourlyAvg) * 100;
    if (maxHourPct > 30) {
      recommendations.push({
        priority: 'medium',
        emoji: '👥',
        text: 'Concentra personal en la hora pico para mejor atención.'
      });
    }

    if (analysis.avgTicket > 500) {
      recommendations.push({
        priority: 'low',
        emoji: '💰',
        text: `Tu ticket promedio es alto (S/ ${analysis.avgTicket.toLocaleString('es-PE', { maximumFractionDigits: 0 })}). Excelente margen.`
      });
    }

    return recommendations;
  }

  /**
   * Predice ventas para los próximos días
   */
  static predictNextDaysSales(trends) {
    if (!Array.isArray(trends) || trends.length < 3) return [];

    const values = trends.slice(-7).map(t => Number(t.total || 0));
    const avgDaily = values.reduce((a, b) => a + b) / values.length;

    // Simple linear regression
    const n = values.length;
    const sumX = (n * (n + 1)) / 2;
    const sumX2 = (n * (n + 1) * (2 * n + 1)) / 6;
    const sumY = values.reduce((a, b) => a + Number(b));
    const sumXY = values.reduce((sum, v, i) => sum + (i + 1) * Number(v), 0);

    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;

    return [1, 2, 3].map(day => ({
      day,
      predicted: Math.max(0, intercept + slope * (n + day)),
      confidence: 0.6 + (0.1 * Math.min(n / 30, 1))
    }));
  }

  /**
   * Detecta anomalías en las ventas
   */
  static detectAnomalies(trends) {
    if (!Array.isArray(trends) || trends.length < 3) return [];

    const values = trends.map(t => Number(t.total || 0));
    const mean = values.reduce((a, b) => a + Number(b)) / values.length;
    const stdDev = Math.sqrt(
      values.reduce((sq, n) => sq + Math.pow(Number(n) - mean, 2), 0) / values.length
    );

    return trends
      .map((trend, idx) => ({
        ...trend,
        zScore: Math.abs((trend.total - mean) / stdDev)
      }))
      .filter(t => t.zScore > 2)
      .map(t => ({
        date: t.date,
        total: t.total,
        deviation: t.zScore > 3 ? 'CRÍTICA' : 'ALTA',
        type: t.total > mean ? 'pico_venta' : 'baja_venta'
      }));
  }
}
