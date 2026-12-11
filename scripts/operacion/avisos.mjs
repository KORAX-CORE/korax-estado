// Avisos de operación: issue en el repositorio y correo por Resend.
//
// Lo usan el monitor de disponibilidad y los workflows de respaldo y de
// restauración cuando algo falla. Sin dependencias: fetch de Node 22.
//
// Variables (las carga el responsable; docs/operacion/CONTINUIDAD.md, §5):
//   GITHUB_TOKEN, GITHUB_REPOSITORY   las pone GitHub Actions
//   MONITOREO_RESEND_API_KEY          secreto: clave de Resend solo de envío
//   MONITOREO_AVISO_PARA              variable: destinatarios, separados por coma
//   MONITOREO_AVISO_DE                variable: remitente de un dominio verificado en Resend
//
// Sin token de GitHub (prueba local) no escribe nada: muestra lo que haría.
// Si el correo no sale, se dice en el issue y en el log (invariante 2.2: un
// aviso que no llegó no puede parecer enviado). Nunca se imprime una clave
// ni la respuesta completa del proveedor.

const API = 'https://api.github.com';

function repo() { return process.env.GITHUB_REPOSITORY || ''; }
function token() { return process.env.GITHUB_TOKEN || ''; }
export function enSeco() { return !token() || !repo(); }

async function gh(ruta, opciones) {
  const r = await fetch(API + ruta, Object.assign({}, opciones, {
    headers: { authorization: 'Bearer ' + token(), accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
  }));
  if (!r.ok && r.status !== 422) throw new Error('GitHub respondió ' + r.status + ' a ' + (opciones && opciones.method || 'GET') + ' ' + ruta.split('?')[0]);
  return r.status === 204 ? null : r.json();
}

const COLORES = { incidente: 'b60205', disponibilidad: 'd93f0b', respaldo: '5319e7', operacion: '0e8a16' };
async function asegurarEtiquetas(etiquetas) {
  for (const e of etiquetas) {
    // 422 = ya existe
    await gh('/repos/' + repo() + '/labels', { method: 'POST', body: JSON.stringify({ name: e, color: COLORES[e] || 'ededed' }) });
  }
}

// Abre un issue, salvo que ya haya uno abierto con la misma marca en el título
// (el estado de la rama de monitoreo se puede perder: no se duplica el aviso).
export async function abrirIssue({ marca, titulo, cuerpo, etiquetas }) {
  const t = '[' + marca + '] ' + titulo;
  if (enSeco()) { console.log('(en seco) abriría el issue: ' + t); return { numero: null, nuevo: false }; }
  await asegurarEtiquetas(etiquetas || []);
  const abiertos = await gh('/repos/' + repo() + '/issues?state=open&per_page=100&labels=' + encodeURIComponent((etiquetas || [])[0] || ''), { method: 'GET' });
  const previo = (abiertos || []).find(i => !i.pull_request && i.title.indexOf('[' + marca + ']') === 0);
  if (previo) return { numero: previo.number, nuevo: false };
  const i = await gh('/repos/' + repo() + '/issues', { method: 'POST', body: JSON.stringify({ title: t, body: cuerpo, labels: etiquetas || [] }) });
  return { numero: i.number, nuevo: true };
}

export async function comentar(numero, texto) {
  if (enSeco() || !numero) { console.log('(en seco) comentaría en #' + numero + ': ' + texto.split('\n')[0]); return; }
  await gh('/repos/' + repo() + '/issues/' + numero + '/comments', { method: 'POST', body: JSON.stringify({ body: texto }) });
}

export async function cerrarIssue(numero, texto) {
  if (texto) await comentar(numero, texto);
  if (enSeco() || !numero) { console.log('(en seco) cerraría #' + numero); return; }
  await gh('/repos/' + repo() + '/issues/' + numero, { method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: 'completed' }) });
}

export async function enviarCorreo({ asunto, texto }) {
  const clave = process.env.MONITOREO_RESEND_API_KEY;
  const para = String(process.env.MONITOREO_AVISO_PARA || '').split(',').map(s => s.trim()).filter(Boolean);
  const de = process.env.MONITOREO_AVISO_DE;
  if (!clave || !para.length || !de) return { enviado: false, motivo: 'el aviso por correo no está configurado (MONITOREO_RESEND_API_KEY, MONITOREO_AVISO_PARA, MONITOREO_AVISO_DE)' };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + clave, 'content-type': 'application/json' },
      body: JSON.stringify({ from: de, to: para, subject: asunto.slice(0, 200), text: texto }),
    });
    if (r.ok) return { enviado: true };
    let nombre = ''; try { nombre = String((await r.json()).name || '').slice(0, 60); } catch (e) { /* sin cuerpo */ }
    return { enviado: false, motivo: 'Resend respondió ' + r.status + (nombre ? ' (' + nombre + ')' : '') };
  } catch (e) {
    return { enviado: false, motivo: 'no se pudo conectar con Resend' };
  }
}

// Issue + correo. Devuelve el número del issue y si el correo salió.
export async function avisarFalla({ marca, titulo, cuerpo, etiquetas }) {
  const issue = await abrirIssue({ marca, titulo, cuerpo, etiquetas });
  let correo = { enviado: false, motivo: 'issue ya abierto: no se repite el correo' };
  if (issue.nuevo || enSeco()) {
    const enlace = issue.numero ? '\n\nIssue: https://github.com/' + repo() + '/issues/' + issue.numero : '';
    correo = await enviarCorreo({ asunto: '[Korax] ' + titulo, texto: cuerpo + enlace });
    if (!correo.enviado) {
      console.log('::warning title=Aviso por correo::' + correo.motivo);
      if (issue.numero) await comentar(issue.numero, '**El aviso por correo no salió:** ' + correo.motivo + '. Avisar por otro canal.');
    }
  }
  return { issue: issue.numero, correo };
}

// Uso desde un workflow:
//   node scripts/operacion/avisos.mjs falla <marca> <título> <archivo-con-el-cuerpo>
if (import.meta.url === 'file://' + process.argv[1]) {
  const [cmd, marca, titulo, archivo] = process.argv.slice(2);
  if (cmd !== 'falla' || !marca || !titulo) { console.error('Uso: avisos.mjs falla <marca> <título> [archivo]'); process.exit(2); }
  const fs = await import('fs');
  const cuerpo = archivo && fs.existsSync(archivo) ? fs.readFileSync(archivo, 'utf8') : titulo;
  const etiquetas = marca.indexOf('respaldo') === 0 || marca.indexOf('restauracion') === 0 ? ['respaldo', 'operacion'] : ['operacion'];
  const r = await avisarFalla({ marca, titulo, cuerpo, etiquetas });
  console.log('Aviso: issue ' + (r.issue ? '#' + r.issue : '(en seco)') + ', correo ' + (r.correo.enviado ? 'enviado' : 'no enviado: ' + r.correo.motivo));
}
