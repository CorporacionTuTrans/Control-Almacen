/* TUTRANS · Fase 5 · Fuente de datos LOCAL para los recordatorios.
 *
 * Arma el "snapshot" que consume el motor a partir de lo que hay en ESTE celular:
 *   - pendientes de almacén (localStorage, solo lectura) y su respaldo automático,
 *   - pendientes de combustible (IndexedDB, vía tutransCombustible.listarParaRecordatorios),
 *   - índice de jornadas y vínculos (tutransJornada).
 *
 * SOLO LEE. No modifica registros, no vincula, no duplica fotografías (solo viajan booleanos).
 * Salvo la sincronización del índice de actividades (que solo crea/actualiza resúmenes y marca como
 * descartado lo que ya no existe, sin borrar nada), no escribe en ninguna parte.
 *
 * En la Fase 6 se registrará otra fuente con la misma interfaz { nombre, leerSnapshot() } que lea de
 * Supabase; el motor y la interfaz no cambian.
 */
(() => {
  'use strict';
  const R = window.tutransRecordatorios;
  if (!R) return;

  const CLAVE_BORRADORES = 'tutrans_almacen_borradores_v1';
  const CLAVE_AUTOGUARDADO = 'tutrans_almacen_edicion_actual_v1';

  const leerJSON = (k, defecto) => { try { const r = localStorage.getItem(k); return r === null ? defecto : JSON.parse(r); } catch (e) { return defecto; } };
  const hayAlmacen = d => !!(d && (d.nombre || d.origen || d.destino || d.tracto || d.acoplado || d.camion || d.km || d.cliente || d.llegada || d.inicio || d.fin || d.salida));
  const hayCombustible = (d, ev) => !!((d && (d.nombre || d.unidad || d.hora || d.km || d.cantidad || d.obs)) || (ev && (ev.km || ev.factura || ev.tanques)));
  const iso = v => { try { return v ? new Date(v).toISOString() : null; } catch (e) { return null; } };

  /* ¿Está el certificado en la pantalla de almacén para ESTE registro? (los borradores no guardan fotos) */
  function certificadoEnPantalla(ref) {
    try {
      const archivo = document.getElementById('certificado');
      const hay = (typeof fotosCamara !== 'undefined' && fotosCamara.certificado) || (archivo && archivo.files && archivo.files.length);
      if (!hay) return false;
      const activo = (typeof activeDraft === 'undefined') ? null : activeDraft;
      return ref === null ? activo === null : activo === ref;
    } catch (e) { return false; }
  }

  async function leerSnapshot() {
    const T = window.tutransJornada;
    const C = window.tutransCombustible;

    /* Mantiene el índice al día. Solo crea/actualiza resúmenes; nunca vincula ni elimina. */
    try { if (T && T.ui && T.ui.reconciliar) await T.ui.reconciliar(); } catch (e) { /* sin acción */ }

    const indice = T ? T.exportarParaMigracion() : { actividades: [], vinculos: [] };
    const jornadas = T ? T.listarJornadas().map(j => ({ id: j.id, codigo: j.codigo, conductor: j.conductor, placa: j.placa, estado: j.estado })) : [];

    const borradores = leerJSON(CLAVE_BORRADORES, []);
    const drafts = Array.isArray(borradores) ? borradores.filter(d => d && d.id && d.estado !== "descartado") : [];
    const auto = leerJSON(CLAVE_AUTOGUARDADO, null);
    let cb = null;
    try { cb = C && C.listarParaRecordatorios ? await C.listarParaRecordatorios() : null; } catch (e) { cb = null; }

    const registros = [];
    const ids = new Set();
    (indice.actividades || []).forEach(a => {
      if (a.estado === 'descartado') return;
      let datos = null, evidencias = null, actualizado = a.actualizada_en;
      if (a.modulo === 'almacen') {
        const d = drafts.find(x => x.id === a.ref_local);
        if (d) { datos = d.data || {}; actualizado = iso(d.updated) || actualizado; evidencias = { certificado: certificadoEnPantalla(d.id) }; }
        else if (a.estado === 'en_curso' && auto && auto.data && auto.data.registroId === a.id) { datos = auto.data; evidencias = { certificado: certificadoEnPantalla(null) }; actualizado = iso(auto.updated) || actualizado; }
      } else if (cb) {
        const c = cb.registros.find(x => x.ref === a.ref_local);
        if (c) { datos = c.datos; evidencias = c.evidencias; actualizado = c.actualizado || actualizado; }
        else if (a.estado === 'en_curso' && cb.actual && cb.actual.registroId === a.id) { datos = cb.actual.datos; evidencias = cb.actual.evidencias; actualizado = cb.actual.actualizado || actualizado; }
      }
      registros.push({ modulo: a.modulo, registro_id: a.id, ref_local: a.ref_local, estado: a.estado, tipo: a.tipo, datos, evidencias, actualizado_en: actualizado });
      ids.add(a.id);
    });

    /* Formularios con contenido que nunca se guardaron ni se vincularon: no tienen actividad en el índice. */
    if (auto && auto.data && !auto.activeDraft && hayAlmacen(auto.data) && !(auto.data.registroId && ids.has(auto.data.registroId))) {
      registros.push({ modulo: 'almacen', registro_id: auto.data.registroId || null, ref_local: '__autoguardado__', estado: 'en_curso', tipo: auto.data.tipo || 'CARGA',
        datos: auto.data, evidencias: { certificado: certificadoEnPantalla(null) }, actualizado_en: iso(auto.updated) });
    }
    if (cb && cb.actual && !cb.actual.editandoId && hayCombustible(cb.actual.datos, cb.actual.evidencias) && !(cb.actual.registroId && ids.has(cb.actual.registroId))) {
      registros.push({ modulo: 'combustible', registro_id: cb.actual.registroId, ref_local: '__actual__', estado: 'en_curso', tipo: 'COMBUSTIBLE',
        datos: cb.actual.datos, evidencias: cb.actual.evidencias, actualizado_en: cb.actual.actualizado });
    }

    return { ahora: new Date().toISOString(), fuente: 'local', combustibleDisponible: !!cb, registros, jornadas, vinculos: indice.vinculos || [] };
  }

  R.registrarFuente({ nombre: 'local', leerSnapshot });
})();
