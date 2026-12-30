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
 *   - Guardar un pendiente o finalizar exige un vínculo vigente a una jornada abierta.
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
    JORNADA_ORIGEN_CERRADA: 'La jornada actual ya no está abierta.',
    ALMACENAMIENTO_NO_DISPONIBLE: 'No se pudo guardar en este celular (¿sin espacio?). No se hizo ningún cambio.',
    DATOS_INCOMPLETOS: 'Faltan el conductor o la unidad.',
    RETORNO_EXISTENTE: 'Ya existe un retorno vinculado a esta jornada. Continúa ese registro.',
    DATOS_DISTINTOS: 'Los datos seleccionados no corresponden a esta jornada. No se cambiaron. Corrige el conductor, la unidad o el acoplado, o elige otra jornada.',
    OPERACION_PENDIENTE: 'Ya hay un registro de este tipo pendiente o en curso en esa jornada. Continúa el existente desde Jornadas.',
    RETORNO_NO_APLICA: 'Esta jornada está marcada sin retorno. Si corresponde, habilita el retorno desde Jornadas.',
    DATOS_INCOMPLETOS_HISTORICO: 'Abre este registro para completar su conductor y unidad antes de vincularlo.'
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
          placa: (camion ? g('camion') : g('tracto')).trim(), acoplado: camion ? '' : g('acoplado').trim(), fecha: g('fecha'), hora: g('llegada'),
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

  const valor = id => ($(id) && $(id).value) || '';
  const norm = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  // Mantiene la opción que ya existe en el directorio; una unidad histórica
  // puede recuperarse en el formulario sin crear una nueva entrada de directorio.
  function seleccionar(id, v, texto = v) {
    const el = $(id);
    if (!el || !v) return;
    if (el.options) {
      const igual = [...el.options].find(o => norm(o.value) === norm(v));
      if (igual) { el.value = igual.value; return; }
      const o = document.createElement('option'); o.value = v; o.textContent = texto; el.appendChild(o);
    }
    el.value = v;
  }
  function datosDeJornada(m, r, j) {
    if (T.diferencias(r,j).length) throw new Error('DATOS_DISTINTOS');
    return {...r, conductor:r.conductor || j.conductor, unidad_tipo:j.unidad_tipo,
      placa:r.placa || j.placa, ...(m === 'almacen' ? {acoplado:j.unidad_tipo === 'TRACTO' ? (r.acoplado || j.acoplado || '') : ''} : {})};
  }
  function aplicarDatos(m, r) {
    if (m === 'almacen') {
      seleccionar('nombre',r.conductor);
      seleccionar('vehiculo',r.unidad_tipo);
      if (typeof syncVehicle === 'function') syncVehicle();
      seleccionar(r.unidad_tipo === 'CAMION' ? 'camion' : 'tracto',r.placa);
      seleccionar('unidadAsignada',r.unidad_tipo+'|'+r.placa,r.placa+' · '+(r.unidad_tipo==='CAMION'?'Camión':'Tracto'));
      if (r.unidad_tipo === 'TRACTO') seleccionar('acoplado',r.acoplado);
      if (typeof render === 'function') render();
    } else {
      seleccionar('cbNombre',r.conductor);
      seleccionar('cbUnidad',r.unidad_tipo+'|'+r.placa,r.placa+' · '+(r.unidad_tipo==='CAMION'?'Camión':'Tracto'));
    }
  }
  function formularioEnUso(m) {
    const f = MOD[m].leer(), r = f.resumen;
    if (f.ref || r.conductor || r.placa || r.acoplado || r.hora) return true;
    if (m === 'almacen') {
      if (valor('tipo') && valor('tipo') !== 'CARGA') return true;
      if (['origen','destino','cliente','llegada','inicio','fin','salida','camion','tracto','acoplado'].some(id=>valor(id))) return true;
      try { if (typeof evidencia === 'function' && evidencia('certificado')) return true; } catch(e) {}
    } else {
      const diag = window.tutransCombustible?.diagnostico?.();
      if (['cbHora','cbKm','cbCantidad','cbObs'].some(id=>valor(id)) || Object.values(diag?.fotos || {}).some(Boolean)) return true;
    }
    return false;
  }
  // Un vínculo confirmado se conserva al recargar o cambiar de módulo; solo
  // recupera datos comunes vacíos y nunca reemplaza una identidad distinta.
  function recuperarVinculado(m) {
    if (!listo(m)) return;
    const id = registroId(m), v = id && T.vinculoVigenteDe(id);
    if (!v?.jornada || v.jornada.estado !== 'abierta') return;
    const a = T.obtenerActividad(id), r = MOD[m].leer().resumen;
    if (T.diferencias(r,v.jornada).length) return;
    if (a?.estado === 'completado') return;
    const nuevo = datosDeJornada(m,r,v.jornada);
    if (nuevo.conductor !== r.conductor || nuevo.placa !== r.placa || nuevo.unidad_tipo !== r.unidad_tipo || (nuevo.acoplado || '') !== (r.acoplado || '') || (m === 'almacen' && $('unidadAsignada') && valor('unidadAsignada') !== nuevo.unidad_tipo+'|'+nuevo.placa)) {
      aplicarDatos(m,nuevo); persistir(m);
    }
  }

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
        <span class="j-opcion-cab"><span class="j-codigo">${esc(j.codigo)}</span>${T.coincide(resumen, j) ? '<span class="j-sug">Coincide conductor y unidad</span>' : T.diferencias(resumen,j).length ? '<span class="j-dif">Datos distintos</span>' : '<span class="j-sug">Disponible para autocompletar</span>'}</span>
        <span class="j-opcion-sub">${esc(j.conductor)} · ${esc(j.placa)}${j.acoplado ? ' · Acoplado '+esc(j.acoplado) : ''} · abierta ${esc(fmt(j.vigente_desde))}</span></button>`).join('');
  }
  function htmlConfirmarVinculo(resumen, j, etiqueta, id = null, historico = false) {
    const dif = T.diferencias(resumen,j), existente = id && T.obtenerActividad(id);
    const v = id && T.vinculoVigenteDe(id);
    const mismo = v?.jornada?.id === j.id && existente?.tipo === resumen.tipo && ['pendiente','en_curso'].includes(existente?.estado);
    const pend = !mismo && existente?.estado !== 'completado' && T.pendienteDeJornada(j.id,resumen.tipo,id);
    const sinRetorno = resumen.tipo === 'RETORNO' && j.retorno_no_aplica;
    const incompleto = historico && (!resumen.conductor || !resumen.placa);
    const bloqueo = dif.length ? 'DATOS_DISTINTOS' : pend ? 'OPERACION_PENDIENTE' : sinRetorno ? 'RETORNO_NO_APLICA' : incompleto ? 'DATOS_INCOMPLETOS_HISTORICO' : '';
    return `<div class="j-confirmar"><p><strong>¿Vincular ${esc(etiqueta)} a la jornada ${esc(j.codigo)}?</strong><br><span class="j-sub">${esc(j.conductor)} · ${esc(j.placa)}${j.acoplado ? ' · Acoplado '+esc(j.acoplado) : ''}</span></p>
      ${htmlAdvertencias(T.advertencias(resumen, j))}
      ${bloqueo ? '<p class="j-error">'+esc(ERRORES[bloqueo])+'</p>' : historico ? '' : '<p class="jb-ayuda">Se completarán los datos de conductor y unidad que estén vacíos. Los demás datos se conservarán.</p>'}
      <div class="j-botones">${bloqueo ? '<a href="#jornada" class="j-enlace">Ver jornadas y pendientes</a>' : `<button type="button" class="primary" data-j="confirmar" data-jid="${j.id}">Sí, vincular a ${esc(j.codigo)}</button>`}<button type="button" class="secondary" data-j="cancelar">Volver</button></div></div>`;
  }

  /* ================================================================== bloque dentro de cada formulario */
  const estadoBloque = { almacen: { modo: 'inicio' }, combustible: { modo: 'inicio' } };
  const DURACION_AVISO_INICIO = 4000;

  // El aviso es solo visual: caduca sin cancelar la preparación ni alterar vínculos.
  function prepararJornada(m) {
    const r = MOD[m].leer().resumen;
    const paso = { modo: 'crear', avisoHasta: 0 };
    estadoBloque[m] = paso;
    if (r.conductor && r.placa) return;
    paso.avisoHasta = Date.now() + DURACION_AVISO_INICIO;
    setTimeout(() => {
      if (estadoBloque[m] !== paso) return; // otro paso o registro: no tocarlo
      paso.avisoHasta = 0;
      const datos = MOD[m].leer().resumen;
      if (!datos.conductor || !datos.placa) renderBloque(m);
    }, DURACION_AVISO_INICIO);
  }

  function contextoSiguienteAlmacen() {
    const id = registroId('almacen');
    const a = id && T.obtenerActividad(id), v = id && T.vinculoVigenteDe(id);
    if (!a || a.estado !== 'completado' || !v || !v.jornada || v.jornada.estado !== 'abierta') return null;
    return { a, j: v.jornada, siguiente: T.siguienteAlmacen(v.jornada.id) };
  }

  function htmlSiguienteAlmacen(ctx) {
    const s = ctx.siguiente;
    let cuerpo = '<p class="jb-ayuda">No hay otra operación sugerida para esta jornada.</p>';
    if (s && s.estado === 'sin_iniciar' && s.tipo === 'DESCARGA') cuerpo = '<p><strong>Falta registrar la descarga.</strong></p><button type="button" class="primary" data-j="siguiente-almacen" data-tipo="DESCARGA">Registrar descarga</button>';
    if (s && s.estado === 'pendiente') cuerpo = `<p><strong>${TIPO[s.tipo]} pendiente.</strong> Continúa el registro existente para no duplicarlo.</p><a class="j-enlace" href="#jornada">Ver registro pendiente</a>`;
    if (s && s.estado === 'opcional') cuerpo = '<p><strong>¿Hay retorno para esta jornada?</strong></p><div class="j-botones"><button type="button" class="primary" data-j="siguiente-almacen" data-tipo="RETORNO">Registrar retorno</button><button type="button" class="secondary" data-j="sin-retorno">No hay retorno</button></div>';
    if (s && s.estado === 'no_aplica') cuerpo = '<p class="j-ok">Retorno: no aplica. No se solicitará para esta jornada.</p>';
    if (s && s.estado === 'completado') cuerpo = '<p class="j-ok">Retorno completado.</p>';
    return `<div class="j-confirmar" role="region" aria-label="Siguiente operación"><p><strong>Registro de ${esc(TIPO[ctx.a.tipo])} completado</strong></p>${cuerpo}<div class="j-botones"><button type="button" class="secondary" data-j="nuevo-almacen-independiente">Nuevo registro independiente</button></div></div>`;
  }

  function mostrarSiguienteAlmacen() {
    if (!contextoSiguienteAlmacen()) return false;
    estadoBloque.almacen = { modo: 'inicio' };
    renderBloque('almacen');
    const cont = $('jbAlmacen');
    if (cont && cont.scrollIntoView) cont.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return true;
  }

  function renderBloque(m) {
    const cont = $(MOD[m].cont);
    if (!cont || !listo(m)) return;
    const id = registroId(m);
    const f = MOD[m].leer();
    const e = estadoBloque[m];
    const v = T.vinculoVigenteDe(id);
    const etiqueta = m === 'almacen' ? 'esta operación de almacén' : 'este abastecimiento';
    let cuerpo = '';
    let estadoTexto = v && v.jornada ? (v.jornada.estado === 'abierta' ? 'Jornada activa' : 'Vinculado') : 'Sin jornada';

    if (v && v.jornada) {
      const j = v.jornada, abierta = j.estado === 'abierta';
      if (e.modo === 'elegir') cuerpo = htmlElegir(f.resumen, j.id) + '<div class="j-botones"><button type="button" class="secondary" data-j="cancelar">Volver</button></div>';
      else if (e.modo === 'confirmar' && T.obtenerJornada(e.jid)) cuerpo = htmlConfirmarVinculo(f.resumen, T.obtenerJornada(e.jid), etiqueta, id);
      else if (e.modo === 'quitar') cuerpo = `<div class="j-confirmar"><p><strong>¿Quitar este registro de la jornada ${esc(j.codigo)}?</strong><br><span class="j-sub">Deberás vincularlo a una jornada abierta antes de volver a guardarlo o finalizarlo.</span></p><div class="j-botones"><button type="button" class="primary" data-j="quitar-confirmar">Sí, quitar</button><button type="button" class="secondary" data-j="cancelar">Volver</button></div></div>`;
      else cuerpo = `<div class="jb-vinculado"><span class="j-codigo">${esc(j.codigo)}</span><span>${esc(j.conductor)} · ${esc(j.placa)}${j.acoplado ? ' · Acoplado '+esc(j.acoplado) : ''}</span>${abierta ? '' : '<span class="j-chip j-chip--cerrada">Cerrada</span>'}</div>
        ${j.aviso_24h && abierta ? '<p class="jb-ayuda">Esta jornada lleva más de 24 horas abierta (solo es un aviso).</p>' : ''}
        ${abierta ? '<div class="j-botones"><button type="button" class="secondary" data-j="cambiar">Cambiar de jornada</button><button type="button" class="j-enlace" data-j="quitar">Quitar vínculo</button><button type="button" class="j-enlace" data-j="cerrar-vinculada">Cerrar jornada</button><button type="button" class="j-enlace j-peligro" data-j="cancelar-vinculada">Cancelar jornada</button></div>'
                  : '<p class="jb-ayuda">La jornada ya no está abierta.</p>'}`;
    } else {
      const n = T.listarJornadas({ estado: 'abierta' }).length;
      if (e.modo === 'elegir') cuerpo = htmlElegir(f.resumen, null) + '<div class="j-botones"><button type="button" class="secondary" data-j="cancelar">Volver</button></div>';
      else if (e.modo === 'confirmar' && T.obtenerJornada(e.jid)) cuerpo = htmlConfirmarVinculo(f.resumen, T.obtenerJornada(e.jid), etiqueta, id);
      else if (e.modo === 'crear') {
        const r = f.resumen, completo = r.conductor && r.placa;
        const dup = completo ? T.listarJornadas({ estado: 'abierta' }).find(j => T.coincide(r, j)) : null;
        if (!completo) estadoTexto = 'Sin jornada · faltan datos';
        else e.avisoHasta = 0; // no volver a mostrar el aviso al editar los datos
        cuerpo = !completo
          ? `${e.avisoHasta > Date.now() ? '<p class="j-aviso" role="status">Selecciona el conductor y la unidad para iniciar la jornada.</p>' : ''}${n ? `<div class="j-botones"><button type="button" class="secondary" data-j="vincular-abierta">Vincular a una abierta (${n})</button></div>` : ''}`
          : `<div class="j-confirmar"><p><strong>Se creará una jornada nueva</strong> para ${esc(r.conductor)} · ${esc(r.placa)}, y ${esc(etiqueta)} se vinculará a ella.</p>
             ${dup ? `<p class="j-adv-uno">Ya hay una jornada abierta con estos datos: <strong>${esc(dup.codigo)}</strong>.</p>` : ''}
             <div class="j-botones">${dup ? `<button type="button" class="primary" data-j="seleccionar" data-jid="${dup.id}">Usar ${esc(dup.codigo)}</button><button type="button" class="secondary" data-j="crear-confirmar">Crear otra de todos modos</button>`
                                          : '<button type="button" class="primary" data-j="crear-confirmar">Crear jornada y vincular</button>'}<button type="button" class="j-enlace" data-j="cancelar">Volver</button></div></div>`;
      } else {
        cuerpo = `<p class="jb-ayuda">Para guardar o finalizar, vincula una jornada abierta para completar los datos comunes o selecciona el conductor y la unidad para iniciar una nueva.</p>
          <div class="j-botones"><button type="button" class="primary" data-j="iniciar">Iniciar jornada</button>${n ? `<button type="button" class="secondary" data-j="vincular-abierta">Vincular a una abierta (${n})</button>` : ''}</div>`;
      }
    }
    if (v?.jornada?.estado === 'abierta' && e.modo === 'inicio') {
      const dif = T.diferencias(f.resumen,v.jornada);
      if (dif.length) cuerpo += '<p class="j-error" role="alert">'+esc(ERRORES.DATOS_DISTINTOS)+'</p>';
    }
    if (m === 'almacen' && e.modo === 'inicio') {
      const ctx = contextoSiguienteAlmacen();
      if (ctx) cuerpo += htmlSiguienteAlmacen(ctx);
    }
    const aviso = e.error ? `<p class="j-error" role="alert">${esc(e.error)}</p>` : (e.aviso ? `<p class="j-ok" role="status">${esc(e.aviso)}</p>` : '');
    cont.innerHTML = `<div class="jb-caja${v && v.jornada ? ' jb-caja--vinculada' : ''}" data-modulo="${m}"><div class="jb-cab"><span class="jb-titulo">Jornada</span><span class="jb-estado">${estadoTexto}</span></div>${cuerpo}${aviso}${T.listarJornadas({ estado: 'abierta' }).length ? '<a class="j-enlace jb-gestionar" href="#jornada">Gestionar jornadas abiertas</a>' : ''}</div>`;
  }

  /* Consulta el almacenamiento vigente al ejecutar la acción, no solo el estado visual. */
  function exigirJornadaAbierta(m) {
    if (!MOD[m] || !listo(m)) return false;
    const id = registroId(m);
    const v = id && T.vinculoVigenteDe(id);
    if (v && v.jornada && v.jornada.estado === 'abierta') {
      try {
        const r = MOD[m].leer().resumen;
        const nuevo = datosDeJornada(m,r,v.jornada);
        T.validarRegistro(v.jornada.id,nuevo,id);
        T.registrarDatosVinculados(v.jornada.id,nuevo,id);
        aplicarDatos(m,nuevo); persistir(m);
        return true;
      } catch (err) {
        estadoBloque[m] = {modo:'inicio',error:mensajeError(err)}; renderBloque(m);
        $(''+MOD[m].cont)?.scrollIntoView?.({block:'center',behavior:'smooth'});
        return false;
      }
    }
    estadoBloque[m] = { modo: 'inicio', error: 'Debes iniciar una jornada o vincular este registro a una jornada abierta antes de guardarlo o finalizarlo.' };
    renderBloque(m);
    const cont = $(MOD[m].cont);
    if (cont && cont.scrollIntoView) cont.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const boton = cont && cont.querySelector('button[data-j="iniciar"], button[data-j="vincular-abierta"]');
    if (boton) boton.focus({ preventScroll: true });
    return false;
  }

  function ejecutarVinculo(m, jid) {
    const e = estadoBloque[m];
    try {
      const f = MOD[m].leer(), id = registroId(m), j = T.obtenerJornada(jid);
      if (!j || j.estado !== 'abierta') throw new Error('JORNADA_CERRADA');
      const r = datosDeJornada(m,f.resumen,j);
      T.vincular(id, jid, { confirmadoPorConductor: true, datosFormulario:{modulo:m,ref_local:f.ref,estado:f.ref?'pendiente':'en_curso',...r} });
      aplicarDatos(m,r); persistir(m);
      estadoBloque[m] = { modo: 'inicio' };
    } catch (err) { estadoBloque[m] = { modo: e.modo, jid:e.jid, error: mensajeError(err) }; }
    try { T.purgarJornadasVacias(); } catch(e) { /* se conserva el aviso */ }
    renderBloque(m);
  }

  function alClickBloque(ev) {
    const b = ev.target.closest('[data-j]');
    const caja = ev.target.closest('[data-modulo]');
    if (!b || !caja || !caja.closest('.jb-bloque, .cb-jornada')) return;
    const m = caja.dataset.modulo, acc = b.dataset.j, e = estadoBloque[m];
    ev.preventDefault();
    if (m === 'almacen' && ['siguiente-almacen','sin-retorno','nuevo-almacen-independiente'].includes(acc)) {
      const ctx = contextoSiguienteAlmacen();
      if (!ctx) return;
      try {
        if (acc === 'sin-retorno') {
          if (!ctx.siguiente || ctx.siguiente.tipo !== 'RETORNO' || ctx.siguiente.estado !== 'opcional') return;
          T.definirRetorno(ctx.j.id, false);
          estadoBloque[m] = { modo: 'inicio' };
        } else {
          if (acc === 'siguiente-almacen') {
            const s = ctx.siguiente;
            if (!s || s.tipo !== b.dataset.tipo || !['sin_iniciar','opcional'].includes(s.estado)) return;
            sessionStorage.setItem(PRE, JSON.stringify({ modulo: 'almacen', jid: ctx.j.id, tipo: s.tipo, t: Date.now() }));
          } else sessionStorage.removeItem(PRE);
          return window.reiniciarRegistroTutrans(null, true);
        }
      } catch (err) { estadoBloque[m] = { modo: 'inicio', error: mensajeError(err) }; }
    }
    else if (acc === 'iniciar') prepararJornada(m);
    else if (acc === 'vincular-abierta' || acc === 'cambiar') estadoBloque[m] = { modo: 'elegir' };
    else if (acc === 'seleccionar') estadoBloque[m] = { modo: 'confirmar', jid: b.dataset.jid };
    else if (acc === 'cancelar') estadoBloque[m] = { modo: 'inicio' };
    else if (acc === 'quitar') estadoBloque[m] = { modo: 'quitar' };
    else if (acc === 'cerrar-vinculada' || acc === 'cancelar-vinculada') {
      const v = T.vinculoVigenteDe(registroId(m)), j = v && v.jornada;
      if (!j || j.estado !== 'abierta') return;
      const cerrar = acc === 'cerrar-vinculada';
      if (!confirm((cerrar ? '¿Cerrar' : '¿Cancelar') + ' la jornada ' + j.codigo + '? Se eliminará de este dispositivo y los registros válidos se conservarán.')) return;
      try {
        if (cerrar) T.cerrarJornada(j.id, { confirmadoPorConductor: true });
        else T.cancelarJornada(j.id, { confirmadoPorConductor: true });
        Object.keys(MOD).forEach(k => { estadoBloque[k] = { modo: 'inicio' }; renderBloque(k); });
        estadoBloque[m] = { modo: 'inicio', aviso: cerrar ? 'Jornada cerrada.' : 'Jornada cancelada.' };
        if (typeof render === 'function') render();
        if (RU()) RU().refrescar().catch(()=>{});
      } catch (err) { estadoBloque[m] = { modo: 'inicio', error: mensajeError(err) }; }
    }
    else if (acc === 'confirmar') return ejecutarVinculo(m, b.dataset.jid);
    else if (acc === 'crear-confirmar') {
      try {
        const r = MOD[m].leer().resumen;
        const j = T.crearJornada({ conductor: r.conductor, unidad_tipo: r.unidad_tipo, placa: r.placa, acoplado:r.acoplado });
        return ejecutarVinculo(m, j.id);
      } catch (err) { estadoBloque[m] = { modo: 'crear', error: mensajeError(err) }; }
    } else if (acc === 'quitar-confirmar') {
      try { T.quitarVinculo(registroId(m), { confirmadoPorConductor: true }); T.purgarJornadasVacias(); persistir(m); estadoBloque[m] = { modo: 'inicio', aviso: 'Vincula el registro a una jornada abierta antes de guardarlo o finalizarlo.' }; }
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
      const a = (d.refId && T.actividadPorRef(m, d.refId)) || (d.registroId && T.obtenerActividad(d.registroId));
      if (a && a.modulo === m && a.estado !== 'completado') T.marcarDescartada(a.id);
      estadoBloque[m] = { modo: 'inicio' };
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
    if (d.accion === 'abierto') recuperarVinculado(d.modulo);
    if (d.accion === 'eliminado' || d.accion === 'nuevo') Object.keys(MOD).forEach(m => renderBloque(m));
    else renderBloque(d.modulo);
    /* 'nuevo' y 'finalizado' se emiten ANTES de que el módulo limpie su formulario: se vuelve a dibujar justo
       después para que el bloque refleje el registro nuevo (vacío y sin vínculo), no el anterior. */
    if (d.accion === 'nuevo' || d.accion === 'finalizado') setTimeout(() => renderBloque(d.modulo), 0);
    if (!$('vista-jornada').hidden) renderPantalla();
  });

  /* Cambios en el formulario (conductor, unidad…) actualizan sugerencias y advertencias de un paso ya abierto. */
  Object.keys(MOD).forEach(m => {
    const form = $(MOD[m].form);
    if (form) form.addEventListener('change', () => { if (['elegir', 'confirmar', 'crear'].includes(estadoBloque[m].modo) || T.vinculoVigenteDe(registroId(m))) renderBloque(m); });
    const cont = $(MOD[m].cont);
    if (cont) cont.addEventListener('click', alClickBloque);
  });

  /* ================================================================== sincronización con los módulos */
  function resumenAlmacenBorrador(d) {
    const camion = d.vehiculo === 'CAMION';
    return { tipo: d.tipo || 'CARGA', conductor: d.nombre || '', unidad_tipo: camion ? 'CAMION' : 'TRACTO', placa: (camion ? d.camion : d.tracto) || '', acoplado: camion ? '' : (d.acoplado || ''),
             fecha: d.fecha || '', hora: d.llegada || '', detalle: [d.origen, d.destino].filter(Boolean).join(' → '),
             faltan: [['llegada', 'hora de llegada'], ['inicio', 'hora de inicio'], ['fin', 'hora de fin'], ['salida', 'hora de salida']].filter(([k]) => !d[k]).map(x => x[1]) };
  }
  /* Solo CREA o ACTUALIZA resúmenes. No vincula (los registros anteriores quedan "Sin jornada") y no elimina. */
  async function reconciliar() {
    let almacen = null, combustible = null;
    try { combustible = window.tutransCombustible && window.tutransCombustible.listarResumen ? await window.tutransCombustible.listarResumen() : null; } catch (e) { combustible = null; }
    try {
      const raw = localStorage.getItem(CLAVE_ALMACEN_BORRADORES);
      const lista = raw ? JSON.parse(raw) : [];
      if (Array.isArray(lista)) almacen = lista.filter(d => d && d.id).map(d => ({ ref: d.id, registroId: d.data && d.data.registroId, estado: d.estado === 'descartado' ? 'descartado' : 'pendiente', resumen: resumenAlmacenBorrador(d.data || {}) }));
    } catch (e) { almacen = null; }

    try {
      const actuales = {};
      if (Array.isArray(almacen) && T.esUUID($('registroId').value)) actuales.almacen = $('registroId').value;
      if (Array.isArray(combustible) && window.tutransCombustibleListo && T.esUUID($('cbRegistroId').value)) actuales.combustible = $('cbRegistroId').value;
      const antes = T.listarJornadas({ estado: 'abierta' }).length;
      T.reconciliar({ almacen, combustible, actuales });
      T.purgarJornadasVacias();
      if (T.listarJornadas({ estado: 'abierta' }).length !== antes) Object.keys(MOD).forEach(m => renderBloque(m));
    } catch (e) { /* sin espacio: la pantalla sigue mostrando lo ya guardado */ }
  }

  /* ================================================================== pantalla #jornada */
  const P = { crear: false, valConductor: '', valUnidad: '', error: '', errorAccion: '', dup: null, sel: null, mensaje: '' };

  function opcionesDe(origenId, vacio) {
    const o = $(origenId);
    const l = o ? [...o.options].filter(x => x.value) : [];
    return `<option value="">${vacio}</option>` + l.map(x => `<option value="${esc(x.value)}">${esc(x.textContent)}</option>`).join('');
  }
  const resumenDeActividad = a => ({ conductor:a.conductor, placa:a.placa, unidad_tipo:a.unidad_tipo, acoplado:a.acoplado, tipo:a.tipo });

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
    const sel = P.sel && P.sel.aid === a.id && (P.sel.modo !== 'confirmar' || T.obtenerJornada(P.sel.jid)) ? P.sel : null;
    const punto = a.modulo === 'combustible' ? 'comb' : 'alm';
    const nombre = a.modulo === 'combustible' ? 'Combustible' : 'Almacén · ' + (TIPO[a.tipo] || a.tipo || 'Operación');
    const unido = !!T.vinculoVigenteDe(a.id);
    return `<li class="j-act j-act--${a.estado}" data-aid="${a.id}">
      <div class="j-act-linea"><span class="j-punto j-punto--${punto}" aria-hidden="true"></span><strong>${esc(nombre)}</strong><span class="j-act-hora">${esc([fechaCorta(a.fecha), a.hora].filter(Boolean).join(' · '))}</span>${chip(a.estado)}</div>
      <div class="j-sub">${esc([a.conductor, a.placa].filter(Boolean).join(' · '))}${a.detalle ? ' · ' + esc(a.detalle) : ''}</div>
      ${htmlFaltan(a)}
      <div class="j-botones j-botones--chicos">
        ${a.estado !== 'completado' && RU() && RU().porRegistro(a.id) ? `<button type="button" class="secondary" data-j="p-continuar" data-aid="${a.id}">Continuar</button>` : ''}
        ${abierta && unido ? `<button type="button" class="j-enlace" data-j="p-cambiar" data-aid="${a.id}">Cambiar de jornada</button><button type="button" class="j-enlace j-peligro" data-j="p-quitar" data-aid="${a.id}">Quitar</button>` : ''}
        ${!unido ? `<button type="button" class="secondary j-vincular" data-j="p-vincular" data-aid="${a.id}">Vincular a una jornada</button>` : ''}
      </div>
      ${sel ? `<div class="j-selector">${sel.modo === 'confirmar' ? htmlConfirmarVinculo(resumenDeActividad(a), T.obtenerJornada(sel.jid), 'este registro', a.id, true).replace('data-j="confirmar"', 'data-j="p-confirmar" data-aid="' + a.id + '"').replace('data-j="cancelar"', 'data-j="p-cancelar"')
                                                                    : htmlElegir(resumenDeActividad(a), sel.excluir).replace(/data-j="seleccionar"/g, 'data-j="p-seleccionar" data-aid="' + a.id + '"') + '<div class="j-botones"><button type="button" class="secondary" data-j="p-cancelar">Volver</button></div>'}</div>` : ''}
    </li>`;
  }

  function htmlJornada(j) {
    const abierta = j.estado === 'abierta';
    const acts = T.actividadesDeJornada(j.id);
    const nComb = acts.filter(a => a.modulo === 'combustible').length, nAlm = acts.length - nComb;
    const presentes = new Set(acts.map(a => a.tipo));
    const huecos = abierta ? ['COMBUSTIBLE', 'CARGA', 'DESCARGA', 'RETORNO'].filter(t => !presentes.has(t) && !(t === 'RETORNO' && j.retorno_no_aplica)) : [];
    return `<article class="j-card${abierta ? '' : ' j-card--cerrada'}" data-jid="${j.id}">
      <div class="j-card-cab"><div><span class="j-codigo j-codigo--grande">${esc(j.codigo)}</span><div class="j-sub">${esc(j.conductor)} · ${esc(j.placa)}${j.acoplado ? ' · Acoplado '+esc(j.acoplado) : ''} · ${abierta ? 'abierta desde' : 'cerrada'} ${esc(fmt(abierta ? j.vigente_desde : j.eventos[j.eventos.length - 1].en))}</div></div>
        <span class="j-chip j-chip--${abierta ? 'abierta' : 'cerrada'}">${abierta ? 'Abierta' : 'Cerrada'}</span></div>
      ${j.aviso_24h ? '<p class="j-aviso">Lleva más de 24 horas abierta. Es solo un aviso: no se cierra sola. Si ya terminó, puedes cerrarla.</p>' : ''}
      <p class="j-conteo">Combustible: <strong>${nComb}</strong> · Almacén: <strong>${nAlm}</strong></p>
      <p class="j-estado-linea">Completadas: <strong>${acts.filter(a => a.estado === 'completado').length}</strong> · Pendientes: <strong>${acts.filter(a => a.estado === 'pendiente' || a.estado === 'en_curso').length}</strong></p>
      ${acts.length === 0 ? '<p class="j-vacia">Esta jornada aún no tiene actividades. Es normal: no toda jornada necesita combustible ni almacén. Registra una cuando la necesites.</p>' : ''}
      <ul class="j-linea">${acts.map(a => htmlActividad(a, abierta)).join('')}
        ${huecos.length ? '<li class="j-opcional">Otras actividades que puedes registrar (opcional). Aún sin iniciar: no es un incumplimiento.</li>' : ''}
        ${huecos.map(t => `<li class="j-hueco"><div><strong>${t === 'COMBUSTIBLE' ? 'Combustible' : 'Almacén · ' + TIPO[t]}</strong><div class="j-sub">Aún sin actividad</div></div>
          <button type="button" class="secondary" data-j="registrar" data-jid="${j.id}" data-tipo="${t}">Registrar</button></li>`).join('')}</ul>
      ${abierta && j.retorno_no_aplica ? `<p class="j-sub">Retorno: no aplica. <button type="button" class="j-enlace" data-j="reactivar-retorno" data-jid="${j.id}">Habilitar retorno</button></p>` : ''}
      <div class="j-botones">${abierta ? `<button type="button" class="secondary" data-j="cerrar" data-jid="${j.id}">Cerrar jornada</button>`
                                       : ''}
        <button type="button" class="secondary j-peligro" data-j="cancelar-jornada" data-jid="${j.id}">Cancelar jornada</button></div>
    </article>`;
  }

  function htmlResumenGeneral(sueltas) {
    const u = RU(), g = u && u.ultimo().general;
    const vivos = T.exportarParaMigracion().actividades.filter(a => a.estado !== 'descartado');
    const comp = vivos.filter(a => a.estado === 'completado' && !a.oculta_sin_jornada).length;
    const pend = g ? g.pendientes : vivos.filter(a => a.estado === 'pendiente' || a.estado === 'en_curso').length;
    return `<section class="j-resumen" aria-label="Resumen de actividades">
      <div class="j-resumen-grid"><div class="j-r-comp"><strong>${comp}</strong><span>Completadas</span></div><div class="j-r-pend"><strong>${pend}</strong><span>Pendientes</span></div><div><strong>${sueltas.length}</strong><span>Sin jornada</span></div></div>
      <p class="j-sub">Lo que todavía no iniciaste no cuenta como pendiente ni como incumplimiento. Una jornada no necesita obligatoriamente combustible ni almacén.</p></section>`;
  }

  function renderPantalla() {
    const raiz = $('jRaiz');
    if (!raiz) return;
    const abiertas = T.listarJornadas({ estado: 'abierta' });
    const sueltas = T.actividadesSinJornada();
    const avisoDatos = T.avisoLectura();
    raiz.innerHTML = `
      <h2 id="jTitulo" class="j-h">Jornadas</h2>
      <p class="j-intro">Una jornada agrupa los registros de combustible y de almacén de un mismo servicio. <strong>Tú decides</strong> qué registro va a cuál: nada se vincula solo. Todo se guarda solo en este celular.</p>
      ${avisoDatos ? `<p class="j-aviso" role="alert">${esc(avisoDatos)}</p>` : ''}
      ${P.mensaje ? `<p class="j-ok" role="status">${esc(P.mensaje)}</p>` : ''}
      ${P.errorAccion ? `<p class="j-error" role="alert">${esc(P.errorAccion)}</p>` : ''}
      ${htmlResumenGeneral(sueltas)}
      <h3 class="j-h3">Jornadas abiertas (${abiertas.length})</h3>
      ${abiertas.length ? abiertas.map(htmlJornada).join('') : '<p class="j-vacio">No hay jornadas abiertas.</p>'}
      <section class="j-panel j-sueltos" aria-labelledby="jSueltos">
        <h3 class="j-h3" id="jSueltos">Registros sin jornada (${sueltas.length})</h3>
        <p class="j-sub">Solo se vinculan cuando tú lo eliges. Los registros anteriores a esta función aparecen aquí.</p>
        ${sueltas.length ? `<ul class="j-linea">${sueltas.map(a => htmlActividad(a, true)).join('')}</ul>` : '<p class="j-vacio">No hay registros pendientes de vincular.</p>'}
      </section>
`;

  }

  function afterAccion(msg) { P.mensaje = msg || ''; renderPantalla(); }

  function alClickPantalla(ev) {
    const b = ev.target.closest('[data-j]');
    if (!b) return;
    const acc = b.dataset.j, aid = b.dataset.aid, jid = b.dataset.jid;
    ev.preventDefault();
    P.errorAccion = '';
    try {
      if (acc === 'reactivar-retorno') {
        T.definirRetorno(jid, true);
        renderBloque('almacen');
        return afterAccion('Retorno habilitado para esta jornada.');
      }
      if (acc === 'cerrar') {
        const j = T.obtenerJornada(jid);
        if (confirm(`¿Cerrar la jornada ${j.codigo}? Se eliminará la jornada definitivamente. Sus operaciones válidas se conservarán; los pendientes quedarán sin jornada.`)) { T.cerrarJornada(jid, { confirmadoPorConductor: true }); Object.keys(MOD).forEach(m => { estadoBloque[m] = { modo: 'inicio' }; renderBloque(m); }); if (RU()) RU().refrescar().then(renderPantalla).catch(()=>{}); return afterAccion(`Jornada ${j.codigo} cerrada y retirada.`); }
      }
      else if (acc === 'cancelar-jornada') {
        const j = T.obtenerJornada(jid);
        if (!j || j.estado === 'cancelada') return;
        const n = T.actividadesDeJornada(jid).length;
        const texto = n ? ` Los ${n} registros relacionados quedarán sin jornada y conservarán sus datos y pendientes. Podrás vincularlos a otra jornada.` : '';
        if (confirm(`¿Cancelar la jornada ${j.codigo}? Se eliminará definitivamente de este dispositivo. No podrás recuperarla.${texto}`)) {
          T.cancelarJornada(jid, { confirmadoPorConductor: true });
          P.sel = null;
          Object.keys(MOD).forEach(m => { estadoBloque[m] = { modo: 'inicio' }; renderBloque(m); });
          try { if (typeof render === 'function') render(); } catch(e) { /* sin acción */ }
          try { if (RU()) RU().refrescar().then(renderPantalla).catch(()=>{}); } catch(e) { /* sin acción */ }
          return afterAccion(`Jornada ${j.codigo} cancelada. Sus registros se conservaron.`);
        }
      }
      else if (acc === 'p-vincular') P.sel = { aid, modo: 'elegir', excluir: null };
      else if (acc === 'p-cambiar') { const v = T.vinculoVigenteDe(aid); P.sel = { aid, modo: 'elegir', excluir: v && v.jornada && v.jornada.id }; }
      else if (acc === 'p-seleccionar') P.sel = { ...P.sel, aid, modo: 'confirmar', jid };
      else if (acc === 'p-cancelar') P.sel = null;
      else if (acc === 'p-confirmar') {
        const j = T.obtenerJornada(jid);
        const a = T.obtenerActividad(aid);
        if (!a?.conductor || !a?.placa) throw new Error('DATOS_INCOMPLETOS_HISTORICO');
        T.vincular(aid, jid, { confirmadoPorConductor: true }); T.purgarJornadasVacias(); P.sel = null;
        return afterAccion(`Registro vinculado a ${j.codigo}. `);
      }
      else if (acc === 'p-quitar') {
        const v = T.vinculoVigenteDe(aid);
        if (confirm(`¿Quitar este registro de la jornada ${v.jornada.codigo}? El registro quedará sin jornada.`)) { T.quitarVinculo(aid, { confirmadoPorConductor: true }); T.purgarJornadasVacias(); return afterAccion('El registro quedó sin jornada.'); }
      }
      else if (acc === 'p-continuar') {
        const u = RU(), rec = u && u.porRegistro(aid);
        if (rec) { u.abrir(rec); return; }
      }
      else if (acc === 'registrar') {
        const t = b.dataset.tipo;
        if (T.pendienteDeJornada(jid,t)) throw new Error('OPERACION_PENDIENTE');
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
    recuperarVinculado(nombre);
    renderBloque(nombre);
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(PRE) || 'null'); } catch (e) { p = null; }
    if (!p || p.modulo !== nombre) return;
    if (Date.now() - (p.t || 0) > 10 * 60 * 1000) { sessionStorage.removeItem(PRE); return; }   /* la intención caduca a los 10 min */
    const j = T.obtenerJornada(p.jid);
    if (!j || j.estado !== 'abierta') { sessionStorage.removeItem(PRE); return; }
    if (!listo(nombre)) return; // combustible aplica la intención al terminar de restaurar IndexedDB
    const v = T.vinculoVigenteDe(registroId(nombre));
    const enUso = !!(v && v.jornada) || formularioEnUso(nombre);
    if (enUso) {
      /* El formulario ya está en uso: no se toca. Se avisa y la intención se conserva hasta que haya un formulario libre. */
      estadoBloque[nombre] = { modo: 'inicio', aviso: `Ya tienes un registro de ${MOD[nombre].nombre.toLowerCase()} en curso. Termínalo o pulsa "Nuevo registro" para registrar ${p.tipo === 'COMBUSTIBLE' ? 'otro abastecimiento' : 'la ' + (TIPO[p.tipo] || 'operación').toLowerCase()} de la jornada ${j.codigo}.` };
      renderBloque(nombre);
      return;
    }
    sessionStorage.removeItem(PRE);
    if (nombre === 'combustible') window.tutransCombustible?.mostrarFormularioParaVinculo?.();
    if (nombre === 'almacen' && p.tipo && ['CARGA', 'DESCARGA', 'RETORNO'].includes(p.tipo) && $('nombre') && !$('nombre').value) {
      const t = $('tipo'); t.value = p.tipo; t.dispatchEvent(new Event('change', { bubbles: true }));
    }
    estadoBloque[nombre] = { modo: 'confirmar', jid: p.jid };
    renderBloque(nombre);
    const cont = $(MOD[nombre].cont);
    if (cont && cont.scrollIntoView) cont.scrollIntoView({ block: 'center' });
  }

  /* Limpiar jornadas huérfanas de versiones anteriores antes de mostrar las opciones. */
  try { T.purgarJornadasVacias(); } catch(e) { /* no se modifican los registros operativos */ }
  /* Arranque: bloques de cada formulario. */
  recuperarVinculado('almacen');
  renderBloque('almacen');
  recuperarVinculado('combustible');
  renderBloque('combustible');

  T.ui = { alMostrarPantalla, alMostrarModulo, renderBloque, renderPantalla, reconciliar, exigirJornadaAbierta, mostrarSiguienteAlmacen };
})();
