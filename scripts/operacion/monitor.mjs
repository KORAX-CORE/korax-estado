// Monitor de disponibilidad (cada 5 minutos, .github/workflows/disponibilidad.yml).
//
//   node scripts/operacion/monitor.mjs --datos <carpeta de la rama monitoreo> [--en-seco]
//
// Consulta cada instancia activa con controles livianos y sin datos
// (scripts/operacion/disponibilidad.mjs), agrega una línea por instancia a
// datos/AAAA-MM/DD.jsonl (fecha UTC) y lleva en estado.json las fallas
// seguidas y el issue abierto. Con dos fallas seguidas abre un issue y avisa
// por correo; al recuperarse, lo cierra con la duración. Lo que se registra:
// fecha, instancia, resultado, latencia, estado HTTP de cada control y la
// versión publicada. Nada de personas ni de clientes.
//
// Sale con 0 aunque una instancia esté caída (el aviso es el issue); con 1 si
// no pudo registrar.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { leerInstancias, medir, avanzarEstado, fechaAR, UMBRAL_CONFIRMACION } from './disponibilidad.mjs';
import { avisarFalla, cerrarIssue, enviarCorreo, comentar, enSeco } from './avisos.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = n => { const k = process.argv.indexOf(n); return k > 0 ? process.argv[k + 1] : null; };
const datos = arg('--datos');
if (!datos) { console.error('Uso: monitor.mjs --datos <carpeta>'); process.exit(2); }
if (process.argv.includes('--en-seco')) { delete process.env.GITHUB_TOKEN; delete process.env.MONITOREO_RESEND_API_KEY; }

const instancias = leerInstancias(process.env.MONITOREO_INSTANCIAS || fs.readFileSync(path.join(RAIZ, 'operacion', 'instancias.json'), 'utf8')).filter(i => i.activa);
const ahora = new Date();
const registros = [];
for (const inst of instancias) registros.push(await medir(inst, fetch, ahora));

// 1. Registro (append): un archivo por día UTC, una línea por instancia
const dia = ahora.toISOString().slice(0, 10);
const carpeta = path.join(datos, 'datos', dia.slice(0, 7));
fs.mkdirSync(carpeta, { recursive: true });
fs.appendFileSync(path.join(carpeta, dia.slice(8, 10) + '.jsonl'), registros.map(r => JSON.stringify(r)).join('\n') + '\n');

// 2. Estado y avisos
const rutaEstado = path.join(datos, 'estado.json');
let estado = { instancias: {} };
try { estado = JSON.parse(fs.readFileSync(rutaEstado, 'utf8')); } catch (e) { /* primera corrida */ }
estado.instancias = estado.instancias || {};
const corrida = process.env.GITHUB_RUN_ID ? process.env.GITHUB_SERVER_URL + '/' + process.env.GITHUB_REPOSITORY + '/actions/runs/' + process.env.GITHUB_RUN_ID : '(local)';

for (const reg of registros) {
  const inst = instancias.find(i => i.id === reg.i);
  const { estado: nuevo, accion, resumen } = avanzarEstado(estado.instancias[reg.i], reg, UMBRAL_CONFIRMACION);
  try {
    if (accion === 'abrir') {
      const detectada = Date.now();
      const cuerpo = [
        '**' + inst.nombre + '** (' + inst.url + ') no responde como corresponde desde el ' + fechaAR(Date.parse(resumen.desde)) + ' (hora argentina), en ' + resumen.fallas + ' mediciones seguidas.',
        '',
        '- Motivo de la última medición: ' + (resumen.motivo || 'sin detalle'),
        '- Confirmada por el monitor: ' + fechaAR(detectada),
        '- Nivel de servicio comprometido: ' + (inst.sla ? '**sí** (Anexo A del contrato)' : 'no (sin SLA)'),
        '- Corrida: ' + corrida,
        '',
        '### Qué hacer ahora (docs/operacion/INCIDENTES.md)',
        '1. Confirmar a mano: `curl -sI ' + inst.url + '` y el estado de Vercel y Supabase. Si es falsa alarma, anotarlo acá y cerrar.',
        '2. Asignarse este issue (responsable del incidente) y clasificar la severidad.',
        inst.sla
          ? '3. **Si la caída supera los 15 minutos, aviso al cliente antes de las ' + fechaAR(detectada + 30 * 60000) + '** (30 minutos desde la detección, Anexo A 10.2), con la plantilla de INCIDENTES.md §5. Anotar acá la hora del aviso.'
          : '3. Sin aviso contractual al cliente; si afecta a integradores, avisarles por el canal habitual.',
        '4. Si hay sospecha de un incidente de seguridad, seguir INCIDENTES.md §3 (el cliente PSP notifica al BCRA dentro de la primera hora).',
        '',
        'El monitor cierra este issue solo cuando la instancia se recupera.',
      ].join('\n');
      const r = await avisarFalla({ marca: 'monitor:' + inst.id, titulo: 'Caída: ' + inst.nombre + ' (' + inst.url.replace('https://', '') + ')', cuerpo, etiquetas: ['disponibilidad', 'incidente'] });
      nuevo.issue = r.issue || (enSeco() ? -1 : null);
      nuevo.correo = r.correo.enviado;
      console.log('✗ ' + inst.id + ': caída confirmada, issue ' + (r.issue ? '#' + r.issue : '(en seco)') + ', correo ' + (r.correo.enviado ? 'enviado' : 'NO enviado: ' + r.correo.motivo));
    } else if (accion === 'cerrar') {
      const min = Math.round((Date.parse(resumen.hasta) - Date.parse(resumen.desde)) / 60000);
      const texto = 'Recuperada: ' + inst.nombre + ' responde bien desde el ' + fechaAR(Date.parse(resumen.hasta)) + '. Caída medida: del ' + fechaAR(Date.parse(resumen.desde)) + ' al ' + fechaAR(Date.parse(resumen.hasta)) + ' (unos ' + min + ' minutos, con mediciones cada 5 minutos).' +
        (inst.sla ? '\n\nPendiente del responsable: aviso de restablecimiento al cliente (Anexo A 10.2), causa e informe de cierre (INCIDENTES.md §7). Si la causa es de seguridad, reabrir.' : '');
      if (resumen.issue > 0) await cerrarIssue(resumen.issue, texto); else console.log('(en seco) ' + texto);
      const c = await enviarCorreo({ asunto: '[Korax] Recuperada: ' + inst.nombre, texto: texto + (resumen.issue > 0 ? '\n\nIssue: https://github.com/' + process.env.GITHUB_REPOSITORY + '/issues/' + resumen.issue : '') });
      if (!c.enviado && resumen.issue > 0) await comentar(resumen.issue, '**El aviso de recuperación por correo no salió:** ' + c.motivo + '.');
      nuevo.issue = null; nuevo.correo = null;
      console.log('✓ ' + inst.id + ': recuperada después de ~' + min + ' min');
    } else {
      console.log((reg.ok ? '✓ ' : '✗ ') + inst.id + ': ' + (reg.ok ? 'en orden' : reg.e) + ' (' + reg.ms + ' ms' + (reg.v ? ', versión ' + reg.v : '') + ')' + (!reg.ok ? ' — fallas seguidas: ' + nuevo.fallas_seguidas : ''));
    }
  } catch (e) {
    // El registro de la medición ya está escrito; el aviso se reintenta en la
    // corrida siguiente porque el estado no avanza la acción
    console.log('::error title=Aviso de disponibilidad::No se pudo abrir o cerrar el issue de ' + inst.id + ': ' + e.message);
    process.exitCode = 1;
    continue;
  }
  estado.instancias[reg.i] = nuevo;
}
estado.actualizado = ahora.toISOString();
fs.writeFileSync(rutaEstado, JSON.stringify(estado, null, 2) + '\n');
