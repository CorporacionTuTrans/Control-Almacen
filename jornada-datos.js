/* TUTRANS · Fase 4 · Capa de datos LOCAL de jornadas (sin DOM, sin red, sin Supabase).
 *
 * Una JORNADA agrupa actividades de combustible y de almacén. No hay relación directa entre un registro de
 * combustible y uno de almacén: ambos se vinculan a una jornada. Una jornada admite 0..N actividades.
 *
 * Almacenamiento: UNA clave nueva de localStorage, "tutrans_jornadas_v1", con cuatro colecciones que
 * reflejan las tablas previstas para Supabase (Fase 6):
 *     jornadas · actividades · vinculos        (y eventos de apertura/cierre dentro de cada jornada)
 * Se usa una sola clave para que cada operación se guarde de forma atómica (todo o nada).
 * No se tocan las claves de almacén ni el IndexedDB de combustible.
 *
 * Reglas que esta capa garantiza:
 *   - Cerrar/cancelar elimina la jornada y sus vínculos; descartar elimina la actividad y sus vínculos.
 *   - Una actividad tiene como máximo UN vínculo vigente.
 *   - Vincular exige confirmación explícita (confirmadoPorConductor: true). Nada se vincula por coincidencia.
 *   - Las operaciones válidas se conservan independientemente de la jornada eliminada.
 *   - Los registros anteriores a esta versión entran como actividades SIN vínculo ("Sin jornada").
 *   - El código de jornada se genera una vez y no cambia nunca.
 *   - Las escrituras ordinarias conservan una copia anterior; las eliminaciones limpian esa copia. Un archivo dañado
 *     se aparta (no se sobrescribe) y se recupera la última copia buena.
 */
(() => {
  'use strict';

  const CLAVE = 'tutrans_jornadas_v1';
  const CLAVE_RESPALDO = 'tutrans_jornadas_v1_respaldo';
  const VERSION = 1;
  const HORAS_AVISO = 24;
  /* Sin I, L, O, 0, 1 para que el código se lea y dicte sin confusiones. */
  const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  const ahora = () => new Date().toISOString();
  const clon = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
  const limpio = t => String(t == null ? '' : t).trim();
  const norm = t => limpio(t).toLowerCase().replace(/\s+/g, ' ');

  function uuid() {
    if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0'));
    return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`;
  }
  const esUUID = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x);

  function codigoNuevo(existentes) {
    for (let i = 0; i < 1000; i++) {
      const bytes = crypto.getRandomValues(new Uint8Array(6));
      const c = 'J-' + Array.from(bytes, b => ALFABETO[b % ALFABETO.length]).join('');
      if (!existentes.has(c)) return c;
    }
    throw new Error('CODIGO_NO_DISPONIBLE');
  }

  /* ------------------------------------------------------------------ almacenamiento */
  let avisoLectura = null;

  const vacio = () => ({ version: VERSION, dispositivo_id: uuid(), jornadas: [], actividades: [], vinculos: [] });
  function parsear(raw) {
    try {
      const o = JSON.parse(raw);
      if (o && Array.isArray(o.jornadas) && Array.isArray(o.actividades) && Array.isArray(o.vinculos)) return o;
    } catch (e) { /* se trata como dañado */ }
    return null;
  }
  function leer() {
    let raw = null;
    try { raw = localStorage.getItem(CLAVE); } catch (e) { avisoLectura = 'No se puede leer el almacenamiento de este navegador.'; return vacio(); }
    if (raw === null) return vacio();
    const o = parsear(raw);
    if (o) return o;
    /* Archivo dañado: se aparta sin borrarlo y se intenta recuperar la copia de respaldo. */
    try { localStorage.setItem(CLAVE + '_danado_' + Date.now(), raw); } catch (e) { /* sin espacio: no se pierde el original */ }
    let rec = null;
    try { const r = localStorage.getItem(CLAVE_RESPALDO); rec = r ? parsear(r) : null; } catch (e) { /* sin acción */ }
    avisoLectura = rec ? 'Se detectó un archivo de jornadas dañado y se recuperó la última copia de respaldo.'
                       : 'Se detectó un archivo de jornadas dañado. Se conservó aparte y se empezó uno nuevo.';
    return rec || vacio();
  }
  function escribir(s, definitivo = false) {
    const nuevo = JSON.stringify(s);
    let previo = null;
    try { previo = localStorage.getItem(CLAVE); } catch (e) { /* sin acción */ }
    try {
      if (definitivo) localStorage.removeItem(CLAVE_RESPALDO);
      else if (previo !== null && parsear(previo)) localStorage.setItem(CLAVE_RESPALDO, previo);
      localStorage.setItem(CLAVE, nuevo);
    } catch (e) {
      throw new Error('ALMACENAMIENTO_NO_DISPONIBLE');
    }
  }
  /* Lee, aplica el cambio y guarda SOLO si algo cambió realmente (así una lectura de recordatorios no reescribe nada). */
  function mutar(fn, definitivo = false) {
    const s = leer();
    const antes = JSON.stringify(s);
    const r = fn(s);
    if (JSON.stringify(s) !== antes) escribir(s, typeof definitivo === 'function' ? definitivo() : definitivo);
    return r;
  }

  /* ------------------------------------------------------------------ jornadas */
  const ultimoEvento = j => j.eventos[j.eventos.length - 1];
  const estadoDe = j => (['cerrada','cancelada'].includes(ultimoEvento(j).tipo) ? ultimoEvento(j).tipo : 'abierta');
  const vigenteDesde = j => { for (let i = j.eventos.length - 1; i >= 0; i--) if (['abierta','reabierta'].includes(j.eventos[i].tipo)) return j.eventos[i].en; return j.creada_en; };
  function vista(j) {
    const c = clon(j);
    c.estado = estadoDe(j);
    c.vigente_desde = vigenteDesde(j);
    c.horas_abierta = c.estado === 'abierta' ? (Date.now() - new Date(c.vigente_desde).getTime()) / 3600000 : null;
    c.aviso_24h = c.horas_abierta !== null && c.horas_abierta >= HORAS_AVISO;   /* solo informativo */
    return c;
  }

  function crearJornada({ conductor, unidad_tipo, placa, acoplado }) {
    if (!limpio(conductor) || !limpio(placa)) throw new Error('DATOS_INCOMPLETOS');
    return vista(mutar(s => {
      const j = {
        id: uuid(), codigo: codigoNuevo(new Set(s.jornadas.map(x => x.codigo))),
        conductor: limpio(conductor), unidad_tipo: unidad_tipo === 'CAMION' ? 'CAMION' : 'TRACTO', placa: limpio(placa).toUpperCase(),
        acoplado: unidad_tipo === 'CAMION' ? '' : limpio(acoplado).toUpperCase(),
        creada_en: ahora(), dispositivo_id: s.dispositivo_id,
        eventos: [{ id: uuid(), tipo: 'abierta', en: ahora(), motivo: null }]
      };
      s.jornadas.push(j);
      return j;
    }));
  }
  /* Eliminación definitiva de la agrupación. Las operaciones válidas son independientes. */
  function eliminarJornada(id, { confirmadoPorConductor = false } = {}) {
    if (confirmadoPorConductor !== true) throw new Error('FALTA_CONFIRMACION');
    return mutar(s => {
      if (!s.jornadas.some(j => j.id === id)) throw new Error('JORNADA_NO_EXISTE');
      const vinculadas = new Set(s.vinculos.filter(v => v.jornada_id === id && !v.revocado_en).map(v => v.actividad_id));
      s.actividades.forEach(a => { if (a.estado === 'completado' && vinculadas.has(a.id)) a.oculta_sin_jornada = true; });
      s.jornadas = s.jornadas.filter(j => j.id !== id);
      s.vinculos = s.vinculos.filter(v => v.jornada_id !== id);
      return true;
    }, true);
  }
  const cerrarJornada = eliminarJornada, cancelarJornada = eliminarJornada;
  function reabrirJornada() { throw new Error('JORNADA_NO_EXISTE'); }

  /* Se eliminan también los cierres y descartes de versiones anteriores, manteniendo las operaciones válidas. */
  function purgarHistorial() {
    const resultado = mutar(s => {
      const cerradas = new Set(s.jornadas.filter(j => estadoDe(j) !== 'abierta').map(j => j.id));
      const descartadas = new Set(s.actividades.filter(a => a.estado === 'descartado').map(a => a.id));
      const vinculadas = new Set(s.vinculos.filter(v => cerradas.has(v.jornada_id) && !v.revocado_en).map(v => v.actividad_id));
      s.actividades.forEach(a => { if (a.estado === 'completado' && vinculadas.has(a.id)) a.oculta_sin_jornada = true; });
      s.jornadas = s.jornadas.filter(j => !cerradas.has(j.id));
      s.actividades = s.actividades.filter(a => !descartadas.has(a.id));
      s.vinculos = s.vinculos.filter(v => !cerradas.has(v.jornada_id) && !descartadas.has(v.actividad_id));
    }, true);
    const respaldo = parsear(localStorage.getItem(CLAVE_RESPALDO));
    if(respaldo && (respaldo.jornadas.some(j=>estadoDe(j)!=='abierta') || respaldo.actividades.some(a=>a.estado==='descartado'))) localStorage.removeItem(CLAVE_RESPALDO);
    return resultado;
  }

  function listarJornadas({ estado } = {}) {
    const lista = leer().jornadas.map(vista);
    return (estado ? lista.filter(j => j.estado === estado) : lista)
      .sort((a, b) => new Date(b.vigente_desde) - new Date(a.vigente_desde));
  }
  const obtenerJornada = id => { const j = leer().jornadas.find(x => x.id === id); return j ? vista(j) : null; };

  /* ------------------------------------------------------------------ actividades */
  const TIPOS = ['CARGA', 'DESCARGA', 'RETORNO', 'COMBUSTIBLE'];
  const ESTADOS = ['en_curso', 'pendiente', 'completado', 'descartado'];

  /* Crea o actualiza el resumen de una actividad. NUNCA elimina. No degrada "completado" salvo forzar. */
  function registrarActividad(d, { forzar = false } = {}) {
    return clon(mutar(s => registrarEn(s, d, forzar)));
  }
  function registrarEn(s, d, forzar = false) {
      const modulo = d.modulo === 'combustible' ? 'combustible' : 'almacen';
      let a = (d.id && s.actividades.find(x => x.id === d.id)) ||
              (d.ref_local && s.actividades.find(x => x.modulo === modulo && x.ref_local === d.ref_local)) || null;
      const estado = ESTADOS.includes(d.estado) ? d.estado : 'en_curso';
      if (!a) {
        a = { id: esUUID(d.id) ? d.id : uuid(), modulo, ref_local: d.ref_local || null, tipo: '', estado, conductor: '', unidad_tipo: '', placa: '',
              fecha: '', hora: '', detalle: '', faltan: [], creada_en: ahora(), actualizada_en: ahora(), completada_en: null,
              historial_estados: [{ estado, en: ahora() }] };
        s.actividades.push(a);
      }
      if (d.ref_local && !a.ref_local) a.ref_local = d.ref_local;
      ['tipo', 'conductor', 'unidad_tipo', 'placa', 'acoplado', 'fecha', 'hora', 'detalle'].forEach(k => { if (d[k] !== undefined) a[k] = limpio(d[k]); });
      if (Array.isArray(d.faltan)) a.faltan = d.faltan.slice(0, 12).map(limpio);
      if (a.estado !== estado && !(a.estado === 'completado' && estado !== 'completado' && !forzar)) {
        a.estado = estado;
        a.historial_estados.push({ estado, en: ahora() });
        if (estado === 'completado') a.completada_en = ahora();
      }
      a.actualizada_en = ahora();
      return a;
  }
  const obtenerActividad = id => clon(leer().actividades.find(x => x.id === id) || null);
  const actividadPorRef = (modulo, ref) => clon(leer().actividades.find(x => x.modulo === modulo && x.ref_local === ref) || null);
  /* Una jornada sin ninguna actividad vigente ya no representa un servicio registrable.
     Conservar las que tengan al menos una operación válida, incluso completada. */
  function quitarJornadasVacias(s, candidatas = null) {
    const validas = new Set(s.actividades.filter(a => a.estado !== 'descartado').map(a => a.id));
    const ocupadas = new Set(s.vinculos.filter(v => !v.revocado_en && validas.has(v.actividad_id)).map(v => v.jornada_id));
    const vacias = new Set(s.jornadas.filter(j => (!candidatas || candidatas.has(j.id)) && !ocupadas.has(j.id)).map(j => j.id));
    if (!vacias.size) return 0;
    s.jornadas = s.jornadas.filter(j => !vacias.has(j.id));
    s.vinculos = s.vinculos.filter(v => !vacias.has(v.jornada_id));
    return vacias.size;
  }
  function purgarJornadasVacias() {
    return mutar(s => quitarJornadasVacias(s), true);
  }
  const marcarDescartada = id => mutar(s => {
    const afectadas = new Set(s.vinculos.filter(v => v.actividad_id === id).map(v => v.jornada_id));
    s.actividades = s.actividades.filter(a => a.id !== id);
    s.vinculos = s.vinculos.filter(v => v.actividad_id !== id);
    quitarJornadasVacias(s, afectadas);
  }, true);

  /* Sincroniza el índice con lo que existe en cada módulo. Solo CREA o ACTUALIZA resúmenes; nunca vincula
     (los registros anteriores quedan "Sin jornada"); elimina índices de pendientes que ya no existen. */
  function reconciliar({ almacen, combustible, actuales = {} }) {
    let purga = false;
    mutar(s => {
      const upsert = (modulo, ref, idPropuesto, estado, resumen) => {
        if (estado === 'descartado') return;
        let a = s.actividades.find(x => x.modulo === modulo && x.ref_local === ref) ||
                (esUUID(idPropuesto) && s.actividades.find(x => x.id === idPropuesto)) || null;
        if (!a) {
          const id = esUUID(idPropuesto) && !s.actividades.some(x => x.id === idPropuesto) ? idPropuesto : uuid();
          a = { id, modulo, ref_local: ref, tipo: '', estado, conductor: '', unidad_tipo: '', placa: '', fecha: '', hora: '', detalle: '',
                faltan: [], creada_en: ahora(), actualizada_en: ahora(), completada_en: null, historial_estados: [{ estado, en: ahora() }] };
          s.actividades.push(a);
        }
        if (!a.ref_local) a.ref_local = ref;
        Object.keys(resumen).forEach(k => { a[k] = Array.isArray(resumen[k]) ? resumen[k] : limpio(resumen[k]); });
        if (a.estado !== estado && (estado === 'descartado' || a.estado === 'descartado' || a.estado === 'en_curso')) {
          a.estado = estado; a.historial_estados.push({ estado, en: ahora() });
        }
        return a;
      };
      const vistos = { almacen: new Set(), combustible: new Set() };
      (almacen || []).forEach(r => { if (r.estado === 'descartado') return; vistos.almacen.add(r.ref); upsert('almacen', r.ref, r.registroId, r.estado || 'pendiente', r.resumen); });
      (combustible || []).forEach(r => { if (r.estado === 'descartado') return; vistos.combustible.add(r.ref); upsert('combustible', r.ref, r.registroId, r.estado || 'pendiente', r.resumen); });
      /* Pendientes que ya no existen: eliminar sus índices y vínculos. */
      const borradas = new Set(s.actividades.filter(a => {
        const lista = vistos[a.modulo];
        const leido = a.modulo === 'almacen' ? Array.isArray(almacen) : Array.isArray(combustible);
        return a.estado === 'descartado' || (leido && a.estado === 'pendiente' && a.ref_local && !lista.has(a.ref_local)) ||
          (leido && a.estado === 'en_curso' && !a.ref_local && esUUID(actuales[a.modulo]) && a.id !== actuales[a.modulo]);
      }).map(a => a.id));
      purga = borradas.size > 0;
      const afectadas = new Set(s.vinculos.filter(v => borradas.has(v.actividad_id)).map(v => v.jornada_id));
      s.actividades = s.actividades.filter(a => !borradas.has(a.id));
      s.vinculos = s.vinculos.filter(v => !borradas.has(v.actividad_id));
      if (quitarJornadasVacias(s, afectadas)) purga = true;
    }, () => purga);
  }

  /* ------------------------------------------------------------------ vínculos */
  const vigenteDeVinculo = (s, aid) => s.vinculos.find(v => v.actividad_id === aid && !v.revocado_en) || null;

  // Solo se comparan datos realmente seleccionados; el tipo TRACTO por defecto
  // de un formulario vacío no representa una unidad elegida.
  function diferencias(r, j) {
    const d = [];
    if (norm(r.conductor) && norm(r.conductor) !== norm(j.conductor)) d.push('conductor');
    if (norm(r.placa) && norm(r.placa) !== norm(j.placa)) d.push('placa');
    if ((norm(r.placa) || norm(r.acoplado) || r.unidad_tipo === 'CAMION') && norm(r.unidad_tipo) && norm(r.unidad_tipo) !== norm(j.unidad_tipo)) d.push('tipo de vehículo');
    if (norm(r.acoplado) && j.unidad_tipo === 'CAMION') d.push('acoplado');
    else if (norm(r.acoplado) && norm(j.acoplado) && norm(r.acoplado) !== norm(j.acoplado)) d.push('acoplado');
    return d;
  }
  function pendienteEn(s, jid, tipo, excluir) {
    return s.actividades.find(a => a.id !== excluir && a.tipo === tipo &&
      ['pendiente','en_curso'].includes(a.estado) &&
      vigenteDeVinculo(s, a.id)?.jornada_id === jid) || null;
  }
  function pendienteDeJornada(jid, tipo, excluir) { return clon(pendienteEn(leer(), jid, tipo, excluir)); }
  function comprobar(s, j, r, id, existente) {
    if (diferencias(r,j).length) throw new Error('DATOS_DISTINTOS');
    if (r.tipo === 'RETORNO' && j.retorno_no_aplica) throw new Error('RETORNO_NO_APLICA');
    const mismo = existente && vigenteDeVinculo(s, existente.id)?.jornada_id === j.id && existente.tipo === r.tipo &&
      ['pendiente','en_curso'].includes(existente.estado);
    if (!mismo && r.estado !== 'completado' && pendienteEn(s,j.id,r.tipo,id)) throw new Error('OPERACION_PENDIENTE');
  }
  function validarRegistro(jid, r, id) {
    const s = leer(), j = s.jornadas.find(x => x.id === jid);
    if (!j || estadoDe(j) !== 'abierta') throw new Error('JORNADA_CERRADA');
    if (!norm(r.conductor) || !norm(r.placa)) throw new Error('DATOS_INCOMPLETOS');
    comprobar(s, j, r, id, s.actividades.find(x => x.id === id));
    return true;
  }
  // Captura la primera placa de acoplado confirmada sin reemplazar la existente.
  function conservarAcoplado(j, r) {
    if (j.unidad_tipo === 'TRACTO' && !norm(j.acoplado) && norm(r.acoplado)) j.acoplado = limpio(r.acoplado).toUpperCase();
  }
  function registrarDatosVinculados(jid, r, id) {
    return mutar(s => {
      const j = s.jornadas.find(x => x.id === jid);
      if (!j || estadoDe(j) !== 'abierta' || vigenteDeVinculo(s,id)?.jornada_id !== jid) throw new Error('JORNADA_CERRADA');
      comprobar(s,j,r,id,s.actividades.find(x=>x.id===id));
      conservarAcoplado(j,r);
      return vista(j);
    });
  }

  function vincular(actividadId, jornadaId, { confirmadoPorConductor = false, origen = 'conductor', datosFormulario = null } = {}) {
    if (confirmadoPorConductor !== true) throw new Error('FALTA_CONFIRMACION');
    return mutar(s => {
      let a = s.actividades.find(x => x.id === actividadId);
      const j = s.jornadas.find(x => x.id === jornadaId);
      if (!a && !datosFormulario) throw new Error('ACTIVIDAD_NO_EXISTE');
      if (!j) throw new Error('JORNADA_NO_EXISTE');
      if (estadoDe(j) !== 'abierta') throw new Error('JORNADA_CERRADA');
      const r = datosFormulario || a;
      if (!norm(r.conductor) || !norm(r.placa)) throw new Error('DATOS_INCOMPLETOS');
      comprobar(s,j,r,actividadId,a);
      const actual = vigenteDeVinculo(s, actividadId);
      if (actual && actual.jornada_id === jornadaId) {
        if (datosFormulario) registrarEn(s, {...datosFormulario,id:actividadId});
        conservarAcoplado(j,r);
        return { sinCambios: true, vinculo: clon(actual) };
      }
      if (actual) {
        const jo = s.jornadas.find(x => x.id === actual.jornada_id);
        if (jo && estadoDe(jo) !== 'abierta') throw new Error('JORNADA_ORIGEN_CERRADA');
      }
      if (datosFormulario) a = registrarEn(s, {...datosFormulario,id:actividadId});
      if (a.id !== actividadId) throw new Error('ACTIVIDAD_NO_EXISTE');
      conservarAcoplado(j,r);
      const nuevo = { id: uuid(), actividad_id: actividadId, jornada_id: jornadaId, creado_en: ahora(), origen, confirmado: true,
                      revocado_en: null, motivo: null, reemplazado_por: null };
      if (actual) { actual.revocado_en = ahora(); actual.motivo = 'cambio de jornada'; actual.reemplazado_por = nuevo.id; }
      s.vinculos.push(nuevo);
      return { sinCambios: false, vinculo: clon(nuevo), anterior: actual ? clon(actual) : null };
    });
  }
  function quitarVinculo(actividadId, { confirmadoPorConductor = false } = {}) {
    if (confirmadoPorConductor !== true) throw new Error('FALTA_CONFIRMACION');
    return mutar(s => {
      const actual = vigenteDeVinculo(s, actividadId);
      if (!actual) throw new Error('SIN_VINCULO');
      const j = s.jornadas.find(x => x.id === actual.jornada_id);
      if (j && estadoDe(j) !== 'abierta') throw new Error('JORNADA_ORIGEN_CERRADA');
      actual.revocado_en = ahora(); actual.motivo = 'quitado por el conductor';
      return clon(actual);
    });
  }

  function vinculoVigenteDe(actividadId) {
    const s = leer(); const v = vigenteDeVinculo(s, actividadId);
    if (!v) return null;
    const j = s.jornadas.find(x => x.id === v.jornada_id);
    return { vinculo: clon(v), jornada: j ? vista(j) : null };
  }
  const historialVinculos = actividadId => clon(leer().vinculos.filter(v => v.actividad_id === actividadId)
    .sort((a, b) => a.creado_en.localeCompare(b.creado_en)));
  function actividadesDeJornada(jornadaId) {
    const s = leer();
    const ids = new Set(s.vinculos.filter(v => v.jornada_id === jornadaId && !v.revocado_en).map(v => v.actividad_id));
    return clon(s.actividades.filter(a => ids.has(a.id) && a.estado !== 'descartado').sort((a, b) => a.creada_en.localeCompare(b.creada_en)));
  }
  function actividadesSinJornada() {
    const s = leer();
    const con = new Set(s.vinculos.filter(v => !v.revocado_en).map(v => v.actividad_id));
    return clon(s.actividades.filter(a => !con.has(a.id) && a.estado !== 'descartado' && !(a.estado === 'completado' && a.oculta_sin_jornada)).sort((a, b) => b.creada_en.localeCompare(a.creada_en)));
  }

  /* Indica que el servicio no tiene retorno, sin crear una actividad ficticia. */
  function definirRetorno(jornadaId, aplica) {
    return mutar(s => {
      const j = s.jornadas.find(x => x.id === jornadaId);
      if (!j || estadoDe(j) !== 'abierta') throw new Error('JORNADA_NO_EXISTE');
      const vinculadas = new Set(s.vinculos.filter(v => v.jornada_id === jornadaId && !v.revocado_en).map(v => v.actividad_id));
      if (!aplica && s.actividades.some(a => vinculadas.has(a.id) && a.tipo === 'RETORNO' && a.estado !== 'descartado')) throw new Error('RETORNO_EXISTENTE');
      j.retorno_no_aplica = !aplica;
      return vista(j);
    });
  }

  // No convierte operaciones aún no iniciadas en pendientes obligatorios.
  function siguienteAlmacen(jornadaId) {
    const j = obtenerJornada(jornadaId);
    if (!j || j.estado !== 'abierta') return null;
    const acts = actividadesDeJornada(jornadaId).filter(a => a.modulo === 'almacen');
    const estado = tipo => acts.some(a => a.tipo === tipo && ['en_curso','pendiente'].includes(a.estado)) ? 'pendiente'
      : acts.some(a => a.tipo === tipo && a.estado === 'completado') ? 'completado' : 'sin_iniciar';
    const carga = estado('CARGA'), descarga = estado('DESCARGA'), retorno = estado('RETORNO');
    if (carga === 'completado' && descarga !== 'completado') return { tipo: 'DESCARGA', estado: descarga };
    if (descarga === 'completado') {
      if (retorno === 'pendiente') return { tipo: 'RETORNO', estado: retorno };
      if (retorno === 'completado') return { tipo: 'RETORNO', estado: retorno };
      return { tipo: 'RETORNO', estado: j.retorno_no_aplica ? 'no_aplica' : 'opcional' };
    }
    return null;
  }

  /* Las diferencias de identidad se muestran y bloquean la vinculación. */
  function advertencias(resumen, jornada) {
    const r = [];
    if (resumen && norm(resumen.conductor) && norm(resumen.conductor) !== norm(jornada.conductor)) r.push({ tipo: 'conductor', texto: `El conductor (${resumen.conductor}) es distinto al de la jornada (${jornada.conductor}).` });
    if (resumen && norm(resumen.placa) && norm(resumen.placa) !== norm(jornada.placa)) r.push({ tipo: 'placa', texto: `La unidad (${String(resumen.placa).toUpperCase()}) es distinta a la de la jornada (${jornada.placa}).` });
    if (resumen && diferencias(resumen,jornada).includes('tipo de vehículo')) r.push({tipo:'unidad_tipo',texto:'El tipo de vehículo no coincide con la jornada.'});
    if (resumen && diferencias(resumen,jornada).includes('acoplado')) r.push({tipo:'acoplado',texto:'La placa del acoplado no corresponde a la jornada.'});
    if (jornada.aviso_24h) r.push({ tipo: 'antigua', texto: 'Esta jornada lleva más de 24 horas abierta. Es solo un aviso: si ya terminó, puedes cerrarla.' });
    return r;
  }
  const coincide = (resumen, jornada) => !!resumen && !!norm(resumen.conductor) && !!norm(resumen.placa) &&
    norm(resumen.conductor) === norm(jornada.conductor) && norm(resumen.placa) === norm(jornada.placa) && !diferencias(resumen,jornada).length;

  /* Línea opcional del mensaje de WhatsApp: solo con vínculo confirmado y vigente. */
  function lineaMensaje(registroId) {
    try {
      if (!esUUID(registroId)) return '';
      const s = leer(); const v = vigenteDeVinculo(s, registroId);
      if (!v) return '';
      const j = s.jornadas.find(x => x.id === v.jornada_id);
      return j ? `🔗 *Jornada:* ${j.codigo}\n` : '';
    } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------------ resúmenes y migración */
  function resumenInicio() {
    const abiertas = listarJornadas({ estado: 'abierta' });
    const sin = actividadesSinJornada().length;
    return { abiertas: abiertas.length, principal: abiertas[0] || null, sinJornada: sin };
  }

  /* Estructura plana, con la forma de las tablas previstas en Supabase. No se envía a ningún lado. */
  function exportarParaMigracion() {
    const s = leer();
    return clon({
      version: s.version, dispositivo_id: s.dispositivo_id,
      jornadas: s.jornadas.map(({ eventos, ...j }) => j),
      jornada_eventos: s.jornadas.flatMap(j => j.eventos.map(e => ({ ...e, jornada_id: j.id }))),
      actividades: s.actividades,
      vinculos: s.vinculos
    });
  }

  /* Comprobación de invariantes (usada por las pruebas y útil para soporte). Devuelve la lista de problemas. */
  function verificarIntegridad() {
    const s = leer(); const p = [];
    const codigos = new Set();
    s.jornadas.forEach(j => {
      if (!esUUID(j.id)) p.push('jornada sin UUID ' + j.id);
      if (!/^J-[A-HJKMNP-Z2-9]{6}$/.test(j.codigo)) p.push('código ilegible ' + j.codigo);
      if (codigos.has(j.codigo)) p.push('código repetido ' + j.codigo); codigos.add(j.codigo);
      if (!j.eventos.length || j.eventos[0].tipo !== 'abierta') p.push('jornada sin evento inicial ' + j.id);
    });
    const ids = new Set(s.actividades.map(a => a.id));
    if (ids.size !== s.actividades.length) p.push('actividades con id repetido');
    s.actividades.forEach(a => { if (!esUUID(a.id)) p.push('actividad sin UUID ' + a.id); });
    const vig = {};
    s.vinculos.forEach(v => {
      if (!ids.has(v.actividad_id)) p.push('vínculo a actividad inexistente');
      if (!s.jornadas.some(j => j.id === v.jornada_id)) p.push('vínculo a jornada inexistente');
      if (!v.revocado_en && s.jornadas.some(j => j.id === v.jornada_id && estadoDe(j) === 'cancelada')) p.push('vínculo vigente a jornada cancelada');
      if (!v.revocado_en) vig[v.actividad_id] = (vig[v.actividad_id] || 0) + 1;
      if (v.confirmado !== true) p.push('vínculo sin confirmación');
    });
    Object.entries(vig).forEach(([k, n]) => { if (n > 1) p.push('más de un vínculo vigente: ' + k); });
    return p;
  }

  try { purgarHistorial(); } catch(e) { avisoLectura = 'No se pudo limpiar el historial anterior; revisa el almacenamiento del navegador.'; }
  window.tutransJornada = {
    CLAVE, CLAVE_RESPALDO, HORAS_AVISO, TIPOS,
    uuid, esUUID,
    avisoLectura: () => avisoLectura,
    crearJornada, cerrarJornada, reabrirJornada, cancelarJornada, purgarHistorial, purgarJornadasVacias, listarJornadas, obtenerJornada,
    registrarActividad, obtenerActividad, actividadPorRef, marcarDescartada, reconciliar,
    vincular, quitarVinculo, vinculoVigenteDe, historialVinculos, actividadesDeJornada, actividadesSinJornada, definirRetorno, siguienteAlmacen,
    advertencias, diferencias, pendienteDeJornada, validarRegistro, registrarDatosVinculados, coincide, lineaMensaje, resumenInicio, exportarParaMigracion, verificarIntegridad
  };
})();
