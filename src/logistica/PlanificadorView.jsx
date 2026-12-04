// ═══════════════════════════════════════════════════════════════════════════
// Planificación de turnos y tareas (Logística)
// Paquete de Christian Reyes (03-12-2026) adaptado al ERP el 04-12-2026.
//
// La planificación es una página propia (public/planificador/index.html) que se
// abre en un marco dentro de Logística, en el mismo origen: usa el cliente de
// Supabase y la sesión del ERP, que esta pantalla le deja en
// window.__PLANIFICADOR_ERP__. No tiene llaves ni guardado propio.
//
// Quién entra y con qué rol (director, gerencia o jefatura de un centro) lo
// decide la base: planificador_permisos / planificador_mi_permiso, a partir de
// los accesos de Logística. Esta pantalla no filtra nada por su cuenta.
// ═══════════════════════════════════════════════════════════════════════════
import { useLayoutEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'

const RUTA = '/planificador/index.html'

export default function PlanificadorView() {
  const caja = useRef(null)
  const [alto, setAlto] = useState(0)

  // El cliente se publica antes de montar el marco: la página lo lee al cargar.
  useLayoutEffect(() => {
    window.__PLANIFICADOR_ERP__ = { supabase }
    const medir = () => {
      const top = caja.current ? caja.current.getBoundingClientRect().top : 0
      setAlto(Math.max(480, Math.floor(window.innerHeight - top - 4)))
    }
    medir()
    window.addEventListener('resize', medir)
    return () => {
      window.removeEventListener('resize', medir)
      delete window.__PLANIFICADOR_ERP__
    }
  }, [])

  return (
    <div ref={caja} style={{ width: '100%', height: alto || 480 }}>
      {alto > 0 && (
        <iframe
          title="Planificación de turnos y tareas"
          src={RUTA}
          style={{ width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent' }}
        />
      )}
    </div>
  )
}
