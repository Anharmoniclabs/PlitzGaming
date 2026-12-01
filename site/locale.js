// Message keys also supply the English fallback. User preferences are browser-local.
const spanish = {
  'Race four hovercraft around Meridian Run in Slipstream, a playable Plitz Engine arcade game.': 'Compite contra cuatro aerodeslizadores en Meridian Run, un juego de carreras impulsado por Plitz Engine.',
  'Game controls': 'Controles del juego', 'Enable sound': 'Activar sonido', 'Mute sound': 'Silenciar',
  'Sound off': 'Sin sonido', 'Sound on': 'Con sonido', 'Controls': 'Controles', 'Pause race': 'Pausar carrera', 'Pause': 'Pausa',
  'Live view of Meridian Run race circuit': 'Vista en vivo del circuito Meridian Run', 'Anti-gravity racing': 'Carreras antigravedad',
  'Race four rivals through the sweeping turns of Meridian Run.': 'Compite contra cuatro rivales en las curvas de Meridian Run.',
  'Start race':'Iniciar carrera', 'Loading engine':'Cargando motor', 'Track workshop':'Editor de pista', 'Resume saved race':'Continuar carrera guardada',
  'Race instrumentation':'Indicadores de carrera', 'Position':'Puesto', 'Lap':'Vuelta', 'Race time':'Tiempo', 'Lap progress':'Progreso de la vuelta',
  'Boost reserve':'Reserva de impulso', 'BOOST':'IMPULSO', 'Starting grid':'Parrilla de salida', 'GO':'YA',
  'Race control':'Control de carrera', 'Race paused':'Carrera en pausa', 'Resume race':'Continuar', 'Restart race':'Reiniciar',
  'Save race':'Guardar carrera', 'Race saved':'Carrera guardada', 'Race briefing':'Volver al menú', 'Selected circuit':'Circuito elegido',
  'Lap distance':'Distancia', 'Laps':'Vueltas', 'Grid':'Parrilla', 'PILOTS':'PILOTOS', 'Meridian Run circuit outline':'Trazado de Meridian Run',
  'Meridian Run track layout':'Trazado de Meridian Run', 'Pilot briefing':'Guía de pilotaje', 'Close controls':'Cerrar controles',
  'Steer left':'Girar a la izquierda', 'Steer right':'Girar a la derecha', 'Steer':'Girar', 'Accelerate':'Acelerar', 'Brake':'Frenar',
  'Boost':'Impulso', 'BRK':'FRE', 'GAS':'GAS', 'Language':'Idioma',
  'On touchscreens, hold GAS and use the steering buttons. On a standard gamepad, steer with the left stick, accelerate with RT, brake with LT, and hold A to boost.':'En pantallas táctiles, mantén GAS y usa los botones para girar. Con un mando estándar, gira con la palanca izquierda, acelera con RT, frena con LT y usa A para activar el impulso.',
  'Race complete':'Carrera terminada', 'First place!':'¡Primer puesto!', 'Race again':'Volver a correr', 'New personal best':'Nuevo récord personal',
  'Personal best':'Récord personal', 'Race paused.':'Carrera en pausa.', 'Race resumed.':'Carrera reanudada.', 'Final lap':'Última vuelta',
  'Starting grid. Three.':'Parrilla de salida. Tres.', 'Go!':'¡Ya!', 'Boost recharged':'Impulso recargado', 'Barrier contact':'Choque con la barrera', 'Boost engaged':'Impulso activado',
  'Save unavailable for this circuit':'Partida no disponible para este circuito', 'Storage unavailable':'No se puede guardar',
  'Audio playback is unavailable.':'Audio no disponible.', 'Reload game':'Recargar juego',
  'The race could not start. Reload to try again.':'No se pudo iniciar la carrera. Recarga la página para volver a intentarlo.',
  'of':'de', 'Handling':'Conducción', 'Event':'Evento', 'Circuit race':'Carrera de circuito', 'Balanced':'Equilibrado', 'Agile':'Ágil', 'Heavy':'Pesado',
  'Adaptive music':'Música adaptativa', 'Gates':'Puertas', 'Time left':'Tiempo restante', 'Start relay':'Iniciar relevo', 'Time expired':'Tiempo agotado', 'Relay complete':'Relevo completado', 'Retry relay':'Repetir relevo', 'Next gate':'Próxima puerta', 'Left lane':'A la izquierda', 'Right lane':'A la derecha', 'Center lane':'En el centro', 'Gate cleared':'Puerta superada',
  'Cross three marked recharge gates in order before the 95-second timer runs out.':'Cruza tres puertas de recarga en orden antes de que se agoten los 95 segundos.',
  'Add at least three recharge pads in the workshop to play Midnight Relay.':'Añade al menos tres zonas de recarga en el editor para jugar Midnight Relay.'
};
let language = 'en';
export function t(key) { return (language === 'es' && spanish[key]) || key; }
export function setLanguage(code) {
  language = code === 'es' ? 'es' : 'en';
  document.documentElement.lang = language;
  for (const el of document.querySelectorAll('[data-msg]')) el.textContent = t(el.dataset.msg);
  for (const el of document.querySelectorAll('[data-aria]')) el.setAttribute('aria-label',t(el.dataset.aria));
  const description = document.querySelector('meta[name="description"]');
  description.content = t(description.dataset.key);
  try { localStorage.setItem('plitz.arcade.locale',language); } catch {}
  return language;
}
export function preferredLanguage() {
  try {
    const pref = localStorage.getItem('plitz.arcade.locale');
    if (pref === 'es' || pref === 'en') return pref;
  } catch {}
  return navigator.language?.toLowerCase().startsWith('es') ? 'es' : 'en';
}
