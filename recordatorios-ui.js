/* TUTRANS · Fase 5 · Interfaz de recordatorios (solo LOCAL).
 *
 *   - Tarjeta "Recordatorios" en el inicio (se actualiza cada vez que se vuelve al inicio).
 *   - Franja de resumen UNA sola vez al ingresar al sistema (por sesión), salvo que se aterrice en el inicio.
 *   - Aviso dentro del formulario al guardar un pendiente: indica exactamente qué falta.
 *   - "Continuar": abre directamente el formulario correspondiente, con el pendiente cargado,
 *     y lleva a lo primero que falta.
 *   - "Más tarde" y "Cerrar aviso": ocultan el aviso, NUNCA tocan el registro.
 *
 * Principios: sin ventanas bloqueantes; ningún módulo se bloquea por un recordatorio; el mismo aviso no se
 * repite constantemente; no se vincula nada; solo se avisa de lo que ya se inició y quedó sin finalizar.
 */
(() => {
  'use strict';
  const R = window.tutransRecordatorios;
  if (!R) return;

  const $ = id => document.getElementById(id);
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hora = iso => { try { return new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const fechaHora = iso => { try { return new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const fechaCorta = f => { if (!f) return ''; const [y, m, d] = String(f).split('-'); return d ? `${d}/${m}/${y}` : f; };

  const SESION = 'tutrans_rec_resumen_sesion';
  const ABRIR = 'tutrans_rec_abrir';
  const MAX_VISIBLES = 3;

  const estado = R.crearEstado();
  let ultimo = { snapshot: null, todos: [], visibles: [], ocultos: [], general: null, error: null };
  let verTodos = false, verOcultos = false, mensaje = null;   /* mensaje: {tipo:'ok'|'error', texto} */
  let enCurso = null, pendiente = false;

  const vistaActual = () => ((location.hash || '').replace(/^#/, '') || 'inicio');

  /* ================================================================== datos */
  async function leer() {
    if (!R.fuente) return ultimo;
    try {
      const snap = await R.fuente.leerSnapshot();
      const ev = R.evaluar(snap);
      const f = R.filtrar(ev.recordatorios, estado, snap.ahora);
      ultimo = { snapshot: snap, todos: ev.recordatorios, visibles: f.visibles, ocultos: f.ocultos, general: ev.general, error: null };
    } catch (e) { ultimo = { ...ultimo, error: 'No se pudieron leer los recordatorios en este momento.' }; }
    return ultimo;
  }
  /* Evita lecturas simultáneas: si llega otra petición mientras se lee, se hace una sola lectura más. */
  function refrescar() {
    if (enCurso) { pendiente = true; return enCurso; }
    enCurso = (async () => {
      try { await leer(); } finally { enCurso = null; }
      if (pendiente) { pendiente = false; return refrescar(); }
      return ultimo;
    })();
    return enCurso;
  }
  function refiltrar() {
    const f = R.filtrar(ultimo.todos, estado, new Date().toISOString());
    ultimo.visibles = f.visibles; ultimo.ocultos = f.ocultos;
  }
  const porClave = clave => ultimo.todos.find(r => r.clave === clave) || null;
  const porRegistro = id => (id ? ultimo.todos.find(r => r.registro_id === id) || null : null);

  /* ================================================================== piezas de HTML */
  function htmlJornada(r) {
    if (!r.jornada) return '<span class="rec-jornada rec-jornada--sin">Sin jornada</span>';
    return `<span class="rec-jornada">Jornada ${esc(r.jornada.codigo)}${r.jornada.estado === 'cerrada' ? ' (cerrada)' : ''}</span>`;
  }
  function htmlLineas(r) {
    if (r.soloFinalizar) return '<p class="rec-completo">Todo está completo: solo falta finalizarlo y compartirlo.</p>';
    return `<ul class="rec-faltan">${r.lineas.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;
  }
  function htmlItem(r, oculto) {
    const motivo = oculto ? R.crearEstado().motivoOculto(r, estado.leer(), new Date().toISOString()) : null;
    const nota = r.jornada && r.jornada.estado === 'cerrada' ? '<p class="rec-nota">Su jornada está cerrada: completar el registro no cambia ese vínculo.</p>' : '';
    return `<li class="rec-item rec-item--${r.categoria}" data-clave="${esc(r.clave)}">
      <div class="rec-item-cab"><strong>${esc(r.titulo)}</strong>${htmlJornada(r)}</div>
      <div class="rec-sub">${esc(r.detalle.map((x, i) => (i === 2 ? fechaCorta(x) : x)).join(' · '))}${r.actualizado_en ? ` · guardado ${esc(fechaHora(r.actualizado_en))}` : ''}</div>
      ${htmlLineas(r)}
      <p class="rec-cierre">${esc(r.cierre)}</p>${nota}
      ${oculto && motivo ? `<p class="rec-oculto">${motivo.tipo === 'pospuesto' ? 'Pospuesto hasta las ' + esc(hora(motivo.hasta)) : 'Cerrado por ahora'}. El registro sigue guardado.</p>` : ''}
      <div class="rec-botones">
        <button type="button" class="primary" data-rec="abrir">Continuar</button>
        ${(r.estado === 'pendiente' && r.ref_local || r.estado === 'en_curso') ? '<button type="button" class="rec-enlace" style="color:#a02121" data-rec="cancelar-registro">Cancelar registro</button>' : ''}
        ${oculto ? '<button type="button" class="secondary" data-rec="reactivar">Volver a mostrar</button>'
                 : '<button type="button" class="secondary" data-rec="posponer">Más tarde</button><button type="button" class="rec-enlace" data-rec="cerrar">Cerrar aviso</button>'}
      </div></li>`;
  }

  /* ================================================================== tarjeta del inicio */
  function renderInicio() {
    const c = $('recInicio');
    if (!c) return;
    const { visibles, ocultos, general } = ultimo;
    let h = '';
    if (visibles.length) {
      const lista = verTodos ? visibles : visibles.slice(0, MAX_VISIBLES);
      h += `<section class="rec-panel" aria-labelledby="recTitulo">
        <div class="rec-cab"><h2 id="recTitulo">Recordatorios</h2><span class="rec-contador" aria-label="${visibles.length} recordatorios">${visibles.length}</span></div>
        <p class="rec-intro">${esc(R.textoResumen(visibles))} Puedes seguir usando cualquier módulo con normalidad: nada se pierde ni se bloquea.</p>
        <ul class="rec-lista">${lista.map(r => htmlItem(r, false)).join('')}</ul>
        ${visibles.length > MAX_VISIBLES ? `<button type="button" class="rec-enlace" data-rec="ver-todos">${verTodos ? 'Ver menos' : `Ver los ${visibles.length - MAX_VISIBLES} restantes`}</button>` : ''}
      </section>`;
    }
    if (ocultos.length) {
      h += `<div class="rec-ocultos"><button type="button" class="rec-enlace" data-rec="ver-ocultos">${verOcultos ? 'Ocultar' : 'Ver'} avisos pospuestos o cerrados (${ocultos.length})</button>
        ${verOcultos ? `<ul class="rec-lista">${ocultos.map(r => htmlItem(r, true)).join('')}</ul>` : ''}</div>`;
    }
    if (general && general.sinJornada) {
      h += `<p class="rec-info">${general.sinJornada === 1 ? 'Hay 1 registro sin jornada' : `Hay ${general.sinJornada} registros sin jornada`}. Es solo informativo: <a href="#jornada">verlos y vincularlos</a> cuando quieras.</p>`;
    }
    if (ultimo.error) h += `<p class="rec-error" role="alert">${esc(ultimo.error)}</p>`;
    if (mensaje && h) h = `<p class="rec-${mensaje.tipo === 'error' ? 'error' : 'ok'}" role="${mensaje.tipo === 'error' ? 'alert' : 'status'}">${esc(mensaje.texto)}</p>` + h;
    else if (mensaje) h = `<p class="rec-${mensaje.tipo === 'error' ? 'error' : 'ok'}" role="status">${esc(mensaje.texto)}</p>`;
    c.innerHTML = h;
  }

  /* ================================================================== franja de resumen (una vez por sesión) */
  function cerrarFranja() { const f = $('recFranja'); if (f) { f.hidden = true; f.innerHTML = ''; } }
  function mostrarFranja() {
    const f = $('recFranja');
    if (!f || !ultimo.visibles.length) return;
    f.innerHTML = `<span class="rec-franja-texto">${esc(R.textoResumen(ultimo.visibles))}</span>
      <span class="rec-franja-botones"><button type="button" class="rec-franja-ver" data-rec="franja-ver">Ver</button><button type="button" class="rec-franja-x" data-rec="franja-cerrar" aria-label="Cerrar resumen">×</button></span>`;
    f.hidden = false;
  }

  /* ================================================================== aviso al guardar un pendiente */
  function contenedorAviso(modulo) {
    const id = modulo === 'combustible' ? 'recAvisoCombustible' : 'recAvisoAlmacen';
    return $(id);
  }
  function ocultarAvisos() { ['recAvisoCombustible', 'recAvisoAlmacen'].forEach(id => { const c = $(id); if (c) { c.hidden = true; c.innerHTML = ''; } }); }
  function mostrarAvisoGuardado(modulo, rec) {
    const c = contenedorAviso(modulo);
    if (!c || !rec) return;
    c.innerHTML = `<div class="rec-aviso" role="status" data-clave="${esc(rec.clave)}" data-modulo="${modulo}">
      <strong>Pendiente guardado solo en este celular.</strong>
      ${rec.soloFinalizar ? '<p>Todo está completo: solo falta finalizarlo y compartirlo.</p>' : `<p>Aún falta:</p><ul>${rec.lineas.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`}
      <p class="rec-cierre">${esc(rec.cierre)}</p>
      <div class="rec-botones"><button type="button" class="secondary" data-rec="aviso-seguir">${rec.soloFinalizar ? 'Ir a finalizar' : 'Seguir completando'}</button><button type="button" class="rec-enlace" data-rec="aviso-cerrar">Cerrar</button></div></div>`;
    c.hidden = false;
  }

  /* ================================================================== abrir el formulario correspondiente */
  const CAMPOS = {
    almacen: { nombre: 'nombre', fecha: 'fecha', cliente: 'cliente', km: 'km', origen: 'origen', destino: 'destino', tracto: 'tracto', acoplado: 'acoplado', camion: 'camion', llegada: 'llegada', inicio: 'inicio', fin: 'fin', salida: 'salida', certificado: 'certSection' },
    combustible: { km: 'cbKm', cantidad: 'cbCantidad', nombre: 'cbNombre', unidad: 'cbUnidad', fecha: 'cbFecha', hora: 'cbHora' }
  };
  function elementoDe(rec, clave) {
    if (rec.modulo === 'combustible') {
      if (clave.startsWith('foto_')) return document.querySelector(`[data-foto="${clave.slice(5)}"]`);
      return $(CAMPOS.combustible[clave]);
    }
    return $(CAMPOS.almacen[clave]);
  }
  function irAlPrimerFaltante(rec) {
    if (!rec) return;
    let el = rec.faltan.length ? elementoDe(rec, rec.faltan[0].clave) : null;
    if (!rec.faltan.length) el = rec.modulo === 'combustible' ? $('cbFinalizar') : document.querySelector('#form button[type=submit]');
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const marca = el.closest('.field, .cb-foto, .km-box, .section') || el;
    marca.classList.add('rec-resaltar');
    setTimeout(() => marca.classList.remove('rec-resaltar'), 4500);
    if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName)) { try { el.focus({ preventScroll: true }); } catch (e) { /* sin acción */ } }
  }

  /* ¿El formulario de almacén tiene cambios sin guardar? (si es un pendiente guardado, se compara con lo guardado) */
  function almacenSinGuardar() {
    try {
      const g = id => ($(id) && $(id).value.trim()) || '';
      const act = (typeof activeDraft === 'undefined') ? null : activeDraft;
      if (act === null) return !!(g('nombre') || g('origen') || g('destino') || g('tracto') || g('camion') || g('acoplado') || g('km') || g('cliente') || g('llegada') || g('inicio') || g('fin') || g('salida'));
      const d = getDrafts().find(x => x.id === act);
      if (!d) return true;
      return draftFields.some(id => (d.data[id] || '') !== g(id));
    } catch (e) { return true; }
  }
  function abrirAlmacen(ref) {
    if (!ref || ref === '__autoguardado__') return true;          /* ya está en el formulario */
    const actual = (typeof activeDraft === 'undefined') ? null : activeDraft;
    if (actual === ref) return true;
    if (almacenSinGuardar() && !confirm('Tienes un registro de almacén con cambios sin guardar. Si abres el pendiente seleccionado, esos cambios se reemplazan. ¿Continuar?')) return false;
    const sel = $('drafts');
    if (![...sel.options].some(o => o.value === ref)) return false;
    sel.value = ref;
    sel.dispatchEvent(new Event('change', { bubbles: true }));    /* reutiliza la recuperación de pendientes existente */
    return true;
  }

  function abrir(rec) {
    if (!rec) return;
    try { sessionStorage.setItem(ABRIR, JSON.stringify({ clave: rec.clave, modulo: rec.modulo, ref: rec.ref_local, t: Date.now() })); } catch (e) { /* sin acción */ }
    const destino = rec.destino.vista;
    if (location.hash === destino) alMostrarModulo(rec.modulo); else location.hash = destino;
  }

  async function esperarCombustible() { for (let i = 0; i < 50 && !window.tutransCombustibleListo; i++) await new Promise(r => setTimeout(r, 100)); }

  async function alMostrarModulo(nombre) {
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(ABRIR) || 'null'); } catch (e) { p = null; }
    if (!p || p.modulo !== nombre) return;
    sessionStorage.removeItem(ABRIR);
    if (Date.now() - (p.t || 0) > 60000) return;
    let abierto = true;
    if (nombre === 'combustible') {
      await esperarCombustible();
      if (p.ref && p.ref !== '__actual__' && window.tutransCombustible) { await window.tutransCombustible.abrirPendiente(p.ref); }
    } else abierto = abrirAlmacen(p.ref);
    if (!abierto) {
      const c = contenedorAviso('almacen');
      if (c) { c.innerHTML = '<div class="rec-aviso" role="status"><p>No se abrió el pendiente: seguiste con tu registro actual. El pendiente sigue guardado.</p></div>'; c.hidden = false; }
      return;
    }
    await refrescar();
    irAlPrimerFaltante(porClave(p.clave) || ultimo.todos.find(r => r.modulo === nombre && r.ref_local === p.ref));
  }

  /* ================================================================== acciones sobre los avisos */
  function conEstado(fn, textoOk) {
    try { fn(); mensaje = { tipo: 'ok', texto: textoOk }; }
    catch (e) { mensaje = { tipo: 'error', texto: 'No se pudo guardar tu preferencia (¿sin espacio en el celular?). El aviso seguirá visible. Tu registro no se modificó.' }; }
    refiltrar(); renderInicio();
  }
  async function alClick(ev) {
    const b = ev.target.closest('[data-rec]');
    if (!b) return;
    const acc = b.dataset.rec;
    const cont = b.closest('[data-clave]');
    const rec = cont ? porClave(cont.dataset.clave) : null;
    if (acc === 'abrir' && rec) { ev.preventDefault(); abrir(rec); }
    else if (acc === 'cancelar-registro' && rec && ['pendiente','en_curso'].includes(rec.estado)) {
      ev.preventDefault(); b.disabled = true;
      try {
        const ref = rec.estado === 'en_curso' ? null : rec.ref_local;
        const ok = rec.modulo === 'almacen' ? window.tutransCancelarPendienteAlmacen(ref, rec.registro_id) : await window.tutransCombustible.cancelarPendiente(ref, rec.registro_id);
        if(ok) { try { estado.eliminar(rec.clave); } catch(e) {} mensaje = {tipo:'ok',texto:'Registro cancelado y eliminado.'}; await refrescar(); renderInicio(); }
      } finally { b.disabled = false; }
    }
    else if (acc === 'posponer' && rec) { ev.preventDefault(); conEstado(() => estado.posponer(rec.clave), `Aviso pospuesto hasta las ${hora(new Date(Date.now() + R.HORAS_POSPONER_DEFECTO * 3600000).toISOString())}. Tu registro sigue guardado.`); }
    else if (acc === 'cerrar' && rec) { ev.preventDefault(); conEstado(() => estado.cerrar(rec.clave, rec.firma), 'Aviso cerrado. Tu registro sigue guardado y puedes retomarlo cuando quieras. Si sigue sin finalizar, te lo recordaremos como máximo mañana.'); }
    else if (acc === 'reactivar' && rec) { ev.preventDefault(); conEstado(() => estado.reactivar(rec.clave), 'El aviso volverá a mostrarse.'); }
    else if (acc === 'ver-todos') { verTodos = !verTodos; renderInicio(); }
    else if (acc === 'ver-ocultos') { verOcultos = !verOcultos; renderInicio(); }
    else if (acc === 'franja-ver') { cerrarFranja(); location.hash = '#inicio'; }
    else if (acc === 'franja-cerrar') cerrarFranja();
    else if (acc === 'aviso-cerrar') { const c = b.closest('.rec-aviso'); if (c && c.parentElement) { c.parentElement.hidden = true; c.parentElement.innerHTML = ''; } }
    else if (acc === 'aviso-seguir') { const a = b.closest('.rec-aviso'); irAlPrimerFaltante(porClave(a && a.dataset.clave)); }
  }
  document.addEventListener('click', alClick);

  /* ================================================================== eventos de los módulos */
  let temporizador = null;
  document.addEventListener('tutrans:actividad', ev => {
    const d = (ev && ev.detail) || {};
    if (!d.modulo) return;
    if (d.accion === 'eliminado') { try { ultimo.todos.filter(r=>r.modulo===d.modulo && ((d.refId && r.ref_local===d.refId)||(d.registroId && r.registro_id===d.registroId))).forEach(r=>estado.eliminar(r.clave)); } catch(e) {} }
    if (d.accion === 'finalizado' || d.accion === 'nuevo' || d.accion === 'eliminado') ocultarAvisos();
    clearTimeout(temporizador);
    temporizador = setTimeout(async () => {
      await refrescar();
      if (d.accion === 'guardado') {
        const rec = ultimo.todos.find(r => (d.registroId && r.registro_id === d.registroId) || (d.refId && r.ref_local === d.refId && r.modulo === d.modulo))
          || porRegistro((document.getElementById(d.modulo === 'combustible' ? 'cbRegistroId' : 'registroId') || {}).value);
        mostrarAvisoGuardado(d.modulo, rec);
      }
      if (vistaActual() === 'inicio') renderInicio();
    }, 250);
  });
  /* Al trabajar en el formulario, el aviso de guardado deja de ser válido: se oculta. */
  [['form', 'recAvisoAlmacen'], ['cbForm', 'recAvisoCombustible']].forEach(([formId, avisoId]) => {
    const f = $(formId);
    if (f) f.addEventListener('input', () => { const a = $(avisoId); if (a && !a.hidden) { a.hidden = true; a.innerHTML = ''; } });
  });

  /* ================================================================== entradas desde el router */
  async function alMostrarInicio() {
    cerrarFranja();
    await refrescar();
    renderInicio();
  }

  /* ================================================================== instalación en la página */
  function instalar() {
    if (!$('recFranja')) {
      const franja = document.createElement('div');
      franja.id = 'recFranja'; franja.className = 'rec-franja'; franja.setAttribute('role', 'status'); franja.hidden = true;
      const header = document.querySelector('header');
      if (header) header.insertAdjacentElement('afterend', franja);
    }
    if (!$('recInicio')) {
      const c = document.createElement('div'); c.id = 'recInicio'; c.className = 'rec-inicio';
      const ancla = $('tarjetaJornada') || document.querySelector('#vista-inicio .tt-modulos');
      if (ancla && ancla.parentNode) ancla.parentNode.insertBefore(c, ancla);
    }
    const hacerAviso = (id, despuesDe) => {
      if ($(id) || !despuesDe) return;
      const d = document.createElement('div'); d.id = id; d.className = 'rec-aviso-caja'; d.hidden = true;
      despuesDe.insertAdjacentElement('afterend', d);
    };
    const botonGuardar = $('saveDraft');
    hacerAviso('recAvisoAlmacen', botonGuardar ? (botonGuardar.closest('.actions') || botonGuardar.parentElement) : null);
    const cbGuardar = $('cbGuardar');
    hacerAviso('recAvisoCombustible', cbGuardar ? cbGuardar.parentElement : null);
  }

  /* Resumen al ingresar al sistema: una sola vez por sesión. Si se aterriza en el inicio, la tarjeta ya es el resumen. */
  async function iniciarSesion() {
    await esperarCombustible();
    await refrescar();
    if (vistaActual() === 'inicio') renderInicio();
    let yaMostrado = false;
    try { yaMostrado = sessionStorage.getItem(SESION) === '1'; sessionStorage.setItem(SESION, '1'); } catch (e) { /* sin acción */ }
    if (!yaMostrado && vistaActual() !== 'inicio') mostrarFranja();
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && vistaActual() === 'inicio') alMostrarInicio(); });

  instalar();
  R.ui = {
    refrescar, renderInicio, alMostrarInicio, alMostrarModulo, abrir, irAlPrimerFaltante,
    ultimo: () => ultimo, porRegistro, porClave, estado
  };
  iniciarSesion();
})();
