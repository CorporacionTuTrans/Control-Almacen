/* TUTRANS · Fase 2 · Navegación entre módulos.
   - Solo muestra y oculta secciones; no toca el formulario de almacén ni sus datos.
   - Usa el hash de la URL (#inicio, #combustible, #almacen, #admin), de modo que el botón
     "atrás" del celular funciona y una recarga de página conserva el módulo abierto.
   - No usa red, no usa claves y no escribe en el almacenamiento local. */
(() => {
  'use strict';

  const VISTAS = {
    inicio: {
      titulo: 'TUTRANS',
      subtitulo: 'Control de almacén y combustible',
      documento: 'TUTRANS | Control de almacén y combustible'
    },
    combustible: {
      titulo: 'Control de combustible',
      subtitulo: 'Abastecimientos y evidencias',
      documento: 'Control de combustible | TUTRANS'
    },
    almacen: {
      titulo: 'Control de Almacén',
      subtitulo: 'Registro de tiempos · Carga y descarga',
      documento: 'Control de Almacén | Registro de Operaciones'
    },
    jornada: {
      titulo: 'Jornada',
      subtitulo: 'Actividades de combustible y almacén',
      documento: 'Jornada | TUTRANS'
    },
    admin: {
      titulo: 'Administración',
      subtitulo: 'Directorios de conductores, comisionistas y placas',
      documento: 'Administración | TUTRANS'
    }
  };

  /* Misma clave que usa el formulario de almacén para sus pendientes locales (solo lectura aquí). */
  const CLAVE_PENDIENTES_ALMACEN = 'tutrans_almacen_borradores_v1';

  const $ = id => document.getElementById(id);
  let vistaActual = null;

  function vistaDesdeHash() {
    let nombre = '';
    try { nombre = decodeURIComponent((location.hash || '').replace(/^#/, '')); } catch (e) { nombre = ''; }
    return Object.prototype.hasOwnProperty.call(VISTAS, nombre) ? nombre : 'inicio';
  }

  function contarPendientesAlmacen() {
    try {
      const lista = JSON.parse(localStorage.getItem(CLAVE_PENDIENTES_ALMACEN) || '[]');
      return Array.isArray(lista) ? lista.filter(d => d && d.estado !== "descartado").length : 0;
    } catch (e) {
      return 0;
    }
  }

  function pintarEstado(id, n) {
    const etiqueta = $(id);
    if (!etiqueta) return;
    etiqueta.classList.toggle('tt-estado--pendiente', n > 0);
    etiqueta.classList.toggle('tt-estado--vacio', n === 0);
    etiqueta.textContent = n === 0
      ? 'Sin pendientes'
      : n === 1 ? '1 registro pendiente' : n + ' registros pendientes';
  }

  function actualizarEstadoAlmacen() {
    pintarEstado('estadoAlmacen', contarPendientesAlmacen());
  }

  /* Los pendientes de combustible están en IndexedDB (módulo combustible.js), por eso es asíncrono. */
  function actualizarEstadoCombustible() {
    const c = window.tutransCombustible;
    if (!c || !c.contarPendientes) return;
    c.contarPendientes().then(n => { if (vistaActual === 'inicio') pintarEstado('estadoCombustible', n); }).catch(() => {});
  }

  /* Tarjeta "Jornada" del inicio: lee solo el índice local de jornadas (jornada-datos.js). */
  function actualizarJornadaInicio() {
    const el = $('jornadaResumen');
    const T = window.tutransJornada;
    if (!el || !T || !T.resumenInicio) return;
    try {
      const r = T.resumenInicio();
      const sin = r.sinJornada ? ' · ' + r.sinJornada + (r.sinJornada === 1 ? ' registro sin jornada' : ' registros sin jornada') : '';
      el.textContent = r.abiertas === 0
        ? 'Sin jornada abierta' + sin
        : r.principal.codigo + ' · ' + r.principal.conductor + ' · ' + r.principal.placa + (r.abiertas > 1 ? ' · +' + (r.abiertas - 1) + ' abierta' + (r.abiertas > 2 ? 's' : '') : '') + sin;
    } catch (e) { el.textContent = 'Sin jornada abierta'; }
  }

  function actualizarEstados() {
    actualizarEstadoAlmacen();
    actualizarEstadoCombustible();
    actualizarJornadaInicio();
  }

  /* Al salir de un módulo se apagan las cámaras abiertas (la luz de la cámara no debe quedar encendida). */
  function detenerCamaras() {
    try { if (typeof window.cerrarCamara === 'function') window.cerrarCamara(); } catch (e) { /* sin acción */ }
    try { if (window.tutransCombustible) window.tutransCombustible.cerrarCamara(); } catch (e) { /* sin acción */ }
  }

  function mostrar(nombre, { enfocar }) {
    if (vistaActual && vistaActual !== nombre) detenerCamaras();
    Object.keys(VISTAS).forEach(clave => {
      const seccion = $('vista-' + clave);
      if (seccion) seccion.hidden = clave !== nombre;
    });

    const datos = VISTAS[nombre];
    if ($('appTitulo')) $('appTitulo').textContent = datos.titulo;
    if ($('appSubtitulo')) $('appSubtitulo').textContent = datos.subtitulo;
    document.title = datos.documento;

    vistaActual = nombre;
    if (nombre === 'inicio') actualizarEstados();
    if (nombre === 'combustible' && window.tutransCombustible) window.tutransCombustible.alMostrar();
    const U = window.tutransJornada && window.tutransJornada.ui;
    if (U) {
      if (nombre === 'jornada') U.alMostrarPantalla();
      if (nombre === 'almacen' || nombre === 'combustible') U.alMostrarModulo(nombre);
    }
    /* Fase 5 · recordatorios: resumen al volver al inicio y apertura directa de un pendiente. */
    const RU = window.tutransRecordatorios && window.tutransRecordatorios.ui;
    if (RU) {
      if (nombre === 'inicio') RU.alMostrarInicio();
      if (nombre === 'almacen' || nombre === 'combustible') RU.alMostrarModulo(nombre);
    }

    if (enfocar) {
      window.scrollTo(0, 0);
      const seccion = $('vista-' + nombre);
      if (seccion) { seccion.setAttribute('tabindex', '-1'); seccion.focus({ preventScroll: true }); }
    }
  }

  function alCambiarHash() {
    const destino = vistaDesdeHash();
    if (destino !== vistaActual) mostrar(destino, { enfocar: true });
  }

  window.addEventListener('hashchange', alCambiarHash);
  document.addEventListener('tutrans:actividad', e => { if (vistaActual === 'inicio' && e.detail && e.detail.accion === 'eliminado') actualizarEstados(); });
  /* Al volver a la pestaña o a la app, el contador de pendientes se refresca. */
  window.addEventListener('focus', () => { if (vistaActual === 'inicio') actualizarEstados(); });
  window.addEventListener('pageshow', () => { if (vistaActual === 'inicio') actualizarEstados(); });

  mostrar(vistaDesdeHash(), { enfocar: false });
  /* combustible.js arranca de forma asíncrona: cuando esté listo, se refresca el contador del inicio. */
  const esperaCombustible = setInterval(() => {
    if (window.tutransCombustibleListo) { clearInterval(esperaCombustible); if (vistaActual === 'inicio') actualizarEstadoCombustible(); }
  }, 150);
  setTimeout(() => clearInterval(esperaCombustible), 8000);

  /* Permite a otros módulos (Fase 3 en adelante) pedir una vista sin conocer los hashes. */
  window.tutransIrA = (nombre, { reemplazar = false } = {}) => {
    if (!Object.prototype.hasOwnProperty.call(VISTAS, nombre)) return;
    if (reemplazar) {
      try { history.replaceState(history.state, '', '#' + nombre); }
      catch (e) { location.replace('#' + nombre); }
      mostrar(nombre, { enfocar: true });
    } else location.hash = '#' + nombre;
  };
})();
