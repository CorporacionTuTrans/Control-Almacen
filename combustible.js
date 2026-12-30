/* TUTRANS · Fase 3 · Módulo Control de combustible.
 *
 * Es independiente del formulario de almacén: tiene su propio formulario, su propia cámara y su propio
 * almacenamiento. No lee ni escribe las claves de localStorage del almacén.
 *
 * LIMITACIÓN (visible también para el conductor en la pantalla):
 *   Todo se guarda SOLO en este celular, en IndexedDB del navegador (campos + fotografías).
 *   Todavía NO existe guardado en Supabase: un registro no se puede recuperar desde otro celular y
 *   se pierde si se borran los datos del navegador. "Completado" significa que se compartió por el menú
 *   del celular (WhatsApp); no significa que quedó guardado en un servidor.
 *   La centralización llega en una fase posterior.
 *
 * Dependencia de lectura: los listados de conductores y unidades se copian de los selectores
 * #nombre y #unidadAsignada, que mantiene directorios-supabase.js. Así no se duplican claves ni consultas.
 */
(() => {
  'use strict';

  const RAIZ = document.getElementById('cbRaiz');
  if (!RAIZ) return;

  const DB_NOMBRE = 'tutrans_combustible_v1';
  const STORE = 'registros';
  const ID_ACTUAL = '__actual__';
  const ID_ACTUAL_FOTOS = '__actual_fotos__';
  const RETENCION_COMPLETADOS_MS = 3 * 24 * 60 * 60 * 1000;
  const LADO_MAXIMO_FOTO = 1920;

  const FOTOS = [
    { id: 'km', titulo: 'Foto del tablero con el kilometraje', ayuda: 'Que se vea claramente el número del kilometraje.', error: 'Falta la foto del tablero con el kilometraje.', falta: 'foto del tablero' },
    { id: 'factura', titulo: 'Foto de la factura', ayuda: 'Que se lean el monto y la cantidad de combustible.', error: 'Falta la foto de la factura.', falta: 'foto de la factura' },
    { id: 'tanques', titulo: 'Fotos de los tanques abastecidos', ayuda: 'Toma una o varias fotografías donde se vean los tanques que se llenaron.', error: 'Falta la foto de los tanques abastecidos.', falta: 'foto de los tanques' }
  ];

  // Compatibilidad: los registros anteriores guardaban una sola imagen de tanques (Blob).
  const fotosDe = (fotos, id) => {
    const valor = fotos?.[id];
    return Array.isArray(valor) ? valor.filter(Boolean) : (valor ? [valor] : []);
  };
  const tieneFoto = (fotos, id) => fotosDe(fotos, id).length > 0;
  const totalFotos = fotos => FOTOS.reduce((n, f) => n + fotosDe(fotos, f.id).length, 0);
  function prepararArchivos(fotos, stamp) {
    return FOTOS.flatMap(f => fotosDe(fotos, f.id).map((blob, i) => ({
      archivo: new File([blob], `tutrans-combustible-${f.id}${f.id === 'tanques' ? '-' + (i + 1) : ''}-${stamp}.jpg`, { type: 'image/jpeg' }),
      etiqueta: f.id === 'tanques' ? `foto de los tanques ${i + 1}` : f.falta
    })));
  }

  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const fechaLarga = f => { if (!f) return ''; const [y, m, d] = f.split('-'); return `${d}/${m}/${y}`; };
  const escapar = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uuid = () => (window.tutransJornada ? window.tutransJornada.uuid()
    : (crypto.randomUUID ? crypto.randomUUID() : 'cb-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)));
  const idNuevo = uuid;   /* los pendientes nuevos usan UUID; los anteriores conservan su id 'cb-…' */
  const emitir = (accion, extra) => { try { document.dispatchEvent(new CustomEvent('tutrans:actividad', { detail: { modulo: 'combustible', accion, ...(extra || {}) } })); } catch (e) { /* sin acción */ } };

  /* ---------------------------------------------------------------- estado */
  let db = null;
  const estado = {
    fotos: { km: null, factura: null, tanques: null },
    versiones: { km: 0, factura: 0, tanques: 0 },
    urls: {},
    editandoId: null,
    sucio: false,
    ultimoCompletadoId: null
  };
  let flujo = null, destinoCamara = null, indiceCamara = null, tokenCamara = 0, temporizadorAuto = null, temporizadorToast = null;
  let urlsFallback = [];
  let cancelando = false;

  /* ---------------------------------------------------------------- IndexedDB */
  function abrirDB() {
    return new Promise(resolve => {
      if (!window.indexedDB) return resolve(null);
      try {
        const r = indexedDB.open(DB_NOMBRE, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(null);
        r.onblocked = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }
  function transaccion(modo, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, modo);
      let resultado;
      const almacen = t.objectStore(STORE);
      const r = fn(almacen);
      if (r) r.onsuccess = () => { resultado = r.result; };
      t.oncomplete = () => resolve(resultado);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transacción cancelada'));
    });
  }
  const dbPut = rec => transaccion('readwrite', s => s.put(rec));
  const dbGet = id => transaccion('readonly', s => s.get(id));
  const dbDel = id => transaccion('readwrite', s => s.delete(id));
  const dbTodos = () => transaccion('readonly', s => s.getAll());

  /* ---------------------------------------------------------------- plantilla */
  function bloqueFoto(f) {
    return `<div class="cb-foto" data-foto="${f.id}">
      <div class="cb-foto-cab"><span class="cb-foto-titulo">${f.titulo}</span><span class="cb-foto-estado" data-estado>Opcional</span></div>
      <p class="small">${f.ayuda}</p>
      <div class="cb-camara-slot"></div>
      <div class="cb-galeria" data-galeria></div>
      <p class="cb-foto-aviso" data-foto-aviso role="status" hidden></p>
      <button type="button" class="secondary cb-btn-foto" data-tomar="${f.id}">📷 Tomar fotografía</button>
    </div>`;
  }

  function montar() {
    RAIZ.innerHTML = `
      <div class="cb-aviso" role="note"><strong>Se guarda solo en este celular.</strong> Por ahora no se envía al servidor de TUTRANS ni se puede abrir desde otro celular. Para entregarlo, compártelo por WhatsApp.</div>
      <div class="cb-alerta" id="cbAvisoDb" role="alert" hidden></div>

      <section class="panel cb-panel" id="cbPendientesPanel" hidden aria-labelledby="cbPendTitulo">
        <h2 id="cbPendTitulo">Registros pendientes</h2>
        <p class="hint">Continúa donde lo dejaste. Estos pendientes están solo en este celular.</p>
        <ul class="cb-lista" id="cbPendientes"></ul>
      </section>

      <section class="panel cb-panel" id="cbFormPanel" aria-labelledby="combTitulo">
        <div class="cb-cabecera"><h2 id="combTitulo">Registro de combustible</h2><button type="button" class="cb-enlace" id="cbNuevo">Nuevo registro</button></div>
        <p class="cb-estado-edicion" id="cbEditando" hidden></p>
        <p class="cb-recuperado" id="cbRecuperado" role="status" hidden></p>
        <form id="cbForm" novalidate autocomplete="off">
          <input type="hidden" id="cbRegistroId">
          <div class="cb-jornada" id="cbJornada"></div>
          <div class="section">Datos del abastecimiento</div>
          <div class="field"><label for="cbNombre">Conductor *</label><select id="cbNombre" required><option value="">Seleccionar conductor</option></select></div>
          <div class="field"><label for="cbUnidad">Unidad y placa *</label><select id="cbUnidad" required><option value="">Seleccionar unidad</option></select></div>
          <div class="field"><label for="cbFecha">Fecha *</label><input type="date" id="cbFecha" required></div>
          <div class="field"><label for="cbHora">Hora de abastecimiento *</label><div class="time-row"><input type="time" id="cbHora" required><button class="now" type="button" id="cbAhora">◷ Hora actual</button></div></div>
          <div class="field"><label for="cbKm">Kilometraje actual (km) *</label><input id="cbKm" type="number" min="0" max="99999999" step="1" inputmode="numeric" required placeholder="Ej. 125480"></div>
          <div class="field"><label for="cbCantidad">Cantidad de combustible abastecido *</label><div class="time-row"><input id="cbCantidad" type="number" min="0.01" max="5000" step="0.01" inputmode="decimal" required placeholder="Ej. 45.5"><select id="cbMedida" class="cb-medida" aria-label="Unidad de medida"><option value="galones">Galones</option><option value="litros">Litros</option></select></div></div>
          <div class="field"><label for="cbObs">Observaciones</label><textarea id="cbObs" rows="3" maxlength="300" placeholder="Opcional"></textarea></div>

          <div class="section">Fotografías (opcionales)</div>
          <p class="small">Puedes finalizar sin fotografías o adjuntar las que necesites. Se toman con la cámara de esta página.</p>
          ${FOTOS.map(bloqueFoto).join('')}
          <div class="km-box cb-camara" id="cbCamaraPanel" hidden>
            <label>Cámara integrada</label>
            <p class="small" id="cbCamaraEstado" aria-live="polite"></p>
            <video id="cbCamaraVideo" autoplay muted playsinline></video>
            <div class="actions"><button type="button" class="primary" id="cbCapturar">📸 Capturar foto</button><button type="button" class="secondary" id="cbCerrarCamara">Cancelar</button></div>
          </div>

          <div class="cb-errores" id="cbErrores" role="alert" hidden></div>
          <div class="actions">
            <button class="primary" type="submit" id="cbFinalizar">Compartir por WhatsApp y finalizar</button>
            <button class="secondary" type="button" id="cbGuardar">Guardar como pendiente</button>
            <button type="button" class="secondary cb-peligro" id="cbCancelar">Cancelar registro pendiente</button>
          </div>
          <div class="cb-toast" id="cbToast" role="status" aria-live="polite"></div>
        </form>
      </section>

      <section class="panel cb-panel" id="cbFallback" hidden aria-labelledby="cbFallbackTitulo">
        <h2 id="cbFallbackTitulo">Falta un paso para completar</h2>
        <p class="hint" id="cbFbAviso">Completa el envío en WhatsApp y confírmalo aquí.</p>
        <ol class="cb-pasos">
          <li>Abre WhatsApp con el texto. <button type="button" class="secondary" id="cbFbWhatsapp">Abrir WhatsApp</button></li>
          <li id="cbFbPasoFotos">Guarda y envía todas las fotos al mismo grupo. <div class="cb-descargas" id="cbFbDescargas"></div></li>
          <li>Cuando todo esté enviado, márcalo. <button type="button" class="primary" id="cbFbListo">Ya envié el texto y todas las fotos</button></li>
        </ol>
        <button type="button" class="cb-enlace" id="cbFbVolver">Volver al formulario</button>
      </section>

      <section class="panel cb-panel cb-completado" id="cbCompletado" hidden role="status" aria-labelledby="cbCompTitulo">
        <div class="cb-check" aria-hidden="true">✓</div>
        <h2 id="cbCompTitulo">Registro de combustible completado</h2>
        <p class="hint">Verifica que el grupo de WhatsApp haya recibido el texto y, si las adjuntaste, las fotografías.</p>
        <dl class="cb-resumen" id="cbResumen"></dl>
        <p class="small">Todavía no hay guardado en el servidor de TUTRANS. Si necesitas corregirlo en los próximos 3 días, puedes reabrir este registro desde aquí.</p>
        <div class="actions">
          <button type="button" class="primary" id="cbOtro">Registrar otro abastecimiento</button>
          <a class="secondary cb-boton-enlace" href="#almacen">Ir a Control de almacén</a>
          <a class="secondary cb-boton-enlace" href="#inicio">Volver al inicio</a>
          <button type="button" class="cb-enlace" id="cbReabrir">Reabrir este registro</button>
        </div>
      </section>`;
  }

  /* ---------------------------------------------------------------- listas (copiadas de almacén) */
  function copiarOpciones(origenId, destino, textoVacio, textoSinDatos) {
    const origen = $(origenId);
    if (!origen || !destino) return;
    const opciones = [...origen.options].filter(o => o.value).map(o => [o.value, o.textContent]);
    const firma = JSON.stringify(opciones);
    if (destino.dataset.firma === firma) return;
    destino.dataset.firma = firma;
    const actual = destino.value;
    const textoActual = destino.selectedOptions[0] ? destino.selectedOptions[0].textContent : actual;
    destino.innerHTML = '';
    destino.add(new Option(opciones.length ? textoVacio : textoSinDatos, ''));
    opciones.forEach(([v, t]) => destino.add(new Option(t, v)));
    if (actual) fijarSelect(destino, actual, textoActual);
  }
  function fijarSelect(sel, valor, texto) {
    if (!valor) { sel.value = ''; return; }
    if (![...sel.options].some(o => o.value === valor)) sel.add(new Option(texto || valor, valor));
    sel.value = valor;
  }
  function sincronizarListas() {
    copiarOpciones('nombre', $('cbNombre'), 'Seleccionar conductor', 'Sin conductores: conéctate para actualizar');
    copiarOpciones('unidadAsignada', $('cbUnidad'), 'Seleccionar unidad', 'Sin unidades: conéctate para actualizar');
  }
  function observarListas() {
    ['nombre', 'unidadAsignada'].forEach(id => {
      const el = $(id);
      if (el) new MutationObserver(sincronizarListas).observe(el, { childList: true });
    });
  }

  /* ---------------------------------------------------------------- datos del formulario */
  function leerDatos() {
    const u = $('cbUnidad');
    return {
      nombre: $('cbNombre').value.trim(),
      unidad: u.value,
      unidadTexto: u.selectedOptions[0] && u.value ? u.selectedOptions[0].textContent : '',
      fecha: $('cbFecha').value,
      hora: $('cbHora').value,
      km: $('cbKm').value.trim(),
      cantidad: $('cbCantidad').value.trim(),
      medida: $('cbMedida').value,
      obs: $('cbObs').value.trim(),
      registroId: $('cbRegistroId').value
    };
  }
  function escribirDatos(d) {
    fijarSelect($('cbNombre'), d.nombre || '', d.nombre);
    fijarSelect($('cbUnidad'), d.unidad || '', d.unidadTexto);
    $('cbFecha').value = d.fecha || hoy();
    $('cbHora').value = d.hora || '';
    $('cbKm').value = d.km || '';
    $('cbCantidad').value = d.cantidad || '';
    $('cbMedida').value = d.medida || 'galones';
    $('cbObs').value = d.obs || '';
    $('cbRegistroId').value = d.registroId || '';
  }
  function hayContenido() {
    const d = leerDatos();
    return !!(d.nombre || d.unidad || d.hora || d.km || d.cantidad || d.obs || totalFotos(estado.fotos) > 0);
  }

  function faltantes(d, fotos) {
    const r = [];
    if (!d.nombre) r.push({ campo: 'cbNombre', error: 'Selecciona el conductor.', falta: 'conductor' });
    if (!d.unidad) r.push({ campo: 'cbUnidad', error: 'Selecciona la unidad y placa.', falta: 'unidad y placa' });
    if (!d.fecha) r.push({ campo: 'cbFecha', error: 'Indica la fecha.', falta: 'fecha' });
    if (!d.hora) r.push({ campo: 'cbHora', error: 'Indica la hora de abastecimiento.', falta: 'hora' });
    if (!/^\d{1,8}$/.test(d.km)) r.push({ campo: 'cbKm', error: 'Escribe el kilometraje actual (solo números enteros).', falta: 'kilometraje' });
    const cant = Number(d.cantidad);
    if (!d.cantidad || !(cant > 0) || cant > 5000) r.push({ campo: 'cbCantidad', error: 'Escribe la cantidad abastecida (mayor que 0).', falta: 'cantidad de combustible' });
    // Las evidencias fotográficas son opcionales; solo los datos son obligatorios.
    return r;
  }

  function mensaje(d) {
    const [tipo] = (d.unidad || '').split('|');
    const placa = (d.unidad || '').split('|')[1] || '';
    const lineaJ = window.tutransJornada ? window.tutransJornada.lineaMensaje(d.registroId) : '';
    const adjuntas = FOTOS.filter(f => tieneFoto(estado.fotos, f.id)).map(f => f.id === 'tanques' ? `Fotos de los tanques (${fotosDe(estado.fotos, f.id).length})` : f.titulo.replace(/ con el kilometraje$/, ''));
    return `⛽ *CONTROL DE COMBUSTIBLE*\n\n${lineaJ}👤 *Conductor:* ${d.nombre}\n🚛 *Unidad:* ${tipo === 'CAMION' ? 'Camión' : 'Tracto'}\n🔖 *Placa:* ${placa}\n📅 *Fecha:* ${fechaLarga(d.fecha)}\n🕒 *Hora de abastecimiento:* ${d.hora}\n🛣️ *Kilometraje:* ${d.km} km\n⛽ *Combustible abastecido:* ${Number(d.cantidad)} ${d.medida}\n${d.obs ? `📝 *Observaciones:* ${d.obs}\n` : ''}\n📷 *Evidencias:* ${adjuntas.length ? adjuntas.join(' · ') : 'Sin fotografías adjuntas'}`;
  }

  function resumenDe(d, fotos) {
    const [tipoU, placa] = (d.unidad || '').split('|');
    return { tipo: 'COMBUSTIBLE', conductor: d.nombre || '', unidad_tipo: tipoU === 'CAMION' ? 'CAMION' : (tipoU ? 'TRACTO' : ''), placa: placa || '',
             fecha: d.fecha || '', hora: d.hora || '',
             detalle: [d.cantidad ? Number(d.cantidad) + ' ' + d.medida : '', d.km ? d.km + ' km' : ''].filter(Boolean).join(' · '),
             faltan: faltantes(d, fotos || {}).map(x => x.falta) };
  }
  function asegurarRegistroId(refId) {
    const T = window.tutransJornada, campo = $('cbRegistroId');
    if (T && T.esUUID(campo.value)) return;
    let id = null;
    if (refId && T) { const a = T.actividadPorRef('combustible', refId); if (a) id = a.id; if (!id && T.esUUID(refId)) id = refId; }
    campo.value = id || uuid();
  }
  function etiquetaJornada(r) {
    const T = window.tutransJornada;
    if (!T) return '';
    try {
      let id = r.data && r.data.registroId;
      if (!id || !T.esUUID(id)) { const a = T.actividadPorRef('combustible', r.id); id = a && a.id; }
      const v = id ? T.vinculoVigenteDe(id) : null;
      return v && v.jornada ? `<span class="cb-jornada-etiqueta">Jornada ${escapar(v.jornada.codigo)}</span>` : '<span class="cb-jornada-etiqueta cb-sin">Sin jornada</span>';
    } catch (e) { return ''; }
  }

  /* ---------------------------------------------------------------- mensajes en pantalla */
  function toast(texto) {
    const t = $('cbToast');
    t.textContent = texto;
    clearTimeout(temporizadorToast);
    temporizadorToast = setTimeout(() => { t.textContent = ''; }, 7000);
  }
  function mostrarErrores(lista) {
    const caja = $('cbErrores');
    RAIZ.querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
    RAIZ.querySelectorAll('.cb-foto--falta').forEach(e => e.classList.remove('cb-foto--falta'));
    if (!lista.length) { caja.hidden = true; caja.innerHTML = ''; return; }
    caja.innerHTML = '<strong>Para finalizar, completa:</strong><ul>' + lista.map(i => `<li>${escapar(i.error)}</li>`).join('') + '</ul>';
    caja.hidden = false;
    lista.forEach(i => {
      if (i.campo) $(i.campo).setAttribute('aria-invalid', 'true');
      if (i.foto) RAIZ.querySelector(`[data-foto="${i.foto}"]`).classList.add('cb-foto--falta');
    });
  }
  function mostrarSeccion(cual) {
    $('cbFormPanel').hidden = cual !== 'form';
    $('cbPendientesPanel').hidden = cual !== 'form' || !$('cbPendientes').children.length;
    $('cbFallback').hidden = cual !== 'fallback';
    $('cbCompletado').hidden = cual !== 'completado';
    if (cual !== 'fallback') liberarFallback();
    window.scrollTo(0, 0);
  }

  /* ---------------------------------------------------------------- fotografías */
  function mostrarFoto(id) {
    const bloque = RAIZ.querySelector(`[data-foto="${id}"]`);
    const galeria = bloque.querySelector('[data-galeria]');
    (estado.urls[id] || []).forEach(url => URL.revokeObjectURL(url));
    const lista = fotosDe(estado.fotos, id);
    estado.urls[id] = lista.map(blob => URL.createObjectURL(blob));
    const titulo = FOTOS.find(f => f.id === id).titulo;
    galeria.innerHTML = lista.map((blob, i) => {
      const nombre = id === 'tanques' ? `Tanques · foto ${i + 1}` : titulo;
      return `<div class="cb-foto-item">
        <img class="photo-preview cb-vista" src="${estado.urls[id][i]}" alt="${escapar(nombre)}">
        <div class="cb-foto-acciones">
          <button type="button" class="secondary" data-repetir="${id}" data-indice="${i}" aria-label="Repetir ${escapar(nombre)}">🔁 Repetir fotografía</button>
          <button type="button" class="secondary cb-peligro" data-eliminar-foto="${id}" data-indice="${i}" aria-label="Eliminar ${escapar(nombre)}">Eliminar foto</button>
        </div>
        <div class="cb-confirmar-foto" data-confirmacion-foto hidden>
          <p>¿Eliminar esta foto? Las demás se conservarán.</p>
          <div class="cb-foto-acciones">
            <button type="button" class="secondary cb-peligro" data-confirmar-eliminar="${id}" data-indice="${i}">Sí, eliminar foto</button>
            <button type="button" class="secondary" data-cancelar-eliminar>Cancelar</button>
          </div>
        </div>
      </div>`;
    }).join('');
    bloque.classList.toggle('cb-foto--lista', lista.length > 0);
    bloque.classList.remove('cb-foto--falta');
    bloque.querySelector('[data-estado]').textContent = lista.length ? (id === 'tanques' ? `${lista.length} ${lista.length === 1 ? 'foto' : 'fotos'} ✓` : 'Lista ✓') : 'Opcional';
    const aviso = bloque.querySelector('[data-foto-aviso]');
    aviso.hidden = true;
    aviso.textContent = '';
    const btn = bloque.querySelector('[data-tomar]');
    btn.hidden = id !== 'tanques' && lista.length > 0;
    btn.textContent = lista.length ? '＋ Agregar otra foto' : '📷 Tomar fotografía';
  }
  function actualizarFotos(id, lista, guardarEnPendiente = false) {
    estado.fotos[id] = id === 'tanques' ? (lista.length ? lista : null) : (lista[0] || null);
    estado.versiones[id]++;
    estado.sucio = true;
    mostrarFoto(id);
    mostrarErrores([]);
    // Guardar cada cambio de evidencia aunque el usuario edite otro campo inmediatamente.
    clearTimeout(temporizadorAuto);
    return guardarActual(true, guardarEnPendiente ? id : null);
  }
  async function eliminarFoto(id, indice) {
    const lista = fotosDe(estado.fotos, id);
    if (!Number.isInteger(indice) || !lista[indice]) return;
    const registro = $('cbRegistroId').value;
    cerrarCamara(); // invalida inmediatamente cualquier captura en curso
    const guardada = await actualizarFotos(id, lista.filter((_, i) => i !== indice), true);
    if ($('cbRegistroId').value !== registro) return;
    const aviso = RAIZ.querySelector(`[data-foto="${id}"] [data-foto-aviso]`);
    aviso.textContent = guardada ? 'Fotografía eliminada.' : 'Fotografía eliminada del formulario. No se pudo guardar el cambio localmente.';
    aviso.hidden = false;
  }
  const mostrarTodasLasFotos = () => FOTOS.forEach(f => mostrarFoto(f.id));

  async function cerrarCamara() {
    tokenCamara++;
    if (flujo) { flujo.getTracks().forEach(t => t.stop()); flujo = null; }
    const v = $('cbCamaraVideo');
    if (v) { v.pause(); v.srcObject = null; }
    const p = $('cbCamaraPanel');
    if (p) p.hidden = true;
    destinoCamara = null; indiceCamara = null;
  }
  async function abrirCamara(id, indice = null) {
    await cerrarCamara();
    const mi = tokenCamara;
    destinoCamara = id; indiceCamara = indice;
    const panel = $('cbCamaraPanel'), estadoTxt = $('cbCamaraEstado');
    RAIZ.querySelector(`[data-foto="${id}"] .cb-camara-slot`).appendChild(panel);
    panel.hidden = false;
    panel.scrollIntoView({ block: 'center', behavior: 'smooth' });
    estadoTxt.textContent = 'Solicitando permiso para la cámara...';
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Error('Navegador incompatible');
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (mi !== tokenCamara) { s.getTracks().forEach(t => t.stop()); return; }
      flujo = s;
      const v = $('cbCamaraVideo');
      v.srcObject = s;
      await v.play();
      estadoTxt.textContent = 'Enfoca y pulsa Capturar foto.';
    } catch (e) {
      if (mi === tokenCamara) estadoTxt.textContent = 'No se pudo abrir la cámara. Revisa el permiso de cámara del navegador y vuelve a intentarlo.';
    }
  }
  async function capturarFoto() {
    const v = $('cbCamaraVideo');
    const id = destinoCamara, indice = indiceCamara, token = tokenCamara;
    if (!id || !flujo || !v.videoWidth) { $('cbCamaraEstado').textContent = 'La cámara aún no está lista. Espera un segundo e inténtalo otra vez.'; return; }
    const escala = Math.min(1, LADO_MAXIMO_FOTO / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * escala); c.height = Math.round(v.videoHeight * escala);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    if (token !== tokenCamara) return; // cámara cancelada o reemplazada durante la captura
    if (!blob) { $('cbCamaraEstado').textContent = 'No se pudo capturar la imagen. Inténtalo de nuevo.'; return; }
    const lista = fotosDe(estado.fotos, id);
    if (id !== 'tanques') lista.splice(0, lista.length, blob);
    else if (indice !== null && lista[indice]) lista[indice] = blob;
    else lista.push(blob);
    await cerrarCamara();
    await actualizarFotos(id, lista);
    toast(id === 'tanques' ? `Foto guardada. ${lista.length} ${lista.length === 1 ? 'fotografía' : 'fotografías'} de los tanques.` : 'Fotografía guardada. Puedes repetirla o eliminarla.');
  }

  /* ---------------------------------------------------------------- autoguardado local (en curso) */
  function autoguardar(conFotos) {
    estado.sucio = true;
    clearTimeout(temporizadorAuto);
    temporizadorAuto = setTimeout(() => guardarActual(conFotos), conFotos ? 0 : 350);
  }
  async function guardarActual(conFotos, evidenciaPendiente = null) {
    if (!db || cancelando || (!conFotos && !estado.editandoId && !hayContenido())) return false;
    try {
      const actual = { id: ID_ACTUAL, data: leerDatos(), editandoId: estado.editandoId, sucio: estado.sucio, actualizado: Date.now() };
      const fotos = { id: ID_ACTUAL_FOTOS, fotos: { ...estado.fotos } };
      await transaccion('readwrite', store => {
        store.put(actual);
        if (conFotos) store.put(fotos);
        // Una eliminación explícita también se guarda en el pendiente editado.
        // No se alteran otros datos, otras categorías ni registros ya completados.
        if (evidenciaPendiente && actual.editandoId) {
          const peticion = store.get(actual.editandoId);
          peticion.onsuccess = () => {
            const pendiente = peticion.result;
            if (!pendiente || pendiente.estado !== 'pendiente') return;
            if (pendiente.data?.registroId && pendiente.data.registroId !== actual.data.registroId) return;
            store.put({ ...pendiente, fotos: { ...pendiente.fotos, [evidenciaPendiente]: fotos.fotos[evidenciaPendiente] }, actualizado: Date.now() });
          };
        }
      });
      return true;
    } catch (e) { avisoDb('No se pudo guardar el respaldo automático (¿sin espacio en el celular?). Guarda el registro como pendiente o complétalo cuanto antes.'); return false; }
  }
  async function borrarActual() {
    clearTimeout(temporizadorAuto);
    if (!db) return;
    try { await dbDel(ID_ACTUAL); await dbDel(ID_ACTUAL_FOTOS); } catch (e) { /* sin acción */ }
  }
  function avisoDb(texto) {
    const a = $('cbAvisoDb');
    a.textContent = texto; a.hidden = false;
  }

  /* ---------------------------------------------------------------- formulario: reinicio y carga */
  function limpiarFormulario() {
    estado.fotos = { km: null, factura: null, tanques: null };
    estado.editandoId = null; estado.sucio = false;
    escribirDatos({});
    $('cbRegistroId').value = uuid();
    mostrarTodasLasFotos();
    mostrarErrores([]);
    $('cbRecuperado').hidden = true;
    actualizarEncabezadoEdicion();
  }
  function actualizarEncabezadoEdicion() {
    const e = $('cbEditando');
    e.hidden = !estado.editandoId;
    e.textContent = estado.editandoId ? 'Estás editando un registro pendiente. Pulsa Guardar como pendiente para actualizarlo.' : '';
    $('combTitulo').textContent = estado.editandoId ? 'Editar pendiente' : 'Registro de combustible';
  }
  function cargarRegistro(rec, { editando }) {
    cerrarCamara();
    estado.fotos = { km: rec.fotos?.km || null, factura: rec.fotos?.factura || null, tanques: rec.fotos?.tanques || null };
    estado.editandoId = editando ? rec.id : null;
    estado.sucio = false;
    escribirDatos(rec.data);
    asegurarRegistroId(rec.id);
    mostrarTodasLasFotos();
    mostrarErrores([]);
    $('cbRecuperado').hidden = true;
    actualizarEncabezadoEdicion();
    guardarActual(true);
    emitir('abierto', { refId: rec.id || null, registroId: $('cbRegistroId').value });
  }

  async function restaurarActual() {
    if (!db) return;
    try {
      const a = await dbGet(ID_ACTUAL);
      if (!a) return;
      if (a.editandoId && (!(await dbGet(a.editandoId)) || (await dbGet(a.editandoId))?.estado === 'descartado')) { await borrarActual(); return; }
      const f = (await dbGet(ID_ACTUAL_FOTOS)) || { fotos: {} };
      const rec = { id: a.editandoId, data: a.data, fotos: f.fotos };
      const hay = a.data && (a.data.nombre || a.data.unidad || a.data.hora || a.data.km || a.data.cantidad || a.data.obs || totalFotos(f.fotos) > 0);
      if (!hay) { if (a.data && a.data.registroId) $('cbRegistroId').value = a.data.registroId; return; }
      cargarRegistro(rec, { editando: false });
      estado.editandoId = a.editandoId || null;
      estado.sucio = !!a.sucio;
      actualizarEncabezadoEdicion();
      const n = totalFotos(estado.fotos);
      $('cbRecuperado').textContent = `Recuperamos el registro que tenías en curso${n ? ', con ' + n + (n === 1 ? ' fotografía' : ' fotografías') : ''}.`;
      $('cbRecuperado').hidden = false;
    } catch (e) { /* sin respaldo previo */ }
  }

  /* ---------------------------------------------------------------- pendientes */
  async function listaPendientes() {
    if (!db) return [];
    try { return (await dbTodos()).filter(r => r.estado === 'pendiente').sort((a, b) => b.actualizado - a.actualizado); }
    catch (e) { return []; }
  }
  async function refrescarPendientes() {
    const lista = await listaPendientes();
    const ul = $('cbPendientes');
    ul.innerHTML = lista.map(r => {
      const falt = faltantes(r.data, r.fotos).map(x => x.falta);
      const placa = (r.data.unidad || '').split('|')[1] || 'sin placa';
      const hora = new Date(r.actualizado).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return `<li class="cb-item${r.id === estado.editandoId ? ' cb-item--activo' : ''}">
        <div class="cb-item-texto"><strong>${escapar(r.data.nombre || 'Sin conductor')} · ${escapar(placa)}</strong>
        <span>${escapar(fechaLarga(r.data.fecha))} · guardado ${escapar(hora)}</span>
        <span class="${falt.length ? 'cb-faltan' : 'cb-completo'}">${falt.length ? 'Faltan: ' + escapar(falt.join(', ')) : 'Datos completos: solo falta finalizar'}</span>
        ${etiquetaJornada(r)}</div>
        <div class="cb-item-acciones"><button type="button" class="secondary" data-continuar="${escapar(r.id)}">Continuar</button><button type="button" class="cb-enlace cb-peligro" data-borrar="${escapar(r.id)}">Cancelar registro</button></div></li>`;
    }).join('');
    $('cbPendientesPanel').hidden = !lista.length || !$('cbFormPanel') || $('cbFormPanel').hidden;
  }
  async function contarPendientes() { return (await listaPendientes()).length; }

  function exigirJornadaCombustible() {
    const ui = window.tutransJornada?.ui;
    if (!ui?.exigirJornadaAbierta) { toast('No se pudo verificar la jornada. Recarga la página e inténtalo nuevamente.'); return false; }
    if (ui.exigirJornadaAbierta('combustible')) return true;
    mostrarSeccion('form');
    ui.exigirJornadaAbierta('combustible');
    return false;
  }

  async function guardarPendiente() {
    if (!exigirJornadaCombustible()) return;
    const d = leerDatos();
    if (!d.nombre) { toast('Selecciona el conductor antes de guardar.'); $('cbNombre').focus(); return; }
    if (!db) { toast('Este navegador no permite guardar pendientes con fotografías. Completa y comparte el registro ahora.'); return; }
    const id = estado.editandoId || d.registroId || idNuevo();
    const rec = { id, estado: 'pendiente', data: d, fotos: { ...estado.fotos }, actualizado: Date.now() };
    try {
      if ((estado.editandoId && !(await dbGet(id))) || (await dbGet(id))?.estado === 'descartado') { toast('Este registro ya fue cancelado. Inicia uno nuevo.'); return; }
      if (!exigirJornadaCombustible()) return;
      await dbPut(rec);
    } catch (e) { toast('No se pudo guardar. Revisa el espacio disponible del celular.'); return; }
    estado.editandoId = id; estado.sucio = false;
    actualizarEncabezadoEdicion();
    await guardarActual(true);
    await refrescarPendientes();
    const n = totalFotos(estado.fotos);
    emitir('guardado', { refId: id, registroId: d.registroId, resumen: resumenDe(d, estado.fotos) });
    toast(`Pendiente guardado solo en este celular, con ${n} ${n === 1 ? 'fotografía' : 'fotografías'}.`);
  }
  async function continuarPendiente(id) {
    if (estado.sucio && hayContenido() && estado.editandoId !== id &&
        !confirm('Tienes un registro en curso que no guardaste. ¿Reemplazarlo por el pendiente seleccionado?')) return;
    try {
      const rec = await dbGet(id);
      if (!rec || rec.estado !== 'pendiente') { toast('No se encontró ese pendiente.'); await refrescarPendientes(); return; }
      cargarRegistro(rec, { editando: true });
      await refrescarPendientes();
      window.scrollTo(0, 0);
      toast('Pendiente recuperado. Completa lo que falta.');
    } catch (e) { toast('No se pudo abrir el pendiente.'); }
  }
  async function eliminarPendiente(id = null, registroEsperado = null) {
    if (cancelando) return false;
    const esActual = id === null || id === ID_ACTUAL;
    if (esActual && registroEsperado && $('cbRegistroId').value !== registroEsperado) { toast('El formulario cambió. Actualiza los recordatorios.'); return false; }
    if (esActual) id = estado.editandoId;
    const activo = esActual || estado.editandoId === id;
    if (!confirm('¿Cancelar este registro? Se eliminarán definitivamente sus datos y fotografías y volverás al inicio.')) return false;
    cancelando = true;
    let registroId = activo ? $('cbRegistroId').value : null;
    try {
      if (id) {
        const rec = await dbGet(id);
        if (!rec || rec.estado !== 'pendiente') { toast('No se puede cancelar un registro ya finalizado o inexistente.'); return false; }
        if (!activo) registroId = rec.data && rec.data.registroId;
      }
      if (activo) clearTimeout(temporizadorAuto);
      if (db) await transaccion('readwrite', s => {
        if (id) s.delete(id);
        if (activo) { s.delete(ID_ACTUAL); s.delete(ID_ACTUAL_FOTOS); }
      });
    } catch (e) { toast('No se pudo cancelar. El registro sigue pendiente.'); return false; }
    finally { cancelando = false; }
    if (activo) {
      cancelando = true;
      try { await cerrarCamara(); limpiarFormulario(); liberarFallback(); mostrarSeccion('form'); }
      finally { cancelando = false; }
    }
    emitir('eliminado', { refId: id, registroId });
    if (window.tutransIrA) window.tutransIrA('inicio', { reemplazar: true }); else location.replace('#inicio');
    await refrescarPendientes();
    return true;
  }

  async function nuevoRegistro() {
    if (estado.sucio && hayContenido() &&
        !confirm('¿Iniciar un nuevo registro? Se borrarán los datos de este formulario, pero se conservarán los registros pendientes ya guardados.')) return;
    await cerrarCamara();
    emitir('nuevo', { registroId: $('cbRegistroId').value });
    limpiarFormulario();
    await borrarActual();
    await refrescarPendientes();
    mostrarSeccion('form');
    window.tutransJornada?.ui?.alMostrarModulo('combustible');
  }

  /* ---------------------------------------------------------------- finalizar */
  async function purgarCompletados() {
    if (!db) return;
    try {
      const limite = Date.now() - RETENCION_COMPLETADOS_MS;
      for (const r of await dbTodos()) if (r.estado === 'descartado' || (r.estado === 'completado' && (r.completadoEn || 0) < limite)) await dbDel(r.id);
    } catch (e) { /* sin acción */ }
  }

  async function completar() {
    const d = leerDatos();
    const id = estado.editandoId || d.registroId || idNuevo();
    if (db) {
      try { await dbPut({ id, estado: 'completado', data: d, fotos: { ...estado.fotos }, actualizado: Date.now(), completadoEn: Date.now() }); }
      catch (e) { /* si no se pudo conservar la copia, igual se muestra la confirmación del envío */ }
    }
    estado.ultimoCompletadoId = db ? id : null;
    emitir('finalizado', { refId: db ? id : null, registroId: d.registroId, resumen: resumenDe(d, estado.fotos) });
    const [tipo, placa] = (d.unidad || '').split('|');
    $('cbResumen').innerHTML = [
      ['Conductor', d.nombre], ['Unidad', (tipo === 'CAMION' ? 'Camión' : 'Tracto') + ' · ' + (placa || '')], ['Fecha y hora', fechaLarga(d.fecha) + ' · ' + d.hora],
      ['Kilometraje', d.km + ' km'], ['Combustible', Number(d.cantidad) + ' ' + d.medida], ['Fotografías', String(totalFotos(estado.fotos))]
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${escapar(v)}</dd></div>`).join('');
    $('cbReabrir').hidden = !estado.ultimoCompletadoId;
    limpiarFormulario();
    await borrarActual();
    await refrescarPendientes();
    mostrarSeccion('completado');
  }

  function liberarFallback() { urlsFallback.forEach(u => URL.revokeObjectURL(u)); urlsFallback = []; $('cbFbDescargas').innerHTML = ''; }

  async function finalizar(ev) {
    ev.preventDefault();
    if (db && estado.editandoId && !(await dbGet(estado.editandoId))) { toast('El pendiente ya no está disponible. Inicia un nuevo registro.'); return; }
    if (!exigirJornadaCombustible()) return;
    const d = leerDatos();
    const faltan = faltantes(d, estado.fotos);
    mostrarErrores(faltan);
    if (faltan.length) {
      const p = faltan[0];
      const el = p.campo ? $(p.campo) : RAIZ.querySelector(`[data-foto="${p.foto}"]`);
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (p.campo) el.focus({ preventScroll: true });
      return;
    }
    cerrarCamara();
    const boton = $('cbFinalizar');
    boton.disabled = true;
    try {
      const stamp = Date.now();
      const evidencias = prepararArchivos(estado.fotos, stamp);
      const archivos = evidencias.map(e => e.archivo);
      // Compartir solo texto cuando no haya imágenes; nunca pasar files: [].
      const envio = { text: mensaje(d), title: 'Control de Combustible' };
      if (archivos.length) envio.files = archivos;
      if (navigator.share && (!archivos.length || (navigator.canShare && navigator.canShare({ files: archivos })))) {
        try {
          await navigator.share(envio);
          await completar();
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') { toast('Se canceló el envío. Tu registro sigue aquí, sin completar.'); return; }
        }
      }
      /* Alternativa: abrir WhatsApp y confirmar manualmente el envío. */
      liberarFallback();
      $('cbFbPasoFotos').hidden = archivos.length === 0;
      $('cbFbAviso').textContent = archivos.length
        ? 'Este navegador no permite compartir el texto y las fotografías juntos. Envía el texto y las imágenes antes de confirmar.'
        : 'Este registro no tiene fotografías. Envía el texto por WhatsApp antes de confirmar.';
      $('cbFbListo').textContent = archivos.length ? 'Ya envié el texto y todas las fotos' : 'Ya envié el texto';
      $('cbFbDescargas').innerHTML = archivos.map((a, i) => {
        const u = URL.createObjectURL(a); urlsFallback.push(u);
        return `<a class="cb-descarga" href="${u}" download="${a.name}">Guardar ${evidencias[i].etiqueta}</a>`;
      }).join('');
      mostrarSeccion('fallback');
    } finally { boton.disabled = false; }
  }

  async function reabrirUltimo() {
    if (!estado.ultimoCompletadoId) return;
    try {
      const rec = await dbGet(estado.ultimoCompletadoId);
      if (!rec) { toast('Ya no está disponible.'); return; }
      mostrarSeccion('form');
      cargarRegistro(rec, { editando: true });
      await refrescarPendientes();
    } catch (e) { toast('No se pudo reabrir.'); }
  }

  /* ---------------------------------------------------------------- eventos */
  function enlazar() {
    const form = $('cbForm');
    form.addEventListener('input', () => { mostrarErrores([]); autoguardar(false); });
    form.addEventListener('change', () => autoguardar(false));
    form.addEventListener('submit', finalizar);
    $('cbAhora').addEventListener('click', () => { const d = new Date(); $('cbHora').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`; autoguardar(false); });
    $('cbGuardar').addEventListener('click', guardarPendiente);
    $('cbNuevo').addEventListener('click', nuevoRegistro);
    $('cbCancelar').addEventListener('click', () => eliminarPendiente());
    $('cbCapturar').addEventListener('click', capturarFoto);
    $('cbCerrarCamara').addEventListener('click', cerrarCamara);
    form.addEventListener('click', e => {
      const tomar = e.target.closest('[data-tomar]'), repetir = e.target.closest('[data-repetir]'), eliminar = e.target.closest('[data-eliminar-foto]');
      const confirmar = e.target.closest('[data-confirmar-eliminar]'), cancelar = e.target.closest('[data-cancelar-eliminar]');
      if (confirmar) {
        e.preventDefault();
        eliminarFoto(confirmar.dataset.confirmarEliminar, Number(confirmar.dataset.indice));
      } else if (cancelar) {
        e.preventDefault();
        cancelar.closest('[data-confirmacion-foto]').hidden = true;
      } else if (eliminar) {
        e.preventDefault();
        RAIZ.querySelectorAll('[data-confirmacion-foto]').forEach(p => p.hidden = true);
        const panel = eliminar.closest('.cb-foto-item').querySelector('[data-confirmacion-foto]');
        panel.hidden = false;
      } else if (tomar) abrirCamara(tomar.dataset.tomar);
      else if (repetir) abrirCamara(repetir.dataset.repetir, Number(repetir.dataset.indice));
    });
    $('cbPendientes').addEventListener('click', e => {
      const c = e.target.closest('[data-continuar]'), b = e.target.closest('[data-borrar]');
      if (c) continuarPendiente(c.dataset.continuar);
      if (b) eliminarPendiente(b.dataset.borrar);
    });
    $('cbOtro').addEventListener('click', () => { mostrarSeccion('form'); });
    $('cbReabrir').addEventListener('click', reabrirUltimo);
    $('cbFbWhatsapp').addEventListener('click', () => {
      if (!exigirJornadaCombustible()) return;
      window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(mensaje(leerDatos())), '_blank', 'noopener,noreferrer');
    });
    $('cbFbListo').addEventListener('click', () => { if (exigirJornadaCombustible()) completar(); });
    $('cbFbVolver').addEventListener('click', () => mostrarSeccion('form'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') guardarActual(false); });
    window.addEventListener('pagehide', () => guardarActual(false));
  }

  /* ---------------------------------------------------------------- arranque */
  async function iniciar() {
    montar();
    $('cbFecha').value = hoy();
    sincronizarListas();
    observarListas();
    enlazar();
    mostrarTodasLasFotos();
    db = await abrirDB();
    if (!db) avisoDb('Este navegador no permite guardar pendientes con fotografías (¿modo privado?). Puedes registrar y compartir, pero no dejar un registro pendiente.');
    await purgarCompletados();
    await restaurarActual();
    asegurarRegistroId(null);
    await refrescarPendientes();
    window.tutransCombustibleListo = true;
    emitir('abierto', { refId: estado.editandoId, registroId: $('cbRegistroId').value });
    if (location.hash === '#combustible') window.tutransJornada?.ui?.alMostrarModulo('combustible');
  }

  /* Resumen de registros guardados, SIN fotografías, para el índice de actividades. null si no hay IndexedDB. */
  async function listarResumen() {
    if (!db) return null;
    try {
      return (await dbTodos()).filter(r => ['pendiente','completado'].includes(r.estado)).map(r => ({
        ref: r.id, registroId: (r.data && r.data.registroId) || undefined, estado: r.estado, resumen: resumenDe(r.data || {}, r.fotos || {})
      }));
    } catch (e) { return null; }
  }

  /* Fase 5 · datos para los recordatorios. Las fotografías NO salen de aquí: solo se informa si existen (booleanos).
     Devuelve los pendientes guardados y, aparte, el formulario en curso (respaldo automático). null si no hay IndexedDB. */
  async function listarParaRecordatorios() {
    if (!db) return null;
    try {
      const todos = await dbTodos();
      const ev = f => ({ km: tieneFoto(f, "km"), factura: tieneFoto(f, "factura"), tanques: tieneFoto(f, "tanques") });
      const iso = ms => (ms ? new Date(ms).toISOString() : null);
      const registros = todos.filter(r => r.estado === 'pendiente').map(r => ({ ref: r.id, estado: 'pendiente', datos: r.data || {}, evidencias: ev(r.fotos), actualizado: iso(r.actualizado) }));
      const a = todos.find(r => r.id === ID_ACTUAL), af = todos.find(r => r.id === ID_ACTUAL_FOTOS);
      const actual = a && a.data ? { ref: ID_ACTUAL, registroId: a.data.registroId || null, editandoId: a.editandoId || null, datos: a.data, evidencias: ev(af && af.fotos), actualizado: iso(a.actualizado) } : null;
      return { registros, actual };
    } catch (e) { return null; }
  }

  window.tutransCombustible = {
    contarPendientes, listarResumen, listarParaRecordatorios,
    /* Abre un pendiente guardado en el formulario (pide confirmación si hay un registro sin guardar). */
    abrirPendiente: id => continuarPendiente(id),
    cancelarPendiente: (id, registroId) => eliminarPendiente(id, registroId),
    /* Solo lectura: nombres de lo que falta según la validación de este formulario (para comprobar paridad con el motor). */
    faltantesDe: (d, fotos) => faltantes(d || {}, fotos || {}).map(x => x.falta),
    alMostrar() { sincronizarListas(); refrescarPendientes(); },
    mostrarFormularioParaVinculo() { if (!hayContenido() && !estado.editandoId) mostrarSeccion('form'); },
    cerrarCamara,
    /* Solo lectura, para pruebas y soporte. */
    diagnostico() {
      return {
        camaraActiva: !!flujo,
        editandoId: estado.editandoId,
        registroId: $('cbRegistroId').value,
        sucio: estado.sucio,
        fotos: Object.fromEntries(FOTOS.map(f => [f.id, tieneFoto(estado.fotos, f.id) ? { bytes: fotosDe(estado.fotos, f.id).reduce((n, b) => n + b.size, 0), cantidad: fotosDe(estado.fotos, f.id).length, version: estado.versiones[f.id] } : null])),
        almacenamientoLocal: !!db
      };
    }
  };

  iniciar();
})();
