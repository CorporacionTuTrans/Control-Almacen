(() => {
'use strict';
const ROOT='https://xpbmvtainyjgsrwzwylm.supabase.co';
const KEY='sb_publishable_LYiN60ZEBQbEPlXcBLtKrA_Tjdw6oJY';
let token='',refresh='',admin=false,deleteAvailable=false,busy=false,loading=false,requestVersion=0,tableRows=[];
const $=id=>document.getElementById(id);
const status=(t,tipo='',login=!admin)=>{
 const el=$(login?'adminLoginStatus':'adminStatus');el.textContent=t;
 el.toggleAttribute('data-error',tipo==='error');el.toggleAttribute('data-ok',tipo==='ok');
};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normalized=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const label=r=>r.nombre||r.placa||'Registro';
const tipos={TRACTO:'Tracto',ACOPLADO:'Acoplado',CAMION:'Camión'};
async function call(action,params={}){
 const r=await fetch(ROOT+'/functions/v1/almacen-admin',{method:'POST',headers:{apikey:KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action,...params})});
 const j=await r.json();if(!r.ok)throw Error(j.error||'Error del servidor');return j;
}
function showPass(show){$('adminPass').type=show?'text':'password';$('adminShowPass').textContent=show?'Ocultar':'Mostrar';$('adminShowPass').setAttribute('aria-pressed',String(show));$('adminShowPass').setAttribute('aria-label',show?'Ocultar contraseña':'Mostrar contraseña')}
function resetEditor(){
 const vehicle=$('adminTable').value==='vehiculos';
 $('adminId').value='';$('adminName').value='';$('adminType').value='TRACTO';
 $('adminTypeWrap').hidden=!vehicle;
 $('adminNameLabel').textContent=vehicle?'Placa':'Nombre completo';$('adminName').placeholder=vehicle?'Ej. ABC123':'Nombre completo';
 $('adminEditorTitle').textContent='Agregar registro';$('adminSave').textContent='Agregar registro';$('adminCancelEdit').hidden=true;
}
function controls(){
 $('adminTable').disabled=busy;
 $('adminSave').disabled=busy||loading;
 $('adminCancelEdit').disabled=busy;
 $('adminRows').querySelectorAll('button').forEach(b=>{b.disabled=busy||loading||b.dataset.blocked==='true'});
}
async function login(e){
 e.preventDefault();if($('adminSubmit').disabled)return;
 const username=$('adminUser').value.trim().toLowerCase();
 if(!/^[a-z0-9._-]{3,40}$/.test(username)){status('Ingresa un usuario válido.','error',true);return}
 $('adminSubmit').disabled=true;$('adminSubmit').textContent='Verificando…';status('','',true);
 try{
 const r=await fetch(ROOT+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify({email:username+'@admin.tutrans.invalid',password:$('adminPass').value})});
 const data=await r.json();if(!r.ok)throw Error('Usuario o contraseña incorrectos.');
 token=data.access_token;refresh=data.refresh_token;const checked=await call('check');deleteAvailable=checked.puedeEliminar===true;admin=true;
 $('adminLoginCard').hidden=true;$('adminManager').hidden=false;$('adminPass').value='';showPass(false);resetEditor();
 await load();
 }catch(e){token='';refresh='';admin=false;status(e.message,'error',true)}
 finally{$('adminSubmit').disabled=false;$('adminSubmit').textContent='Iniciar sesión'}
}
async function renew(){
 if(!refresh)return;
 const original=refresh;
 try{
 const r=await fetch(ROOT+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:original})});
 if(!admin||refresh!==original)return;
 if(!r.ok){logout();return}const d=await r.json();token=d.access_token;refresh=d.refresh_token;
 }catch(e){/* mantener la sesión hasta el siguiente intento */}
}
function logout(){
 token='';refresh='';admin=false;deleteAvailable=false;busy=loading=false;requestVersion++;tableRows=[];
 $('adminManager').hidden=true;$('adminLoginCard').hidden=false;$('adminPass').value='';showPass(false);
 $('adminRows').replaceChildren();$('adminCount').textContent='';resetEditor();status('Sesión cerrada.','ok',true);
}
function renderRows(){
 $('adminDeleteHint').textContent=deleteAvailable?'Para eliminar definitivamente un registro, desactívalo primero. Los registros vinculados a operaciones se conservan.':'La eliminación definitiva requiere habilitación en el servidor. Puedes desactivar o reactivar registros.';
 const q=normalized($('adminSearch').value.trim()),filter=$('adminFilter').value;
 const rows=tableRows.filter(r=>(!q||normalized(label(r)+' '+(tipos[r.tipo]||'')).includes(q))&&(filter==='todos'||(filter==='activos'?r.activo:!r.activo)));
 $('adminCount').textContent=rows.length+' de '+tableRows.length;
 $('adminRows').innerHTML=rows.length?rows.map(r=>{
 const id=Number(r.id);if(!Number.isSafeInteger(id)||id<=0)return '';
 return `<div class="ta-row"><div class="ta-row-info"><span class="ta-row-name">${esc(label(r))}${r.tipo?' · '+esc(tipos[r.tipo]||r.tipo):''}</span><span class="ta-chip${r.activo?'':' ta-chip--off'}">${r.activo?'Activo':'Inactivo'}</span></div><div class="ta-row-actions"><button type="button" data-edit="${id}">Editar</button><button type="button" data-toggle="${id}">${r.activo?'Desactivar':'Reactivar'}</button><button type="button" class="ta-delete" data-delete="${id}"${!deleteAvailable?' data-blocked="true" disabled title="Eliminación definitiva aún no habilitada"':r.activo?' data-blocked="true" disabled title="Desactiva primero el registro"':''}>Eliminar</button></div></div>`;
 }).join(''):'<div class="ta-empty">No se encontraron registros.</div>';
 controls();
}
async function load(message=''){
 if(!admin)return;
 const version=++requestVersion,table=$('adminTable').value;loading=true;controls();
 status('Cargando directorio…');
 try{
 const res=await call('list',{table});
 if(!admin||version!==requestVersion)return;
 tableRows=Array.isArray(res.rows)?res.rows:[];renderRows();
 status(message,message?'ok':'');
 }catch(e){if(admin&&version===requestVersion){tableRows=[];renderRows();status(e.message,'error')}}
 finally{if(version===requestVersion){loading=false;controls()}}
}
async function mutate(action,params,message,reset=false){
 if(!admin||busy||loading)return;
 busy=true;const version=requestVersion;controls();status('Guardando cambios…');
 try{
 await call(action,params);
 if(!admin||version!==requestVersion)return;
 if(reset)resetEditor();
 await load(message);
 try{await window.tutransRefreshCatalogs?.()}catch{}
 }catch(e){if(admin)status(e.message,'error')}
 finally{busy=false;controls()}
}
async function save(){
 const table=$('adminTable').value,id=$('adminId').value,name=$('adminName').value.trim();
 if(!name){status('Completa '+(table==='vehiculos'?'la placa.':'el nombre.'),'error');$('adminName').focus();return}
 const params={table,...(table==='vehiculos'?{placa:name,tipo:$('adminType').value}:{nombre:name})};
 if(id)params.id=Number(id);
 await mutate('save',params,id?'Registro editado correctamente.':'Registro agregado correctamente.',true);
}
$('adminLogin').addEventListener('submit',login);
$('adminShowPass').addEventListener('click',()=>showPass($('adminPass').type==='password'));
$('adminLogout').addEventListener('click',logout);
$('adminTable').addEventListener('change',()=>{resetEditor();$('adminSearch').value='';$('adminFilter').value='todos';tableRows=[];renderRows();load()});
$('adminSearch').addEventListener('input',renderRows);$('adminFilter').addEventListener('change',renderRows);
$('adminSave').addEventListener('click',save);$('adminCancelEdit').addEventListener('click',resetEditor);
$('adminRows').addEventListener('click',async e=>{
 if(!admin||busy||loading)return;
 const b=e.target.closest('button');if(!b)return;
 const id=Number(b.dataset.edit||b.dataset.toggle||b.dataset.delete),r=tableRows.find(x=>Number(x.id)===id);
 if(!r)return;const table=$('adminTable').value;
 if(b.dataset.edit){$('adminId').value=r.id;$('adminName').value=label(r);if(r.tipo)$('adminType').value=r.tipo;$('adminEditorTitle').textContent='Editar registro';$('adminSave').textContent='Guardar cambios';$('adminCancelEdit').hidden=false;$('adminName').focus();$('adminName').scrollIntoView({block:'center',behavior:'smooth'});return}
 if(b.dataset.toggle){
 const activar=!r.activo;
 if(!confirm((activar?'¿Reactivar ':'¿Desactivar ')+label(r)+'? '+(activar?'Volverá a estar disponible para los conductores.':'Dejará de estar disponible, pero se podrá reactivar.')))return;
 await mutate('toggle',{table,id,activo:activar},activar?'Registro reactivado.':'Registro desactivado.',String($('adminId').value)===String(id));return;
 }
 if(b.dataset.delete){
 if(!deleteAvailable){status('La eliminación definitiva aún no está habilitada.','error');return}
 if(r.activo){status('Desactiva primero el registro.','error');return}
 if(!confirm('¿Eliminar definitivamente '+label(r)+'? Esta acción no se puede deshacer. Si tiene operaciones vinculadas, se rechazará la eliminación.'))return;
 await mutate('delete',{table,id},'Registro eliminado definitivamente.',String($('adminId').value)===String(id));
 }
});
setInterval(()=>{if(admin)renew()},45*60*1000);
})();
