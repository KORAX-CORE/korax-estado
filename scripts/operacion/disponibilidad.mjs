// Disponibilidad de las instancias: controles del monitor y cálculo mensual
// del nivel de servicio (Anexo A del contrato, KX-LEG-02, secciones 2 a 6).
//
// Funciones puras, sin red ni archivos: las usan scripts/operacion/monitor.mjs
// (cada 5 minutos) y scripts/operacion/informe-disponibilidad.mjs (mensual), y
// las prueba tests/operacion.test.js. Sin dependencias.
//
// Criterios (docs/operacion/CONTINUIDAD.md, sección 1):
// - Los controles son livianos y no traen datos: la pantalla de ingreso,
//   /version.json y el 401 que la API v1 tiene que dar sin credencial.
// - Una falla aislada no se computa como indisponibilidad: el monitor mide
//   desde una sola ubicación y la red del ejecutor de GitHub también falla.
//   Se confirma con la medición siguiente (UMBRAL_CONFIRMACION). Las aisladas
//   se informan aparte, con sus minutos, y entran en la cota inferior: nunca
//   se descartan en silencio (invariante 2.1).
// - Un minuto sin medición no es un minuto disponible: se declara. Si la
//   cobertura no alcanza, el informe no afirma la disponibilidad.

export const ZONA_AR_MIN = -180;            // la Argentina no tiene horario de verano: UTC−3 fijo
export const NIVEL_COMPROMETIDO = 99.5;     // Anexo A, 2.1
export const TOPE_MANTENIMIENTO_MIN = 240;  // Anexo A, 4.2: cuatro horas por mes
export const PREAVISO_DIAS_HABILES = 5;     // Anexo A, 4.1
export const UMBRAL_CONFIRMACION = 2;       // fallas seguidas que confirman una caída (y abren el issue)
export const HUECO_MAXIMO_MIN = 15;         // una medición cubre hasta 15 min: GitHub demora las programadas
export const COBERTURA_MINIMA = 97;         // % de minutos medidos para afirmar la disponibilidad (criterio operativo)
export const TIEMPO_LIMITE_MS = 30000;      // Anexo A, 3.2: no responde dentro de los 30 segundos

// Anexo A, 6.1
export const TABLA_CREDITOS = [
  { desde: 99.0, credito: 5 },
  { desde: 98.0, credito: 10 },
  { desde: 95.0, credito: 20 },
  { desde: -Infinity, credito: 30 },
];

export function creditoPara(pct) {
  if (pct == null || !(pct < NIVEL_COMPROMETIDO)) return 0;
  return TABLA_CREDITOS.find(f => pct >= f.desde).credito;
}

// ── Instancias ──────────────────────────────────────────────────────────────
export function leerInstancias(texto) {
  const datos = JSON.parse(texto);
  const lista = Array.isArray(datos) ? datos : datos.instancias;
  if (!Array.isArray(lista) || !lista.length) throw new Error('La lista de instancias está vacía.');
  const ids = new Set();
  lista.forEach(i => {
    if (!/^[a-z0-9-]{1,30}$/.test(String(i.id || ''))) throw new Error('Instancia con id inválido: ' + JSON.stringify(i.id));
    if (ids.has(i.id)) throw new Error('Instancia repetida: ' + i.id);
    ids.add(i.id);
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(String(i.url || ''))) throw new Error('La instancia ' + i.id + ' necesita una url https sin ruta.');
    if (!['aplicacion', 'panel', 'sitio'].includes(i.tipo)) throw new Error('La instancia ' + i.id + ' tiene un tipo desconocido: ' + i.tipo);
  });
  return lista.map(i => ({ id: i.id, nombre: i.nombre || i.id, url: i.url, tipo: i.tipo, sla: !!i.sla, activa: i.activa !== false }));
}

// Qué se consulta en cada instancia. Nada inicia sesión ni lee datos.
export function controlesDe(instancia) {
  if (instancia.tipo === 'sitio') return [{ ruta: '/', espera: 200 }];
  // Consola de licencias (korax-backoffice): la página y su versión publicada
  if (instancia.tipo === 'panel') return [{ ruta: '/', espera: 200 }, { ruta: '/version.json', espera: 200, version: true }];
  return [
    { ruta: '/', espera: 200, contiene: '<title>Korax AML</title>' },
    { ruta: '/version.json', espera: 200, version: true },
    // Una función del servidor responde: sin credencial, 401 sin_credencial
    { ruta: '/api/v1/estado', espera: 401, codigo: 'sin_credencial' },
  ];
}

export function evaluar(control, estado, cuerpo) {
  if (estado !== control.espera) return { ok: false, motivo: control.ruta + ' respondió ' + estado + ' (se esperaba ' + control.espera + ')' };
  if (control.contiene && String(cuerpo || '').indexOf(control.contiene) < 0) return { ok: false, motivo: control.ruta + ' no es la pantalla de ingreso' };
  if (control.version || control.codigo) {
    let j = null; try { j = JSON.parse(cuerpo); } catch (e) { /* no es JSON */ }
    if (control.version && !(j && typeof j.version === 'string')) return { ok: false, motivo: control.ruta + ' sin versión legible' };
    if (control.codigo && !(j && j.error && j.error.codigo === control.codigo)) return { ok: false, motivo: control.ruta + ' no dio el error esperado' };
    if (control.version) return { ok: true, version: j.version.slice(0, 20) };
  }
  return { ok: true };
}

// Mide una instancia. fetchImpl se inyecta para probar sin red.
export async function medir(instancia, fetchImpl, ahora, limiteMs) {
  const t = (ahora || new Date()).toISOString().replace(/\.\d+Z$/, 'Z');
  const limite = limiteMs || TIEMPO_LIMITE_MS;
  const resultados = await Promise.all(controlesDe(instancia).map(async c => {
    const inicio = Date.now();
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), limite);
    try {
      const r = await fetchImpl(instancia.url + c.ruta + (c.version ? '?m=' + Date.now() : ''), {
        redirect: 'manual', signal: corte.signal,
        headers: { 'user-agent': 'korax-monitor/1 (+https://korax.ar)', 'cache-control': 'no-cache' },
      });
      const cuerpo = await r.text();
      const ms = Date.now() - inicio;
      return Object.assign({ ruta: c.ruta, estado: r.status, ms }, evaluar(c, r.status, cuerpo));
    } catch (e) {
      const ms = Date.now() - inicio;
      // Solo la clase del error: el mensaje del sistema puede traer direcciones IP
      const motivo = corte.signal.aborted ? 'sin respuesta en ' + Math.round(limite / 1000) + ' s' : 'error de red (' + String((e && e.cause && e.cause.code) || (e && e.name) || 'desconocido').slice(0, 40) + ')';
      return { ruta: c.ruta, estado: 0, ms, ok: false, motivo: c.ruta + ': ' + motivo };
    } finally { clearTimeout(reloj); }
  }));
  const fallas = resultados.filter(r => !r.ok);
  const reg = {
    t, i: instancia.id, ok: fallas.length === 0,
    ms: Math.max(...resultados.map(r => r.ms)),
    c: resultados.map(r => [r.ruta, r.estado, r.ms]),
  };
  const v = resultados.find(r => r.version);
  if (v) reg.v = v.version;
  if (fallas.length) reg.e = fallas.map(f => f.motivo).join('; ').slice(0, 300);
  return reg;
}

// ── Estado entre corridas: fallas seguidas e issue abierto ──────────────────
// Devuelve el estado nuevo y qué hacer: 'abrir' al llegar al umbral sin issue,
// 'cerrar' al recuperarse con issue abierto.
export function avanzarEstado(previo, reg, umbral) {
  const u = umbral || UMBRAL_CONFIRMACION;
  const e = Object.assign({ fallas_seguidas: 0, issue: null, caida_desde: null }, previo || {});
  e.ultima = reg.t;
  if (reg.ok) {
    const accion = e.issue ? 'cerrar' : null;
    const resumen = { issue: e.issue, desde: e.caida_desde, hasta: reg.t };
    return { estado: Object.assign(e, { fallas_seguidas: 0, caida_desde: null, ultimo_motivo: null }), accion, resumen };
  }
  e.fallas_seguidas += 1;
  if (e.fallas_seguidas === 1) e.caida_desde = reg.t;
  e.ultimo_motivo = reg.e || null;
  const accion = e.fallas_seguidas >= u && !e.issue ? 'abrir' : null;
  return { estado: e, accion, resumen: { desde: e.caida_desde, fallas: e.fallas_seguidas, motivo: reg.e } };
}

// ── Fechas en hora argentina ────────────────────────────────────────────────
export function inicioMesUTC(anio, mes) { return Date.UTC(anio, mes - 1, 1, 0, 0) - ZONA_AR_MIN * 60000; }
const aAR = ms => new Date(ms + ZONA_AR_MIN * 60000);
export function fechaAR(ms) {
  const d = aAR(ms), p = n => String(n).padStart(2, '0');
  return p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
// Días hábiles completos entre dos fechas (lunes a viernes, sin feriados)
export function diasHabilesEntre(desdeMs, hastaMs) {
  let n = 0;
  const d = aAR(desdeMs); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 1);
  const fin = aAR(hastaMs); fin.setUTCHours(0, 0, 0, 0);
  while (d < fin) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; d.setUTCDate(d.getUTCDate() + 1); }
  return n;
}
// Ventana de mantenimiento (Anexo A, 4.2): L-V de 22:00 a 06:00, o sábado, domingo o feriado
export function dentroDeVentana(ms, feriado) {
  const d = aAR(ms), w = d.getUTCDay(), h = d.getUTCHours();
  if (feriado || w === 0 || w === 6) return true;
  return h >= 22 || h < 6;
}

// ── Cálculo mensual ─────────────────────────────────────────────────────────
// registros: los de la instancia (pueden incluir días vecinos: se recortan).
// Fórmula del Anexo A, 3.1, con los minutos excluidos restados también del
// numerador: (Minutos del mes − Excluidos − Indisponibilidad) ÷ (Minutos del
// mes − Excluidos). Sin exclusiones coincide con el texto del contrato; con
// exclusiones, el texto literal daría más de 100 % (ver CONTINUIDAD.md, 1.4).
export function calcularMes(opciones) {
  const { anio, mes, instancia } = opciones;
  const umbral = opciones.umbral || UMBRAL_CONFIRMACION;
  const hueco = (opciones.huecoMaximoMin || HUECO_MAXIMO_MIN) * 60000;
  const inicio = inicioMesUTC(anio, mes);
  const finMes = inicioMesUTC(mes === 12 ? anio + 1 : anio, mes === 12 ? 1 : mes + 1);
  const ahora = opciones.ahora != null ? opciones.ahora : Date.now();
  const fin = Math.min(finMes, Math.floor(ahora / 60000) * 60000);
  const parcial = fin < finMes;
  const N = Math.max(0, Math.round((fin - inicio) / 60000));
  const estado = new Array(N).fill('sin');
  const racha = new Array(N).fill(-1);

  const regs = (opciones.registros || [])
    .filter(r => r && r.i === instancia && typeof r.t === 'string')
    .map(r => Object.assign({}, r, { ms: Date.parse(r.t) }))
    .filter(r => Number.isFinite(r.ms) && r.ms >= inicio - hueco && r.ms < fin)
    .sort((a, b) => a.ms - b.ms);

  // Rachas de fallas consecutivas
  const rachas = [];
  regs.forEach((r, k) => {
    if (r.ok) return;
    if (k > 0 && !regs[k - 1].ok) { const ult = rachas[rachas.length - 1]; ult.muestras.push(k); }
    else rachas.push({ muestras: [k] });
  });
  rachas.forEach((ra, n) => { ra.confirmada = ra.muestras.length >= umbral; ra.muestras.forEach(k => { regs[k].racha = n; }); });

  regs.forEach((r, k) => {
    const sig = k + 1 < regs.length ? regs[k + 1].ms : fin;
    const a = r.ms, b = Math.min(sig, r.ms + hueco, fin);
    const valor = r.ok ? 'ok' : (rachas[r.racha].confirmada ? 'caida' : 'aislada');
    for (let m = Math.max(0, Math.ceil((a - inicio) / 60000)); m < N && inicio + m * 60000 < b; m++) {
      estado[m] = valor; racha[m] = r.ok ? -1 : r.racha;
    }
  });

  // Mantenimientos: los programados con preaviso y en la ventana se excluyen
  // hasta el tope mensual, en orden cronológico; el resto se computa.
  let disponibleTope = TOPE_MANTENIMIENTO_MIN;
  const mants = (opciones.mantenimientos || [])
    .filter(m => m && (m.instancia === instancia || m.instancia === '*'))
    .map(m => Object.assign({}, m, { a: Date.parse(m.desde), b: Date.parse(m.hasta) }))
    .filter(m => Number.isFinite(m.a) && Number.isFinite(m.b) && m.b > m.a && m.b > inicio && m.a < fin)
    .sort((x, y) => x.a - y.a)
    .map(m => {
      const obs = [];
      let excluible = m.tipo === 'programado';
      if (m.tipo !== 'programado') obs.push('mantenimiento de emergencia: se computa (Anexo A, 4.4)');
      if (excluible) {
        const p = Date.parse(m.preaviso);
        if (!Number.isFinite(p)) { excluible = false; obs.push('sin fecha de preaviso: se computa'); }
        else if (diasHabilesEntre(p, m.a) < PREAVISO_DIAS_HABILES) { excluible = false; obs.push('preaviso menor a ' + PREAVISO_DIAS_HABILES + ' días hábiles: se computa'); }
        if (!dentroDeVentana(m.a, m.feriado) || !dentroDeVentana(m.b - 60000, m.feriado)) { excluible = false; obs.push('fuera de la ventana de mantenimiento: se computa'); }
      }
      let excluidos = 0;
      for (let k = Math.max(0, Math.ceil((m.a - inicio) / 60000)); k < N && inicio + k * 60000 < m.b; k++) {
        if (!excluible) continue;
        if (disponibleTope <= 0) continue;
        if (estado[k] === 'excluido') continue;
        estado[k] = 'excluido'; racha[k] = -1; excluidos++; disponibleTope--;
      }
      if (excluible && disponibleTope <= 0 && excluidos < Math.round((Math.min(m.b, fin) - Math.max(m.a, inicio)) / 60000)) obs.push('supera el tope de ' + TOPE_MANTENIMIENTO_MIN + ' minutos por mes: el exceso se computa (Anexo A, 4.2)');
      return { desde: m.desde, hasta: m.hasta, tipo: m.tipo || 'emergencia', motivo: String(m.motivo || ''), preaviso: m.preaviso || null, minutosExcluidos: excluidos, observaciones: obs };
    });

  const cuenta = v => estado.reduce((n, s) => n + (s === v ? 1 : 0), 0);
  const M = N, E = cuenta('excluido'), I = cuenta('caida'), Ia = cuenta('aislada'), S = cuenta('sin');
  const base = M - E;
  const pct = x => base > 0 ? Math.round(x / base * 1e6) / 1e4 : null;
  const cobertura = pct(base - S);
  const suficiente = base > 0 && cobertura >= COBERTURA_MINIMA;
  const disponibilidad = suficiente ? pct(base - I) : null;
  const cotaInferior = pct(base - I - Ia - S);

  const incidentes = rachas.map((ra, n) => {
    const primera = regs[ra.muestras[0]], ultima = regs[ra.muestras[ra.muestras.length - 1]];
    const sig = regs[ra.muestras[ra.muestras.length - 1] + 1];
    const motivos = {};
    ra.muestras.forEach(k => { const mo = regs[k].e || 'sin detalle'; motivos[mo] = (motivos[mo] || 0) + 1; });
    const motivo = Object.keys(motivos).sort((x, y) => motivos[y] - motivos[x])[0];
    return {
      desde: primera.t, hasta: sig ? sig.t : null, ultimaFalla: ultima.t, enCurso: !sig,
      muestras: ra.muestras.length, confirmado: ra.confirmada, motivo,
      minutos: racha.reduce((s, x) => s + (x === n ? 1 : 0), 0),
    };
  }).filter(x => x.minutos > 0 || (Date.parse(x.desde) >= inicio && Date.parse(x.desde) < fin));

  // Por día (hora argentina)
  const porDia = [];
  for (let d = 0; d * 1440 < N; d++) {
    const tramo = estado.slice(d * 1440, Math.min(N, (d + 1) * 1440));
    const c = v => tramo.filter(s => s === v).length;
    const b = tramo.length - c('excluido');
    porDia.push({ dia: d + 1, minutos: tramo.length, caida: c('caida'), aislada: c('aislada'), sin: c('sin'), excluidos: c('excluido'),
      disponibilidad: b > 0 ? Math.round((b - c('caida')) / b * 1e4) / 100 : null });
  }

  return {
    instancia, anio, mes, parcial, desde: new Date(inicio).toISOString(), hasta: new Date(fin).toISOString(),
    muestras: regs.filter(r => r.ms >= inicio).length,
    minutos: { mes: M, excluidos: E, caida: I, aislada: Ia, sinMedicion: S },
    cobertura, suficiente, disponibilidad, cotaInferior,
    cumple: disponibilidad == null ? null : disponibilidad >= NIVEL_COMPROMETIDO,
    credito: disponibilidad == null ? null : creditoPara(disponibilidad),
    maximoCaidaMin: Math.floor(base * (100 - NIVEL_COMPROMETIDO) / 100 * 10) / 10,
    incidentes, mantenimientos: mants, porDia,
  };
}
