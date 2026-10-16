import React, { useState } from 'react';
import { processMedicineQuery, getAllDiseases, getDiseaseDetails } from '../utils/medicineMatcher.js';

const CSS = `
.medicine-recommendation {
  display: grid;
  gap: 16px;
  padding: 16px;
  background: #fff;
}

.medicine-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border-radius: 12px;
  background: linear-gradient(135deg, #f0fdfa 0%, #e0f7f4 100%);
  border: 1px solid #a7f3d0;
}

.medicine-header-emoji {
  font-size: 32px;
  line-height: 1;
}

.medicine-header-content h2 {
  margin: 0;
  font-size: 18px;
  color: var(--text);
}

.medicine-header-content p {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-2);
}

.medicine-list {
  display: grid;
  gap: 12px;
}

.medicine-card {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-2);
  transition: all 0.2s;
}

.medicine-card:hover {
  border-color: var(--primary);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
}

.medicine-name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 8px;
}

.medicine-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--primary-bg);
  color: var(--primary);
  font-size: 11px;
  font-weight: 600;
}

.medicine-info {
  display: grid;
  gap: 8px;
  font-size: 12px;
}

.medicine-info-row {
  display: grid;
  grid-template-columns: 100px 1fr;
  gap: 8px;
}

.medicine-info-label {
  color: var(--text-2);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.medicine-info-value {
  color: var(--text);
}

.medicine-warning {
  padding: 12px;
  border-radius: 10px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  font-size: 12px;
  line-height: 1.5;
  font-weight: 500;
}

.recommendations-section {
  padding: 14px;
  border-radius: 10px;
  background: var(--panel-2);
  border: 1px solid var(--line);
}

.recommendations-section h3 {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.recommendations-list {
  display: grid;
  gap: 8px;
}

.recommendation-item {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.4;
}

.recommendation-item::before {
  content: '✓';
  flex-shrink: 0;
  color: var(--success);
  font-weight: 600;
}

.disease-selector {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
}

.disease-input {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  font-size: 13px;
  background: var(--panel);
  color: var(--text);
}

.disease-input:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--primary-bg);
}

.disease-suggestions {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 10;
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-top: none;
  border-radius: 0 0 8px 8px;
  background: #fff;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.1);
}

.disease-suggestion-item {
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
  transition: background 0.2s;
  font-size: 13px;
}

.disease-suggestion-item:hover {
  background: var(--panel-2);
}

.disease-suggestion-item:last-child {
  border-bottom: none;
}

.disease-suggestion-emoji {
  margin-right: 6px;
}

.no-results {
  padding: 20px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}

.btn-search {
  padding: 10px 16px;
  border: 1px solid var(--primary-border);
  border-radius: 8px;
  background: var(--primary-bg);
  color: var(--primary);
  font-weight: 600;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-search:hover {
  background: var(--primary);
  color: #fff;
}
`;

export function MedicineRecommendation() {
  const [query, setQuery] = useState('');
  const [recommendation, setRecommendation] = useState(null);
  const [allDiseases] = useState(() => getAllDiseases());
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [filteredDiseases, setFilteredDiseases] = useState([]);

  const handleQueryChange = (e) => {
    const value = e.target.value;
    setQuery(value);

    if (value.trim()) {
      const filtered = allDiseases.filter(d =>
        d.nombre.toLowerCase().includes(value.toLowerCase()) ||
        d.descripcion.toLowerCase().includes(value.toLowerCase())
      );
      setFilteredDiseases(filtered);
      setShowSuggestions(true);
    } else {
      setFilteredDiseases([]);
      setShowSuggestions(false);
    }
  };

  const handleSearch = () => {
    if (query.trim()) {
      const result = processMedicineQuery(query);
      setRecommendation(result);
      setShowSuggestions(false);
    }
  };

  const handleSelectDisease = (diseaseId) => {
    const disease = getDiseaseDetails(diseaseId);
    setQuery(disease.nombre);
    setShowSuggestions(false);

    if (disease) {
      setRecommendation({
        ok: true,
        route: 'medicine_recommendation',
        title: `Medicinas recomendadas para ${disease.nombre}`,
        enfermedad: {
          id: disease.id,
          nombre: disease.nombre,
          emoji: disease.emoji,
          descripcion: disease.descripcion
        },
        medicinas: disease.medicinas_recomendadas.map(med => ({
          nombre: med.nombre,
          presentaciones: med.presentaciones.join(', '),
          descripcion: med.descripcion,
          dosis: med.dosis,
          efectos_secundarios: med.efectos_secundarios
        })),
        recomendaciones: disease.recomendaciones,
        advertencia: '⚠️ Estas recomendaciones son orientativas. Consulta siempre con un químico farmacéutico o médico antes de automedicarte.'
      });
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      handleSearch();
    } else if (e.key === 'Escape') {
      setShowSuggestions(false);
    }
  };

  return (
    <div className="medicine-recommendation">
      <style>{CSS}</style>

      {/* Búsqueda */}
      <div style={{ position: 'relative' }}>
        <div className="disease-selector">
          <input
            type="text"
            className="disease-input"
            placeholder="Ej: diabetes, hígado graso, presión alta..."
            value={query}
            onChange={handleQueryChange}
            onKeyDown={handleKeyDown}
            onFocus={() => query && setShowSuggestions(true)}
          />
          <button className="btn-search" onClick={handleSearch}>
            Buscar
          </button>
        </div>

        {/* Sugerencias */}
        {showSuggestions && filteredDiseases.length > 0 && (
          <div className="disease-suggestions">
            {filteredDiseases.map(disease => (
              <div
                key={disease.id}
                className="disease-suggestion-item"
                onClick={() => handleSelectDisease(disease.id)}
              >
                <span className="disease-suggestion-emoji">{disease.emoji}</span>
                <strong>{disease.nombre}</strong>
                <small style={{ color: 'var(--text-2)', marginLeft: '4px' }}>
                  ({disease.medicinas_count} medicinas)
                </small>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Resultado */}
      {recommendation ? (
        <>
          {/* Encabezado */}
          <div className="medicine-header">
            <div className="medicine-header-emoji">{recommendation.enfermedad.emoji}</div>
            <div className="medicine-header-content">
              <h2>{recommendation.enfermedad.nombre}</h2>
              <p>{recommendation.enfermedad.descripcion}</p>
            </div>
          </div>

          {/* Lista de medicinas */}
          <div className="medicine-list">
            <div style={{ paddingBottom: '8px' }}>
              <span style={{ fontSize: '12px', color: 'var(--text-2)', fontWeight: '600', textTransform: 'uppercase' }}>
                💊 Medicinas Recomendadas ({recommendation.medicinas.length})
              </span>
            </div>
            {recommendation.medicinas.map((med, idx) => (
              <div key={idx} className="medicine-card">
                <div className="medicine-name">
                  {med.nombre}
                  <span className="medicine-badge">Recomendado</span>
                </div>
                <div className="medicine-info">
                  <div className="medicine-info-row">
                    <div className="medicine-info-label">Presentaciones</div>
                    <div className="medicine-info-value">{med.presentaciones}</div>
                  </div>
                  <div className="medicine-info-row">
                    <div className="medicine-info-label">Descripción</div>
                    <div className="medicine-info-value">{med.descripcion}</div>
                  </div>
                  <div className="medicine-info-row">
                    <div className="medicine-info-label">Dosis</div>
                    <div className="medicine-info-value">{med.dosis}</div>
                  </div>
                  <div className="medicine-info-row">
                    <div className="medicine-info-label">Efectos</div>
                    <div className="medicine-info-value">{med.efectos_secundarios}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Recomendaciones */}
          {recommendation.recomendaciones && recommendation.recomendaciones.length > 0 && (
            <div className="recommendations-section">
              <h3>📋 Recomendaciones generales</h3>
              <div className="recommendations-list">
                {recommendation.recomendaciones.map((rec, idx) => (
                  <div key={idx} className="recommendation-item">
                    {rec}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Advertencia */}
          <div className="medicine-warning">
            {recommendation.advertencia}
          </div>
        </>
      ) : !query ? (
        <div className="no-results">
          👆 Escribe la enfermedad, síntoma o medicamento que buscas...
        </div>
      ) : (
        <div className="no-results">
          ❌ No se encontraron recomendaciones para "{query}"
        </div>
      )}
    </div>
  );
}

export default MedicineRecommendation;
