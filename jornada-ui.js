/* TUTRANS · Fase 4 · Interfaz de jornadas (solo LOCAL).
 *
 *   1. Bloque "Jornada" dentro de cada formulario (almacén y combustible).
 *   2. Escucha de eventos "tutrans:actividad" que emiten ambos módulos (guardado / finalizado / abierto / nuevo /
 *      eliminado) para mantener el índice de actividades. Son solo señales: no cambian ninguna regla de los módulos.
 *   3. Pantalla #jornada: jornadas abiertas y cerradas, actividades, huecos "aún sin actividad",
 *      registros sin jornada, historial de vínculos, cerrar y reabrir.
 *
 * Reglas de producto:
 *   - Nada se vincula sin que el conductor lo confirme con un botón. Coincidir en conductor/placa/fecha solo
 *     ordena y resalta sugerencias.
 *   - "Decidir después" no bloquea nada ni pierde el registro.
 *   - El aviso de 24 h es informativo; jamás cierra una jornada.
 */
(() => {
  'use strict';
  const T = window.tutransJornada;
  if (!T) return;

  const $ = id => document.getElementById(id);
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = iso => { try { return new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const fechaCorta = f => { if (!f) return ''; const [y, m, d] = f.split('-'); return d ? `${d}/${m}` : f; };
  const TIPO = { COMBUSTIBLE: 'Combustible', CARGA: 'Carga', DESCARGA: 'Descarga', RETORNO: 'Retorno' };
  const ESTADO_TXT = { completado: 'Completado', pendiente: 'Pendiente', en_curso: 'En curso' };
  const PRE = 'tutrans_jornada_preseleccion';
  const CLAVE_ALMACEN_BORRADORES = 'tutrans_almacen_borradores_v1';   /* solo lectura */

  const ERRORES = {
    JORNADA_CERRADA: 'Esa jornada no está abierta. Solo se puede vincular a una jornada abierta.',
    JORNADA_CANCELADA: 'La jornada ya está cancelada y no se puede reabrir.',
    JORNADA_ORIGEN_CERRADA: 'La jornada actual de este registro está cerrada. Reábrela desde Jornada para cambiarlo.',
    ALMACENAMIENTO_NO_DISPONIBLE: 'No se pudo guardar en este celular (¿sin espacio?). No se hizo ningún cambio.',
    DATOS_INCOMPLETOS: 'Faltan el conductor o la unidad.'
  };
  const mensajeError = e => ERRORES[e && e.message] || 'No se pudo completar la acción. No se hizo ningún cambio.';

  /* ================================================================== adaptadores de módulo */
  const MOD = {
    almacen: {
      campo: 'registroId', cont: 'jbAlmacen', form: 'form', nombre: 'Almacén',
      leer() {
        const g = id => ($(id) && $(id).value) || '';
        const camion = g('vehiculo') === 'CAMION';
        let ref = null; try { ref = (typeof activeDraft === 'undefined') ? null : activeDraft; } catch (e) { ref = null; }
        return { ref, resumen: {
          tipo: g('tipo') || 'CARGA', conductor: g('nombre').trim(), unidad_tipo: camion ? 'CAMION' : 'TRACTO',
          placa: (camion ? g('camion') : g('tracto')).trim(), fecha: g('fecha'), hora: g('llegada'),
          detalle: [g('origen'), g('destino')].filter(Boolean).join(' → '),
          faltan: [['llegada', 'hora de llegada'], ['inicio', 'hora de inicio'], ['fin', 'hora de fin'], ['salida', 'hora de salida']].filter(([id]) => !g(id)).map(x => x[1])
        } };
      }
    },
    combustible: {
      campo: 'cbRegistroId', cont: 'cbJornada', form: 'cbForm', nombre: 'Combustible',
      leer() {
        const g = id => ($(id) && $(id).value) || '';
        const u = g('cbUnidad').split('|');
        const diag = window.tutransCombustible && window.tutransCombustible.diagnostico ? window.tutransCombustible.diagnostico() : {};
        return { ref: diag.editandoId || null, resumen: {
          tipo: 'COMBUSTIBLE', conductor: g('cbNombre').trim(), unidad_tipo: u[0] === 'CAMION' ? 'CAMION' : (u[0] ? 'TRACTO' : ''),
          placa: u[1] || '', fecha: g('cbFecha'), hora: g('cbHora'),
          detalle: [g('cbCantidad') ? Number(g('cbCantidad')) + ' ' + g('cbMedida') : '', g('cbKm') ? g('cbKm') + ' km' : ''].filter(Boolean).join(' · '), faltan: []
        } };
      }
    }
  };
  const listo = m => m !== 'combustible' || window.tutransCombustibleListo === true;

  /* UUID del registro en curso (campo oculto). Silencioso: no dispara autoguardado. */
  function registroId(m) {
    const c = $(MOD[m].campo);
    if (!c) return null;
    if (T.esUUID(c.value)) return c.value;
    const f = MOD[m].leer();
    let id = null;
    if (f.ref) { const a = T.actividadPorRef(m, f.ref); if (a) id = a.id; }
    c.value = id || T.uuid();
    return c.value;
  }
  /* Persiste el UUID junto con el formulario (autoguardado del módulo) cuando ya hay un vínculo que depende de él. */
  const persistir = m => { const c = $(MOD[m].campo); if (c) c.dispatchEvent(new Event('input', { bubbles: true })); };

  /* ================================================================== fragmentos HTML compartidos */
  const chip = estado => `<span class="j-chip j-chip--${estado}">${ESTADO_TXT[estado] || estado}</span>`;

  function htmlAdvertencias(lista) {
    return lista.length ? `<ul class="j-adv">${lista.map(a => `<li>${esc(a.texto)}</li>`).join('')}</ul>` : '';
  }
  /* Lista de jornadas abiertas. Las que coinciden con el registro se resaltan y van primero: es SOLO una sugerencia. */
  function htmlElegir(resumen, excluirJid) {
    const abiertas = T.listarJornadas({ estado: 'abierta' }).filter(j => j.id !== excluirJid);
    if (!abiertas.length) return '<p class="jb-ayuda">No hay otras jornadas abiertas. Inicia una nueva para vincular este registro.</p>';
    abiertas.sort((a, b) => (T.coincide(resumen, b) ? 1 : 0) - (T.coincide(resumen, a) ? 1 : 0));
    return `<p class="jb-ayuda">Elige la jornada y confirma en el siguiente paso. Nada se vincula solo.</p>` + abiertas.map(j => `
      <button type="button" class="j-opcion${T.coincide(resumen, j) ? ' j-opcion--sug' : ''}" data-j="seleccionar" data-jid="${j.id}">
        <span class="j-opcion-cab"><span class="j-codigo">${esc(j.codigo)}</span>${T.coincide(resumen, j) ? '<span class="j-sug">Coincide conductor y unidad</span>' : '<span class="j-dif">Datos distintos</span>'}</span>
        <span class="j-opcion-sub">${esc(j.conductor)} · ${esc(j.placa)} · abierta ${esc(fmt(j.vigente_desde))}</span></button>`).join('');
  }
  function htmlConfirmarVinculo(resumen, j, etiqueta) {
    return `<div class="j-confirmar"><p><strong>¿Vincular ${esc(etiqueta)} a la jornada ${esc(j.codigo)}?</strong><br><span class="j-sub">${esc(j.conductor)} · ${esc(j.placa)}</span></p>
      ${htmlAdvertencias(T.advertencias(resumen, j))}
      <div class="j-botones"><button type="button" class="primary" data-j="confirmar" data-jid="${j.id}">Sí, vincular a ${esc(j.codigo)}</button><button type="button" class="secondary" data-j="cancelar">Volver</button></div></div>`;
  }

  /* ================================================================== bloque dentro de cada formulario */
  const estadoBloque = { almacen: { modo: 'inicio' }, combustible: { modo: 'inicio' } };

  function renderBloque(m) {
    const cont = $(MOD[m].cont);
    if (!cont || !listo(m)) return;
    const id = registroId(m);
    const f = MOD[m].leer();
    const e = estadoBloque[m];
    const v = T.vinculoVigenteDe(id);
    const etiqueta = m === 'almacen' ? 'esta operación de almacén' : 'este abastecimiento';
    let cuerpo = '';

    if (v && v.jornada) {
      const j = v.jornada, abierta = j.estado === 'abierta';
      if (e.modo === 'elegir') cuerpo = htmlElegir(f.resumen, j.id) + '<div class="j-botones"><button type="button" class="secondary" data-j="cancelar">Volver</button></div>';
      else if (e.modo === 'confirmar') cuerpo = htmlConfirmarVinculo(f.resumen, T.obtenerJornada(e.jid), etiqueta);
      else if (e.modo === 'quitar') cuerpo = `<div class="j-confirmar"><p><strong>¿Quitar este registro de la jornada ${esc(j.codigo)}?</strong><br><span class="j-sub">El vínculo queda guardado en el historial.</span></p><div class="j-botones"><button type="button" class="primary" data-j="quitar-confirmar">Sí, quitar</button><button type="button" class="secondary" data-j="cancelar">Volver</button></div></div>`;
      else cuerpo = `<div class="jb-vinculado"><span class="j-codigo">${esc(j.codigo)}</span><span>${esc(j.conductor)} · ${esc(j.placa)}</span>${abierta ? '' : '<span class="j-chip j-chip--cerrada">Cerrada</span>'}</div>
        ${j.aviso_24h && abierta ? '<p class="jb-ayuda">Esta jornada lleva más de 24 horas abierta (solo es un aviso).</p>' : ''}
        ${abierta ? '<div class="j-botones"><button type="button" class="secondary" data-j="cambiar">Cambiar de jornada</button><button type="button" class="j-enlace" data-j="quitar">Quitar vínculo</button></div>'
                  : '<p class="jb-ayuda">La jornada está cerrada: este vínculo no se puede modificar. Reábrela desde Jornada.</p>'}`;
    } else {
      const n = T.listarJornadas({ estado: 'abierta' }).length;
      if (e.modo === 'elegir') cuerpo = htmlElegir(f.resumen, null) + '<div class="j-botones"><button type="button" class="secondary" data-j="cancelar">Volver</button></div>';
      else if (e.modo === 'confirmar') cuerpo = htmlConfirmarVinculo(f.resumen, T.obtenerJornada(e.jid), etiqueta);
      else if (e.modo === 'crear') {
        const r = f.resumen, completo = r.conductor && r.placa;
        const dup = completo ? T.listarJornadas({ estado: 'abierta' }).find(j => T.coincide(r, j)) : null;
        cuerpo = !completo
          ? `<div class="j-confirmar"><p>Para iniciar una jornada desde aquí, primero elige el conductor y la unidad en este formulario.</p><div class="j-botones"><button type="button" class="secondary" data-j="cancelar">Entendido</button></div></div>`
          : `<div class="j-confirmar"><p><strong>Se creará una jornada nueva</strong> para ${esc(r.conductor)} · ${esc(r.placa)}, y ${esc(etiqueta)} se vinculará a ella.</p>
             ${dup ? `<p class="j-adv-uno">Ya hay una jornada abierta con estos datos: <strong>${esc(dup.codigo)}</strong>.</p>` : ''}
             <div class="j-botones">${dup ? `<button type="button" class="primary" data-j="seleccionar" data-jid="${dup.id}">Usar ${esc(dup.codigo)}</button><button type="button" class="secondary" data-j="crear-confirmar">Crear otra de todos modos</button>`
                                          : '<button type="button" class="primary" data-j="crear-confirmar">Crear jornada y vincular</button>'}<button type="button" class="j-enlace" data-j="cancelar">Volver</button></div></div>`;
      } else if (e.modo === 'despues') {
        cuerpo = '<p class="jb-ayuda">Sin jornada por ahora. Puedes seguir trabajando y vincular este registro después desde Jornada. No se pierde nada.</p><div class="j-botones"><button type="button" class="secondary" data-j="vincular-abierta">Elegir jornada</button></div>';
      } else {
        cuerpo = `<p class="jb-ayuda">Este registro todavía no pertenece a ninguna jornada. Puedes vincularlo ahora o después.</p>
          <div class="j-botones"><button type="button" class="secondary" data-j="iniciar">Iniciar jornada</button>${n ? `<button type="button" class="secondary" data-j="vincular-abierta">Vincular a una abierta (${n})</button>` : ''}<button type="button" class="j-enlace" data-j="despues">Decidir después</button></div>`;
      }
    }
    const aviso = e.error ? `<p class="j-error" role="alert">${esc(e.error)}</p>` : (e.aviso ? `<p class="j-ok" role="status">${esc(e.aviso)}</p>` : '');
    cont.innerHTML = `<div class="jb-caja${v && v.jornada ? ' jb-caja--vinculada' : ''}" data-modulo="${m}"><div class="jb-cab"><span class="jb-titulo">Jornada</span><span class="jb-estado">${v && v.jornada ? 'Vinculado' : 'Sin jornada'}</span></div>${cuerpo}${aviso}</div>`;
  }

  function ejecutarVinculo(m, jid) {
    const e = estadoBloque[m];
    try {
      const f = MOD[m].leer(), id = registroId(m);
      T.registrarActividad({ id, modulo: m, ref_local: f.ref, estado: f.ref ? 'pendiente' : 'en_curso', ...f.resumen });
      const r = T.vincular(id, jid, { confirmadoPorConductor: true });
      persistir(m);
      const j = T.obtenerJornada(jid);
      estadoBloque[m] = { modo: 'inicio', aviso: r.sinCambios ? `Ya estaba vinculado a ${j.codigo}.` : `Vinculado a la jornada ${j.codigo}.` };
    } catch (err) { estadoBloque[m] = { modo: e.modo === 'confirmar' ? 'inicio' : e.modo, error: mensajeError(err) }; }
    renderBloque(m);
  }

  function alClickBloque(ev) {
    const b = ev.target.closest('[data-j]');
    const caja = ev.target.closest('[data-modulo]');
    if (!b || !caja || !caja.closest('.jb-bloque, .cb-jornada')) return;
    const m = caja.dataset.modulo, acc = b.dataset.j, e = estadoBloque[m];
    ev.preventDefault();
    if (acc === 'iniciar') estadoBloque[m] = { modo: 'crear' };
    else if (acc === 'vincular-abierta' || acc === 'cambiar') estadoBloque[m] = { modo: 'elegir' };
    else if (acc === 'despues') estadoBloque[m] = { modo: 'despues' };
    else if (acc === 'seleccionar') estadoBloque[m] = { modo: 'confirmar', jid: b.dataset.jid };
    else if (acc === 'cancelar') estadoBloque[m] = { modo: 'inicio' };
    else if (acc === 'quitar') estadoBloque[m] = { modo: 'quitar' };
    else if (acc === 'confirmar') return ejecutarVinculo(m, b.dataset.jid);
    else if (acc === 'crear-confirmar') {
      try {
        const r = MOD[m].leer().resumen;
        const j = T.crearJornada({ conductor: r.conductor, unidad_tipo: r.unidad_tipo, placa: r.placa });
        return ejecutarVinculo(m, j.id);
      } catch (err) { estadoBloque[m] = { modo: 'crear', error: mensajeError(err) }; }
    } else if (acc === 'quitar-confirmar') {
      try { T.quitarVinculo(registroId(m), { confirmadoPorConductor: true }); persistir(m); estadoBloque[m] = { modo: 'inicio', aviso: 'El registro quedó sin jornada. El vínculo anterior se conservó en el historial.' }; }
      catch (err) { estadoBloque[m] = { modo: 'inicio', error: mensajeError(err) }; }
    }
    void e;
    renderBloque(m);
  }

  /* ================================================================== eventos de los módulos */
  function manejarEvento(m, d) {
    const campo = $(MOD[m].campo);
    if (d.accion === 'nuevo') {
      const id = d.registroId && T.esUUID(d.registroId) ? d.registroId : (campo && T.esUUID(campo.value) ? campo.value : null);
      const a = id && T.obtenerActividad(id);
      if (a && a.estado === 'en_curso') T.marcarDescartada(a.id);    /* se conserva en el historial */
      estadoBloque[m] = { modo: 'inicio' };
      return;
    }
    if (d.accion === 'eliminado') {
      const a = d.refId && T.actividadPorRef(m, d.refId);
      if (a) T.marcarDescartada(a.id);
      return;
    }
    const id = d.registroId && T.esUUID(d.registroId) ? d.registroId : registroId(m);
    const f = MOD[m].leer();
    const resumen = d.resumen || f.resumen;
    const ref = d.refId !== undefined ? d.refId : f.ref;
    if (d.accion === 'guardado') T.registrarActividad({ id, modulo: m, ref_local: ref, estado: 'pendiente', ...resumen }, { forzar: true });
    else if (d.accion === 'finalizado') {
      T.registrarActividad({ id, modulo: m, ref_local: ref, estado: 'completado', ...resumen, faltan: [] });
      const v = T.vinculoVigenteDe(id);
      if (m === 'almacen') estadoBloque[m] = v ? { modo: 'inicio' } : { modo: 'inicio', aviso: 'Este registro quedó sin jornada. Puedes vincularlo después desde Jornada.' };
      else mostrarNotaFinal(v);
    } else if (d.accion === 'abierto') {
      if (!T.esUUID(campo && campo.value) && d.registroId) campo.value = d.registroId;
      registroId(m);
      if (ref) T.registrarActividad({ id: registroId(m), modulo: m, ref_local: ref, estado: 'pendiente', ...resumen });
      estadoBloque[m] = { modo: 'inicio' };
    }
  }
  function mostrarNotaFinal(v) {
    const panel = $('cbCompletado');
    if (!panel) return;
    let p = $('jbNotaFinal');
    if (!p) { p = document.createElement('p'); p.id = 'jbNotaFinal'; p.className = 'jb-ayuda'; const r = $('cbResumen'); r.parentNode.insertBefore(p, r.nextSibling); }
    p.innerHTML = v && v.jornada ? `Vinculado a la jornada <strong>${esc(v.jornada.codigo)}</strong>.` : 'Quedó <strong>sin jornada</strong>. Puedes vincularlo después desde <a href="#jornada">Jornada</a>.';
  }
  document.addEventListener('tutrans:actividad', ev => {
    const d = (ev && ev.detail) || {};
    if (!MOD[d.modulo]) return;
    try { manejarEvento(d.modulo, d); }
    catch (err) { estadoBloque[d.modulo] = { modo: 'inicio', error: mensajeError(err) }; }
    renderBloque(d.modulo);
    /* 'nuevo' y 'finalizado' se emiten ANTES de que el módulo limpie su formulario: se vuelve a dibujar justo
       después para que el bloque refleje el registro nuevo (vacío y sin vínculo), no el anterior. */
    if (d.accion === 'nuevo' || d.accion === 'finalizado') setTimeout(() => renderBloque(d.modulo), 0);
    if (!$('vista-jornada').hidden) renderPantalla();
  });

  /* Cambios en el formulario (conductor, unidad…) actualizan sugerencias y advertencias de un paso ya abierto. */
  Object.keys(MOD).forEach(m => {
    const form = $(MOD[m].form);
    if (form) form.addEventListener('change', () => { if (['elegir', 'confirmar', 'crear'].includes(estadoBloque[m].modo)) renderBloque(m); });
    const cont = $(MOD[m].cont);
    if (cont) cont.addEventListener('click', alClickBloque);
  });

  /* ================================================================== sincronización con los módulos */
  function resumenAlmacenBorrador(d) {
    const camion = d.vehiculo === 'CAMION';
    return { tipo: d.tipo || 'CARGA', conductor: d.nombre || '', unidad_tipo: camion ? 'CAMION' : 'TRACTO', placa: (camion ? d.camion : d.tracto) || '',
             fecha: d.fecha || '', hora: d.llegada || '', detalle: [d.origen, d.destino].filter(Boolean).join(' → '),
             faltan: [['llegada', 'hora de llegada'], ['inicio', 'hora de inicio'], ['fin', 'hora de fin'], ['salida', 'hora de salida']].filter(([k]) => !d[k]).map(x => x[1]) };
  }
  /* Solo CREA o ACTUALIZA resúmenes. No vincula (los registros anteriores quedan "Sin jornada") y no elimina. */
  async function reconciliar() {
    let almacen = null, combustible = null;
    try {
      const raw = localStorage.getItem(CLAVE_ALMACEN_BORRADORES);
      const lista = raw ? JSON.parse(raw) : [];
      if (Array.isArray(lista)) almacen = lista.filter(d => d && d.id).map(d => ({ ref: d.id, registroId: d.data && d.data.registroId, estado: d.estado === 'descartado' ? 'descartado' : 'pendiente', resumen: resumenAlmacenBorrador(d.data || {}) }));
    } catch (e) { almacen = null; }
    try { combustible = window.tutransCombustible && window.tutransCombustible.listarResumen ? await window.tutransCombustible.listarResumen() : null; } catch (e) { combustible = null; }
    try { T.reconciliar({ almacen, combustible }); } catch (e) { /* sin espacio: la pantalla sigue mostrando lo ya guardado */ }
  }

  /* ================================================================== pantalla #jornada */
  const P = { crear: false, valConductor: '', valUnidad: '', error: '', errorAccion: '', dup: null, sel: null, historial: new Set(), cerradas: new Set(), verCanceladas: false, mensaje: '' };

  function opcionesDe(origenId, vacio) {
    const o = $(origenId);
    const l = o ? [...o.options].filter(x => x.value) : [];
    return `<option value="">${vacio}</option>` + l.map(x => `<option value="${esc(x.value)}">${esc(x.textContent)}</option>`).join('');
  }
  const resumenDeActividad = a => ({ conductor: a.conductor, placa: a.placa });

  const RU = () => (window.tutransRecordatorios && window.tutransRecordatorios.ui) || null;
  function htmlFaltan(a) {
    if (a.estado === 'completado') return '';
    const u = RU(), rec = u ? u.porRegistro(a.id) : null;
    if (rec) {
      return (rec.soloFinalizar ? '<div class="j-faltan">Todo está completo: solo falta finalizarlo.</div>'
                                : `<ul class="j-faltan-lista">${rec.lineas.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`)
        + (a.estado === 'en_curso' ? '<div class="j-faltan">Formulario en curso, aún sin guardar.</div>' : '');
    }
    return a.faltan && a.faltan.length ? `<div class="j-faltan">Faltan: ${esc(a.faltan.join(', '))}</div>` : (a.estado === 'en_curso' ? '<div class="j-faltan">Formulario en curso, aún sin guardar.</div>' : '');
  }

  function htmlActividad(a, abierta) {
    const sel = P.sel && P.sel.aid === a.id ? P.sel : null;
    const hist = T.historialVinculos(a.id);
    const histHtml = P.historial.has(a.id) ? `<ul class="j-hist">${hist.map(v => { const j = T.obtenerJornada(v.jornada_id); return `<li>Vinculado a <strong>${esc(j ? j.codigo : '?')}</strong> el ${esc(fmt(v.creado_en))}${v.revocado_en ? ` · revocado el ${esc(fmt(v.revocado_en))} (${esc(v.motivo || '')})` : ' · vigente'}</li>`; }).join('') || '<li>Sin vínculos todavía.</li>'}</ul>` : '';
    const punto = a.modulo === 'combustible' ? 'comb' : 'alm';
    const nombre = a.modulo === 'combustible' ? 'Combustible' : 'Almacén · ' + (TIPO[a.tipo] || a.tipo || 'Operación');
    const unido = !!T.vinculoVigenteDe(a.id);
    return `<li class="j-act j-act--${a.estado}" data-aid="${a.id}">
      <div class="j-act-linea"><span class="j-punto j-punto--${punto}" aria-hidden="true"></span><strong>${esc(nombre)}</strong><span class="j-act-hora">${esc([fechaCorta(a.fecha), a.hora].filter(Boolean).join(' · '))}</span>${chip(a.estado)}</div>
      <div class="j-sub">${esc([a.conductor, a.placa].filter(Boolean).join(' · '))}${a.detalle ? ' · ' + esc(a.detalle) : ''}</div>
      ${htmlFaltan(a)}
      <div class="j-botones j-botones--chicos">
        ${a.estado !== 'completado' && RU() && RU().porRegistro(a.id) ? `<button type="button" class="secondary" data-j="p-continuar" data-aid="${a.id}">Continuar</button>` : ''}
        <button type="button" class="j-enlace" data-j="historial" data-aid="${a.id}">${P.historial.has(a.id) ? 'Ocultar historial' : 'Historial'}</button>
        ${abierta && unido ? `<button type="button" class="j-enlace" data-j="p-cambiar" data-aid="${a.id}">Cambiar de jornada</button><button type="button" class="j-enlace j-peligro" data-j="p-quitar" data-aid="${a.id}">Quitar</button>` : ''}
        ${!unido ? `<button type="button" class="secondary j-vincular" data-j="p-vincular" data-aid="${a.id}">Vincular a una jornada</button>` : ''}
      </div>${histHtml}
      ${sel ? `<div class="j-selector">${sel.modo === 'confirmar' ? htmlConfirmarVinculo(resumenDeActividad(a), T.obtenerJornada(sel.jid), 'este registro').replace('data-j="confirmar"', 'data-j="p-confirmar" data-aid="' + a.id + '"').replace('data-j="cancelar"', 'data-j="p-cancelar"')
                                                                    : htmlElegir(resumenDeActividad(a), sel.excluir).replace(/data-j="seleccionar"/g, 'data-j="p-seleccionar" data-aid="' + a.id + '"') + '<div class="j-botones"><button type="button" class="secondary" data-j="p-cancelar">Volver</button></div>'}</div>` : ''}
    </li>`;
  }

  function htmlJornada(j) {
    const abierta = j.estado === 'abierta';
    const acts = T.actividadesDeJornada(j.id);
    const nComb = acts.filter(a => a.modulo === 'combustible').length, nAlm = acts.length - nComb;
    const presentes = new Set(acts.map(a => a.tipo));
    const huecos = abierta ? ['COMBUSTIBLE', 'CARGA', 'DESCARGA', 'RETORNO'].filter(t => !presentes.has(t)) : [];
    return `<article class="j-card${abierta ? '' : ' j-card--cerrada'}" data-jid="${j.id}">
      <div class="j-card-cab"><div><span class="j-codigo j-codigo--grande">${esc(j.codigo)}</span><div class="j-sub">${esc(j.conductor)} · ${esc(j.placa)} · ${abierta ? 'abierta desde' : 'cerrada'} ${esc(fmt(abierta ? j.vigente_desde : j.eventos[j.eventos.length - 1].en))}</div></div>
        <span class="j-chip j-chip--${abierta ? 'abierta' : 'cerrada'}">${abierta ? 'Abierta' : 'Cerrada'}</span></div>
      ${j.aviso_24h ? '<p class="j-aviso">Lleva más de 24 horas abierta. Es solo un aviso: no se cierra sola. Si ya terminó, puedes cerrarla.</p>' : ''}
      <p class="j-conteo">Combustible: <strong>${nComb}</strong> · Almacén: <strong>${nAlm}</strong></p>
      <p class="j-estado-linea">Completadas: <strong>${acts.filter(a => a.estado === 'completado').length}</strong> · Pendientes: <strong>${acts.filter(a => a.estado === 'pendiente' || a.estado === 'en_curso').length}</strong></p>
      ${acts.length === 0 ? '<p class="j-vacia">Esta jornada aún no tiene actividades. Es normal: no toda jornada necesita combustible ni almacén. Registra una cuando la necesites.</p>' : ''}
      <ul class="j-linea">${acts.map(a => htmlActividad(a, abierta)).join('')}
        ${huecos.length ? '<li class="j-opcional">Otras actividades que puedes registrar (opcional). Aún sin iniciar: no es un incumplimiento.</li>' : ''}
        ${huecos.map(t => `<li class="j-hueco"><div><strong>${t === 'COMBUSTIBLE' ? 'Combustible' : 'Almacén · ' + TIPO[t]}</strong><div class="j-sub">Aún sin actividad</div></div>
          <button type="button" class="secondary" data-j="registrar" data-jid="${j.id}" data-tipo="${t}">Registrar</button></li>`).join('')}</ul>
      <div class="j-botones">${abierta ? `<button type="button" class="secondary" data-j="cerrar" data-jid="${j.id}">Cerrar jornada</button>`
                                       : `<button type="button" class="secondary" data-j="reabrir" data-jid="${j.id}">Reabrir jornada</button>`}
        <button type="button" class="secondary j-peligro" data-j="cancelar-jornada" data-jid="${j.id}">Cancelar jornada</button></div>
    </article>`;
  }

  function htmlResumenGeneral(sueltas) {
    const u = RU(), g = u && u.ultimo().general;
    const vivos = T.exportarParaMigracion().actividades.filter(a => a.estado !== 'descartado');
    const comp = g ? g.completadas : vivos.filter(a => a.estado === 'completado').length;
    const pend = g ? g.pendientes : vivos.filter(a => a.estado === 'pendiente' || a.estado === 'en_curso').length;
    return `<section class="j-resumen" aria-label="Resumen de actividades">
      <div class="j-resumen-grid"><div class="j-r-comp"><strong>${comp}</strong><span>Completadas</span></div><div class="j-r-pend"><strong>${pend}</strong><span>Pendientes</span></div><div><strong>${sueltas.length}</strong><span>Sin jornada</span></div></div>
      <p class="j-sub">Lo que todavía no iniciaste no cuenta como pendiente ni como incumplimiento. Una jornada no necesita obligatoriamente combustible ni almacén.</p></section>`;
  }

  function renderPantalla() {
    const raiz = $('jRaiz');
    if (!raiz) return;
    const abiertas = T.listarJornadas({ estado: 'abierta' }), cerradas = T.listarJornadas({ estado: 'cerrada' });
    const canceladas = T.listarJornadas({ estado: 'cancelada' });
    const sueltas = T.actividadesSinJornada();
    const dup = P.dup ? T.obtenerJornada(P.dup) : null;
    const avisoDatos = T.avisoLectura();
    raiz.innerHTML = `
      <h2 id="jTitulo" class="j-h">Jornadas</h2>
      <p class="j-intro">Una jornada agrupa los registros de combustible y de almacén de un mismo servicio. <strong>Tú decides</strong> qué registro va a cuál: nada se vincula solo. Todo se guarda solo en este celular.</p>
      ${avisoDatos ? `<p class="j-aviso" role="alert">${esc(avisoDatos)}</p>` : ''}
      ${P.mensaje ? `<p class="j-ok" role="status">${esc(P.mensaje)}</p>` : ''}
      ${P.errorAccion ? `<p class="j-error" role="alert">${esc(P.errorAccion)}</p>` : ''}
      ${htmlResumenGeneral(sueltas)}
      <section class="j-panel" aria-label="Iniciar jornada">
        ${P.crear ? `<h3 class="j-h3">Iniciar jornada</h3>
          <div class="field"><label for="jConductor">Conductor *</label><select id="jConductor">${opcionesDe('nombre', 'Seleccionar conductor')}</select></div>
          <div class="field"><label for="jUnidad">Unidad y placa *</label><select id="jUnidad">${opcionesDe('unidadAsignada', 'Seleccionar unidad')}</select></div>
          ${P.error ? `<p class="j-error" role="alert">${esc(P.error)}</p>` : ''}
          ${dup ? `<p class="j-adv-uno">Ya hay una jornada abierta con estos datos: <strong>${esc(dup.codigo)}</strong>.</p>` : ''}
          <div class="j-botones"><button type="button" class="primary" data-j="p-crear">${dup ? 'Crear otra de todos modos' : 'Iniciar jornada'}</button><button type="button" class="secondary" data-j="p-crear-cancelar">Volver</button></div>`
        : '<button type="button" class="primary j-ancho" data-j="p-crear-abrir">Iniciar jornada</button>'}
      </section>
      <h3 class="j-h3">Jornadas abiertas (${abiertas.length})</h3>
      ${abiertas.length ? abiertas.map(htmlJornada).join('') : '<p class="j-vacio">No hay jornadas abiertas.</p>'}
      <section class="j-panel j-sueltos" aria-labelledby="jSueltos">
        <h3 class="j-h3" id="jSueltos">Registros sin jornada (${sueltas.length})</h3>
        <p class="j-sub">Solo se vinculan cuando tú lo eliges. Los registros anteriores a esta función aparecen aquí.</p>
        ${sueltas.length ? `<ul class="j-linea">${sueltas.map(a => htmlActividad(a, true)).join('')}</ul>` : '<p class="j-vacio">Todos tus registros están en una jornada.</p>'}
      </section>
      <h3 class="j-h3">Jornadas cerradas (${cerradas.length})</h3>
      ${cerradas.length ? cerradas.map(j => P.cerradas.has(j.id)
          ? htmlJornada(j) + `<button type="button" class="j-enlace" data-j="ver-cerrada" data-jid="${j.id}">Ocultar ${esc(j.codigo)}</button>`
          : `<button type="button" class="j-cerrada-fila" data-j="ver-cerrada" data-jid="${j.id}"><span class="j-codigo">${esc(j.codigo)}</span><span class="j-sub">${esc(j.conductor)} · ${esc(j.placa)} · cerrada ${esc(fmt(j.eventos[j.eventos.length - 1].en))}</span></button>`).join('')
        : '<p class="j-vacio">Todavía no hay jornadas cerradas.</p>'}
      <section class="j-panel" aria-label="Historial de jornadas canceladas">
        <button type="button" class="j-cerrada-fila" data-j="ver-canceladas" aria-expanded="${P.verCanceladas}"><strong>Historial de jornadas canceladas (${canceladas.length})</strong><span class="j-sub">${P.verCanceladas ? 'Ocultar historial' : 'Ver historial'}</span></button>
        ${P.verCanceladas ? (canceladas.length ? canceladas.map(j => `<div class="j-cerrada-fila"><span class="j-codigo">${esc(j.codigo)} · Cancelada</span><span class="j-sub">${esc(j.conductor)} · ${esc(j.placa)} · ${esc(fmt(j.eventos[j.eventos.length-1].en))}</span></div>`).join('') : '<p class="j-vacio">No hay jornadas canceladas.</p>') : ''}
      </section>`;
    if (P.crear) { $('jConductor').value = P.valConductor; $('jUnidad').value = P.valUnidad; }
  }

  function afterAccion(msg) { P.mensaje = msg || ''; renderPantalla(); }

  function alClickPantalla(ev) {
    const b = ev.target.closest('[data-j]');
    if (!b) return;
    const acc = b.dataset.j, aid = b.dataset.aid, jid = b.dataset.jid;
    ev.preventDefault();
    P.errorAccion = '';
    try {
      if (acc === 'p-crear-abrir') { P.crear = true; P.error = ''; P.dup = null; P.mensaje = ''; }
      else if (acc === 'p-crear-cancelar') { P.crear = false; P.dup = null; P.error = ''; }
      else if (acc === 'p-crear') {
        P.valConductor = $('jConductor').value; P.valUnidad = $('jUnidad').value;
        const [tipo, placa] = P.valUnidad.split('|');
        if (!P.valConductor || !placa) { P.error = 'Elige el conductor y la unidad.'; P.dup = null; }
        else {
          const existente = T.listarJornadas({ estado: 'abierta' }).find(j => T.coincide({ conductor: P.valConductor, placa }, j));
          if (existente && P.dup !== existente.id) { P.dup = existente.id; P.error = ''; }
          else { const j = T.crearJornada({ conductor: P.valConductor, unidad_tipo: tipo, placa }); P.crear = false; P.dup = null; P.error = ''; P.valConductor = P.valUnidad = ''; return afterAccion(`Jornada ${j.codigo} iniciada.`); }
        }
      }
      else if (acc === 'cerrar') {
        const j = T.obtenerJornada(jid);
        if (confirm(`¿Cerrar la jornada ${j.codigo}? Sus registros se podrán seguir consultando, pero no se podrán vincular registros nuevos hasta que la reabras.`)) { T.cerrarJornada(jid); return afterAccion(`Jornada ${j.codigo} cerrada.`); }
      }
      else if (acc === 'reabrir') {
        const j = T.obtenerJornada(jid);
        if (confirm(`¿Reabrir la jornada ${j.codigo}? Se conserva todo su historial.`)) { T.reabrirJornada(jid); return afterAccion(`Jornada ${j.codigo} reabierta.`); }
      }
      else if (acc === 'cancelar-jornada') {
        const j = T.obtenerJornada(jid);
        if (!j || j.estado === 'cancelada') return;
        const n = T.actividadesDeJornada(jid).length;
        const texto = n ? ` Los ${n} registros relacionados quedarán sin jornada y conservarán sus datos y pendientes. Podrás vincularlos a otra jornada.` : '';
        if (confirm(`¿Cancelar la jornada ${j.codigo}? Desaparecerá de las jornadas abiertas y cerradas, pero se conservará en el historial. No podrás reabrirla.${texto}`)) {
          T.cancelarJornada(jid, { confirmadoPorConductor: true });
          P.sel = null; P.cerradas.delete(jid);
          Object.keys(MOD).forEach(m => { estadoBloque[m] = { modo: 'inicio' }; renderBloque(m); });
          try { if (typeof render === 'function') render(); } catch(e) { /* sin acción */ }
          try { if (RU()) RU().refrescar().then(renderPantalla).catch(()=>{}); } catch(e) { /* sin acción */ }
          return afterAccion(`Jornada ${j.codigo} cancelada. Sus registros se conservaron.`);
        }
      }
      else if (acc === 'ver-canceladas') P.verCanceladas = !P.verCanceladas;
      else if (acc === 'ver-cerrada') { P.cerradas.has(jid) ? P.cerradas.delete(jid) : P.cerradas.add(jid); }
      else if (acc === 'historial') { P.historial.has(aid) ? P.historial.delete(aid) : P.historial.add(aid); }
      else if (acc === 'p-vincular') P.sel = { aid, modo: 'elegir', excluir: null };
      else if (acc === 'p-cambiar') { const v = T.vinculoVigenteDe(aid); P.sel = { aid, modo: 'elegir', excluir: v && v.jornada && v.jornada.id }; }
      else if (acc === 'p-seleccionar') P.sel = { ...P.sel, aid, modo: 'confirmar', jid };
      else if (acc === 'p-cancelar') P.sel = null;
      else if (acc === 'p-confirmar') {
        const j = T.obtenerJornada(jid);
        T.vincular(aid, jid, { confirmadoPorConductor: true }); P.sel = null;
        return afterAccion(`Registro vinculado a ${j.codigo}. El vínculo anterior, si lo había, quedó en el historial.`);
      }
      else if (acc === 'p-quitar') {
        const v = T.vinculoVigenteDe(aid);
        if (confirm(`¿Quitar este registro de la jornada ${v.jornada.codigo}? El vínculo queda guardado en el historial.`)) { T.quitarVinculo(aid, { confirmadoPorConductor: true }); return afterAccion('El registro quedó sin jornada.'); }
      }
      else if (acc === 'p-continuar') {
        const u = RU(), rec = u && u.porRegistro(aid);
        if (rec) { u.abrir(rec); return; }
      }
      else if (acc === 'registrar') {
        const t = b.dataset.tipo;
        sessionStorage.setItem(PRE, JSON.stringify({ modulo: t === 'COMBUSTIBLE' ? 'combustible' : 'almacen', jid, tipo: t, t: Date.now() }));
        location.hash = '#' + (t === 'COMBUSTIBLE' ? 'combustible' : 'almacen');
        return;
      }
    } catch (err) { P.mensaje = ''; P.errorAccion = mensajeError(err); P.sel = null; }
    renderPantalla();
  }
  const raizPantalla = $('jRaiz');
  if (raizPantalla) raizPantalla.addEventListener('click', alClickPantalla);

  /* ================================================================== puntos de entrada desde el router */
  async function alMostrarPantalla() {
    P.mensaje = ''; P.sel = null;
    renderPantalla();
    await reconciliar();
    try { if (RU()) await RU().refrescar(); } catch (e) { /* sin acción */ }
    renderPantalla();
  }

  /* Al entrar a un módulo: refresca el bloque y aplica una preselección hecha desde la pantalla de jornada.
     La preselección solo ABRE el paso de confirmación: el vínculo sigue requiriendo un toque explícito. */
  function alMostrarModulo(nombre) {
    if (!MOD[nombre]) return;
    renderBloque(nombre);
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(PRE) || 'null'); } catch (e) { p = null; }
    if (!p || p.modulo !== nombre) return;
    if (Date.now() - (p.t || 0) > 10 * 60 * 1000) { sessionStorage.removeItem(PRE); return; }   /* la intención caduca a los 10 min */
    const j = T.obtenerJornada(p.jid);
    if (!j || j.estado !== 'abierta' || !listo(nombre)) { sessionStorage.removeItem(PRE); return; }
    const v = T.vinculoVigenteDe(registroId(nombre));
    const enUso = !!(v && v.jornada) || !!($(nombre === 'almacen' ? 'nombre' : 'cbNombre') || {}).value;
    if (enUso) {
      /* El formulario ya está en uso: no se toca. Se avisa y la intención se conserva hasta que haya un formulario libre. */
      estadoBloque[nombre] = { modo: 'inicio', aviso: `Ya tienes un registro de ${MOD[nombre].nombre.toLowerCase()} en curso. Termínalo o pulsa "Nuevo registro" para registrar ${p.tipo === 'COMBUSTIBLE' ? 'otro abastecimiento' : 'la ' + (TIPO[p.tipo] || 'operación').toLowerCase()} de la jornada ${j.codigo}.` };
      renderBloque(nombre);
      return;
    }
    sessionStorage.removeItem(PRE);
    if (nombre === 'almacen' && p.tipo && ['CARGA', 'DESCARGA', 'RETORNO'].includes(p.tipo) && $('nombre') && !$('nombre').value) {
      const t = $('tipo'); t.value = p.tipo; t.dispatchEvent(new Event('change', { bubbles: true }));
    }
    estadoBloque[nombre] = { modo: 'confirmar', jid: p.jid };
    renderBloque(nombre);
    const cont = $(MOD[nombre].cont);
    if (cont && cont.scrollIntoView) cont.scrollIntoView({ block: 'center' });
  }

  /* Arranque: bloques de cada formulario. */
  renderBloque('almacen');
  renderBloque('combustible');

  T.ui = { alMostrarPantalla, alMostrarModulo, renderBloque, renderPantalla, reconciliar };
})();
