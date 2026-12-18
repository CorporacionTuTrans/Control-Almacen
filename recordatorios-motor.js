/* TUTRANS · Fase 5 · Motor de recordatorios (sin DOM, sin red, sin Supabase).
 *
 * ARQUITECTURA (pensada para funcionar luego con datos centralizados):
 *
 *   FUENTE DE DATOS  ──►  snapshot  ──►  MOTOR (evaluar)  ──►  recordatorios  ──►  INTERFAZ
 *   (local hoy; Supabase mañana)         (este archivo)        + ESTADO de preferencias (posponer / cerrar)
 *
 *  - El motor NO sabe de dónde vienen los datos: recibe un "snapshot" y devuelve recordatorios.
 *    Hoy la fuente es local (recordatorios-fuente.js). En la Fase 6 bastará con otra fuente que
 *    entregue el mismo snapshot desde Supabase; el motor y las reglas no cambian.
 *  - Las preferencias del conductor (posponer/cerrar) se guardan detrás de una interfaz de "backend"
 *    {leer(), escribir(obj)}: hoy localStorage; mañana una tabla.
 *
 * FORMATO DEL SNAPSHOT
 *   { ahora: ISO,
 *     registros: [{ modulo:'combustible'|'almacen', registro_id: UUID|null, ref_local: string|null,
 *                   estado:'en_curso'|'pendiente'|'completado'|'descartado',
 *                   tipo:'COMBUSTIBLE'|'CARGA'|'DESCARGA'|'RETORNO',
 *                   datos: {campos del formulario}|null,           // null = no se pudo leer el detalle
 *                   evidencias: {km,factura,tanques,certificado}|null,   // SOLO booleanos: nunca las fotos
 *                   actualizado_en: ISO|null }],
 *     jornadas: [{ id, codigo, conductor, placa, estado:'abierta'|'cerrada' }],
 *     vinculos: [{ actividad_id, jornada_id, revocado_en }] }          // vigente = revocado_en nulo
 *
 * PRINCIPIOS
 *   - Solo se avisa de lo que YA se inició y quedó incompleto o sin finalizar.
 *   - Una actividad que todavía no se inició NUNCA es un recordatorio ni un incumplimiento.
 *   - Una jornada no necesita obligatoriamente combustible ni almacén.
 *   - El motor solo LEE: no modifica registros, no vincula, no elimina.
 */
(() => {
  'use strict';

  const HORAS_POSPONER_DEFECTO = 2;
  const HORAS_REAPARECER_CERRADO = 24;     /* un aviso cerrado vuelve a mostrarse como mucho una vez al día, y solo si el registro sigue igual */
  const CLAVE_ESTADO = 'tutrans_recordatorios_v1';

  const limpio = t => String(t == null ? '' : t).trim();
  const TIPOS_ACTIVIDAD = ['COMBUSTIBLE', 'CARGA', 'DESCARGA', 'RETORNO'];
  const NOMBRE_TIPO = { COMBUSTIBLE: 'Combustible', CARGA: 'Carga', DESCARGA: 'Descarga', RETORNO: 'Retorno' };

  /* ================================================================== reglas */
  /* Cada regla devuelve true cuando FALTA el dato. Reflejan las validaciones vigentes de cada formulario. */
  const REGLAS_COMBUSTIBLE = [
    { clave: 'km',       grupo: 'datos',      etiqueta: 'kilometraje',                  frase: 'Te falta registrar el kilometraje.',                         falta: (d) => !/^\d{1,8}$/.test(limpio(d.km)) },
    { clave: 'cantidad', grupo: 'datos',      etiqueta: 'cantidad de combustible',      frase: 'Te falta la cantidad de combustible abastecido.',            falta: (d) => { const n = Number(limpio(d.cantidad)); return !limpio(d.cantidad) || !(n > 0) || n > 5000; } },
    { clave: 'foto_km',      grupo: 'evidencias', etiqueta: 'foto del tablero',         frase: 'Te falta la fotografía del tablero con el kilometraje.',     falta: (d, e) => !(e && e.km) },
    { clave: 'foto_factura', grupo: 'evidencias', etiqueta: 'foto de la factura',       frase: 'Te falta adjuntar la fotografía de la factura.',             falta: (d, e) => !(e && e.factura) },
    { clave: 'foto_tanques', grupo: 'evidencias', etiqueta: 'foto de los tanques',      frase: 'No olvides fotografiar los tanques abastecidos.',            falta: (d, e) => !(e && e.tanques) },
    { clave: 'nombre',   grupo: 'datos',      etiqueta: 'conductor',                    frase: 'Te falta elegir el conductor.',                              falta: (d) => !limpio(d.nombre) },
    { clave: 'unidad',   grupo: 'datos',      etiqueta: 'unidad y placa',               frase: 'Te falta elegir la unidad y placa.',                         falta: (d) => !limpio(d.unidad) },
    { clave: 'fecha',    grupo: 'datos',      etiqueta: 'fecha',                        frase: 'Te falta indicar la fecha.',                                 falta: (d) => !limpio(d.fecha) },
    { clave: 'hora',     grupo: 'datos',      etiqueta: 'hora de abastecimiento',       frase: 'Te falta indicar la hora de abastecimiento.',                falta: (d) => !limpio(d.hora) }
  ];

  const HORARIOS_ALMACEN = [
    ['llegada', 'Hora de llegada'], ['inicio', 'Hora de inicio de carga'],
    ['fin', 'Hora de fin de carga'], ['salida', 'Hora de salida de almacén']
  ];

  /* Reglas de almacén: dependen del motivo (CARGA / DESCARGA / RETORNO) y del tipo de vehículo. */
  function reglasAlmacen(d) {
    const tipo = limpio(d.tipo) || 'CARGA';
    const camion = limpio(d.vehiculo) === 'CAMION';
    const r = [];
    r.push({ clave: 'nombre',  grupo: 'datos', etiqueta: 'conductor',       falta: !limpio(d.nombre) });
    r.push({ clave: 'fecha',   grupo: 'datos', etiqueta: 'fecha',           falta: !limpio(d.fecha) });
    if (tipo === 'RETORNO') r.push({ clave: 'cliente', grupo: 'datos', etiqueta: 'comisionista', falta: !limpio(d.cliente) });
    if (tipo === 'CARGA')   r.push({ clave: 'km',      grupo: 'datos', etiqueta: 'kilometraje',  falta: !/^\d{1,8}$/.test(limpio(d.km)) });
    r.push({ clave: 'origen',  grupo: 'datos', etiqueta: 'inicio de ruta',  falta: !limpio(d.origen) });
    r.push({ clave: 'destino', grupo: 'datos', etiqueta: 'destino de ruta', falta: !limpio(d.destino) });
    if (camion) r.push({ clave: 'camion', grupo: 'datos', etiqueta: 'placa de camión', falta: !limpio(d.camion) });
    else {
      r.push({ clave: 'tracto',   grupo: 'datos', etiqueta: 'placa de tracto',   falta: !limpio(d.tracto) });
      r.push({ clave: 'acoplado', grupo: 'datos', etiqueta: 'placa de acoplado', falta: !limpio(d.acoplado) });
    }
    HORARIOS_ALMACEN.forEach(([k, etiqueta]) => r.push({ clave: k, grupo: 'horarios', etiqueta, falta: !limpio(d[k]) }));
    return r;
  }

  /* ================================================================== evaluación de un registro */
  function faltantesCombustible(datos, evidencias) {
    return REGLAS_COMBUSTIBLE.filter(r => r.falta(datos || {}, evidencias || {}))
      .map(r => ({ clave: r.clave, grupo: r.grupo, etiqueta: r.etiqueta, frase: r.frase }));
  }
  function faltantesAlmacen(datos, evidencias) {
    const d = datos || {};
    const f = reglasAlmacen(d).filter(r => r.falta).map(r => ({ clave: r.clave, grupo: r.grupo, etiqueta: r.etiqueta }));
    /* El certificado de pesos y medidas se adjunta al finalizar (los pendientes no guardan fotos). */
    if (limpio(d.tipo) === 'RETORNO' && !(evidencias && evidencias.certificado === true)) {
      f.push({ clave: 'certificado', grupo: 'evidencias', etiqueta: 'certificado de pesos y medidas', alFinalizar: true });
    }
    return f;
  }

  const TITULO_ESTADO = { pendiente: 'sin finalizar', en_curso: 'en curso, sin guardar' };

  /* Texto agrupado para almacén; una línea por dato para combustible (frases específicas). */
  function lineasDe(modulo, faltan) {
    if (modulo === 'combustible') return faltan.map(f => f.frase);
    const l = [];
    const h = faltan.filter(f => f.grupo === 'horarios').map(f => f.etiqueta);
    const d = faltan.filter(f => f.grupo === 'datos').map(f => f.etiqueta);
    const c = faltan.find(f => f.clave === 'certificado');
    if (h.length) l.push('Tienes horarios pendientes de completar: ' + h.join(', ') + '.');
    if (d.length) l.push('Faltan datos obligatorios: ' + d.join(', ') + '.');
    if (c) l.push('Falta adjuntar el certificado de pesos y medidas (se adjunta al finalizar).');
    return l;
  }

  function firmaDe(rec) { return rec.estado + '|' + rec.faltan.map(f => f.clave).sort().join(','); }

  /* Devuelve un recordatorio para un registro INICIADO y NO finalizado; null en cualquier otro caso. */
  function evaluarRegistro(reg, ctx) {
    if (!reg || (reg.estado !== 'pendiente' && reg.estado !== 'en_curso')) return null;   /* completado / descartado: sin aviso */
    const modulo = reg.modulo === 'combustible' ? 'combustible' : 'almacen';
    const d = reg.datos;
    const sinDetalle = d === null || d === undefined;
    const faltan = sinDetalle ? [] : (modulo === 'combustible' ? faltantesCombustible(d, reg.evidencias) : faltantesAlmacen(d, reg.evidencias));
    const tipo = modulo === 'combustible' ? 'COMBUSTIBLE' : (limpio(d && d.tipo) || limpio(reg.tipo) || 'CARGA');
    const lineas = sinDetalle ? ['No se pudo leer el detalle de este registro. Ábrelo para revisarlo.'] : lineasDe(modulo, faltan);
    const jornada = ctx && ctx.jornadaDe ? ctx.jornadaDe(reg.registro_id) : null;
    const rec = {
      clave: modulo + ':' + (reg.registro_id || reg.ref_local || 'sin-id'),
      categoria: modulo, modulo, tipo, estado: reg.estado,
      registro_id: reg.registro_id || null, ref_local: reg.ref_local || null,
      titulo: `${NOMBRE_TIPO[tipo] || 'Registro'} ${TITULO_ESTADO[reg.estado]}`,
      detalle: [limpio(d && d.nombre), placaDe(modulo, d), limpio(d && d.fecha)].filter(Boolean),
      faltan, lineas, sinDetalle,
      soloFinalizar: !sinDetalle && faltan.length === 0,
      cierre: reg.estado === 'en_curso' ? 'Este formulario quedó abierto sin guardar.' : 'Tu registro todavía no ha sido finalizado.',
      jornada: jornada ? { id: jornada.id, codigo: jornada.codigo, estado: jornada.estado } : null,
      actualizado_en: reg.actualizado_en || null,
      destino: { vista: modulo === 'combustible' ? '#combustible' : '#almacen', ref_local: reg.ref_local || null }
    };
    rec.firma = firmaDe(rec);
    return rec;
  }
  function placaDe(modulo, d) {
    if (!d) return '';
    if (modulo === 'combustible') return limpio(d.unidad).split('|')[1] || '';
    return limpio(d.vehiculo) === 'CAMION' ? limpio(d.camion) : limpio(d.tracto);
  }

  /* ================================================================== evaluación completa */
  function contextoDe(snapshot) {
    const vig = new Map((snapshot.vinculos || []).filter(v => !v.revocado_en).map(v => [v.actividad_id, v.jornada_id]));
    const jor = new Map((snapshot.jornadas || []).map(j => [j.id, j]));
    return { vig, jor, jornadaDe: id => (id && vig.has(id) ? (jor.get(vig.get(id)) || null) : null) };
  }

  function evaluar(snapshot) {
    const ctx = contextoDe(snapshot);
    const recs = (snapshot.registros || []).map(r => evaluarRegistro(r, ctx)).filter(Boolean);
    /* Los más antiguos primero: son los que más fácil se olvidan. */
    recs.sort((a, b) => String(a.actualizado_en || '').localeCompare(String(b.actualizado_en || '')) || a.clave.localeCompare(b.clave));
    return { recordatorios: recs, general: resumenGeneral(snapshot, ctx) };
  }

  /* Conteos para la pantalla de jornadas. "Sin jornada" es informativo, no un aviso. */
  function resumenGeneral(snapshot, ctx) {
    const c = ctx || contextoDe(snapshot);
    const vivos = (snapshot.registros || []).filter(r => r.estado !== 'descartado');
    return {
      completadas: vivos.filter(r => r.estado === 'completado').length,
      pendientes: vivos.filter(r => r.estado === 'pendiente' || r.estado === 'en_curso').length,
      sinJornada: vivos.filter(r => !r.registro_id || !c.vig.has(r.registro_id)).length
    };
  }

  /* Resumen por jornada. "noIniciadas" es informativo y opcional: no genera avisos. */
  function resumenJornada(snapshot, jornadaId) {
    const ctx = contextoDe(snapshot);
    const acts = (snapshot.registros || []).filter(r => r.estado !== 'descartado' && r.registro_id && ctx.vig.get(r.registro_id) === jornadaId);
    const presentes = new Set(acts.map(a => a.tipo));
    return {
      total: acts.length,
      completadas: acts.filter(a => a.estado === 'completado').length,
      pendientes: acts.filter(a => a.estado === 'pendiente' || a.estado === 'en_curso').length,
      noIniciadas: TIPOS_ACTIVIDAD.filter(t => !presentes.has(t)),
      sinActividades: acts.length === 0
    };
  }

  /* ================================================================== preferencias (posponer / cerrar) */
  /* Backend local: una clave nueva. Un archivo dañado se aparta sin borrarlo. Si falla el guardado, se lanza
     ALMACENAMIENTO_NO_DISPONIBLE para que la interfaz lo explique; los registros nunca se tocan. */
  const backendLocal = {
    leer() {
      let raw = null;
      try { raw = localStorage.getItem(CLAVE_ESTADO); } catch (e) { return { version: 1, estados: {} }; }
      if (raw === null) return { version: 1, estados: {} };
      try { const o = JSON.parse(raw); if (o && typeof o.estados === 'object' && o.estados) return o; } catch (e) { /* dañado */ }
      try { localStorage.setItem(CLAVE_ESTADO + '_danado_' + Date.now(), raw); } catch (e) { /* sin acción */ }
      return { version: 1, estados: {} };
    },
    escribir(o) {
      try { localStorage.setItem(CLAVE_ESTADO, JSON.stringify(o)); } catch (e) { throw new Error('ALMACENAMIENTO_NO_DISPONIBLE'); }
    }
  };

  function crearEstado(backend) {
    const B = backend || backendLocal;
    const ahoraMs = ahora => new Date(ahora || Date.now()).getTime();
    const mutar = fn => { const o = B.leer(); fn(o); B.escribir(o); };
    return {
      leer: () => B.leer().estados,
      /* "Más tarde": oculta el aviso unas horas. El registro no se toca. */
      posponer(clave, horas, ahora) {
        mutar(o => { const e = o.estados[clave] || (o.estados[clave] = {}); e.posponer_hasta = new Date(ahoraMs(ahora) + (horas || HORAS_POSPONER_DEFECTO) * 3600000).toISOString(); e.actualizado_en = new Date(ahoraMs(ahora)).toISOString(); });
      },
      /* "Cerrar aviso": lo oculta mientras el registro siga igual (misma firma), y reaparece como mucho al día siguiente. */
      cerrar(clave, firma, ahora) {
        mutar(o => { const e = o.estados[clave] || (o.estados[clave] = {}); e.cerrado_firma = firma; e.cerrado_en = new Date(ahoraMs(ahora)).toISOString(); e.actualizado_en = e.cerrado_en; });
      },
      eliminar(clave) { if (Object.prototype.hasOwnProperty.call(B.leer().estados, clave)) mutar(o => { delete o.estados[clave]; }); },
      reactivar(clave, ahora) {
        mutar(o => { const e = o.estados[clave]; if (e) { e.posponer_hasta = null; e.cerrado_firma = null; e.cerrado_en = null; e.actualizado_en = new Date(ahoraMs(ahora)).toISOString(); } });
      },
      /* ¿Debe mostrarse ahora este recordatorio? */
      visible(rec, estados, ahora) {
        const e = (estados || {})[rec.clave];
        if (!e) return true;
        const t = ahoraMs(ahora);
        if (e.posponer_hasta && t < new Date(e.posponer_hasta).getTime()) return false;
        if (e.cerrado_firma && e.cerrado_firma === rec.firma && e.cerrado_en && t < new Date(e.cerrado_en).getTime() + HORAS_REAPARECER_CERRADO * 3600000) return false;
        return true;
      },
      motivoOculto(rec, estados, ahora) {
        const e = (estados || {})[rec.clave]; if (!e) return null;
        const t = ahoraMs(ahora);
        if (e.posponer_hasta && t < new Date(e.posponer_hasta).getTime()) return { tipo: 'pospuesto', hasta: e.posponer_hasta };
        if (e.cerrado_firma && e.cerrado_firma === rec.firma && e.cerrado_en && t < new Date(e.cerrado_en).getTime() + HORAS_REAPARECER_CERRADO * 3600000) return { tipo: 'cerrado', hasta: new Date(new Date(e.cerrado_en).getTime() + HORAS_REAPARECER_CERRADO * 3600000).toISOString() };
        return null;
      }
    };
  }

  /* Aplica las preferencias: separa visibles y ocultos. */
  function filtrar(recordatorios, estado, ahora) {
    const est = estado.leer();
    const visibles = [], ocultos = [];
    recordatorios.forEach(r => (estado.visible(r, est, ahora) ? visibles : ocultos).push(r));
    return { visibles, ocultos };
  }

  /* Texto breve para la franja de resumen. */
  function textoResumen(visibles) {
    const n = visibles.length;
    if (!n) return '';
    const c = visibles.filter(r => r.categoria === 'combustible').length, a = n - c;
    const partes = [];
    if (c) partes.push(`${c} de combustible`);
    if (a) partes.push(`${a} de almacén`);
    return `Tienes ${n} ${n === 1 ? 'registro pendiente' : 'registros pendientes'} de finalizar (${partes.join(' y ')}).`;
  }

  window.tutransRecordatorios = {
    CLAVE_ESTADO, HORAS_POSPONER_DEFECTO, HORAS_REAPARECER_CERRADO, TIPOS_ACTIVIDAD, HORARIOS_ALMACEN,
    REGLAS_COMBUSTIBLE, faltantesCombustible, faltantesAlmacen, lineasDe,
    evaluarRegistro, evaluar, resumenGeneral, resumenJornada,
    crearEstado, filtrar, textoResumen, backendLocal,
    fuente: null,   /* se registra en recordatorios-fuente.js; la Fase 6 podrá registrar otra con la misma interfaz */
    registrarFuente(f) { this.fuente = f; }
  };
})();
