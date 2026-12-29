// ═══════════════════════════════════════════════════════════════════════════
// cargaPorApp.jsx — cada aplicación del ERP se baja al entrar en ella
//
// Antes el navegador recibía las doce aplicaciones juntas (10 MB) aunque se usara
// una. Ahora el arranque trae lo común y la aplicación que se abre.
//
// Tras una publicación, los archivos de la versión anterior dejan de existir. A una
// pestaña que quedó abierta y entra a otra aplicación se la recarga una sola vez,
// para que tome la versión nueva. Si aun así no carga (sin internet), se dice qué
// pasó y se ofrece reintentar. Nunca se recarga dentro de una aplicación ya abierta:
// ahí se perdería lo que la persona esté escribiendo.
// ═══════════════════════════════════════════════════════════════════════════
import { lazy, Suspense, Component } from 'react'

const CLAVE = 'erp_recarga_por_version'
const ESPERA = 60000   // dos fallas en menos de un minuto no son una versión nueva: no se insiste

/** ¿Corresponde recargar? Solo con internet y si no se recargó hace menos de un minuto. */
function convieneRecargar(ultima, ahora, enLinea) {
  return !!enLinea && !(Number(ultima) > 0 && ahora - Number(ultima) < ESPERA)
}
function recargarUnaVez() {
  try {
    if (!convieneRecargar(sessionStorage.getItem(CLAVE), Date.now(), navigator.onLine)) return false
    sessionStorage.setItem(CLAVE, String(Date.now()))
  } catch { return false }   // sin almacenamiento no se puede asegurar que sea una sola vez
  window.location.reload()
  return true
}

/** Componente que se baja al usarlo. cargar: () => import('…'); nombre: el export. */
export function porPartes(cargar, nombre) {
  let promesa = null
  const traer = () => (promesa ||= cargar().catch(e => { promesa = null; throw e }))
  const Comp = lazy(() => traer().then(m => ({ default: m[nombre] }), e => {
    if (recargarUnaVez()) return new Promise(() => {})   // la página ya se está recargando
    throw Object.assign(new Error(`No se pudo bajar ${nombre}: ${e?.message || e}`), { esDescarga: true })
  }))
  Comp.precargar = () => { traer().catch(() => {}) }
  return Comp
}

const caja = { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#F4F5F7', padding: 20, fontFamily: '-apple-system,BlinkMacSystemFont,system-ui,sans-serif' }

const boton = { border: '1px solid #16213e', borderRadius: 10, padding: '11px 20px', fontSize: 15, fontWeight: 700, cursor: 'pointer' }
const volverAlInicio = () => { try { localStorage.removeItem('outlet_app_actual') } catch { /* igual se recarga */ } window.location.reload() }

const Cargando = ({ chico }) => <div style={chico ? { padding: 32, textAlign: 'center' } : caja} role="status"><div style={{ fontSize: 16, fontWeight: 700, color: '#1C1C1E' }}>Abriendo…</div></div>

/** Solo atrapa el error de descarga. Los demás siguen su camino, como hasta ahora. */
class ErrorDeCarga extends Component {
  state = { falla: false }
  static getDerivedStateFromError(e) {
    if (e?.esDescarga) return { falla: true }
    throw e
  }
  render() {
    if (!this.state.falla) return this.props.children
    return (
      <div style={caja}>
        <div style={{ maxWidth: 420, background: '#fff', borderRadius: 14, padding: 24, border: '1px solid #E5E5EA', textAlign: 'center' }}>
          <div style={{ fontSize: 17, fontWeight: 800, color: '#1C1C1E', marginBottom: 8 }}>No se pudo abrir esta aplicación</div>
          <div style={{ fontSize: 14, color: '#48484A', lineHeight: 1.5, marginBottom: 16 }}>Revisa tu conexión a internet y vuelve a intentar.</div>
          <button onClick={() => window.location.reload()} style={{ ...boton, background: '#16213e', color: '#fff' }}>Reintentar</button>
          <button onClick={volverAlInicio} style={{ ...boton, background: '#fff', color: '#16213e', marginLeft: 8 }}>Ir al inicio</button>
        </div>
      </div>
    )
  }
}

/** Marco de una aplicación: aviso mientras baja y mensaje si no se pudo bajar. chico: va dentro de otra pantalla. */
export function MarcoApp({ children, chico = false }) {
  return <ErrorDeCarga><Suspense fallback={<Cargando chico={chico} />}>{children}</Suspense></ErrorDeCarga>
}
