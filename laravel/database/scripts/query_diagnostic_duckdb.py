#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Motor NLP diagnóstico PjgFactSalud v4 — sin IA externa.

Estrategia de 3 capas (rapidez + precisión):
  1. REGEX directo sobre los campos regex_1..5 del dataset → score alto
  2. Token overlap sobre campos CLÍNICOS (diagnóstico, medicamento, variaciones)
     — los campos de seguridad/omisión NO participan en el scoring clínico
  3. Ngram Jaccard como desempate

Los flags de paciente y alarmas se calculan APARTE y solo informan,
nunca interfieren en el ranking clínico.

Lee JSON por stdin: {query, patient_flags, limit, route_mode}
Escribe JSON a stdout: {ok, top, results, safety, stats}
"""
import argparse, json, math, os, re, sys, unicodedata
from typing import Any, Dict, List, Tuple

try:
    import duckdb
except Exception as e:
    print(json.dumps({"ok": False, "error": f"DuckDB no instalado: {e}"})); sys.exit(2)

# ── Stopwords mínimas (solo artículos/preposiciones sin valor clínico) ─────────
SW = {
    'de','la','el','en','al','del','un','una','lo','le','les','se','me','mi',
    'tu','su','es','son','hay','para','por','que','con','sin','mas','tambien',
    'hola','buenos','buenas','dias','tardes','noches','favor','porfa','gracias',
    'me','te','nos','les','les','esto','este','eso','ese',
}

# ── Tokens que SOLO aportan contexto de seguridad, NO clínicos ────────────────
# No deben participar en fetch_candidates ni en score clínico
CTX_ONLY = {
    'embarazada','embarazado','embarazo','gestante','lactancia','lactando',
    'diabetico','diabetica','adulto','mayor','anciano','anciana','ancian',
    'higado','graso','hepatico','hepatica','renal','dialisis','riñon','rinon',
    'anticoagulante','anticoagulantes','warfarina','inmunosuprimido',
    'niño','nino','bebe','pediatrico','pediatrica',
    'anafilaxia',
}

# ── Expansiones de síntoma (términos clave → tokens clínicos normalizados) ─────
EXPANSIONS = [
    (re.compile(r'\b(ardor|arde|quema|quemaz[oó]n).{0,20}(orinar|orina|pis|urinari)\b', re.I),
     ['cistitis', 'urinaria', 'ardor', 'orinar']),
    (re.compile(r'\b(garganta|tragar|amigdal|placas)\b', re.I),
     ['faringitis', 'garganta', 'amigdalitis']),
    (re.compile(r'\b(acidez|ardor|quema).{0,20}(estomago|estómago|pecho)\b', re.I),
     ['gastritis', 'reflujo', 'acidez']),
    (re.compile(r'\b(diarrea|deposic|colico|vomito|nausea)\b', re.I),
     ['gastroenteritis', 'diarrea', 'digestivo']),
    (re.compile(r'\b(resfri|catarro|moco|congestion|gripe|gripal)\b', re.I),
     ['resfriado', 'catarro', 'gripe']),
    (re.compile(r'\b(tos).{0,15}(seca|irritativa|constante|noche)\b', re.I),
     ['tos', 'seca', 'irritativa']),
    (re.compile(r'\b(tos).{0,15}(flema|productiva|mocos)\b', re.I),
     ['tos', 'flema', 'expectoracion']),
    (re.compile(r'\b(cabeza|cefalea|jaqueca|migra)\b', re.I),
     ['cefalea', 'cabeza', 'migrana']),
    (re.compile(r'\b(ojo|ocular|conjuntiv|lagaña|lagana|secrecion.*ojo|ojo.*rojo)\b', re.I),
     ['conjuntivitis', 'ojo', 'ocular']),
    (re.compile(r'\b(roncha|urticaria|sarpullido|picaz[oó]n.*piel|comezon.*piel)\b', re.I),
     ['urticaria', 'dermatitis', 'alergia', 'piel']),
    (re.compile(r'\b(hongo|tiña|tinea|micosis)\b', re.I),
     ['hongos', 'micosis', 'tinea']),
    (re.compile(r'\b(golpe|torced|esguince|muscul|articular|rodilla|tobillo|lumbar)\b', re.I),
     ['dolor', 'muscular', 'esguince', 'articular']),
    (re.compile(r'\b(presion|hipertension|losartan|amlodipino)\b', re.I),
     ['hipertension', 'presion', 'antihipertensivo']),
    (re.compile(r'\b(diabetes|glucosa|metformina|insulina)\b', re.I),
     ['diabetes', 'glucosa', 'antidiabetico']),
    (re.compile(r'\b(oido|otitis|oido.*tapado|dolor.*oido)\b', re.I),
     ['otitis', 'oido', 'auricular']),
]

# ── Patrones de alarma/riesgo (solo para la sección safety, NO para scoring) ──
ALARM_PATTERNS = [
    ('alarma_resp',   r'\b(falta.{0,10}aire|dificultad.{0,10}respirar|se ahoga|labios morados|dolor.{0,10}pecho|silbido)\b'),
    ('alarma_neuro',  r'\b(convulsi[oó]n|desmayo|confusi[oó]n|rigidez.{0,10}cuello|p[eé]rdida.{0,10}fuerza|cara.{0,8}torcida|no puede hablar|visi[oó]n borrosa)\b'),
    ('alarma_digest', r'\b(sangre|sangrado|heces negras|v[oó]mito.{0,10}sangre|diarrea.{0,10}sangre|no.{0,8}orina|deshidrataci[oó]n)\b'),
    ('alarma_febre',  r'\b(fiebre.{0,10}(39|40)|fiebre.{0,8}3.{0,4}d[ií]as|dolor.{0,8}intenso)\b'),
]

PATIENT_WARN = {
    'child':          '🧒 Niño/Bebé: dosis por peso y edad, confirmar con Q.F.',
    'pregnant':       '🤰 Embarazo: verificar categoría seguridad con Q.F.',
    'lactating':      '🤱 Lactancia: verificar paso a leche materna con Q.F.',
    'diabetic':       '🩸 Diabetes: precaución con AINE y corticoides.',
    'elder':          '👴 Adulto mayor: revisar interacciones, ajustar dosis.',
    'fatty_liver':    '🧬 Hígado: evitar paracetamol en dosis altas.',
    'renal':          '🧫 Renal: ajuste de dosis necesario.',
    'anticoagulants': '💊 Anticoagulantes: riesgo de sangrado con AINE/AAS.',
    'cardiac':        '❤️ Cardiopatía/HTA: evitar descongestionantes/AINE sin evaluación.',
}


# ── Normalización ──────────────────────────────────────────────────────────────
def norm(s: Any) -> str:
    s = '' if s is None else str(s)
    s = ''.join(c for c in unicodedata.normalize('NFD', s) if unicodedata.category(c) != 'Mn')
    s = s.lower()
    s = re.sub(r'[^\w\s]', ' ', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s

def tokenize(s: Any) -> List[str]:
    return [t for t in norm(s).split() if len(t) > 2 and t not in SW]

def clinical_tokens(s: Any) -> List[str]:
    """Tokens para búsqueda clínica — excluye tokens de solo-contexto."""
    raw = norm(s)
    base = [t for t in tokenize(raw) if t not in CTX_ONLY]
    # Expansiones de síntoma
    extra = []
    for rx, terms in EXPANSIONS:
        if rx.search(s):
            extra.extend(terms)
    merged = list(dict.fromkeys(base + extra))  # unique preservando orden
    return merged if merged else tokenize(raw)   # fallback si todo era ctx

def ngrams(s: Any, n: int = 3) -> set:
    s = re.sub(r'[^a-z0-9]', '', norm(s))
    return {s[i:i+n] for i in range(max(0, len(s)-n+1))} if len(s) >= n else ({s} if s else set())

def jaccard(a: set, b: set) -> float:
    return len(a & b) / max(1, len(a | b)) if a and b else 0.0

def yesish(v: Any) -> bool:
    return norm(v) in {'si', 'si.', 'true', '1', 'receta', 'rx', 'yes', 'sí'}


# ── Seguridad / advertencias (solo informativas) ───────────────────────────────
def build_safety(query: str, flags: List[str]) -> Dict[str, Any]:
    warnings = []
    alarm_hit = False

    # Alarmas en el texto
    for key, pattern in ALARM_PATTERNS:
        if re.search(pattern, query, re.I):
            alarm_hit = True
            labels = {
                'alarma_resp':   '🚨 Dificultad respiratoria — evaluar urgencias',
                'alarma_neuro':  '🚨 Señal neurológica — derivar urgente',
                'alarma_digest': '🚨 Sangrado/deshidratación — derivar urgente',
                'alarma_febre':  '⚠️ Fiebre alta o dolor intenso — consultar médico',
            }
            warnings.append(labels.get(key, key))

    # Flags de paciente
    patient_warns = []
    for f in flags:
        if f in PATIENT_WARN:
            patient_warns.append(PATIENT_WARN[f])

    all_warns = warnings + patient_warns
    return {
        'has_alarm': alarm_hit,
        'patient_flags': flags,
        'warnings': all_warns,
        'message': ' · '.join(all_warns) if all_warns else None,
    }


# ── Scoring clínico — 3 capas ──────────────────────────────────────────────────
REGEX_FIELDS = ['regex_1', 'regex_2', 'regex_3', 'regex_4', 'regex_5']
CLINICAL_TEXT_FIELDS = [
    'diagnostico_presuntivo', 'medicamento_sugerido',
    'variacion_1_formal', 'variacion_2_informal',
    'variacion_3_typos', 'variacion_4_corta', 'variacion_5_larga',
    'consulta_ejemplo', 'pregunta_tamizaje',
]

def score_row(row: Dict, query_raw: str, qnorm: str, qtokens: List[str], qgrams: set) -> float:
    """
    Scoring limpio de 3 capas:
      A) Regex directo (mayor peso — los regex del dataset son muy precisos)
      B) Token overlap sobre campos clínicos únicamente
      C) Ngram Jaccard sobre campos clínicos como desempate
    """
    # ── A. Regex match (peso: 0.55) ────────────────────────────────────────────
    regex_hits = 0
    for f in REGEX_FIELDS:
        p = str(row.get(f) or '').strip()
        if not p or len(p) > 600:   # evitar regex explosivos
            continue
        try:
            if re.search(p, query_raw, re.I) or re.search(p, qnorm, re.I):
                regex_hits += 1
        except re.error:
            pass
    regex_score = min(1.0, regex_hits / 3.0) * 0.55

    if regex_hits == 0 and not qtokens:
        return 0.0

    # ── B. Token overlap sobre campos clínicos (peso: 0.35) ───────────────────
    clinical_text = ' '.join(str(row.get(f) or '') for f in CLINICAL_TEXT_FIELDS)
    row_tokens = set(t for t in tokenize(clinical_text) if t not in CTX_ONLY)
    qset = set(qtokens)
    if qset and row_tokens:
        overlap = len(qset & row_tokens)
        token_score = (overlap / max(1, len(qset))) * 0.35
    else:
        token_score = 0.0

    # ── C. Ngram Jaccard (peso: 0.10) ─────────────────────────────────────────
    clinical_short = ' '.join([
        str(row.get('diagnostico_presuntivo') or ''),
        str(row.get('medicamento_sugerido') or ''),
        str(row.get('consulta_ejemplo') or ''),
    ])
    char_score = jaccard(qgrams, ngrams(clinical_short, 3)) * 0.10

    return min(0.99, regex_score + token_score + char_score)


# ── Fetch de candidatos (solo campos clínicos en el LIKE) ─────────────────────
def fetch_candidates(con, qtokens: List[str], limit: int = 6000) -> List[Dict]:
    clinical_tokens_for_sql = [t for t in qtokens if len(t) >= 3 and t not in CTX_ONLY][:8]

    if not clinical_tokens_for_sql:
        # Sin tokens clínicos útiles → muestra por diagnóstico más frecuente
        cur = con.execute(
            "SELECT * FROM diagnostic_items ORDER BY id LIMIT ?", [min(limit, 500)]
        )
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]

    # Busca solo en campos clínicos (search_norm ya excluye los de seguridad en v4)
    clauses = ['search_norm LIKE ?' for _ in clinical_tokens_for_sql]
    params  = ['%' + t + '%' for t in clinical_tokens_for_sql]
    where   = '(' + ' OR '.join(clauses) + ')'

    # Order by relevancia rápida
    score_expr = ' + '.join(['CASE WHEN search_norm LIKE ? THEN 1 ELSE 0 END'
                              for _ in clinical_tokens_for_sql])
    cur = con.execute(
        f"SELECT * FROM diagnostic_items WHERE {where} ORDER BY ({score_expr}) DESC LIMIT ?",
        params + params + [limit]
    )
    cols = [d[0] for d in cur.description]
    rows = [dict(zip(cols, r)) for r in cur.fetchall()]

    # Fallback si muy pocos resultados
    if len(rows) < 15:
        cur = con.execute("SELECT * FROM diagnostic_items LIMIT ?", [min(limit, 300)])
        cols = [d[0] for d in cur.description]
        rows += [dict(zip(cols, r)) for r in cur.fetchall()]

    return rows


# ── Construir resultado limpio desde una fila ─────────────────────────────────
def build_result(row: Dict, score: float) -> Dict:
    raw_meds = str(row.get('medicamento_sugerido') or '')
    # Separar múltiples medicamentos por coma/+/o
    meds = [m.strip() for m in re.split(r'[,+/]|\bo\b', raw_meds, flags=re.I) if m.strip()]
    meds = list(dict.fromkeys(meds))[:4]

    tamizaje = []
    for f in ('pregunta_tamizaje', 'pregunta_seguridad_alergias', 'pregunta_seguridad_grupos_riesgo'):
        v = str(row.get(f) or '').strip()
        if v and v not in tamizaje:
            tamizaje.append(v)
    tamizaje = tamizaje[:3]

    return {
        'id':                    str(row.get('id') or ''),
        'score':                 round(float(score), 3),
        'diagnostico_presuntivo': str(row.get('diagnostico_presuntivo') or '').strip(),
        'medicamento_sugerido':  raw_meds.strip(),
        'medications':           meds,
        'necesita_receta':       yesish(row.get('necesita_receta')),
        'tamizaje':              tamizaje,
        'consulta_ejemplo':      str(row.get('consulta_ejemplo') or '').strip(),
        'signos_alarma_omitir':  str(row.get('signos_alarma_omitir') or '').strip(),
        'nivel_riesgo':          str(row.get('nivel_riesgo') or 'Bajo').strip(),
        'source_label':          str(row.get('fuente_dataset') or 'Base local').strip(),
    }


# ── Cruce con catálogo DIGEMID (productos activos registrados en Perú) ────────
def fetch_digemid_matches(con, terms: List[str], limit: int = 8) -> List[Dict]:
    """Busca en digemid_catalog productos ACTIVOS cuyo nombre o principio activo
    coincida con alguno de los medicamentos sugeridos por el motor local."""
    try:
        cols = [r[1] for r in con.execute("PRAGMA table_info('digemid_catalog')").fetchall()]
    except Exception:
        return []
    if not cols or not terms:
        return []

    seen: Dict[str, Dict] = {}
    for term in terms:
        t = re.sub(r'\s+\d+\s*mg.*$', '', term, flags=re.I).strip()
        if len(t) < 3:
            continue
        try:
            cur = con.execute(
                """
                SELECT nom_prod, nom_ifa, presentac, num_regsan, nom_titular
                FROM digemid_catalog
                WHERE situacion = 'ACT'
                  AND (nom_prod ILIKE ? OR nom_ifa ILIKE ?)
                LIMIT ?
                """,
                [f'%{t}%', f'%{t}%', limit]
            )
            for row in cur.fetchall():
                key = str(row[0])
                if key not in seen:
                    seen[key] = {
                        'nom_prod':    row[0],
                        'nom_ifa':     row[1],
                        'presentac':   row[2],
                        'num_regsan':  row[3],
                        'nom_titular': row[4],
                    }
        except Exception:
            continue
    return list(seen.values())[:limit * 2]


# ── Motor principal ────────────────────────────────────────────────────────────
def analyze(db_path: str, payload: Dict) -> Dict:
    query = str(payload.get('query') or '').strip()
    if len(query) < 2:
        return {'ok': False, 'error': 'Consulta vacía o muy corta'}

    limit     = max(1, min(int(payload.get('limit') or 5), 10))
    flags     = list(payload.get('patient_flags') or [])
    qnorm     = norm(query)
    qtokens   = clinical_tokens(query)   # tokens clínicos sin ctx_only
    qgrams    = ngrams(qnorm, 3)
    safety    = build_safety(query, flags)

    con = duckdb.connect(db_path, read_only=True)
    try:
        total_rows = int(con.execute('SELECT COUNT(*) FROM diagnostic_items').fetchone()[0])
        try:
            catalog_rows = int(con.execute('SELECT COUNT(*) FROM digemid_catalog').fetchone()[0])
        except Exception:
            catalog_rows = 0

        candidates = fetch_candidates(con, qtokens)
    finally:
        con.close()

    # ── Scoring y agrupamiento ────────────────────────────────────────────────
    grouped: Dict[str, Dict] = {}
    for row in candidates:
        score = score_row(row, query, qnorm, qtokens, qgrams)
        if score < 0.06:
            continue
        key = norm(row.get('diagnostico_presuntivo') or '') + '|' + norm(row.get('medicamento_sugerido') or '')
        if key not in grouped or score > grouped[key]['_score']:
            r = build_result(row, score)
            r['_score'] = score
            grouped[key] = r

    results = sorted(grouped.values(), key=lambda x: -x['_score'])[:limit]
    for r in results:
        del r['_score']

    top = results[0] if results else None

    # ── Cruce con catálogo DIGEMID (productos registrados activos en Perú) ────
    meds_for_catalog: List[str] = []
    for r in ([top] if top else []) + results:
        meds_for_catalog.extend(r.get('medications') or [])
    meds_for_catalog = list(dict.fromkeys(m.strip() for m in meds_for_catalog if m and m.strip()))

    digemid_matches: List[Dict] = []
    if meds_for_catalog:
        con2 = duckdb.connect(db_path, read_only=True)
        try:
            digemid_matches = fetch_digemid_matches(con2, meds_for_catalog)
        finally:
            con2.close()

    return {
        'ok':      True,
        'engine':  'diagnostic-pjg-v4',
        'query':   query,
        'tokens':  qtokens,
        'safety':  safety,
        'top':     top,
        'results': results,
        'digemid_matches': digemid_matches,
        'stats': {
            'total_rows':     total_rows,
            'catalog_rows':   catalog_rows,
            'candidate_rows': len(candidates),
            'returned':       len(results),
        },
        'disclaimer': 'Apoyo de tamizaje para botica. No reemplaza al Químico Farmacéutico.',
    }


def stats(db_path: str) -> Dict:
    con = duckdb.connect(db_path, read_only=True)
    try:
        total = int(con.execute('SELECT COUNT(*) FROM diagnostic_items').fetchone()[0])
        conds = int(con.execute('SELECT COUNT(DISTINCT diagnostico_presuntivo) FROM diagnostic_items').fetchone()[0])
        meds  = int(con.execute('SELECT COUNT(DISTINCT medicamento_sugerido) FROM diagnostic_items').fetchone()[0])
        try:
            cat = int(con.execute('SELECT COUNT(*) FROM digemid_catalog').fetchone()[0])
        except Exception:
            cat = 0
        cur = con.execute(
            'SELECT diagnostico_presuntivo, medicamento_sugerido, COUNT(*) AS n '
            'FROM diagnostic_items GROUP BY 1,2 ORDER BY n DESC LIMIT 10'
        )
        cols = [d[0] for d in cur.description]
        sample = [dict(zip(cols, r)) for r in cur.fetchall()]
    finally:
        con.close()
    return {'ok': True, 'engine': 'diagnostic-pjg-v4',
            'stats': {'total_rows': total, 'conditions': conds, 'medications': meds,
                      'catalog_rows': cat, 'sample': sample}}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--stats', action='store_true')
    args = parser.parse_args()

    if not os.path.isfile(args.db):
        print(json.dumps({'ok': False, 'error': f'DuckDB no encontrado: {args.db}'}))
        return 1

    if args.stats:
        print(json.dumps(stats(args.db), ensure_ascii=False))
        return 0

    try:
        payload = json.loads(sys.stdin.read() or '{}')
        result  = analyze(args.db, payload)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get('ok') else 1
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
