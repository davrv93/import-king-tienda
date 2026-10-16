/**
 * Servicio de Tamizaje Clínico
 * Maneja el flujo conversacional de preguntas y respuestas para diagnosis
 */

// Sinónimos para mejor parsing
const SYNONYMS = {
  // Sexo
  mujer: ['mujer', 'femenino', 'mujer adulta', 'mama', 'señora', 'chica', 'nena'],
  hombre: ['hombre', 'masculino', 'varón', 'señor', 'papa', 'chico', 'nene'],

  // Edad
  bebe: ['bebe', 'recién nacido', 'neonato', 'infante', 'lactante'],
  nino: ['niño', 'niña', 'menores', 'pequeño', 'párvulo', 'chiquillo'],
  adolescente: ['adolescente', 'joven', 'teen', 'teenager'],
  adulto: ['adulto', 'mayor edad', 'persona'],
  anciano: ['anciano', 'adulto mayor', 'viejito', 'persona mayor', 'abuelo', 'abuela'],

  // Condiciones
  embarazada: ['embarazada', 'embarazo', 'gestante', 'preñada', 'en cinta'],
  lactancia: ['lactancia', 'amamantando', 'lactante'],
  diabetico: ['diabético', 'diabetes', 'azúcar alta'],
  hipertenso: ['hipertenso', 'presión alta', 'presión elevada'],
  alergico: ['alérgico', 'alergia', 'reacción alérgica'],

  // Síntomas comunes
  fiebre: ['fiebre', 'calentura', 'temperatura', 'calor', 'ardor'],
  tos: ['tos', 'toser', 'tosedura'],
  dolor: ['dolor', 'duele', 'adolorido', 'magullado'],
  garganta: ['garganta', 'laringe', 'faringe'],
  cabeza: ['cabeza', 'cabezal', 'cráneo'],
  estomago: ['estómago', 'barriga', 'vientre', 'panza'],
  diarrea: ['diarrea', 'soltura', 'deposición liquida'],

  // Navegación
  adelante: ['adelante', 'siguiente', 'continuar', 'next', 'siguiente pregunta'],
  atras: ['atrás', 'anterior', 'back', 'volver', 'retroceder'],
  si: ['sí', 'si', 'yes', 'claro', 'verdad', 'cierto', 'afirmativo'],
  no: ['no', 'nope', 'nada', 'ninguno', 'negativo'],
};

export class TriageService {
  static normalize(text) {
    if (!text) return '';
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^\w\s]/g, ' ')
      .trim();
  }

  static matchSynonym(text, category) {
    const normalized = this.normalize(text);
    const synonymList = SYNONYMS[category] || [];

    for (const synonym of synonymList) {
      const normalizedSynonym = this.normalize(synonym);
      if (normalized.includes(normalizedSynonym) || normalizedSynonym.includes(normalized)) {
        return true;
      }
    }
    return false;
  }

  static extractAge(text) {
    const match = text.match(/\b(\d{1,3})\b/);
    return match ? parseInt(match[1]) : null;
  }

  static extractHeight(text) {
    // Busca formato como "1.70", "170cm", "1 70"
    const match = text.match(/(\d{1,2})[.,]?(\d{2})?|(\d{3})\s*cm/i);
    if (match) {
      if (match[3]) return parseInt(match[3]) / 100; // 170cm → 1.70
      return parseFloat(`${match[1]}.${match[2] || '0'}`);
    }
    return null;
  }

  static extractWeight(text) {
    const match = text.match(/(\d{1,3})\s*kg/i);
    return match ? parseInt(match[1]) : null;
  }

  static getTriageQuestions() {
    return [
      {
        id: 'sexo',
        question: '¿Cuál es el sexo del paciente?',
        type: 'choice',
        options: [
          { label: '👩 Mujer', value: 'mujer' },
          { label: '👨 Hombre', value: 'hombre' },
        ],
        help: 'Puedes responder "mujer", "hombre", "femenino", "masculino"...'
      },
      {
        id: 'edad',
        question: '¿Cuál es la edad del paciente?',
        type: 'numeric',
        options: [
          { label: '👶 Bebé (0-2)', value: 'bebe' },
          { label: '🧒 Niño (3-12)', value: 'nino' },
          { label: '👦 Adolescente (13-17)', value: 'adolescente' },
          { label: '👨 Adulto (18-60)', value: 'adulto' },
          { label: '👴 Adulto Mayor (60+)', value: 'anciano' },
        ],
        help: 'Puedes escribir la edad "32", "32 años", o elegir la categoría...'
      },
      {
        id: 'talla',
        question: '¿Cuál es la talla y peso del paciente? (opcional)',
        type: 'text',
        help: 'Ej: "1.70m, 75kg" o "170cm, 75" o solo presiona siguiente...'
      },
      {
        id: 'condiciones',
        question: '¿Tiene alguna condición especial?',
        type: 'multi_choice',
        options: [
          { label: '🤰 Embarazada', value: 'embarazada' },
          { label: '🤱 Lactancia', value: 'lactancia' },
          { label: '🩸 Diabético', value: 'diabetico' },
          { label: '❤️ Hipertenso', value: 'hipertenso' },
          { label: '⚠️ Alérgico', value: 'alergico' },
          { label: '✖️ Ninguna', value: 'ninguna' },
        ],
        help: 'Puedes seleccionar múltiples o escribir "diabetico e hipertenso"...'
      },
      {
        id: 'sintomas',
        question: '¿Cuáles son los síntomas principales?',
        type: 'text',
        help: 'Ej: "fiebre, dolor de garganta, tos" o "me duele la cabeza"...'
      }
    ];
  }

  static parseResponse(response, questionId) {
    const text = this.normalize(response);

    const result = {
      raw: response,
      normalized: text,
      value: null,
      confidence: 0
    };

    switch (questionId) {
      case 'sexo':
        if (this.matchSynonym(text, 'mujer')) {
          result.value = 'mujer';
          result.confidence = 0.95;
        } else if (this.matchSynonym(text, 'hombre')) {
          result.value = 'hombre';
          result.confidence = 0.95;
        }
        break;

      case 'edad': {
        const age = this.extractAge(response);
        if (age !== null) {
          result.value = age;
          result.confidence = 0.9;
          if (age <= 2) result.category = 'bebe';
          else if (age <= 12) result.category = 'nino';
          else if (age <= 17) result.category = 'adolescente';
          else if (age <= 60) result.category = 'adulto';
          else result.category = 'anciano';
        } else if (this.matchSynonym(text, 'bebe')) {
          result.value = 0;
          result.category = 'bebe';
          result.confidence = 0.7;
        } else if (this.matchSynonym(text, 'nino')) {
          result.value = 7;
          result.category = 'nino';
          result.confidence = 0.7;
        } else if (this.matchSynonym(text, 'adolescente')) {
          result.value = 15;
          result.category = 'adolescente';
          result.confidence = 0.7;
        } else if (this.matchSynonym(text, 'adulto')) {
          result.value = 35;
          result.category = 'adulto';
          result.confidence = 0.7;
        } else if (this.matchSynonym(text, 'anciano')) {
          result.value = 70;
          result.category = 'anciano';
          result.confidence = 0.7;
        }
        break;
      }

      case 'talla': {
        const height = this.extractHeight(response);
        const weight = this.extractWeight(response);
        result.value = { height, weight };
        if (height || weight) result.confidence = 0.8;
        break;
      }

      case 'condiciones': {
        const conditions = [];
        if (this.matchSynonym(text, 'embarazada')) conditions.push('embarazada');
        if (this.matchSynonym(text, 'lactancia')) conditions.push('lactancia');
        if (this.matchSynonym(text, 'diabetico')) conditions.push('diabetico');
        if (this.matchSynonym(text, 'hipertenso')) conditions.push('hipertenso');
        if (this.matchSynonym(text, 'alergico')) conditions.push('alergico');
        result.value = conditions;
        result.confidence = conditions.length > 0 ? 0.85 : 0;
        break;
      }

      case 'sintomas': {
        const symptoms = [];
        const symptomKeywords = [
          'fiebre', 'tos', 'garganta', 'dolor', 'cabeza',
          'estomago', 'diarrea', 'nausea', 'vomito'
        ];
        for (const symptom of symptomKeywords) {
          if (this.matchSynonym(text, symptom)) {
            symptoms.push(symptom);
          }
        }
        result.value = symptoms.length > 0 ? symptoms : [response];
        result.confidence = symptoms.length > 0 ? 0.8 : 0.4;
        break;
      }
    }

    return result;
  }

  static buildDiagnosisPrompt(triage) {
    const parts = [];

    if (triage.sexo) parts.push(`Sexo: ${triage.sexo}`);
    if (triage.edad) parts.push(`Edad: ${triage.edad} años (${triage.ageCategory})`);
    if (triage.talla?.height) parts.push(`Talla: ${triage.talla.height}m`);
    if (triage.talla?.weight) parts.push(`Peso: ${triage.talla.weight}kg`);
    if (triage.condiciones?.length > 0) parts.push(`Condiciones: ${triage.condiciones.join(', ')}`);
    if (triage.sintomas?.length > 0) parts.push(`Síntomas: ${triage.sintomas.join(', ')}`);

    return parts.join('\n');
  }

  static shouldAskQuestion(currentIndex, totalQuestions) {
    return currentIndex < totalQuestions;
  }

  static canGoBack(currentIndex) {
    return currentIndex > 0;
  }

  static canGoForward(currentIndex, totalQuestions) {
    return currentIndex < totalQuestions - 1;
  }
}
