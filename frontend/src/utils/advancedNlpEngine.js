/**
 * Motor NLP Avanzado - v2.0
 * Detección inteligente de síntomas, edad, peso, talla, fiebre
 * Scoring basado en múltiples parámetros biométricos
 */

import expandedDataset from '../data/expandedDiseaseDataset.json';

/**
 * Normaliza texto para búsqueda
 */
function normalize(text) {
  return (text || '')
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // Elimina acentos
    .replace(/[^\w\s]/g, ''); // Solo palabras y espacios
}

/**
 * Extrae números de temperatura del texto
 * Ej: "fiebre de 39", "39 grados", "38 de fiebre"
 */
function extractTemperature(text) {
  const normalized = normalize(text);

  // Patrones para detectar temperatura
  const patterns = [
    /fiebre\s*de?\s*([3-4]\d\.?\d?)/,
    /([3-4]\d\.?\d?)\s*de\s*fiebre/,
    /([3-4]\d\.?\d?)\s*grados/,
    /temperature\s*([3-4]\d\.?\d?)/,
    /temp\s*([3-4]\d\.?\d?)/
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match) {
      return parseFloat(match[1]);
    }
  }

  return null;
}

/**
 * Extrae edad del texto
 * Ej: "edad de 10 años", "tengo 45", "niño de 5"
 */
function extractAge(text) {
  const normalized = normalize(text);

  const patterns = [
    /edad\s*de?\s*(\d{1,3})\s*años?/,
    /tengo\s*(\d{1,3})\s*años?/,
    /niño\s*de\s*(\d{1,2})\s*años?/,
    /bebe\s*de\s*(\d{1,2})\s*meses?/,
    /(\d{1,3})\s*años?/,
    /age\s*(\d{1,3})/
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match) {
      let age = parseInt(match[1]);
      // Si es menor a 3, probablemente sean meses
      if (age < 3 && normalized.includes('meses')) {
        age = age / 12;
      }
      return age;
    }
  }

  return null;
}

/**
 * Extrae peso en kg
 */
function extractWeight(text) {
  const normalized = normalize(text);

  const patterns = [
    /peso\s*de?\s*(\d{1,3}\.?\d?)\s*kg/,
    /(\d{1,3}\.?\d?)\s*kg/,
    /peso\s*(\d{1,3}\.?\d?)/,
    /weight\s*(\d{1,3}\.?\d?)/
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match) {
      return parseFloat(match[1]);
    }
  }

  return null;
}

/**
 * Extrae talla en cm
 */
function extractHeight(text) {
  const normalized = normalize(text);

  const patterns = [
    /talla\s*de?\s*(\d{2,3})\s*cm/,
    /mido\s*(\d{2,3})\s*cm/,
    /altura\s*(\d{2,3})\s*cm/,
    /height\s*(\d{2,3})/,
    /(\d{2,3})\s*cm/
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match) {
      return parseInt(match[1]);
    }
  }

  return null;
}

/**
 * Detección avanzada de síntomas con patrones regex
 */
function detectSymptomsAdvanced(text) {
  const normalized = normalize(text);
  const detectedSymptoms = [];
  const scoreMap = new Map();

  // Primero detecta síntomas compuestos y numéricos
  for (const pattern of expandedDataset.patrones_avanzados) {
    const regex = new RegExp(pattern.patron, 'gi');
    if (regex.test(normalized)) {
      detectedSymptoms.push({
        symptom: pattern.extrae,
        type: pattern.tipo,
        score: pattern.score_base
      });
      scoreMap.set(normalize(pattern.extrae), pattern.score_base);
    }
  }

  // Luego detecta síntomas simples en todas las enfermedades
  for (const disease of expandedDataset.enfermedades) {
    for (const symptom of disease.sintomas) {
      const normalizedSymptom = normalize(symptom);

      // Búsqueda exacta y parcial
      if (normalized.includes(normalizedSymptom) ||
          normalizedSymptom.includes(normalized.split(' ')[0])) {

        const weight = disease.sintomas_peso[symptom] || 5;

        if (!scoreMap.has(normalizedSymptom)) {
          detectedSymptoms.push({
            symptom,
            disease_id: disease.id,
            score: weight
          });
          scoreMap.set(normalizedSymptom, weight);
        }
      }
    }
  }

  return detectedSymptoms;
}

/**
 * Calcula multiplicador de score según edad
 */
function getAgeMultiplier(age, disease_id) {
  if (!age) return 1.0;

  let ageGroup = 'edad_19_40'; // default

  if (age <= 2) ageGroup = 'edad_0_2';
  else if (age <= 10) ageGroup = 'edad_3_10';
  else if (age <= 18) ageGroup = 'edad_11_18';
  else if (age <= 40) ageGroup = 'edad_19_40';
  else if (age <= 60) ageGroup = 'edad_41_60';
  else ageGroup = 'edad_61_plus';

  const multipliers = expandedDataset.reglas_scoring[ageGroup];
  return multipliers?.[disease_id] || 1.0;
}

/**
 * Calcula multiplicador según fiebre
 */
function getFeverMultiplier(temperature) {
  if (!temperature) return 1.0;

  if (temperature < 37.5) return 0.5;
  if (temperature >= 37.5 && temperature < 38) return 1.0;
  if (temperature >= 38 && temperature < 39) return 1.3;
  if (temperature >= 39 && temperature < 40) return 1.5;
  if (temperature >= 40) return 1.8;

  return 1.0;
}

/**
 * Diagnóstico mejorado con scoring
 */
export function diagnosisWithScoring(query, patientData = {}) {
  // Extrae parámetros biométricos
  const temperature = extractTemperature(query);
  const age = patientData.age || extractAge(query);
  const weight = patientData.weight || extractWeight(query);
  const height = patientData.height || extractHeight(query);

  // Detecta síntomas
  const symptoms = detectSymptomsAdvanced(query);

  if (symptoms.length === 0) {
    return {
      ok: false,
      error: 'No se detectaron síntomas',
      suggestion: 'Describe síntomas específicos como: "fiebre de 39", "dolor garganta", etc.'
    };
  }

  // Agrupa síntomas por enfermedad
  const diseaseScores = new Map();

  for (const symptom of symptoms) {
    // Busca enfermedades que tengan este síntoma
    for (const disease of expandedDataset.enfermedades) {
      if (!disease.sintomas.includes(symptom.symptom) &&
          !disease.sintomas.some(s => normalize(s) === normalize(symptom.symptom))) {
        continue;
      }

      if (!diseaseScores.has(disease.id)) {
        diseaseScores.set(disease.id, {
          disease,
          score: 0,
          symptomCount: 0,
          detectedSymptoms: []
        });
      }

      const entry = diseaseScores.get(disease.id);

      // Score base del síntoma
      let baseScore = symptom.score || disease.sintomas_peso[symptom.symptom] || 5;

      // Aplica multiplicador por edad
      const ageMultiplier = age ? getAgeMultiplier(age, disease.id) : 1.0;

      // Aplica multiplicador por fiebre
      let feverMultiplier = 1.0;
      if (temperature && disease.parametros.fiebre_minima <= temperature <= disease.parametros.fiebre_optima + 1) {
        feverMultiplier = getFeverMultiplier(temperature);
      }

      const finalScore = baseScore * ageMultiplier * feverMultiplier;

      entry.score += finalScore;
      entry.symptomCount++;
      entry.detectedSymptoms.push({
        symptom: symptom.symptom,
        baseScore,
        ageMultiplier,
        feverMultiplier,
        finalScore
      });
    }
  }

  // Ordena por score
  const diagnoses = Array.from(diseaseScores.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 5); // Top 5

  if (diagnoses.length === 0) {
    return {
      ok: false,
      error: 'No se encontró coincidencia',
      suggestion: 'Intenta con síntomas más específicos'
    };
  }

  return {
    ok: true,
    diagnoses: diagnoses.map(d => ({
      id: d.disease.id,
      nombre: d.disease.nombre,
      emoji: d.disease.emoji,
      categoria: d.disease.categoria,
      score: Math.round(d.score * 100) / 100,
      confidence: Math.round((d.score / 100) * 100),
      symptomCount: d.symptomCount,
      medicinas: d.disease.medicinas_recomendadas,
      advertencia: d.disease.advertencia,
      detectedSymptoms: d.detectedSymptoms
    })),
    patientData: {
      age,
      temperature,
      weight,
      height
    },
    queryAnalysis: {
      symptomCount: symptoms.length,
      detectedSymptoms: [...new Set(symptoms.map(s => s.symptom))]
    }
  };
}

/**
 * Búsqueda rápida por palabra clave
 */
export function quickSearch(keyword) {
  const normalized = normalize(keyword);
  const results = [];

  for (const disease of expandedDataset.enfermedades) {
    const nameMatch = normalize(disease.nombre).includes(normalized);
    const categoryMatch = normalize(disease.categoria).includes(normalized);

    let symptomMatches = 0;
    for (const symptom of disease.sintomas) {
      if (normalize(symptom).includes(normalized)) {
        symptomMatches++;
      }
    }

    const relevance = (nameMatch ? 3 : 0) + (categoryMatch ? 1 : 0) + Math.min(symptomMatches, 2);

    if (relevance > 0) {
      results.push({
        id: disease.id,
        nombre: disease.nombre,
        emoji: disease.emoji,
        relevance,
        symptomMatches,
        categoria: disease.categoria
      });
    }
  }

  return results.sort((a, b) => b.relevance - a.relevance).slice(0, 10);
}

/**
 * Obtiene detalles de enfermedad
 */
export function getDiseaseInfo(diseaseId) {
  return expandedDataset.enfermedades.find(d => d.id === diseaseId);
}

/**
 * Obtiene todas las enfermedades
 */
export function getAllDiseases() {
  return expandedDataset.enfermedades.map(d => ({
    id: d.id,
    nombre: d.nombre,
    emoji: d.emoji,
    categoria: d.categoria,
    medicinas: d.medicinas_recomendadas.length
  }));
}

/**
 * Información estadística del dataset
 */
export function getDatasetStats() {
  const totalDiseases = expandedDataset.enfermedades.length;
  const totalMedicines = expandedDataset.enfermedades.reduce((acc, d) =>
    acc + d.medicinas_recomendadas.length, 0
  );
  const totalSymptoms = new Set(
    expandedDataset.enfermedades.flatMap(d => d.sintomas)
  ).size;

  const categories = {};
  for (const disease of expandedDataset.enfermedades) {
    categories[disease.categoria] = (categories[disease.categoria] || 0) + 1;
  }

  return {
    totalDiseases,
    totalMedicines,
    totalSymptoms,
    categories,
    patterns: expandedDataset.patrones_avanzados.length
  };
}

export default {
  diagnosisWithScoring,
  quickSearch,
  getDiseaseInfo,
  getAllDiseases,
  getDatasetStats,
  extractTemperature,
  extractAge,
  extractWeight,
  extractHeight
};
