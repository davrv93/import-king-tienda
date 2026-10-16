import React, { useState } from 'react';
import {
  diagnosisWithScoring,
  getDatasetStats,
  getDiseaseInfo
} from '../utils/advancedNlpEngine.js';

const CSS = `
.diagnostic-console {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  background: #fff;
  border-radius: 14px;
}

.console-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px;
  border-radius: 10px;
  background: linear-gradient(135deg, #ecfdf5 0%, #e0f7f4 100%);
  border: 1px solid #a7f3d0;
}

.console-title {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
}

.console-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text);
}

.stats-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.05);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
}

.query-section {
  display: grid;
  gap: 12px;
}

.query-section label {
  display: block;
  font-size: 11px;
  font-weight: 900;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-2);
}

.query-textarea {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  font-size: 13px;
  font-family: inherit;
  background: var(--panel);
  color: var(--text);
  min-height: 80px;
  resize: vertical;
}

.query-textarea:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--primary-bg);
}

.params-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
}

.param-input {
  display: grid;
  gap: 6px;
}

.param-input label {
  font-size: 10px;
  font-weight: 900;
  text-transform: uppercase;
  color: var(--text-2);
}

.param-input input {
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 12px;
  background: var(--panel);
  color: var(--text);
}

.param-input input:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--primary-bg);
}

.console-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.btn-analyze {
  padding: 10px 20px;
  border: 1px solid var(--primary-border);
  border-radius: 8px;
  background: var(--primary-bg);
  color: var(--primary);
  font-weight: 600;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-analyze:hover {
  background: var(--primary);
  color: #fff;
}

.btn-clear {
  padding: 10px 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--text-2);
  font-weight: 600;
  font-size: 12px;
  cursor: pointer;
}

.btn-clear:hover {
  background: var(--panel-2);
}

.results-section {
  display: grid;
  gap: 12px;
}

.query-analysis {
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-2);
  border: 1px solid var(--line);
  font-size: 12px;
}

.analysis-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 0;
}

.analysis-label {
  color: var(--text-2);
  font-weight: 600;
}

.analysis-value {
  color: var(--text);
  font-weight: 500;
}

.diagnosis-card {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  transition: all 0.2s;
}

.diagnosis-card:hover {
  border-color: var(--primary);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
}

.diagnosis-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.diagnosis-emoji {
  font-size: 28px;
  line-height: 1;
}

.diagnosis-title {
  display: grid;
  gap: 2px;
}

.diagnosis-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.diagnosis-category {
  font-size: 10px;
  color: var(--text-2);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.diagnosis-metrics {
  display: flex;
  gap: 12px;
  margin: 10px 0;
  font-size: 12px;
}

.metric {
  display: grid;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--panel-2);
}

.metric-label {
  color: var(--text-2);
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
}

.metric-value {
  color: var(--primary);
  font-weight: 600;
  font-size: 14px;
}

.diagnosis-symptoms {
  margin: 10px 0;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.symptoms-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--text-2);
  margin-bottom: 6px;
}

.symptom-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  font-size: 12px;
  color: var(--text-2);
}

.symptom-item::before {
  content: '✓';
  color: var(--primary);
  font-weight: 600;
}

.medicines-list {
  margin: 10px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: #fef8f0;
  border-left: 3px solid #fb923c;
  font-size: 12px;
}

.medicines-label {
  color: #9a3412;
  font-weight: 600;
  margin-bottom: 6px;
  display: block;
}

.medicine-item {
  color: #9a3412;
  padding-left: 12px;
  margin: 4px 0;
}

.no-results {
  padding: 24px;
  text-align: center;
  color: var(--muted);
  background: var(--panel-2);
  border-radius: 8px;
  border: 1px dashed var(--line);
}

.no-results-emoji {
  font-size: 32px;
  margin-bottom: 8px;
}

.no-results-text {
  font-size: 13px;
  line-height: 1.5;
}

.confidence-bar {
  width: 100%;
  height: 6px;
  background: var(--line);
  border-radius: 3px;
  overflow: hidden;
  margin: 6px 0;
}

.confidence-fill {
  height: 100%;
  background: var(--primary);
  transition: width 0.3s;
}

.warning-box {
  padding: 10px;
  border-radius: 6px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  font-size: 11px;
  margin-top: 8px;
}

.help-text {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.5;
  margin-top: 6px;
}
`;

export function AdvancedDiagnosticConsole() {
  const [query, setQuery] = useState('');
  const [age, setAge] = useState('');
  const [weight, setWeight] = useState('');
  const [height, setHeight] = useState('');
  const [results, setResults] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const stats = getDatasetStats();

  const handleAnalyze = () => {
    if (!query.trim()) {
      alert('Describe los síntomas');
      return;
    }

    setIsAnalyzing(true);

    setTimeout(() => {
      const diagnosis = diagnosisWithScoring(query, {
        age: age ? parseInt(age) : null,
        weight: weight ? parseFloat(weight) : null,
        height: height ? parseInt(height) : null
      });

      setResults(diagnosis);
      setIsAnalyzing(false);
    }, 300);
  };

  const handleClear = () => {
    setQuery('');
    setAge('');
    setWeight('');
    setHeight('');
    setResults(null);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && e.ctrlKey) {
      handleAnalyze();
    }
  };

  return (
    <div className="diagnostic-console">
      <style>{CSS}</style>

      {/* Header */}
      <div className="console-header">
        <div className="console-title">
          <span style={{ fontSize: '24px' }}>🔬</span>
          <div>
            <h2>Consola de Diagnóstico Avanzada</h2>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <div className="stats-badge">{stats.totalDiseases} enfermedades</div>
          <div className="stats-badge">{stats.totalSymptoms} síntomas</div>
          <div className="stats-badge">{stats.totalMedicines} medicinas</div>
        </div>
      </div>

      {/* Input Section */}
      <div className="query-section">
        <label>Descripción de síntomas</label>
        <textarea
          className="query-textarea"
          placeholder="Ej: 'fiebre de 39 y dolor de garganta' o 'Tengo 10 años, 140cm, 35kg, con placas blancas en la garganta y fiebre de 38.5'"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="help-text">
          💡 Puedes incluir: síntomas, edad, peso (kg), talla (cm), temperatura (grados)
        </div>
      </div>

      {/* Optional Parameters */}
      <div className="params-grid">
        <div className="param-input">
          <label>Edad</label>
          <input
            type="number"
            placeholder="años"
            value={age}
            onChange={(e) => setAge(e.target.value)}
          />
        </div>
        <div className="param-input">
          <label>Peso</label>
          <input
            type="number"
            placeholder="kg"
            step="0.1"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
          />
        </div>
        <div className="param-input">
          <label>Talla</label>
          <input
            type="number"
            placeholder="cm"
            value={height}
            onChange={(e) => setHeight(e.target.value)}
          />
        </div>
      </div>

      {/* Actions */}
      <div className="console-actions">
        <button className="btn-clear" onClick={handleClear}>
          Limpiar
        </button>
        <button
          className="btn-analyze"
          onClick={handleAnalyze}
          disabled={isAnalyzing || !query.trim()}
        >
          {isAnalyzing ? '🔄 Analizando...' : '🔍 Analizar'}
        </button>
      </div>

      {/* Results */}
      {results && (
        <div className="results-section">
          {!results.ok ? (
            <div className="no-results">
              <div className="no-results-emoji">🔍</div>
              <div className="no-results-text">
                <strong>{results.error}</strong>
                <div style={{ marginTop: '8px', color: 'var(--text-2)', fontSize: '12px' }}>
                  {results.suggestion}
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Query Analysis */}
              <div className="query-analysis">
                <div className="analysis-row">
                  <span className="analysis-label">Síntomas detectados:</span>
                  <span className="analysis-value">{results.queryAnalysis.symptomCount}</span>
                </div>
                {results.patientData.age && (
                  <div className="analysis-row">
                    <span className="analysis-label">Edad:</span>
                    <span className="analysis-value">{results.patientData.age} años</span>
                  </div>
                )}
                {results.patientData.temperature && (
                  <div className="analysis-row">
                    <span className="analysis-label">Temperatura:</span>
                    <span className="analysis-value">{results.patientData.temperature}°C</span>
                  </div>
                )}
                {results.queryAnalysis.detectedSymptoms.length > 0 && (
                  <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid var(--line)' }}>
                    <div className="analysis-label">Síntomas encontrados:</div>
                    <div style={{ marginTop: '6px', display: 'grid', gap: '4px' }}>
                      {results.queryAnalysis.detectedSymptoms.map((symptom, idx) => (
                        <div key={idx} style={{ fontSize: '11px', color: 'var(--text-2)' }}>
                          ✓ {symptom}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Diagnoses */}
              <div>
                <h3 style={{ margin: '12px 0 8px', fontSize: '13px', fontWeight: '600' }}>
                  Top Diagnósticos
                </h3>
                {results.diagnoses.map((diagnosis, idx) => (
                  <div key={idx} className="diagnosis-card">
                    <div className="diagnosis-header">
                      <div className="diagnosis-emoji">{diagnosis.emoji}</div>
                      <div className="diagnosis-title">
                        <div className="diagnosis-name">{diagnosis.nombre}</div>
                        <div className="diagnosis-category">{diagnosis.categoria}</div>
                      </div>
                      <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
                        <div style={{ fontSize: '12px', fontWeight: '600', color: 'var(--primary)' }}>
                          #{idx + 1}
                        </div>
                      </div>
                    </div>

                    <div className="diagnosis-metrics">
                      <div className="metric">
                        <div className="metric-label">Score</div>
                        <div className="metric-value">{diagnosis.score.toFixed(1)}</div>
                      </div>
                      <div className="metric">
                        <div className="metric-label">Confianza</div>
                        <div className="metric-value">{diagnosis.confidence}%</div>
                      </div>
                      <div className="metric">
                        <div className="metric-label">Síntomas</div>
                        <div className="metric-value">{diagnosis.symptomCount}</div>
                      </div>
                    </div>

                    <div className="confidence-bar">
                      <div
                        className="confidence-fill"
                        style={{ width: `${diagnosis.confidence}%` }}
                      />
                    </div>

                    {/* Detected Symptoms */}
                    {diagnosis.detectedSymptoms.length > 0 && (
                      <div className="diagnosis-symptoms">
                        <div className="symptoms-label">Síntomas Coincidentes:</div>
                        {diagnosis.detectedSymptoms.slice(0, 5).map((symptom, i) => (
                          <div key={i} className="symptom-item">
                            {symptom.symptom} ({symptom.finalScore.toFixed(1)})
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Medicines */}
                    {diagnosis.medicinas.length > 0 && (
                      <div className="medicines-list">
                        <span className="medicines-label">💊 Medicinas recomendadas:</span>
                        {diagnosis.medicinas.map((med, i) => (
                          <div key={i} className="medicine-item">
                            • {med}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Warning */}
                    {diagnosis.advertencia && (
                      <div className="warning-box">
                        ⚠️ {diagnosis.advertencia}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default AdvancedDiagnosticConsole;
