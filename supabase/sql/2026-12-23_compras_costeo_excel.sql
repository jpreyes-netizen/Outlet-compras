-- ════════════════════════════════════════════════════════════════════
-- COMPRAS · Excel del costeo anexado a la OC (23-12-2026)
-- Al anexar un costeo se guarda su Excel en el bucket privado cmp-costeos, en <OC>/<costeo>.xlsx. La ruta queda en el
-- costeo (costeos_oc.archivo_url y archivo_nombre) y en su registro de la bitácora (firmas.comentario).
-- Lo guardan y lo ven solo quienes tienen el permiso «Ver Costeo IMP» (cmp.costeo). No hay políticas de update ni delete:
-- desde la app un Excel guardado no se reemplaza ni se borra.
-- Aditivo: no cambia tablas, costeos ni permisos existentes.
-- ════════════════════════════════════════════════════════════════════

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cmp-costeos', 'cmp-costeos', false, 5242880, array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;

drop policy if exists cmp_costeos_obj_sel on storage.objects;
create policy cmp_costeos_obj_sel on storage.objects for select to authenticated using (
  bucket_id = 'cmp-costeos'
  and exists (select 1 from public.usuarios u
               where u.auth_uid = (select auth.uid()) and coalesce(u.activo, true)
                 and (u.rol = 'admin' or public.fn_cmp_tiene_capacidad(u.id, 'cmp.costeo'))));

-- Solo el archivo de un costeo que existe: <OC>/<costeo>.xlsx
drop policy if exists cmp_costeos_obj_ins on storage.objects;
create policy cmp_costeos_obj_ins on storage.objects for insert to authenticated with check (
  bucket_id = 'cmp-costeos'
  and exists (select 1 from public.usuarios u
               where u.auth_uid = (select auth.uid()) and coalesce(u.activo, true)
                 and (u.rol = 'admin' or public.fn_cmp_tiene_capacidad(u.id, 'cmp.costeo')))
  and exists (select 1 from public.costeos_oc c where objects.name = c.oc_id || '/' || c.id || '.xlsx'));

comment on column public.costeos_oc.archivo_url    is 'Excel del costeo: bucket y ruta (cmp-costeos/<OC>/<costeo>.xlsx). Bucket privado, se baja desde la app.';
comment on column public.costeos_oc.archivo_nombre is 'Nombre con que se baja el Excel del costeo: tipo, OC, fecha y hora en que se anexó.';

-- Volver atrás: revertir la pantalla y después
--   drop policy if exists cmp_costeos_obj_ins on storage.objects;
--   drop policy if exists cmp_costeos_obj_sel on storage.objects;
-- El bucket se deja: guarda los Excel ya anexados.
