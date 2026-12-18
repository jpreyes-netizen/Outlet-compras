// ═══════════════════════════════════════════════════════════════════════════
// Alcance por sucursal de los casos de Postventa (17-12-2026, decisión JP)
//
// Aplica el alcance de la capability pv.casos que se configura en
// Administración › Permisos:
//   'sucursal' → el usuario ve solo los casos de la sucursal que tiene asignada
//                en usuario_acceso (app postventa); si no tiene, cae a usuarios.sucursal_id
//   'all'      → ve los casos de todas las sucursales
// El admin del ERP siempre ve todas. Hoy solo el rol Operaciones está en 'sucursal'.
//
// Maipú tiene dos códigos en casos_postventa: suc-mp (el del formulario de la
// app) y suc-maipu (el canónico del ERP). Se tratan como la misma sucursal.
// ═══════════════════════════════════════════════════════════════════════════
import { preloadCaps, userScopeSync } from '../core/permisos'

const EQUIVALENTES = {
  'suc-mp':    ['suc-mp', 'suc-maipu'],
  'suc-maipu': ['suc-mp', 'suc-maipu'],
}

// null = ve todas las sucursales · array = códigos de casos_postventa.sucursal que puede ver
export async function sucursalesCasosPv(cu) {
  if (!cu?.id) return null
  await preloadCaps(cu, 'postventa')
  const suc = userScopeSync(cu, 'postventa', 'pv.casos')
  if (!suc) return null
  return EQUIVALENTES[suc] || [suc]
}
