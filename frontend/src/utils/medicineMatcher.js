/**
 * Sistema de Matching Enfermedades ↔ Medicinas
 * Procesa consultas y devuelve recomendaciones de medicinas
 */

import diseaseSeed from '../data/diseaseMedicineSeed.json';

/**
 * Normaliza texto para búsqueda
 */
function normalize(text) {
  return (text || '')
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // Elimina acentos
    .replace(/[^a-z0-9\s]/g, ''); // Solo letras, números, espacios
}

/**
 * Busca enfermedad basada en patrón de consulta
 */
function findDiseaseByQuery(query) {
  const normalized = normalize(query);

  for (const pattern of diseaseSeed.patrones_consultas) {
    const regex = new RegExp(pattern.patron, 'i');
    if (regex.test(normalized)) {
      return diseaseSeed.enfermedades.find(
        e => e.id === pattern.enfermedad_id
      );
    }
  }

  return null;
}

/**
 * Extrae síntomas del texto de consulta
 */
function extractSymptomsFromQuery(query) {
  const normalized = normalize(query);
  const foundSymptoms = [];

  for (const disease of diseaseSeed.enfermedades) {
    for (const symptom of disease.sintomas) {
      const normalizedSymptom = normalize(symptom);
      if (normalized.includes(normalizedSymptom)) {
        foundSymptoms.push({
          symptom,
          disease_id: disease.id,
          disease_name: disease.nombre
        });
      }
    }
  }

  return foundSymptoms;
}

/**
 * Busca enfermedades por síntomas encontrados
 */
function findDiseasesBySymptoms(query) {
  const symptoms = extractSymptomsFromQuery(query);
  if (!symptoms.length) return [];

  // Agrupa síntomas por enfermedad
  const diseaseMatches = {};
  for (const symptom of symptoms) {
    if (!diseaseMatches[symptom.disease_id]) {
      diseaseMatches[symptom.disease_id] = {
        disease: diseaseSeed.enfermedades.find(
          e => e.id === symptom.disease_id
        ),
        symptomCount: 0,
        symptoms: []
      };
    }
    diseaseMatches[symptom.disease_id].symptomCount++;
    diseaseMatches[symptom.disease_id].symptoms.push(symptom.symptom);
  }

  // Ordena por cantidad de síntomas coincidentes
  return Object.values(diseaseMatches)
    .sort((a, b) => b.symptomCount - a.symptomCount)
    .slice(0, 3);
}

/**
 * Formatea medicinas para respuesta
 */
function formatMedicinesResponse(medicines) {
  return medicines.map(med => ({
    nombre: med.nombre,
    presentaciones: med.presentaciones.join(', '),
    descripcion: med.descripcion,
    dosis: med.dosis,
    efectos_secundarios: med.efectos_secundarios
  }));
}

/**
 * Genera respuesta estructurada de consulta médica
 */
function generateMedicineResponse(disease) {
  if (!disease) return null;

  return {
    ok: true,
    route: 'medicine_recommendation',
    title: `Medicinas recomendadas para ${disease.nombre}`,
    enfermedad: {
      id: disease.id,
      nombre: disease.nombre,
      emoji: disease.emoji,
      descripcion: disease.descripcion
    },
    medicinas: formatMedicinesResponse(disease.medicinas_recomendadas),
    recomendaciones: disease.recomendaciones,
    advertencia: '⚠️ Estas recomendaciones son orientativas. Consulta siempre con un químico farmacéutico o médico antes de automedicarte.',
    fuente: 'Sistema de recomendaciones PigFactSalud'
  };
}

/**
 * Procesa consulta y devuelve recomendaciones
 */
export function processMedicineQuery(query) {
  // Intenta encontrar enfermedad directamente
  let disease = findDiseaseByQuery(query);

  // Si no encontró por patrón, intenta por síntomas
  if (!disease) {
    const diseaseCandidates = findDiseasesBySymptoms(query);
    if (diseaseCandidates.length > 0) {
      disease = diseaseCandidates[0].disease;
    }
  }

  return generateMedicineResponse(disease);
}

/**
 * Busca medicinas específicas por nombre
 */
export function searchMedicineByName(medicineName, diseaseId = null) {
  const normalized = normalize(medicineName);

  let diseases = diseaseSeed.enfermedades;
  if (diseaseId) {
    diseases = diseases.filter(d => d.id === diseaseId);
  }

  const results = [];

  for (const disease of diseases) {
    for (const med of disease.medicinas_recomendadas) {
      const medNormalized = normalize(med.nombre);
      if (medNormalized.includes(normalized) || normalized.includes(medNormalized)) {
        results.push({
          ...med,
          enfermedad_id: disease.id,
          enfermedad_nombre: disease.nombre
        });
      }
    }
  }

  return results;
}

/**
 * Obtiene todas las enfermedades
 */
export function getAllDiseases() {
  return diseaseSeed.enfermedades.map(disease => ({
    id: disease.id,
    nombre: disease.nombre,
    emoji: disease.emoji,
    descripcion: disease.descripcion,
    medicinas_count: disease.medicinas_recomendadas.length
  }));
}

/**
 * Obtiene detalles completos de una enfermedad
 */
export function getDiseaseDetails(diseaseId) {
  return diseaseSeed.enfermedades.find(d => d.id === diseaseId);
}

/**
 * Busca enfermedades por palabra clave
 */
export function searchDiseases(keyword) {
  const normalized = normalize(keyword);

  return diseaseSeed.enfermedades.filter(disease => {
    const nameMatch = normalize(disease.nombre).includes(normalized);
    const descMatch = normalize(disease.descripcion).includes(normalized);
    const symptomMatch = disease.sintomas.some(s =>
      normalize(s).includes(normalized)
    );

    return nameMatch || descMatch || symptomMatch;
  }).map(disease => ({
    id: disease.id,
    nombre: disease.nombre,
    emoji: disease.emoji,
    descripcion: disease.descripcion
  }));
}

export default {
  processMedicineQuery,
  searchMedicineByName,
  getAllDiseases,
  getDiseaseDetails,
  searchDiseases,
  findDiseaseByQuery,
  findDiseasesBySymptoms,
  extractSymptomsFromQuery
};
