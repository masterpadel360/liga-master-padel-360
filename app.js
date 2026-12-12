/**
 * MASTER PÁDEL 360 — app.js
 * =======================================================================
 * Cliente HTTP contra la Web App de Apps Script (fetch con respaldo
 * JSONP). Esta parte NO cambió respecto de la versión anterior que ya
 * comprobaste funcionando: mismo API_URL, mismo apiFetch, mismos nombres
 * de acción, mismo caché de 45s del lado del servidor.
 *
 * IMPORTANTE: reemplazá la constante API_URL de acá abajo por la URL de
 * TU deployment de Apps Script (la misma que ya tenías configurada).
 */
// ------------------------------------------------------------
// SERVIDOR (interruptor de la mudanza a Cloudflare)
// ------------------------------------------------------------
// BACKEND_URL = dirección del Worker de Cloudflare (liga-360-api). Con
// esto completo, TODA la app (posiciones, fixture, reservas y panel de
// organizador) usa Cloudflare + D1. Si se deja vacío, la app vuelve a
// usar los dos proyectos viejos de Apps Script, tal cual antes -- sirve
// como "botón de emergencia" para volver atrás en un minuto.
var BACKEND_URL = 'https://liga-360-api.gabohuppi22.workers.dev/';
var USA_CLOUDFLARE_ = !!BACKEND_URL;
var API_URL = BACKEND_URL || 'https://script.google.com/macros/s/AKfycbxebUf2uSFTtcyrySuK_budugkr4Ai5gV8R5gBgYabgO0relQ0jaC7ljvLX6wz_rU0t/exec';

// Antes, este fetch() no tenía ningún límite de tiempo propio: si
// colgaba (una red móvil rara, un DNS lento, etc.) el navegador podía
// tardar decenas de segundos en darse por vencido solo, y recién ahí
// caía al respaldo JSONP -- toda la app se sentía "trabada" mientras
// tanto. Ahora, si no responde en API_TIMEOUT_MS_, se corta solo y pasa
// al respaldo mucho antes. No cambia nada cuando la red funciona bien:
// simplemente deja de haber un cuelgue sin techo cuando no.
//
// 15s y no menos: medido en vivo contra el backend real, una llamada
// normal (sin caché del lado del servidor todavía) puede tardar
// tranquilamente 6-8s. Un timeout más corto (7s, el valor anterior)
// llegaba a cortar pedidos que iban a responder bien solos, y el
// "respaldo" JSONP no es gratis -- rehace la misma llamada lenta desde
// cero. Cortar antes de tiempo termina saliendo más lento, no más rápido.
var API_TIMEOUT_MS_ = USA_CLOUDFLARE_ ? 10000 : 15000;

// ============================================================
// Cliente de API: intenta fetch() normal; si falla, cae a JSONP.
// ============================================================
var apiPromesasUrl_ = {};
function apiFetch(accion, params) {
  params = params || {};
  var qs = Object.keys(params).reduce(function (arr, k) {
    if (params[k] !== undefined && params[k] !== null) {
      arr.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    return arr;
  }, ['accion=' + encodeURIComponent(accion)]).join('&');
  var url = API_URL + '?' + qs;

  // Última defensa contra pedidos idénticos simultáneos. Aunque dos
  // partes distintas de la app lleguen a apiFetch con la misma URL,
  // comparten una sola llamada real al backend.
  if (apiPromesasUrl_[url]) return apiPromesasUrl_[url];
  var p = apiFetchJson_(url).catch(function () { return apiFetchJsonp_(url); });
  apiPromesasUrl_[url] = p;
  function liberar() { if (apiPromesasUrl_[url] === p) delete apiPromesasUrl_[url]; }
  p.then(liberar, liberar);
  return p;
}

function apiFetchJson_(url) {
  return fetchConTimeout_(url, { method: 'GET' }, API_TIMEOUT_MS_)
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (payload) {
      if (!payload || !payload.ok) throw new Error((payload && payload.error) || 'Error desconocido');
      return payload.data;
    });
}

var jsonpContador_ = 0;
function apiFetchJsonp_(url) {
  return new Promise(function (resolve, reject) {
    var cb = 'mp360cb_' + (jsonpContador_++);
    var script = document.createElement('script');
    var resuelto = false;

    function limpiar() {
      delete window[cb];
      if (script.parentNode) script.parentNode.removeChild(script);
    }

    window[cb] = function (payload) {
      resuelto = true;
      limpiar();
      if (payload && payload.ok) resolve(payload.data);
      else reject(new Error((payload && payload.error) || 'Error desconocido'));
    };
    script.src = url + '&callback=' + cb;
    script.onerror = function () { limpiar(); reject(new Error('No se pudo conectar con el servidor.')); };
    document.body.appendChild(script);

    setTimeout(function () {
      if (!resuelto) { limpiar(); reject(new Error('Tiempo de espera agotado.')); }
    }, 12000);
  });
}

// ============================================================
// Estado global de la SPA
// ============================================================
var CATEGORIAS = [];
var categoriaActual = null;
var pantallaActual = 'inicio';
var cache_ = {};
var fechaPorCategoria = {};

// Cache local corto para Fixture: permite volver a entrar/recargar sin
// esperar otra vez a Apps Script. La red sigue refrescando en segundo
// plano, así que la planilla continúa siendo la fuente de verdad.
var LS_FIXTURE_CACHE_ = 'mp360_fixture_cache_v1';
var FIXTURE_CACHE_TTL_MS_ = 5 * 60 * 1000;
function leerFixtureLocal_(cat) {
  try {
    var all = JSON.parse(localStorage.getItem(LS_FIXTURE_CACHE_) || '{}');
    var item = all[cat];
    if (!item || !item.ts || !item.datos) return null;
    if (Date.now() - item.ts > FIXTURE_CACHE_TTL_MS_) return null;
    return item.datos;
  } catch (e) { return null; }
}
function guardarFixtureLocal_(cat, datos) {
  try {
    var all = JSON.parse(localStorage.getItem(LS_FIXTURE_CACHE_) || '{}');
    all[cat] = { ts: Date.now(), datos: datos };
    localStorage.setItem(LS_FIXTURE_CACHE_, JSON.stringify(all));
  } catch (e) { /* cache opcional */ }
}
var fotosCache_ = [];
var filtroFotoActual = 'Todas';

// ============================================================
// Caché con deduplicado de pedidos en vuelo.
// =======================================================================
// Antes, cada pantalla chequeaba "cache_[clave]" antes de pedir red, pero
// eso solo evita un pedido SI EL ANTERIOR YA TERMINÓ. Si el jugador
// elegía categoría (dispara la precarga en segundo plano de Posiciones/
// Fixture/Resultados) y enseguida tocaba "Posiciones" antes de que esa
// precarga terminara, "cache_" todavía estaba vacío y se disparaba un
// SEGUNDO pedido idéntico en paralelo -- el doble de tráfico y el doble
// de consumo de cuota de Apps Script por la misma pantalla. Acá se
// recuerda también la PROMESA en vuelo (no solo el resultado ya
// resuelto): un segundo pedido a la misma clave mientras el primero
// sigue viajando reutiliza esa misma promesa en vez de disparar otro
// fetch.
var cachePromesas_ = {};
function pedirConCache_(clave, pedirFn) {
  if (cache_[clave]) return Promise.resolve(cache_[clave]);
  if (cachePromesas_[clave]) return cachePromesas_[clave];
  var p = pedirFn().then(function (datos) {
    cache_[clave] = datos;
    delete cachePromesas_[clave];
    return datos;
  }).catch(function (err) {
    delete cachePromesas_[clave];
    throw err;
  });
  cachePromesas_[clave] = p;
  return p;
}

// Igual que pedirConCache_, pero SIN el atajo de "si ya está en cache_,
// devolvelo sin pedir nada" -- lo usan los pings de "entrada en calor"
// (calentarReservasApi_ y el refresco silencioso tras un retenerTurno
// fallido), que a propósito quieren datos frescos de la red aunque ya
// haya algo en caché. Lo que SÍ comparten con pedirConCache_ es
// cachePromesas_: si para la misma clave ya hay un pedido reciclado en
// vuelo (sea de acá o de un pedirConCache_ normal), lo reutilizan en vez
// de disparar un fetch nuevo.
//
// Por qué hace falta esto -- bug real medido en producción, no una
// suposición: el keep-alive (cada 4 minutos, ver iniciarKeepAlive_) y una
// acción real del jugador (por ejemplo, tocar "Elegir otro turno" después
// de que venciera una retención) pueden coincidir casi en el mismo
// instante. Antes de este arreglo, cada uno disparaba su PROPIO fetch()
// independiente a "disponibilidad" -- y se confirmó en vivo que cuando
// eso pasa, Apps Script/Google devuelven 404 ("No se pudo abrir el
// archivo en este momento") en LOS DOS pedidos, no en uno solo. No hace
// falta que el jugador haga nada raro para toparse con esto: alcanza con
// tener la pestaña abierta el tiempo suficiente para que el keep-alive
// tickee justo cuando se vuelve a pedir disponibilidad.
function pedirSinDuplicarEnVuelo_(clave, pedirFn) {
  if (cachePromesas_[clave]) return cachePromesas_[clave];
  var p = pedirFn().then(function (datos) {
    delete cachePromesas_[clave];
    return datos;
  }).catch(function (err) {
    delete cachePromesas_[clave];
    throw err;
  });
  cachePromesas_[clave] = p;
  return p;
}

// ============================================================
// Categoría guardada del jugador (localStorage)
// ============================================================
var LS_CATEGORIA_ = 'mp360_categoria';
function guardarCategoriaElegida_(cat) {
  try { localStorage.setItem(LS_CATEGORIA_, cat); } catch (e) { /* storage no disponible: no rompe la app */ }
}
function borrarCategoriaGuardada_() {
  try { localStorage.removeItem(LS_CATEGORIA_); } catch (e) { /* nada que borrar si no hay storage */ }
}
function leerCategoriaGuardada_() {
  try { return localStorage.getItem(LS_CATEGORIA_); } catch (e) { return null; }
}

// ============================================================
// Caché de CATEGORIAS entre visitas (localStorage, "stale-while-revalidate")
// ============================================================
// CATEGORIAS casi no cambia (solo cuando el admin arma una liga nueva),
// pero arrancarApp_ la pedía de cero en CADA carga de página vía
// apiFetch('bootstrap') -- el jugador se quedaba mirando el selector de
// categoría vacío varios segundos en cada visita, aunque fuera la MISMA
// lista de siempre. Ahora, si hay una copia local de menos de
// CATEGORIAS_CACHE_TTL_MS_, se usa para pintar el selector DE INMEDIATO,
// sin esperar red. El pedido real a apiFetch('bootstrap') sigue
// disparándose igual que antes, sin excepción -- sigue siendo la fuente
// de verdad: cuando responde, pisa CATEGORIAS/categoriaActual con el dato
// fresco (ver arrancarApp_) y vuelve a guardar la copia local. Si el
// admin borra o agrega una categoría, el jugador la ve apenas esa
// respuesta real llegue -- unos segundos más tarde, nunca más que eso.
var LS_CATEGORIAS_CACHE_ = 'mp360_categorias_cache';
var CATEGORIAS_CACHE_TTL_MS_ = 10 * 60 * 1000;
function leerCategoriasCache_() {
  try {
    var raw = localStorage.getItem(LS_CATEGORIAS_CACHE_);
    if (!raw) return null;
    var obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.categorias) || !obj.ts) return null;
    if (Date.now() - obj.ts > CATEGORIAS_CACHE_TTL_MS_) return null;
    return obj.categorias;
  } catch (e) { return null; }
}
function guardarCategoriasCache_(categorias) {
  try {
    localStorage.setItem(LS_CATEGORIAS_CACHE_, JSON.stringify({ categorias: categorias, ts: Date.now() }));
  } catch (e) { /* storage no disponible: no rompe la app, solo no hay caché */ }
}

// "premios", "sobre-liga" y "contacto" son pantallas nuevas de este
// rediseño; "sobre-liga" y "contacto" no piden nada al backend (son
// contenido fijo editable directo en index.html), por eso no tienen
// caso en cargarPantalla_ más abajo.
var NAV_GRUPO = {
  inicio: 'inicio', posiciones: 'posiciones', fixture: 'fixture', resultados: 'resultados',
  mas: 'mas', playoffs: 'mas', fotos: 'mas', reglamento: 'mas', premios: 'mas',
  sponsors: 'mas', 'sobre-liga': 'mas', contacto: 'mas', reservar: 'mas', 'reserva-gestion': 'mas',
  'buscar-reserva': 'mas', 'admin-reservas': 'mas',
};

function esc_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function iniciales_(nombre) {
  return String(nombre || '').split(' / ').map(function (p) { return p.trim().charAt(0); }).join('').toUpperCase().slice(0, 2);
}
function uniq_(arr) {
  var visto = {}, out = [];
  arr.forEach(function (v) { if (v && !visto[v]) { visto[v] = true; out.push(v); } });
  return out;
}
function parsearSet_(texto) {
  var m = /^(\d{1,2})[-/\s]+(\d{1,2})$/.exec(String(texto || '').trim());
  return m ? { a: parseInt(m[1], 10), b: parseInt(m[2], 10) } : null;
}

// Una fila por pareja, una columna por set: nunca una secuencia de
// números pegada a un solo nombre que se pueda leer al revés.
function renderScoreboard_(parejaA, parejaB, sets, ganador) {
  var parsed = sets.map(parsearSet_);
  var aGana = ganador === parejaA;
  function celdas(lado) {
    return parsed.map(function (s) {
      if (!s) return '<span class="scoreboard-set">–</span>';
      var v = lado === 'a' ? s.a : s.b, o = lado === 'a' ? s.b : s.a;
      return '<span class="scoreboard-set' + (v > o ? ' mayor' : '') + '">' + v + '</span>';
    }).join('');
  }
  return '<div class="scoreboard">' +
    '<div class="scoreboard-row ' + (aGana ? 'win' : 'lose') + '">' +
    '<span class="avatar">' + iniciales_(parejaA) + '</span>' +
    '<span class="scoreboard-nombre">' + esc_(parejaA) + '</span>' +
    '<span class="scoreboard-sets">' + celdas('a') + '</span></div>' +
    '<div class="scoreboard-row ' + (aGana ? 'lose' : 'win') + '">' +
    '<span class="avatar">' + iniciales_(parejaB) + '</span>' +
    '<span class="scoreboard-nombre">' + esc_(parejaB) + '</span>' +
    '<span class="scoreboard-sets">' + celdas('b') + '</span></div>' +
    '</div>';
}

// Partido jugado (fixture y resultados). Si se ganó por W.O. porque el
// rival se dio de baja, se avisa en la tarjeta para que nadie piense que
// se jugó de verdad.
function renderTarjetaJugada_(p) {
  if (!p.wo) return '<div class="match-card">' + renderScoreboard_(p.parejaA, p.parejaB, p.sets, p.ganador) + '</div>';
  var deBaja = p.ganador === p.parejaA ? p.parejaB : p.parejaA;
  return '<div class="match-card match-wo"><span class="match-wo-tag">W.O. · pareja dada de baja</span>' +
    renderScoreboard_(p.parejaA, p.parejaB, p.sets, p.ganador) +
    '<span class="match-wo-nota">' + esc_(deBaja) + ' se dio de baja de la liga. El partido no se juega.</span></div>';
}

// ============================================================
// Navegación
// ============================================================
function irA(pantalla) {
  var destino = document.getElementById('screen-' + pantalla);
  if (!destino) return;

  // Si se toca la pantalla que ya está abierta, no volvemos a disparar
  // toda su lógica/carga. Esto evita dobles pedidos por taps repetidos.
  if (pantalla === pantallaActual && !destino.hidden) return;

  // Salir de "Reservar turno" en pleno checkout (sin confirmar) suelta la
  // retención: si no, el cruce quedaba trabado 10 minutos para todos
  // (ver "Retención: soltarla al salir del checkout").
  if (pantallaActual === 'reservar' && typeof reservarEnCheckout_ === 'function' && reservarEnCheckout_() && !reservaEnvioEnCurso_) {
    reservarVolverATurnos_();
  }

  var actual = document.getElementById('screen-' + pantallaActual);
  if (actual) actual.hidden = true;
  pantallaActual = pantalla;
  destino.hidden = false;
  document.querySelectorAll('.nav-item').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-nav') === NAV_GRUPO[pantalla]);
  });
  cargarPantalla_(pantalla);
  var body = document.getElementById('body');
  if (body) body.scrollTop = 0;
}

document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-go]');
  if (el) irA(el.getAttribute('data-go'));
});

function cargarPantalla_(pantalla) {
  // Sin categoría elegida todavía no hay nada que filtrar en estas tres
  // pantallas: mandamos al jugador de vuelta a Inicio a elegirla.
  if (!categoriaActual && (pantalla === 'posiciones' || pantalla === 'fixture' || pantalla === 'resultados')) {
    irA('inicio');
    return;
  }
  if (pantalla === 'posiciones') cargarPosiciones_();
  else if (pantalla === 'fixture') cargarFixture_();
  else if (pantalla === 'resultados') cargarResultados_();
  else if (pantalla === 'playoffs' || pantalla === 'reglamento' || pantalla === 'premios') cargarMas_();
  else if (pantalla === 'fotos') cargarFotos_();
  else if (pantalla === 'sponsors') cargarSponsors_();
  else if (pantalla === 'reservar') { calentarReservasApi_(); iniciarReservarSiHaceFalta_(); }
  else if (pantalla === 'buscar-reserva') { calentarReservasApi_(); buscarReservaResetForm_(); }
  else if (pantalla === 'admin-reservas') { if (window.Organizador) window.Organizador.abrir(); }
  // 'sobre-liga', 'contacto' y 'reserva-gestion' no piden nada acá: la
  // gestión de reserva se carga aparte, directo desde el arranque (ver
  // más abajo), porque depende del token de la URL, no de la navegación.
}

// ============================================================
// Selector de categoría (chips, compartido entre 3 pantallas)
// ============================================================
function pintarChipsCategoria_(contId) {
  document.getElementById(contId).innerHTML = CATEGORIAS.map(function (cat) {
    return '<button class="chip' + (cat === categoriaActual ? ' active' : '') + '" data-cat="' + esc_(cat) + '">' + esc_(cat) + '</button>';
  }).join('');
}
function elegirCategoria_(cat) {
  if (!cat) return;
  var cambioReal = (categoriaActual !== cat);
  categoriaActual = cat;
  document.querySelectorAll('.cat-chips .chip').forEach(function (c) {
    c.classList.toggle('active', c.getAttribute('data-cat') === categoriaActual);
  });
  guardarCategoriaElegida_(categoriaActual);
  actualizarSelectorInicio_(false);
  pintarFechaEnJuego_();

  // Un segundo tap sobre la misma categoría no debe volver a lanzar
  // precargas ni repintados. Era una fuente fácil de pedidos duplicados.
  if (!cambioReal) return;
  precargarPantallasCategoria_(categoriaActual);
  cargarPantalla_(pantallaActual);
}

// ============================================================
// Tap robusto sobre los chips de categoría (Pointer Events)
// ============================================================
// #inicioCats tiene scroll horizontal: el navegador suprime el click
// nativo apenas el dedo se mueve más de ~12-15px entre el touchstart y
// el touchend, algo muy común ahí (arrastre parcial para ver más
// categorías, inercia de scroll que no terminó de asentarse). Por eso
// medimos nosotros mismos el desplazamiento real del puntero: si fue
// chico, es un tap y elegimos la categoría; si fue grande, es un swipe
// real y no hacemos nada (nunca llamamos preventDefault, así que el
// scroll nativo de los chips sigue funcionando igual que siempre).
// El mouse sigue resuelto por el click de siempre, que ya es
// confiable, para no cambiar nada ahí.
var UMBRAL_TAP_PX_ = 10;
var tapPointerInicio_ = null;
var tapChipManejadoEl_ = null;
var tapChipManejadoTs_ = 0;

document.addEventListener('pointerdown', function (e) {
  if (tapPointerInicio_) return; // ya estamos siguiendo otro puntero
  var el = e.target.closest('#inicioCats [data-cat]');
  if (!el) return;
  tapPointerInicio_ = { x: e.clientX, y: e.clientY, el: el, id: e.pointerId, tipo: e.pointerType };
});
document.addEventListener('pointerup', function (e) {
  if (!tapPointerInicio_ || e.pointerId !== tapPointerInicio_.id) return;
  var inicio = tapPointerInicio_;
  tapPointerInicio_ = null;
  if (inicio.tipo === 'mouse') return;
  var dist = Math.hypot(e.clientX - inicio.x, e.clientY - inicio.y);
  if (dist > UMBRAL_TAP_PX_) return; // swipe real: se deja pasar, no es un tap
  elegirCategoria_(inicio.el.getAttribute('data-cat'));
  // Marca este chip como ya resuelto: el navegador todavía puede
  // disparar un click sintético después del touchend, y no queremos
  // procesar la selección dos veces.
  tapChipManejadoEl_ = inicio.el;
  tapChipManejadoTs_ = Date.now();
});
document.addEventListener('pointercancel', function () { tapPointerInicio_ = null; });

document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-cat]');
  if (!el) return;
  if (el === tapChipManejadoEl_ && (Date.now() - tapChipManejadoTs_) < 800) return;
  elegirCategoria_(el.getAttribute('data-cat'));
});

// ============================================================
// Selector de categoría de Inicio (independiente del resto del
// contenido de Inicio: novedades/sponsors/galería rotos NUNCA deben
// impedir que esto se pinte).
//
// Patrón "tap para desplegar": sin categoría elegida, Inicio arranca
// mostrando solo el CTA "Seleccioná tu categoría" -- los chips de
// CATEGORIAS NO están desplegados todavía. Recién al tocar el CTA (o,
// con categoría ya elegida, la fila compacta) se despliegan.
// ============================================================
var selectorInicioAbierto_ = false;

// abrir: true/false para forzar el estado de los chips; se omite para
// dejar el estado tal cual está (usado al repintar por otros motivos,
// como al cambiar de pantalla).
function actualizarSelectorInicio_(abrir) {
  var cta = document.getElementById('cat-select-cta');
  var expandido = document.getElementById('cat-select-expanded');
  var bloque = document.getElementById('cat-select-block');
  var filaActiva = document.getElementById('cat-active-row');
  var valorActivo = document.getElementById('cat-active-value');

  if (typeof abrir === 'boolean') selectorInicioAbierto_ = abrir;

  pintarChipsCategoria_('inicioCats');

  var hayCategoria = !!categoriaActual;
  var mostrarChips = selectorInicioAbierto_;

  cta.hidden = hayCategoria || mostrarChips;
  expandido.hidden = !mostrarChips;
  filaActiva.hidden = !hayCategoria || mostrarChips;
  bloque.classList.toggle('is-compact', hayCategoria && !mostrarChips);
  bloque.classList.toggle('needs-choice', !hayCategoria);
  valorActivo.textContent = hayCategoria ? categoriaActual : '';
}
document.getElementById('cat-select-cta').addEventListener('click', function () {
  actualizarSelectorInicio_(true);
});
document.getElementById('cat-active-row').addEventListener('click', function () {
  actualizarSelectorInicio_(true);
});

// ============================================================
// Inicio
// ============================================================
// Robusto frente a datos opcionales rotos (null/undefined/vacíos/
// elementos null/objetos incompletos): un problema acá jamás debe
// afectar el selector de categoría, que se pinta aparte.
function renderInicio_(datos) {
  datos = datos || {};
  var novedades = (Array.isArray(datos.novedades) ? datos.novedades : []).filter(Boolean);
  var sponsors = (Array.isArray(datos.sponsors) ? datos.sponsors : []).filter(Boolean);

  var elStatus = document.getElementById('hero-status');

  // Con el servidor nuevo, la fecha en juego es la que configura el
  // organizador en su panel (la de la categoría elegida, o la de la liga).
  if (pintarFechaEnJuego_()) { pintarNovedadesYSponsors_(novedades, sponsors); return; }

  // (Modo planilla) La fecha visible del Inicio avanza automáticamente cada domingo.
  // Domingo 20/09/2026 = Fecha 2; domingo 27/09 = Fecha 3, etc.
  // Usamos fecha calendario (no horas transcurridas) para que cambios de
  // horario/DST del navegador nunca adelanten una fecha por error.
  var hoy = new Date();
  var hoyDia = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  var inicioFecha2Dia = Date.UTC(2026, 8, 20);
  var numeroFecha = 2;
  if (hoyDia >= inicioFecha2Dia) {
    numeroFecha = 2 + Math.floor((hoyDia - inicioFecha2Dia) / (7 * 24 * 60 * 60 * 1000));
  }
  elStatus.hidden = false;
  elStatus.textContent = 'FECHA ' + numeroFecha + ' EN JUEGO';
  pintarNovedadesYSponsors_(novedades, sponsors);
}
var FECHAS_EN_JUEGO_ = null;
function pintarFechaEnJuego_() {
  if (!FECHAS_EN_JUEGO_) return false;
  var n = categoriaActual ? FECHAS_EN_JUEGO_[categoriaActual] : null;
  if (!n) {
    // Sin categoría elegida: la fecha que tiene la mayoría de las categorías.
    var cuenta = {}, mejor = null;
    Object.keys(FECHAS_EN_JUEGO_).forEach(function (k) {
      var v = FECHAS_EN_JUEGO_[k];
      if (!v || v > 100) return; // las categorías en playoffs no cuentan
      cuenta[v] = (cuenta[v] || 0) + 1;
      if (mejor === null || cuenta[v] > cuenta[mejor] || (cuenta[v] === cuenta[mejor] && v > mejor)) mejor = v;
    });
    n = mejor;
  }
  var el = document.getElementById('hero-status');
  if (!el) return true;
  el.hidden = !n;
  if (n) el.textContent = n > 100 ? 'PLAYOFFS EN JUEGO' : 'FECHA ' + n + ' EN JUEGO';
  return true;
}
function pintarNovedadesYSponsors_(novedades, sponsors) {
  document.getElementById('novedades').innerHTML = novedades.map(function (n) {
    return '<div class="news-card"><b>' + esc_(n.titulo) + '</b><span>' + esc_(n.texto) + '</span></div>';
  }).join('');

  var elSp = document.getElementById('ini-sponsors');
  if (sponsors.length) {
    elSp.hidden = false;
    document.getElementById('ini-sponsors-logos').innerHTML = sponsors.map(sponsorChipHtml_).join('');
  } else {
    elSp.hidden = true;
  }
}

// Un sponsor-chip muestra el logo real (logoUrl de la hoja SPONSORS) si
// existe; si esa fila todavía no tiene logo cargado, muestra el nombre
// como texto -- nunca queda un chip vacío ni una imagen rota.
function sponsorChipHtml_(s) {
  s = s || {};
  if (s.logoUrl) {
    return '<div class="sponsor-chip has-img" style="background-image:url(\'' + esc_(s.logoUrl) + '\')" title="' + esc_(s.nombre) + '"></div>';
  }
  return '<div class="sponsor-chip">' + esc_(s.nombre) + '</div>';
}

// Banner "Más que una liga": usa la primera foto real de GALERIA como
// fondo. Se pide aparte del bootstrap (no bloquea ni rompe Inicio si la
// galería tarda o todavía no tiene fotos cargadas).
function cargarFotosInicio_() {
  // Comparte caché con cargarFotos_ (pantalla Fotos): sin esto, entrar a
  // Inicio y después a Fotos pedía "galeria" dos veces por separado.
  pedirConCache_('fotos', function () { return apiFetch('galeria'); }).then(function (fotos) {
    if (!Array.isArray(fotos) || !fotos.length) return;
    var foto = fotos[0] || {};
    var banner = document.getElementById('community-banner');
    var bg = document.getElementById('community-bg');
    var img = new Image();
    img.onload = function () {
      bg.style.backgroundImage = "url('" + foto.url + "')";
      banner.hidden = false;
    };
    img.onerror = function () { /* la foto no cargó: el banner sigue oculto */ };
    img.src = foto.url;
  }).catch(function () { /* sin fotos no rompe Inicio */ });
}

// ============================================================
// Precarga en segundo plano de Posiciones/Fixture/Resultados para la
// categoría activa. Usa exactamente el mismo cache_ y las mismas
// claves ('pos|cat', 'fix|cat', 'res|cat') que ya consultan
// cargarPosiciones_/cargarFixture_/cargarResultados_ antes de pedir
// red -- por eso alcanza con completar cache_ acá: si el jugador
// después entra a esas pantallas y la precarga ya terminó, las va a
// ver instantáneas, sin tocar en nada su lógica de carga ni de
// render. Nunca renderiza nada ella misma (eso lo sigue haciendo cada
// pantalla la primera vez que se visita, cache_ mediante).
// Si una petición falla, el catch la ignora en silencio: no rompe
// Inicio ni muestra ningún error, y esa pantalla simplemente va a
// pedir sus datos de nuevo (como si no hubiese precarga) cuando el
// jugador la visite.
function precargarPantallasCategoria_(cat) {
  if (!cat) return;

  // Fixture tiene prioridad porque es la pantalla más consultada. Antes
  // se lanzaban Posiciones + Fixture + Resultados al mismo tiempo y los
  // tres competían por Apps Script. Ahora Fixture sale primero y las
  // otras precargas esperan a que termine (bien o mal).
  var claveFix = 'fix|' + cat;
  var local = leerFixtureLocal_(cat);
  if (local && !cache_[claveFix]) cache_[claveFix] = local;

  pedirConCache_(claveFix, function () { return apiFetch('fixture', { categoria: cat }); })
    .then(function (datos) { guardarFixtureLocal_(cat, datos); })
    .catch(function () { /* la pantalla puede reintentar */ })
    .then(function () {
      pedirConCache_('pos|' + cat, function () { return apiFetch('posiciones', { categoria: cat }); })
        .catch(function () {});
      setTimeout(function () {
        pedirConCache_('res|' + cat, function () { return apiFetch('resultados', { categoria: cat }); })
          .catch(function () {});
      }, 350);
    });
}

// ============================================================
// Posiciones
// ============================================================
function cargarPosiciones_() {
  var cat = categoriaActual; if (!cat) return;
  var clave = 'pos|' + cat;
  if (cache_[clave]) { renderPosiciones_(cache_[clave]); return; }
  document.getElementById('posRows').innerHTML = '<div class="state-loading">Cargando…</div>';
  pedirConCache_(clave, function () { return apiFetch('posiciones', { categoria: cat }); }).then(function (filas) {
    if (categoriaActual === cat) renderPosiciones_(filas);
  }).catch(function () {
    if (categoriaActual === cat) document.getElementById('posRows').innerHTML =
      '<p class="state-empty">No se pudo cargar la tabla. Probá de nuevo en un momento.</p>';
  });
}
function renderPosiciones_(filas) {
  var cont = document.getElementById('posRows');
  if (!filas.length) { cont.innerHTML = '<p class="state-empty">Todavía no hay parejas activas en esta categoría.</p>'; return; }
  cont.innerHTML = filas.map(function (f, i) {
    var rankClass = i === 0 ? ' g1' : i === 1 ? ' g2' : i === 2 ? ' g3' : '';
    return '<div class="standing-row' + (i < 3 ? ' top' : '') + '">' +
      '<button class="standing-main" data-toggle-row>' +
        '<span class="standing-rank' + rankClass + '">' + f.pos + '</span>' +
        '<span class="standing-pareja">' + esc_(f.pareja) + '</span>' +
        '<span class="standing-num">' + f.pj + '</span><span class="standing-num">' + f.pg + '</span><span class="standing-num">' + f.pp + '</span><span class="standing-num">' + (f.difGames > 0 ? '+' : '') + f.difGames + '</span>' +
        '<span class="standing-pts">' + f.pts + '</span>' +
      '</button>' +
      '<div class="standing-detail"><div class="standing-detail-inner">' +
        '<div><span class="v">' + f.setsFavor + '–' + f.setsContra + '</span><span class="l">Sets</span></div>' +
        '<div><span class="v">' + (f.difSets > 0 ? '+' : '') + f.difSets + '</span><span class="l">Dif. sets</span></div>' +
        '<div><span class="v">' + f.gamesFavor + '–' + f.gamesContra + '</span><span class="l">Games</span></div>' +
        '<div><span class="v">' + (f.difGames > 0 ? '+' : '') + f.difGames + '</span><span class="l">Dif. games</span></div>' +
      '</div></div>' +
    '</div>';
  }).join('');
}
document.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-toggle-row]');
  if (btn) btn.closest('.standing-row').classList.toggle('open');
});

// ============================================================
// Fixture
// ============================================================
function cargarFixture_() {
  var cat = categoriaActual; if (!cat) return;
  var clave = 'fix|' + cat;

  // 1) memoria; 2) cache local; 3) red. Nunca dejamos una pantalla ya
  // conocida en blanco solo porque Google está tardando.
  if (cache_[clave]) { renderFixture_(cache_[clave]); return; }
  var local = leerFixtureLocal_(cat);
  if (local) {
    cache_[clave] = local;
    renderFixture_(local);
    return;
  }

  document.getElementById('fixMatches').innerHTML = '<div class="state-loading">Cargando fixture…</div>';
  document.getElementById('fixFechas').innerHTML = '';
  pedirConCache_(clave, function () { return apiFetch('fixture', { categoria: cat }); }).then(function (datos) {
    guardarFixtureLocal_(cat, datos);
    if (categoriaActual === cat && pantallaActual === 'fixture') renderFixture_(datos);
  }).catch(function () {
    if (categoriaActual === cat && pantallaActual === 'fixture') document.getElementById('fixMatches').innerHTML =
      '<p class="state-empty">No se pudo cargar el fixture. <button type="button" class="chip" data-retry-fixture>Reintentar</button></p>';
  });
}
document.addEventListener('click', function (e) {
  if (!e.target.closest('[data-retry-fixture]')) return;
  var cat = categoriaActual; if (!cat) return;
  delete cache_['fix|' + cat];
  delete cachePromesas_['fix|' + cat];
  cargarFixture_();
});
function renderFixture_(datos) {
  var contFechas = document.getElementById('fixFechas');
  var contM = document.getElementById('fixMatches');
  if (!datos.fechas.length) {
    contFechas.innerHTML = '';
    contM.innerHTML = '<p class="state-empty">Todavía no se generó el fixture de esta categoría.</p>';
    return;
  }
  if (!fechaPorCategoria[categoriaActual]) {
    fechaPorCategoria[categoriaActual] = datos.fechas[datos.fechas.length - 1].numero;
  }
  var sel = fechaPorCategoria[categoriaActual];
  // Partidos atrasados: de fechas anteriores a la que está en juego, sin resultado y sin reserva.
  var atrasadas = datos.fechas.map(function (f) {
    return { numero: f.numero, n: f.partidos.filter(function (p) { return p.atrasado; }).length };
  }).filter(function (x) { return x.n; });
  var totalAtr = atrasadas.reduce(function (t, x) { return t + x.n; }, 0);
  contFechas.innerHTML = datos.fechas.map(function (f) {
    var atr = atrasadas.some(function (x) { return x.numero === f.numero; });
    return '<button class="chip' + (f.numero === sel ? ' active' : '') + (atr ? ' has-atrasado' : '') + '" data-fecha="' + f.numero + '">Fecha ' + f.numero + '</button>';
  }).join('');
  var fecha = datos.fechas.filter(function (f) { return f.numero === sel; })[0] || (sel > 100 ? datos.fechas[datos.fechas.length - 1] : datos.fechas[0]);
  // Nota: acá NO se muestran horario ni cancha porque PARTIDOS no trae
  // esos datos hoy. Apenas existan en la planilla, se agregan sin tocar
  // el resto de la tarjeta.
  var html = totalAtr ? '<div class="fix-atr-aviso"><b>' + (totalAtr === 1 ? '1 partido atrasado sin reservar' : totalAtr + ' partidos atrasados sin reservar') + '</b>' +
    '<span>' + atrasadas.map(function (x) { return '<button type="button" class="fix-atr-fecha" data-fecha="' + x.numero + '">Fecha ' + x.numero + '</button>'; }).join('') + '</span>' +
    '<span class="fix-atr-tx">Si es tuyo, coordiná con tu rival y reservalo así no se atrasa más.</span>' +
    '<button type="button" class="chip active" data-go="reservar">Reservar turno</button></div>' : '';
  html += fecha.partidos.map(function (p) {
    if (p.estado === 'JUGADO') return renderTarjetaJugada_(p);
    return '<div class="match-card' + (p.atrasado ? ' is-atrasado' : '') + '">' + (p.atrasado ? '<span class="match-pending-tag is-atrasado">Atrasado · sin reservar</span>' : '<span class="match-pending-tag">Pendiente</span>') +
      '<div class="match-pair"><span class="avatar">' + iniciales_(p.parejaA) + '</span><span class="nm">' + esc_(p.parejaA) + '</span></div>' +
      '<div class="vs-div">VS</div>' +
      '<div class="match-pair"><span class="avatar">' + iniciales_(p.parejaB) + '</span><span class="nm">' + esc_(p.parejaB) + '</span></div>' +
    '</div>';
  }).join('');
  html += fecha.libres.map(function (nombre) {
    return '<div class="bye-card">Libre esta fecha: <b>' + esc_(nombre) + '</b></div>';
  }).join('');
  contM.innerHTML = html;
}
document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-fecha]');
  if (!el) return;
  fechaPorCategoria[categoriaActual] = Number(el.getAttribute('data-fecha'));
  var datos = cache_['fix|' + categoriaActual];
  if (datos) renderFixture_(datos);
});

// ============================================================
// Resultados
// ============================================================
function cargarResultados_() {
  var cat = categoriaActual; if (!cat) return;
  var clave = 'res|' + cat;
  if (cache_[clave]) { renderResultados_(cache_[clave]); return; }
  document.getElementById('resMatches').innerHTML = '<div class="state-loading">Cargando…</div>';
  pedirConCache_(clave, function () { return apiFetch('resultados', { categoria: cat }); }).then(function (lista) {
    if (categoriaActual === cat) renderResultados_(lista);
  }).catch(function () {
    if (categoriaActual === cat) document.getElementById('resMatches').innerHTML =
      '<p class="state-empty">No se pudo cargar los resultados. Probá de nuevo en un momento.</p>';
  });
}
function renderResultados_(lista) {
  var cont = document.getElementById('resMatches');
  if (!lista.length) { cont.innerHTML = '<p class="state-empty">Todavía no hay resultados cargados en esta categoría.</p>'; return; }
  var porFecha = {}, orden = [];
  lista.forEach(function (r) {
    if (!porFecha[r.fecha]) { porFecha[r.fecha] = []; orden.push(r.fecha); }
    porFecha[r.fecha].push(r);
  });
  cont.innerHTML = orden.map(function (fecha) {
    var tarjetas = porFecha[fecha].map(function (r) {
      return renderTarjetaJugada_(r);
    }).join('');
    return '<div class="fecha-block-label">Fecha ' + fecha + '</div>' + tarjetas;
  }).join('');
}

// ============================================================
// Más: Playoffs + Reglamento + Premios
// (una sola llamada a mp360GetMas() alimenta las tres pantallas)
// ============================================================
function cargarMas_() {
  if (cache_.mas) { renderMas_(cache_.mas); return; }
  pedirConCache_('mas', function () { return apiFetch('mas'); }).then(function (datos) {
    renderMas_(datos);
  }).catch(function () {
    document.getElementById('premios-bloques').innerHTML = '<p class="state-empty">No se pudieron cargar los premios.</p>';
  });
}
// El reglamento ya no se arma con bloques de texto de la planilla: la
// pantalla de Reglamento ahora es el PDF oficial completo (ver
// index.html), así que datos.reglamento no se usa acá. Se sigue
// pidiendo igual porque esta misma llamada alimenta Playoffs y Premios.
// Playoffs: el organizador carga la llave desde su panel y se guarda como
// JSON en la config "playoffs_mensaje". Si ahí hay texto común (no JSON),
// se muestra como mensaje, igual que antes.
var PLAYOFFS_RONDAS_ = {
  6: [
    { ronda: 'Cuartos de final', partidos: [{ k: 'c1', a: '3°', b: '6°' }, { k: 'c2', a: '4°', b: '5°' }] },
    { ronda: 'Semifinales', partidos: [{ k: 's1', a: '1°', b: 'Ganador 4°/5°' }, { k: 's2', a: '2°', b: 'Ganador 3°/6°' }] },
    { ronda: 'Final', partidos: [{ k: 'f', a: 'Ganador semi 1', b: 'Ganador semi 2' }] }
  ],
  4: [
    { ronda: 'Semifinales', partidos: [{ k: 's1', a: '1°', b: '4°' }, { k: 's2', a: '2°', b: '3°' }] },
    { ronda: 'Final', partidos: [{ k: 'f', a: 'Ganador semi 1', b: 'Ganador semi 2' }] }
  ]
};
var PLAYOFFS_FORMATO_TX_ = {
  6: ['Formato Top 6 (fase final)', '1° y 2° pasan directo a semifinales. 3° vs 6° y 4° vs 5° definen a los otros dos semifinalistas: 1° vs ganador 4°/5°, y 2° vs ganador 3°/6°. Todos los cruces son a partido único, y la final corona al campeón.'],
  4: ['Formato Top 4 (fase final)', 'Las 4 mejores pasan a semifinales: 1° vs 4° y 2° vs 3°. Todos los cruces son a partido único, y la final corona al campeón.']
};
var playoffsDatos_ = null, playoffsCat_ = null;
function leerPlayoffs_(tx) {
  try { var o = JSON.parse(tx); if (o && o.playoffs) return o; } catch (e) {}
  return null;
}
function playoffsTieneNombres_(c) {
  var p = (c && c.partidos) || {};
  return Object.keys(p).some(function (k) { return p[k] && (p[k].a || p[k].b); });
}
function renderPlayoffs_() {
  var d = playoffsDatos_, cuadro = document.getElementById('playoffs-cuadro');
  var vacio = document.getElementById('playoffs-vacio');
  // Se muestran todas las categorías, aunque todavía no tengan nombres:
  // la llave vacía ya dice quién va en cada lugar (1.º, 2.º, ganador de…).
  var guardadas = (d && d.cats) || {};
  var cats = (CATEGORIAS || []).slice();
  Object.keys(guardadas).forEach(function (c) { if (cats.indexOf(c) === -1 && playoffsTieneNombres_(guardadas[c])) cats.push(c); });
  if (!cats.length) {
    cuadro.hidden = true; vacio.hidden = false;
    pintarFormatoPlayoffs_(6);
    return;
  }
  if (cats.indexOf(playoffsCat_) === -1) playoffsCat_ = cats.indexOf(categoriaActual) !== -1 ? categoriaActual : cats[0];
  var cat = guardadas[playoffsCat_] || { formato: /7ma fem/i.test(playoffsCat_) ? 4 : 6, partidos: {} };
  var formato = Number(cat.formato) === 4 ? 4 : 6;
  var html = '';
  if (cats.length > 1) {
    html += '<div class="filter-chips po-chips">' + cats.map(function (c) {
      return '<button class="chip' + (c === playoffsCat_ ? ' active' : '') + '" data-po-cat="' + esc_(c) + '">' + esc_(c) + '</button>';
    }).join('') + '</div>';
  } else {
    html += '<div class="po-cat-unica">' + esc_(playoffsCat_) + '</div>';
  }
  if (d && d.aviso) html += '<p class="po-aviso">' + esc_(d.aviso) + '</p>';
  var fin = (cat.partidos || {}).f || {};
  if (fin.gana === 'a' || fin.gana === 'b') {
    html += '<div class="po-campeon"><span class="po-campeon-lbl">🏆 Campeones</span><b>' + esc_(fin[fin.gana]) + '</b></div>';
  }
  html += dibujoLlave_(formato, cat.partidos || {});
  if (!playoffsTieneNombres_(cat)) {
    cuadro.innerHTML = html;
    cuadro.hidden = false; vacio.hidden = true;
    pintarFormatoPlayoffs_(formato);
    cuadro.onclick = function (e) {
      var b = e.target.closest('[data-po-cat]');
      if (b) { playoffsCat_ = b.getAttribute('data-po-cat'); renderPlayoffs_(); }
    };
    return;
  }
  html += '<div class="fecha-block-label po-detalle-tit">Partidos</div>';
  PLAYOFFS_RONDAS_[formato].forEach(function (r) {
    html += '<div class="po-ronda"><div class="fecha-block-label">' + r.ronda + '</div>';
    r.partidos.forEach(function (def) {
      var p = (cat.partidos || {})[def.k] || {};
      var fila = function (lado, sem) {
        var nom = p[lado], cls = 'po-fila' + (p.gana === lado ? ' gana' : p.gana ? ' pierde' : '');
        var lugar = /^\d°$/.test(sem) ? sem.replace('°', '.º') + ' de la tabla' : sem.replace('Ganador ', 'Ganador de ').replace(/(\d)°\/(\d)°/, '$1.º vs $2.º');
        return '<div class="' + cls + '">' + (nom ? '<span class="po-seed">' + esc_(sem) + '</span>' : '') + '<span class="po-nom' + (nom ? '' : ' po-tbd') + '">' + esc_(nom || lugar) + '</span>' + (p.gana === lado ? '<span class="po-check">✓</span>' : '') + '</div>';
      };
      html += '<div class="po-partido">' + fila('a', def.a) + fila('b', def.b) +
        ((p.res || p.cuando) ? '<div class="po-pie">' + (p.res ? '<span class="po-res">' + esc_(p.res) + '</span>' : '') + (p.cuando ? '<span class="po-cuando">' + esc_(p.cuando) + '</span>' : '') + '</div>' : '') +
        '</div>';
    });
    html += '</div>';
  });
  cuadro.innerHTML = html;
  cuadro.hidden = false; vacio.hidden = true;
  pintarFormatoPlayoffs_(formato);
  cuadro.onclick = function (e) {
    var b = e.target.closest('[data-po-cat]');
    if (b) { playoffsCat_ = b.getAttribute('data-po-cat'); renderPlayoffs_(); }
  };
}
// Dibujo de la llave (cuadro con líneas). Posiciones: x en % del ancho,
// y en px. Cada partido = 2 casilleros de 34 px.
function apellidosPareja_(n) {
  return String(n || '').split('/').map(function (j) {
    var w = j.trim().split(/\s+/);
    return w[w.length - 1] || '';
  }).join(' / ');
}
function dibujoLlave_(formato, partidos) {
  var S = 34, M = S * 2;
  var L = formato === 4 ? {
    alto: 222,
    cols: [['Semis', 0, 44], ['Final', 54, 46]],
    m: [
      { k: 's1', x: 0, w: 44, y: 30, a: ['1.º', '1.º puesto'], b: ['4.º', '4.º puesto'] },
      { k: 's2', x: 0, w: 44, y: 140, a: ['2.º', '2.º puesto'], b: ['3.º', '3.º puesto'] },
      { k: 'f', x: 54, w: 46, y: 85, a: ['', 'Ganador semi 1'], b: ['', 'Ganador semi 2'] }
    ],
    lineas: ['44,64 49,64 49,102 54,102', '44,174 49,174 49,136 54,136'],
    copa: { x: 54, w: 46, y: 176, desde: '77,153 77,176' }
  } : {
    alto: 258,
    cols: [['Cuartos', 0, 31], ['Semis', 35, 31], ['Final', 70, 30]],
    m: [
      { k: 'c2', x: 0, w: 31, y: 47, a: ['4.º', '4.º puesto'], b: ['5.º', '5.º puesto'] },
      { k: 'c1', x: 0, w: 31, y: 175, a: ['3.º', '3.º puesto'], b: ['6.º', '6.º puesto'] },
      { k: 's1', x: 35, w: 31, y: 30, a: ['1.º', '1.º puesto'], b: ['', 'Ganador 4.º-5.º'] },
      { k: 's2', x: 35, w: 31, y: 158, a: ['2.º', '2.º puesto'], b: ['', 'Ganador 3.º-6.º'] },
      { k: 'f', x: 70, w: 30, y: 94, a: ['', 'Ganador semi 1'], b: ['', 'Ganador semi 2'] }
    ],
    lineas: ['31,81 35,81', '31,209 35,209', '66,64 68,64 68,111 70,111', '66,192 68,192 68,145 70,145'],
    copa: { x: 70, w: 30, y: 190, desde: '85,162 85,190' }
  };
  var svg = '<svg viewBox="0 0 100 ' + L.alto + '" preserveAspectRatio="none" aria-hidden="true">' +
    L.lineas.concat([L.copa.desde]).map(function (pts) {
      return '<polyline points="' + pts + '" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/>';
    }).join('') + '</svg>';
  var html = '<div class="po-llave"><div class="po-lienzo" style="height:' + L.alto + 'px">' + svg;
  L.cols.forEach(function (c) {
    html += '<span class="po-col-tit" style="left:' + c[1] + '%;width:' + c[2] + '%">' + c[0] + '</span>';
  });
  L.m.forEach(function (m) {
    var p = partidos[m.k] || {};
    var casilla = function (lado, def) {
      var nom = p[lado], cls = 'po-s' + (nom ? '' : ' vacio') + (p.gana === lado ? ' gana' : p.gana ? ' pierde' : '');
      var tx = nom ? (def[0] ? '<i>' + def[0] + '</i>' : '') + '<span class="po-n">' + esc_(apellidosPareja_(nom)) + '</span>' : '<span class="po-n">' + esc_(def[1]) + '</span>';
      return '<div class="' + cls + '"' + (nom ? ' title="' + esc_(nom) + '"' : '') + '>' + tx + '</div>';
    };
    html += '<div class="po-m" style="left:' + m.x + '%;width:' + m.w + '%;top:' + m.y + 'px">' + casilla('a', m.a) + casilla('b', m.b) + '</div>';
  });
  var fin = partidos.f || {}, campeon = (fin.gana === 'a' || fin.gana === 'b') ? fin[fin.gana] : '';
  html += '<div class="po-copa' + (campeon ? ' lleno' : '') + '" style="left:' + L.copa.x + '%;width:' + L.copa.w + '%;top:' + L.copa.y + 'px">🏆 ' + esc_(campeon ? apellidosPareja_(campeon) : 'Campeón') + '</div>';
  html += '</div><p class="po-ayuda">' + (formato === 4 ? 'Juegan las 4 mejores de la tabla.' : 'Juegan los 6 mejores de la tabla. 1.º y 2.º esperan en semis.') + ' El que gana avanza por la línea.</p></div>';
  return html;
}
function pintarFormatoPlayoffs_(formato) {
  var t = PLAYOFFS_FORMATO_TX_[formato], el = document.getElementById('playoffs-formato');
  el.innerHTML = '<b>' + esc_(t[0]) + '</b><p>' + esc_(t[1]) + '</p>';
}
function renderMas_(datos) {
  playoffsDatos_ = leerPlayoffs_(datos.playoffsMensaje);
  if (playoffsDatos_) {
    document.getElementById('playoffs-mensaje').textContent = playoffsDatos_.aviso || 'Se habilita cuando termine la fase de grupos de cada categoría.';
  } else {
    document.getElementById('playoffs-mensaje').textContent = datos.playoffsMensaje;
  }
  renderPlayoffs_();

  var premios = datos.premios.map(function (p) {
    return '<div class="reg-block"><b>' + esc_(p.titulo) + '</b><p>' + esc_(p.texto) + '</p></div>';
  }).join('');
  document.getElementById('premios-bloques').innerHTML = premios || '<p class="state-empty">Todavía no se cargaron los premios.</p>';
}

// ============================================================
// Fotos
// ============================================================
function cargarFotos_() {
  if (cache_.fotos) { renderFotos_(cache_.fotos); return; }
  document.getElementById('fotosGrid').innerHTML = '<div class="state-loading">Cargando…</div>';
  pedirConCache_('fotos', function () { return apiFetch('galeria'); }).then(function (datos) {
    renderFotos_(datos);
  }).catch(function () {
    document.getElementById('fotosGrid').innerHTML = '<p class="state-empty">No se pudieron cargar las fotos.</p>';
  });
}
function renderFotos_(fotos) {
  fotosCache_ = fotos;
  var categorias = ['Todas'].concat(uniq_(fotos.map(function (f) { return f.categoria; })));
  document.getElementById('fotosFiltros').innerHTML = categorias.map(function (c) {
    return '<button class="chip' + (c === filtroFotoActual ? ' active' : '') + '" data-foto-cat="' + esc_(c) + '">' + esc_(c) + '</button>';
  }).join('');
  pintarGrillaFotos_();
}
function pintarGrillaFotos_() {
  var lista = filtroFotoActual === 'Todas' ? fotosCache_ : fotosCache_.filter(function (f) { return f.categoria === filtroFotoActual; });
  var cont = document.getElementById('fotosGrid');
  if (!lista.length) { cont.innerHTML = '<p class="state-empty">Todavía no hay fotos cargadas.</p>'; return; }
  cont.innerHTML = lista.map(function (f) {
    return '<div class="photo-swatch"><img loading="lazy" src="' + esc_(f.url) + '" alt="' + esc_(f.titulo) + '" onerror="this.parentElement.remove()"><span>' + esc_(f.titulo || f.categoria) + '</span></div>';
  }).join('');
}
document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-foto-cat]');
  if (!el) return;
  filtroFotoActual = el.getAttribute('data-foto-cat');
  renderFotos_(fotosCache_);
});

// ============================================================
// Sponsors
// ============================================================
function cargarSponsors_() {
  if (cache_.sponsors) { renderSponsors_(cache_.sponsors); return; }
  pedirConCache_('sponsors', function () { return apiFetch('sponsors'); }).then(function (datos) {
    renderSponsors_(datos);
  }).catch(function () {
    var el = document.getElementById('sponsors-empty');
    el.hidden = false;
    el.textContent = 'No se pudo cargar esta sección.';
  });
}
function renderSponsors_(datos) {
  var elDest = document.getElementById('sponsor-destacado');
  if (datos.destacado) {
    elDest.hidden = false;
    document.getElementById('sponsor-destacado-nombre').textContent = datos.destacado.nombre;
    var logo = document.getElementById('sponsor-destacado-logo');
    if (datos.destacado.logoUrl) {
      logo.classList.add('has-img');
      logo.style.backgroundImage = "url('" + datos.destacado.logoUrl + "')";
      logo.textContent = '';
    }
  } else {
    elDest.hidden = true;
  }
  document.getElementById('sponsor-resto').innerHTML = datos.resto.map(function (s) {
    var chip = sponsorChipHtml_(s);
    if (!s.link) return chip;
    // Envolvemos el mismo chip en un link cuando la fila tiene LINK cargado.
    return chip.replace('<div class="sponsor-chip', '<a href="' + esc_(s.link) + '" target="_blank" rel="noopener" class="sponsor-chip').replace(/<\/div>$/, '</a>');
  }).join('');
  document.getElementById('sponsors-empty').hidden = !!(datos.destacado || datos.resto.length);
}

// ============================================================
// Reservas API — cliente HTTP (proyecto de Apps Script SEPARADO)
// =======================================================================
// RESERVAS_API_URL es una URL nueva y aparte de API_URL: apunta al
// deployment de "MASTER PÁDEL 360 - Reservas API" (CodigoReservasAPI.gs),
// que es el único backend que escribe datos de reservas. API_URL de
// arriba (CodigoWebApp.gs) NO se toca ni se reutiliza para esto.
//
// Mismo patrón fetch+JSONP que apiFetch para las acciones de lectura
// (GET). Las acciones que escriben (retenerTurno/confirmarReserva/
// cancelarReserva) van por POST -- no existe forma de mandar JSONP con
// body, y confirmarReserva necesita mandar el comprobante en base64, que
// no entra cómodo en una URL de GET.
//
// El POST se manda con Content-Type "text/plain" a propósito: si fuera
// "application/json" el navegador dispara antes un preflight OPTIONS,
// que una Web App de Apps Script no contesta como espera el estándar
// CORS, y el pedido real nunca llega. "text/plain" es un content-type
// "simple" (no dispara preflight) y el backend igual lo interpreta bien,
// porque lee e.postData.contents y lo parsea como JSON sin mirar el
// Content-Type declarado (ver CodigoReservasAPI.gs, ejecutarAccion_).
// ============================================================
var RESERVAS_API_URL = BACKEND_URL || 'https://script.google.com/macros/s/AKfycbxWpBJOCBr8oNLYfoaPAGUbB4KDjDaLJ4ars9B6Zv_f3prrCC-Tz1j-xEELxvvZlaJICQ/exec';
// Mismo criterio que API_TIMEOUT_MS_ arriba: 15s de margen real contra
// el backend, medido en vivo, en vez de un valor corto que termina
// provocando un reintento completo (más lento, no más rápido).
var RSV_TIMEOUT_GET_MS_ = 15000;
var RSV_TIMEOUT_POST_MS_ = 25000;
var ALIAS_TRANSFERENCIA_TX_ = 'masterpadel.360';

function fetchConTimeout_(url, opciones, ms) {
  var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var opts = Object.assign({}, opciones);
  if (controller) opts.signal = controller.signal;
  var timer = setTimeout(function () { if (controller) controller.abort(); }, ms);
  return fetch(url, opts).then(function (r) { clearTimeout(timer); return r; }, function (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') throw new Error('El servidor de reservas no respondió a tiempo. Probá de nuevo.');
    throw err;
  });
}

function reservasApiGetJson_(url) {
  return fetchConTimeout_(url, { method: 'GET' }, RSV_TIMEOUT_GET_MS_)
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (payload) {
      if (!payload || !payload.ok) throw new Error((payload && payload.error) || 'Error desconocido');
      return payload.data;
    });
}

var rsvJsonpContador_ = 0;
function reservasApiGetJsonp_(url) {
  return new Promise(function (resolve, reject) {
    var cb = 'mp360rsvcb_' + (rsvJsonpContador_++);
    var script = document.createElement('script');
    var resuelto = false;
    function limpiar() { delete window[cb]; if (script.parentNode) script.parentNode.removeChild(script); }
    window[cb] = function (payload) {
      resuelto = true; limpiar();
      if (payload && payload.ok) resolve(payload.data);
      else reject(new Error((payload && payload.error) || 'Error desconocido'));
    };
    script.src = url + '&callback=' + cb;
    script.onerror = function () { limpiar(); reject(new Error('No se pudo conectar con el servidor de reservas.')); };
    document.body.appendChild(script);
    setTimeout(function () { if (!resuelto) { limpiar(); reject(new Error('Tiempo de espera agotado.')); } }, RSV_TIMEOUT_GET_MS_);
  });
}

function reservasApiGet_(accion, params) {
  params = params || {};
  var qs = Object.keys(params).reduce(function (arr, k) {
    if (params[k] !== undefined && params[k] !== null) {
      arr.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    return arr;
  }, ['accion=' + encodeURIComponent(accion)]).join('&');
  var url = RESERVAS_API_URL + '?' + qs;
  return reservasApiGetJson_(url).catch(function () { return reservasApiGetJsonp_(url); });
}

// respuestaDelBackend=true marca un error que es una respuesta REAL del
// backend (payload {ok:false, error:"..."}) -- el pedido llegó, se
// procesó, y la razón del rechazo es de negocio (retención vencida, cupo
// ocupado, datos inválidos, etc.). Cualquier otro error (HTTP no-2xx,
// timeout, corte de red, JSON roto) queda SIN esta marca: significa que
// no sabemos si el pedido llegó a procesarse o no, así que es
// potencialmente seguro reintentarlo en una acción idempotente (ver
// confirmarReservaConReintento_ más abajo) -- nunca al revés: un error
// marcado respuestaDelBackend NUNCA debe reintentarse solo, porque ya es
// una respuesta definitiva y reintentar no cambiaría nada.
function reservasApiPost_(accion, datos) {
  var url = RESERVAS_API_URL + '?accion=' + encodeURIComponent(accion);
  return fetchConTimeout_(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(datos || {}),
  }, RSV_TIMEOUT_POST_MS_)
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (payload) {
      if (!payload || !payload.ok) {
        var err = new Error((payload && payload.error) || 'Error desconocido');
        err.respuestaDelBackend = true;
        throw err;
      }
      return payload.data;
    });
}

// ============================================================
// Keep-alive: mantener "tibios" los dos backends de Apps Script
// =======================================================================
// Causa real medida en vivo (no una suposición): Google Apps Script
// recicla la instancia de ejecución de un proyecto que no recibe pedidos
// por un rato -- la PRÓXIMA vez que sí llega uno, paga un "arranque en
// frío" (levantar el runtime + volver a abrir la planilla desde cero)
// que puede tardar bastante más que una llamada normal. Esto es
// exactamente lo que pasó con "Buscar mi reserva": el primer toque cayó
// en frío, y el segundo, inmediato, ya encontró todo tibio.
//
// Esto NO se soluciona agrandando un timeout -- un timeout más largo
// solo esperaría más tiempo al mismo arranque en frío, no lo evita. Lo
// que sí ayuda desde el frontend es reducir las CHANCES de que la
// próxima acción real del jugador sea la que le toque pagar ese
// arranque: mientras la app está abierta y a la vista, se manda cada
// tanto un pedido liviano y de solo lectura a cada backend para
// mantenerlos tibios. Además, al entrar a "Reservar turno" o "Buscar mi
// reserva" se dispara un pedido extra de entrada en calor de inmediato,
// en paralelo, sin bloquear nada -- si el backend estaba frío, así tiene
// el tiempo que el jugador tarda en leer la pantalla o tipear sus datos
// para terminar de arrancar antes de que se necesite la respuesta real.
// Antes, esto pedía "disponibilidad" de nuevo cada vez que se entraba a
// "Reservar turno" o "Buscar mi reserva" -- aunque hiciera 3 segundos que
// ya se había pedido (por ejemplo, yendo y viniendo entre pantallas). Con
// el backend de reservas bajo carga (medido en vivo: un mismo pedido
// pasó de ~2.5s a 10-30s en un rato de uso intenso), machacarlo con
// pedidos redundantes empeora exactamente el problema que se quiere
// evitar. Ahora se respeta un dato ya fresco por RSV_DISPONIBILIDAD_FRESCO_MS_
// y no se vuelve a pedir -- igual sigue sirviendo como "entrada en calor"
// cuando hace falta de verdad (primera vez, o pasado ese ratito).
var RSV_DISPONIBILIDAD_FRESCO_MS_ = 20000;
var disponibilidadUltimoFetchTs_ = 0;
function calentarReservasApi_() {
  if (cache_.disponibilidad && (Date.now() - disponibilidadUltimoFetchTs_) < RSV_DISPONIBILIDAD_FRESCO_MS_) return;
  pedirSinDuplicarEnVuelo_('disponibilidad', function () { return reservasApiGet_('disponibilidad', {}); }).then(function (datos) {
    disponibilidadUltimoFetchTs_ = Date.now();
    cache_.disponibilidad = datos; // de paso, refresca el caché con datos frescos
  }).catch(function () { /* esto es solo un ping de entrada en calor: si falla, no pasa nada */ });
}

// 6 minutos y no 4: bajo carga real (varias personas probando/reservando
// a la vez) cada ping de "entrada en calor" es un pedido más compitiendo
// por el mismo LockService/cuota que las acciones reales del jugador --
// espaciarlo reduce ese ruido de fondo sin perder gran cosa: 6 minutos
// sigue siendo bastante menos que lo que tarda Apps Script en "enfriarse"
// del todo.
var RSV_KEEPALIVE_MS_ = 6 * 60 * 1000; // 6 minutos
var keepAliveTimer_ = null;
function iniciarKeepAlive_() {
  // Con Cloudflare no hay "arranque en frío": no hace falta calentar nada.
  if (USA_CLOUDFLARE_) return;
  if (keepAliveTimer_) return;
  keepAliveTimer_ = setInterval(function () {
    // No gastar cuota de Apps Script con la pestaña en segundo plano --
    // ahí no hay ninguna acción real inminente que "proteger" del frío.
    if (document.visibilityState !== 'visible') return;
    apiFetch('categorias').catch(function () { /* idem: solo calienta */ });
    calentarReservasApi_();
  }, RSV_KEEPALIVE_MS_);
}

function formatearFechaLarga_(iso) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? (m[3] + '/' + m[2]) : String(iso || '');
}
function formatearMonto_(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR');
}
// Defensa extra en el frontend (el arreglo de raíz está en el backend,
// ver normalizarHorario_ en CodigoReservasAPI.gs): si alguna vez llegara
// un horario mal formado -- un ISO/Date en vez de "HH:MM" -- esto lo
// recorta a HH:MM en vez de mostrar texto técnico. Un "17:00" normal
// pasa sin tocarlo.
function formatearHorarioSeguro_(valor) {
  var texto = String(valor === null || valor === undefined ? '' : valor);
  if (/^\d{2}:\d{2}$/.test(texto)) return texto;
  var m = /(\d{2}):(\d{2}):\d{2}/.exec(texto);
  return m ? (m[1] + ':' + m[2]) : texto;
}

// ============================================================
// Reservar turno — estado del wizard
// ============================================================
var reservaCategoria_ = null;
var reservaPartido_ = null;
var reservaRetencion_ = null;
var reservaComprobante_ = null;
var reservaCruces_ = [];
var reservaCountdownTimer_ = null;
var reservaEnvioEnCurso_ = false;

var RSV_PASOS_ = ['categoria', 'cruce', 'turno', 'checkout'];

// ------------------------------------------------------------
// Retención: soltarla al salir del checkout
// ------------------------------------------------------------
// BUG real reportado por varios jugadores: al elegir horario el servidor
// "retiene" el cruce por 10 minutos. Si el jugador salía del checkout sin
// confirmar (volvía atrás, cambiaba de pantalla, cerraba la app) la
// retención quedaba viva esos 10 minutos, y al volver a intentarlo -- él
// o su compañero -- el servidor contestaba "Ese cruce ya tiene una
// reserva en curso". Parecía que el partido se había trabado.
// Arreglo en tres partes:
//   1) Al salir del checkout sin confirmar se avisa al servidor
//      (liberarRetencion) y el cruce queda libre al instante. Al cerrar o
//      recargar la página se usa sendBeacon, que llega aunque la página
//      ya se esté yendo.
//   2) La retención se recuerda en localStorage: si este mismo celular
//      vuelve a elegir horario para el MISMO cruce (por ejemplo la app se
//      cerró sin llegar a avisar), manda "reemplazar" con el id anterior y
//      el servidor cambia una por otra -- su propia retención no lo traba.
//   3) Si el que lo tiene retenido es OTRO celular, el servidor ya
//      contesta "Alguien de tu partido está reservando... se libera a las
//      HH:MM".
// A propósito NO se suelta al pasar a segundo plano (visibilitychange):
// en pleno checkout el jugador sale a la app del banco a transferir la
// seña, o el selector de archivos/cámara tapa la página -- soltar ahí
// le haría perder el turno justo cuando está pagando.
// Tampoco se suelta nunca con la confirmación en vuelo
// (reservaEnvioEnCurso_): si no, el servidor podría recibir primero el
// "liberar" y rechazar la confirmación.
var LS_RETENCION_ = 'mp360_retencion';
function guardarRetencionLocal_(datos, idPartido) {
  try {
    localStorage.setItem(LS_RETENCION_, JSON.stringify({
      idRetencion: datos.idRetencion, idPartido: idPartido, fecha: datos.fecha,
      horarioInicio: datos.horarioInicio, horarioFin: datos.horarioFin,
      vence: Date.now() + (Number(datos.minutos) || 10) * 60000,
    }));
  } catch (e) { /* sin storage: solo se pierde el "reemplazar" la próxima vez */ }
}
function leerRetencionLocal_() {
  try {
    var r = JSON.parse(localStorage.getItem(LS_RETENCION_) || 'null');
    if (r && r.idRetencion && r.vence > Date.now()) return r;
    if (r) localStorage.removeItem(LS_RETENCION_);
  } catch (e) { /* storage no disponible o dato roto */ }
  return null;
}
function borrarRetencionLocal_() {
  try { localStorage.removeItem(LS_RETENCION_); } catch (e) { /* nada que borrar */ }
}
// Avisa al servidor que suelte esa retención. Nunca falla hacia afuera:
// si el aviso no llega, la retención vence sola a los 10 minutos como
// siempre (y este celular igual la puede reemplazar). Con usarBeacon
// (al cerrar/recargar la página) va por navigator.sendBeacon; el cuerpo
// va como text/plain para que no dispare un preflight CORS (el Worker lo
// lee con request.text() + JSON.parse, igual que reservasApiPost_).
function enviarLiberarRetencion_(idRetencion, usarBeacon) {
  if (!idRetencion || !USA_CLOUDFLARE_) return Promise.resolve();
  var url = RESERVAS_API_URL + '?accion=liberarRetencion';
  var cuerpo = JSON.stringify({ idRetencion: idRetencion });
  if (usarBeacon) {
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([cuerpo], { type: 'text/plain;charset=utf-8' }))) return Promise.resolve();
    } catch (e) { /* sigue con fetch keepalive */ }
  }
  try {
    return fetchConTimeout_(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: cuerpo, keepalive: true,
    }, 5000).then(function () {}, function () {});
  } catch (e) { return Promise.resolve(); }
}
// Suelta la retención activa (si hay y no se está confirmando) y limpia
// el estado local. Devuelve una promesa que se resuelve cuando el
// servidor contestó (o enseguida si no había nada que soltar).
function reservarSoltarRetencion_(usarBeacon) {
  if (reservaEnvioEnCurso_) return Promise.resolve();
  if (reservaCountdownTimer_) { clearInterval(reservaCountdownTimer_); reservaCountdownTimer_ = null; }
  var r = reservaRetencion_;
  reservaRetencion_ = null;
  borrarRetencionLocal_();
  return r ? enviarLiberarRetencion_(r.idRetencion, usarBeacon) : Promise.resolve();
}
function reservarEnCheckout_() {
  var panel = document.getElementById('rsv-panel-checkout');
  return !!(panel && !panel.hidden && reservaRetencion_);
}
// Vuelve del checkout a la lista de horarios soltando la retención. La
// disponibilidad se pide DESPUÉS de que el servidor soltó, así el lugar
// recién liberado ya aparece libre.
function reservarVolverATurnos_() {
  var soltar = reservarSoltarRetencion_(false);
  delete cache_.disponibilidad;
  document.getElementById('rsv-checkout-err-actions').hidden = true;
  document.getElementById('rsvDias').innerHTML = '<div class="state-loading">Cargando…</div>';
  reservarIrAPaso_('turno');
  soltar.then(function () { if (!reservaRetencion_) reservarCargarDisponibilidad_(); });
}
// Cerrar la pestaña, recargar o salir de la página con "atrás".
window.addEventListener('pagehide', function () {
  if (!reservarEnCheckout_() || reservaEnvioEnCurso_) return;
  reservarSoltarRetencion_(true);
  // Si el navegador la restaura desde memoria (bfcache), que no muestre
  // un checkout con una retención que ya no existe: el asistente vuelve a
  // arrancar de cero la próxima vez que se entre a "Reservar turno".
  delete cache_.disponibilidad;
  reservaCategoria_ = null;
  reservaPartido_ = null;
});

function reservarIrAPaso_(paso) {
  RSV_PASOS_.concat(['exito']).forEach(function (p) {
    var panel = document.getElementById('rsv-panel-' + p);
    if (panel) panel.hidden = (p !== paso);
  });
  var idxActual = RSV_PASOS_.indexOf(paso);
  document.getElementById('rsv-steps').hidden = (paso === 'exito');
  document.querySelectorAll('#rsv-steps .rsv-step').forEach(function (el) {
    var idx = RSV_PASOS_.indexOf(el.getAttribute('data-step'));
    el.classList.toggle('active', idx === idxActual);
    el.classList.toggle('done', idxActual > -1 && idx > -1 && idx < idxActual);
  });
}

function iniciarReservarSiHaceFalta_() {
  if (reservaCategoria_) return; // ya hay progreso en curso: no reiniciar
  reservarRenderCategorias_();
  reservarIrAPaso_('categoria');
}

// ---------- Paso 1: categoría ----------
function reservarRenderCategorias_() {
  document.getElementById('rsvCats').innerHTML = CATEGORIAS.map(function (cat) {
    return '<button class="chip' + (cat === reservaCategoria_ ? ' active' : '') + '" data-rsv-cat="' + esc_(cat) + '">' + esc_(cat) + '</button>';
  }).join('');
}
document.addEventListener('click', function (e) {
  var el = e.target.closest('#rsvCats [data-rsv-cat]');
  if (!el) return;
  reservaCategoria_ = el.getAttribute('data-rsv-cat');
  reservarRenderCategorias_();
  reservarCargarCruces_();
  reservarIrAPaso_('cruce');
});

// ---------- Paso 2: cruce ----------
// La "fecha en juego" de cada categoría es un valor 100% administrativo
// -- lo carga a mano el organizador en la hoja CATEGORIAS (columna
// FECHA EN JUEGO), NUNCA se calcula de la última fecha del fixture ni
// del texto editorial del banner de Inicio. Ese filtro ya lo aplica el
// propio backend de reservas (ver mp360ReservasGetPartidosDisponibles /
// leerFechaEnJuegoPorCategoria_ en CodigoReservasAPI.gs): lo que llega
// acá en "partidosDisponibles" ya viene acotado a esa fecha exacta, así
// que este lado solo tiene que mostrarlo -- no hace falta pedir ni cruzar
// contra el fixture.
function reservarCargarCruces_() {
  var cont = document.getElementById('rsvCruces');
  var catPedida = reservaCategoria_;
  var clave = 'cruces|' + catPedida;
  if (!cache_[clave]) cont.innerHTML = '<div class="state-loading">Cargando…</div>';
  // Si este celular tiene una retención viva (salió sin poder soltarla),
  // se manda para que su cruce no desaparezca de la lista: así lo puede
  // volver a elegir y la retención se reemplaza (ver aRetenerTurno).
  var propia = leerRetencionLocal_();
  pedirConCache_(clave, function () { return reservasApiGet_('partidosDisponibles', { categoria: catPedida, retencion: propia ? propia.idRetencion : null }); }).then(function (lista) {
    if (reservaCategoria_ !== catPedida) return;
    reservaCruces_ = Array.isArray(lista) ? lista : [];
    if (!reservaCruces_.length) {
      cont.innerHTML = '<p class="state-empty">No hay partidos disponibles para reservar en la fecha actual.</p>';
      return;
    }
    cont.innerHTML = reservaCruces_.map(function (p) {
      var ronda = p.fecha > 100 ? ({ 101: 'Cuartos de final', 102: 'Semifinal', 103: 'Final' })[p.fecha] || 'Playoffs' : '';
      return '<button class="rsv-cruce-card" data-rsv-partido="' + esc_(p.idPartido) + '">' +
        (ronda ? '<span class="rsv-cruce-vs" style="grid-column:1/-1;font-weight:800;letter-spacing:.08em;text-transform:uppercase">🏆 ' + ronda + '</span>' : '') +
        '<span class="rsv-cruce-pareja">' + esc_(p.parejaA) + '</span>' +
        '<span class="rsv-cruce-vs">vs</span>' +
        '<span class="rsv-cruce-pareja">' + esc_(p.parejaB) + '</span>' +
      '</button>';
    }).join('');
  }).catch(function (err) {
    if (reservaCategoria_ !== catPedida) return;
    cont.innerHTML = '<p class="state-empty">' + esc_((err && err.message) || 'No se pudieron cargar los cruces. Probá de nuevo.') + '</p>';
  });
}
document.addEventListener('click', function (e) {
  var el = e.target.closest('#rsvCruces [data-rsv-partido]');
  if (!el) return;
  var id = el.getAttribute('data-rsv-partido');
  reservaPartido_ = reservaCruces_.filter(function (p) { return p.idPartido === id; })[0] || null;
  if (!reservaPartido_) return;
  reservarCargarDisponibilidad_();
  reservarIrAPaso_('turno');
});

// ---------- Paso 3: día + horario ----------
function reservarCargarDisponibilidad_() {
  var cont = document.getElementById('rsvDias');
  if (cache_.disponibilidad) { reservarRenderDias_(cache_.disponibilidad); return; }
  cont.innerHTML = '<div class="state-loading">Cargando…</div>';
  pedirConCache_('disponibilidad', function () { return reservasApiGet_('disponibilidad', {}); }).then(function (datos) {
    disponibilidadUltimoFetchTs_ = Date.now();
    reservarRenderDias_(datos);
  }).catch(function (err) {
    cont.innerHTML = '<p class="state-empty">' + esc_((err && err.message) || 'No se pudo cargar la disponibilidad. Probá de nuevo.') + '</p>';
  });
}
function reservarRenderDias_(datos) {
  var cont = document.getElementById('rsvDias');
  var dias = (datos && Array.isArray(datos.dias)) ? datos.dias : [];
  if (!dias.length) {
    cont.innerHTML = '<p class="state-empty">No hay turnos disponibles en los próximos días.</p>';
    return;
  }
  cont.innerHTML = dias.map(function (d) {
    var franjas = (d.franjas || []).map(function (f) {
      return '<button class="rsv-turno-btn" data-rsv-fecha="' + esc_(d.fecha) + '" data-rsv-inicio="' + esc_(f.inicio) + '" data-rsv-fin="' + esc_(f.fin) + '">' +
        '<span class="rsv-turno-hora">' + esc_(f.inicio) + ' - ' + esc_(f.fin === '24:00' ? '00:00' : f.fin) + '</span>' +
        '<span class="rsv-turno-cupo">' + f.disponibles + (f.disponibles === 1 ? ' turno disponible' : ' turnos disponibles') + '</span>' +
      '</button>';
    }).join('');
    return '<div class="rsv-dia-block">' +
      '<div class="rsv-dia-label">' + esc_(d.diaSemana) + ' ' + esc_(formatearFechaLarga_(d.fecha)) + '</div>' +
      '<div class="rsv-turno-list">' + franjas + '</div>' +
    '</div>';
  }).join('');
}
document.addEventListener('click', function (e) {
  var el = e.target.closest('#rsvDias [data-rsv-fecha]');
  if (!el || reservaEnvioEnCurso_) return;
  var fecha = el.getAttribute('data-rsv-fecha');
  var horarioInicio = el.getAttribute('data-rsv-inicio');
  var horarioFin = el.getAttribute('data-rsv-fin');

  // Guarda defensiva: sin esto, si reservaPartido_ (o su idPartido) se
  // perdiera por cualquier motivo entre elegir el cruce y tocar un
  // horario, "reservaPartido_.idPartido" de más abajo tiraría un
  // TypeError sin capturar ("Cannot read properties of null") -- ni
  // siquiera se armaría el pedido, y el jugador quedaría con los
  // botones deshabilitados para siempre, sin ningún mensaje. Acá se
  // corta ANTES de eso: se avisa y se manda de nuevo al paso de elegir
  // cruce (nunca se llega a mandar un pedido con datos incompletos).
  if (!reservaPartido_ || !reservaPartido_.idPartido) {
    reservarIrAPaso_('cruce');
    document.getElementById('rsvCruces').innerHTML =
      '<p class="state-empty">Se perdió la selección del cruce. Elegilo de nuevo.</p>';
    return;
  }

  reservaEnvioEnCurso_ = true;

  // Feedback inmediato al tocar: sin esto, mientras retenerTurno está en
  // vuelo (puede tardar varios segundos contra el backend real) la
  // pantalla se queda exactamente igual y da la sensación de que el toque
  // no hizo nada -- especialmente confuso si el pedido termina fallando
  // (por ejemplo por lentitud del backend), porque no había ninguna señal
  // de que algo se había disparado en primer lugar.
  var botonesTurno = document.querySelectorAll('#rsvDias .rsv-turno-btn');
  botonesTurno.forEach(function (b) { b.disabled = true; });
  el.classList.add('rsv-turno-en-vuelo');
  var horaSpan = el.querySelector('.rsv-turno-hora');
  var horaTextoOriginal = horaSpan ? horaSpan.textContent : '';
  if (horaSpan) horaSpan.textContent = 'Reservando…';

  // Si este celular ya tiene una retención viva para este mismo cruce (se
  // salió sin poder avisar al servidor), se pide reemplazarla: así la
  // propia retención no bloquea (ver "Retención: soltarla al salir").
  var idPartidoPedido = reservaPartido_.idPartido;
  var previa = leerRetencionLocal_();
  var pedido = { idPartido: idPartidoPedido, fecha: fecha, horarioInicio: horarioInicio, horarioFin: horarioFin };
  if (previa && previa.idPartido === idPartidoPedido) pedido.reemplazar = previa.idRetencion;

  reservasApiPost_('retenerTurno', pedido).then(function (datos) {
    reservaEnvioEnCurso_ = false;
    reservaRetencion_ = datos;
    guardarRetencionLocal_(datos, idPartidoPedido);
    // Una retención vieja de OTRO cruce de este celular ya quedó
    // abandonada: se suelta para no trabarle el partido a nadie.
    if (previa && previa.idPartido !== idPartidoPedido) enviarLiberarRetencion_(previa.idRetencion, false);
    reservarIniciarCountdown_(datos.minutos);
    reservarPintarResumenCheckout_();
    reservarIrAPaso_('checkout');
  }).catch(function (err) {
    reservaEnvioEnCurso_ = false;
    botonesTurno.forEach(function (b) { b.disabled = false; });
    el.classList.remove('rsv-turno-en-vuelo');
    if (horaSpan) horaSpan.textContent = horaTextoOriginal;
    // BUG real encontrado acá: antes, esta rama pintaba el mensaje de
    // error y en la misma respiración llamaba a reservarCargarDisponibilidad_(),
    // que -- como el caché ya se había borrado -- pisaba ese mismo
    // innerHTML con "Cargando…" de forma SINCRÓNICA, en el mismo tick.
    // El navegador nunca llegaba a pintar el error: el jugador solo veía
    // un parpadeo y la lista de turnos de vuelta, como si el toque no
    // hubiera hecho nada (y si volvía a tocar, se repetía igual). Ahora
    // el error queda visible de verdad, y el refresco de disponibilidad
    // pasa en segundo plano (silencioso, sin pisar lo que se está
    // mostrando) para que la próxima vez que se entre a este paso el
    // cupo ya esté actualizado.
    document.getElementById('rsvDias').innerHTML =
      '<p class="state-empty">' + esc_((err && err.message) || 'No se pudo retener ese turno. Probá de nuevo.') + '</p>';
    delete cache_.disponibilidad;
    pedirSinDuplicarEnVuelo_('disponibilidad', function () { return reservasApiGet_('disponibilidad', {}); }).then(function (datos) { disponibilidadUltimoFetchTs_ = Date.now(); cache_.disponibilidad = datos; }).catch(function () { /* si falla, se vuelve a pedir sola la próxima vez que haga falta */ });
  });
});

// ---------- Paso 4: checkout ----------
function reservarIniciarCountdown_(minutos) {
  if (reservaCountdownTimer_) { clearInterval(reservaCountdownTimer_); reservaCountdownTimer_ = null; }
  var fin = Date.now() + minutos * 60000;
  function tick() {
    var el = document.getElementById('rsv-hold-timer');
    var restanteMs = fin - Date.now();
    if (restanteMs <= 0) {
      if (el) el.textContent = '0:00';
      clearInterval(reservaCountdownTimer_);
      reservaCountdownTimer_ = null;
      // El contador visual es solo orientativo -- el backend es quien
      // manda de verdad: si igual se llega a confirmar, confirmarReserva
      // va a rechazarlo con su propio mensaje de vencimiento. Este aviso
      // local solo evita que el jugador siga completando el formulario
      // a lo pedo.
      reservarMostrarErrorCheckout_('La retención venció. Elegí el turno nuevamente.', true);
      var btn = document.getElementById('rsvConfirmarBtn');
      if (btn) btn.disabled = true;
      // Se suelta igual en el servidor (por si su reloj va unos segundos
      // atrasado) -- salvo que la confirmación esté en vuelo, que manda.
      reservarSoltarRetencion_(false);
      return;
    }
    if (el) {
      var totalSeg = Math.ceil(restanteMs / 1000);
      var m = Math.floor(totalSeg / 60), s = totalSeg % 60;
      el.textContent = m + ':' + String(s).padStart(2, '0');
    }
  }
  tick();
  reservaCountdownTimer_ = setInterval(tick, 1000);
}
function reservarMostrarErrorCheckout_(mensaje, conAccionElegirOtro) {
  var err = document.getElementById('rsv-checkout-error');
  err.hidden = false;
  err.textContent = mensaje;
  document.getElementById('rsv-checkout-err-actions').hidden = !conAccionElegirOtro;
}
function reservarPintarResumenCheckout_() {
  document.getElementById('rsv-checkout-error').hidden = true;
  document.getElementById('rsv-checkout-err-actions').hidden = true;
  var btn = document.getElementById('rsvConfirmarBtn');
  btn.disabled = false;
  btn.textContent = 'Confirmar reserva';
  var r = reservaRetencion_;
  document.getElementById('rsv-summary').innerHTML =
    '<div class="rsv-summary-row"><span>Categoría</span><b>' + esc_(r.categoria) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Cruce</span><b>' + esc_(r.parejaA) + ' vs ' + esc_(r.parejaB) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Día</span><b>' + esc_(formatearFechaLarga_(r.fecha)) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Horario</span><b>' + esc_(formatearHorarioSeguro_(r.horarioInicio)) + ' - ' + esc_(formatearHorarioSeguro_(r.horarioFin)) + '</b></div>';
  document.getElementById('rsvNombre').value = '';
  document.getElementById('rsvTelefono').value = '';
  document.getElementById('rsvComprobante').value = '';
  document.getElementById('rsvUploadTx').textContent = RSV_TEXTO_UPLOAD_;
  reservaComprobante_ = null;
}
// "Elegir otro turno" (después de un error) y "‹ Horarios" (volver sin
// confirmar): sueltan la retención para que el cruce quede libre ya.
document.getElementById('rsvElegirOtroTurno').addEventListener('click', reservarVolverATurnos_);
document.getElementById('rsvVolverDeCheckout').addEventListener('click', function () {
  if (reservaEnvioEnCurso_) return; // confirmando: no se puede salir a mitad
  reservarVolverATurnos_();
});
document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-rsv-back]');
  if (!el) return;
  reservarIrAPaso_(el.getAttribute('data-rsv-back'));
});
// Copia "texto" al portapapeles y muestra un texto de confirmación breve
// en el botón -- compartido entre "Copiar alias" y "Copiar código".
// textoConfirmacion es opcional (default "¡Copiado!") para poder mostrar
// un mensaje específico por botón (ej. "Alias copiado") sin duplicar
// esta función.
function copiarAlPortapapeles_(texto, btn, textoConfirmacion) {
  var original = btn.textContent;
  function marcar() { btn.textContent = textoConfirmacion || '¡Copiado!'; setTimeout(function () { btn.textContent = original; }, 1500); }
  function copiarFallback() {
    var ta = document.createElement('textarea');
    ta.value = texto;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* nada más que intentar acá */ }
    document.body.removeChild(ta);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).then(marcar).catch(function () { copiarFallback(); marcar(); });
  } else {
    copiarFallback(); marcar();
  }
}
document.getElementById('rsvCopyAlias').addEventListener('click', function () {
  copiarAlPortapapeles_(ALIAS_TRANSFERENCIA_TX_, this, 'Alias copiado');
});
document.getElementById('rsvCopyCodigo').addEventListener('click', function () {
  copiarAlPortapapeles_(document.getElementById('rsv-exito-codigo').textContent, this, 'Código copiado');
});
// Comprobante: las fotos se achican EN EL CELULAR antes de mandarlas (máx.
// 1600 px, JPG). Una captura de 4 MB pasa a pesar ~200 KB, así la subida
// tarda un segundo aunque la señal sea mala. Con Cloudflare también se
// aceptan PDF chicos (comprobantes que algunos bancos mandan así).
var RSV_COMPROBANTE_LADO_MAX_ = 1600;
var RSV_COMPROBANTE_ENVIO_MAX_ = 1400000; // bytes, ya comprimido
var RSV_TEXTO_UPLOAD_ = 'Subí una captura de pantalla del comprobante (foto o PDF)';
function comprimirImagen_(file) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      var esc = Math.min(1, RSV_COMPROBANTE_LADO_MAX_ / Math.max(img.naturalWidth, img.naturalHeight));
      var w = Math.max(1, Math.round(img.naturalWidth * esc)), h = Math.max(1, Math.round(img.naturalHeight * esc));
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var cx = cv.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h);
      cx.drawImage(img, 0, 0, w, h);
      var calidad = 0.82;
      var dataUrl = cv.toDataURL('image/jpeg', calidad);
      while (dataUrl.length * 0.75 > RSV_COMPROBANTE_ENVIO_MAX_ && calidad > 0.4) {
        calidad -= 0.12;
        dataUrl = cv.toDataURL('image/jpeg', calidad);
      }
      resolve({ base64: dataUrl, tipoMime: 'image/jpeg' });
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('no-decodifica')); };
    img.src = url;
  });
}
function leerComoDataUrl_(file) {
  return new Promise(function (resolve, reject) {
    var lector = new FileReader();
    lector.onload = function () { resolve(lector.result); };
    lector.onerror = function () { reject(new Error('No se pudo leer el archivo.')); };
    lector.readAsDataURL(file);
  });
}
document.getElementById('rsvComprobante').addEventListener('change', function (e) {
  var file = e.target.files && e.target.files[0];
  var tx = document.getElementById('rsvUploadTx');
  var input = e.target;
  document.getElementById('rsv-checkout-error').hidden = true;
  document.getElementById('rsv-checkout-err-actions').hidden = true;
  reservaComprobante_ = null;
  if (!file) return;
  function rechazar(msg) {
    reservarMostrarErrorCheckout_(msg, false);
    reservaComprobante_ = null;
    input.value = '';
    tx.textContent = RSV_TEXTO_UPLOAD_;
  }
  var esPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (esPdf) {
    if (!USA_CLOUDFLARE_) return rechazar('Subí una captura en JPG o PNG.');
    if (file.size > RSV_COMPROBANTE_ENVIO_MAX_) return rechazar('Ese PDF pesa demasiado. Sacale una captura de pantalla al comprobante y subí la imagen.');
    tx.textContent = 'Preparando…';
    leerComoDataUrl_(file).then(function (dataUrl) {
      reservaComprobante_ = { base64: dataUrl, nombreArchivo: file.name, tipoMime: 'application/pdf' };
      tx.textContent = 'Seleccionado: ' + file.name;
    }, function () { rechazar('No se pudo leer el archivo. Probá con otro.'); });
    return;
  }
  if (file.type && file.type.indexOf('image/') !== 0) return rechazar('Subí una foto o captura del comprobante (o un PDF).');
  tx.textContent = 'Preparando imagen…';
  comprimirImagen_(file).then(function (r) {
    reservaComprobante_ = { base64: r.base64, nombreArchivo: file.name.replace(/\.\w+$/, '') + '.jpg', tipoMime: r.tipoMime };
    tx.textContent = 'Seleccionado: ' + file.name;
  }).catch(function () {
    // El navegador no pudo abrir la imagen (p.ej. HEIC en Android): se manda
    // tal cual si es JPG/PNG y no es enorme.
    if (['image/jpeg', 'image/png'].indexOf(file.type) !== -1 && file.size <= RSV_COMPROBANTE_ENVIO_MAX_) {
      leerComoDataUrl_(file).then(function (dataUrl) {
        reservaComprobante_ = { base64: dataUrl, nombreArchivo: file.name, tipoMime: file.type };
        tx.textContent = 'Seleccionado: ' + file.name;
      }, function () { rechazar('No se pudo leer el archivo. Probá con otra imagen.'); });
    } else {
      rechazar('No pudimos abrir esa imagen. Sacale una captura de pantalla al comprobante y subí esa.');
    }
  });
});
document.getElementById('rsvConfirmarBtn').addEventListener('click', function () {
  if (reservaEnvioEnCurso_) return; // evita doble click / doble envío
  document.getElementById('rsv-checkout-error').hidden = true;
  document.getElementById('rsv-checkout-err-actions').hidden = true;

  var nombre = document.getElementById('rsvNombre').value.trim();
  var telefono = document.getElementById('rsvTelefono').value.trim();
  if (!nombre || !telefono) { reservarMostrarErrorCheckout_('Completá nombre y teléfono.', false); return; }
  if (!reservaComprobante_) { reservarMostrarErrorCheckout_('Subí el comprobante de la seña antes de confirmar.', false); return; }
  if (!reservaRetencion_) { reservarMostrarErrorCheckout_('Tu retención ya no está activa. Elegí el turno de nuevo.', true); return; }

  reservaEnvioEnCurso_ = true;
  var btn = this;
  btn.disabled = true;
  btn.textContent = 'Confirmando…';

  var payloadConfirmar = {
    idRetencion: reservaRetencion_.idRetencion,
    nombre: nombre,
    telefono: telefono,
    comprobanteBase64: reservaComprobante_.base64,
    comprobanteNombreArchivo: reservaComprobante_.nombreArchivo,
    comprobanteTipoMime: reservaComprobante_.tipoMime,
  };

  confirmarReservaConReintento_(payloadConfirmar, btn).then(function (datos) {
    reservaEnvioEnCurso_ = false;
    if (reservaCountdownTimer_) { clearInterval(reservaCountdownTimer_); reservaCountdownTimer_ = null; }
    reservarPintarExito_(datos);
    reservarIrAPaso_('exito');
  }).catch(function (err) {
    reservaEnvioEnCurso_ = false;
    btn.disabled = false;
    btn.textContent = 'Confirmar reserva';
    reservarMostrarErrorCheckout_((err && err.message) || 'No se pudo confirmar la reserva. Probá de nuevo.', true);
  });
});

// Reintento automático SOLO para confirmarReserva -- es la única acción de
// escritura que el backend garantiza idempotente por idRetencion (ver
// CodigoReservasAPI.gs, mp360ReservasConfirmar_ y
// buscarReservaPorIdRetencionOrigen_): un segundo POST con el mismo
// idRetencion nunca crea una reserva duplicada, devuelve la reserva ya
// creada tal cual. Por eso acá es seguro reintentar automáticamente ante
// un fallo de ENTREGA (HTTP 404 del redirect de Apps Script -- confirmado
// en vivo esta misma investigación --, HTTP 5xx, timeout, corte de red):
// no sabemos si el intento anterior llegó a procesarse, pero reintentar
// con el MISMO idRetencion y el MISMO comprobante nunca genera una
// segunda reserva. Un error marcado respuestaDelBackend (ver
// reservasApiPost_) es una respuesta real y definitiva del servidor
// (retención vencida, cupo ocupado, datos inválidos) -- ESO nunca se
// reintenta solo, se muestra tal cual.
// retenerTurno_ (elegir un turno) NO tiene este mismo reintento: no es
// idempotente todavía, así que reintentarlo a ciegas podría generar dos
// retenciones para el mismo turno. Si algún día hace falta, necesitaría
// su propio diseño de idempotencia en el backend, igual que este.
var RSV_CONFIRMAR_REINTENTOS_MS_ = [2000, 4000];
function confirmarReservaConReintento_(payload, btn) {
  function intentar(numIntento) {
    return reservasApiPost_('confirmarReserva', payload).catch(function (err) {
      if (err && err.respuestaDelBackend) throw err;
      if (numIntento >= RSV_CONFIRMAR_REINTENTOS_MS_.length) throw err;
      btn.textContent = 'Reintentando…';
      return new Promise(function (resolve) {
        setTimeout(resolve, RSV_CONFIRMAR_REINTENTOS_MS_[numIntento]);
      }).then(function () { return intentar(numIntento + 1); });
    });
  }
  return intentar(0);
}

// ---------- Paso final: éxito ----------
var WHATSAPP_NUMERO_ADMIN_ = '5493512154487';
// El mensaje va prearmado en la URL de wa.me -- WhatsApp lo abre listo
// para tocar enviar, nunca lo manda solo (así lo pidieron a propósito:
// le sirve al jugador para tener el código guardado en su propio chat, y
// al organizador le llega el aviso, pero SIEMPRE es el jugador quien
// decide tocar "Enviar" del lado de WhatsApp).
function construirMensajeWhatsapp_(datos) {
  return '🎾 Reserva Liga Master Pádel 360\n\n' +
    'Estado: Pendiente de aprobación\n' +
    'Categoría: ' + datos.categoria + '\n' +
    'Partido: ' + datos.parejaA + ' vs ' + datos.parejaB + '\n' +
    'Fecha: ' + formatearFechaLarga_(datos.fecha) + '\n' +
    'Horario: ' + formatearHorarioSeguro_(datos.horarioInicio) + ' - ' + formatearHorarioSeguro_(datos.horarioFin) + '\n' +
    'Seña enviada: $9.000\n' +
    'Código de reserva: ' + datos.codigoReserva + '\n\n' +
    'Quedo a la espera de confirmación.';
}

function reservarPintarExito_(datos) {
  document.getElementById('rsv-exito-resumen').innerHTML =
    '<div class="rsv-summary-row"><span>Categoría</span><b>' + esc_(datos.categoria) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Cruce</span><b>' + esc_(datos.parejaA) + ' vs ' + esc_(datos.parejaB) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Fecha</span><b>' + esc_(formatearFechaLarga_(datos.fecha)) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Horario</span><b>' + esc_(formatearHorarioSeguro_(datos.horarioInicio)) + ' - ' + esc_(formatearHorarioSeguro_(datos.horarioFin)) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Seña pagada</span><b>' + formatearMonto_(datos.montoPagado) + '</b></div>' +
    '<div class="rsv-summary-row"><span>Saldo pendiente</span><b>' + formatearMonto_(datos.saldoPendiente) + '</b></div>' +
    // El backend siempre devuelve PENDIENTE_APROBACION acá (confirmarReserva
    // nunca deja una reserva RESERVADA de una) -- se muestra igual como dato
    // explícito, con el mismo texto amigable que ya usa reservarPintarGestion_,
    // para que quede clarísimo que todavía falta la aprobación del organizador.
    '<div class="rsv-summary-row"><span>Estado</span><b>' + esc_(RSV_ESTADO_RESERVA_TX_[datos.estadoReserva] || datos.estadoReserva) + '</b></div>';
  document.getElementById('rsv-exito-codigo').textContent = datos.codigoReserva || '';
  var link = document.getElementById('rsvGestionarLink');
  link.href = location.pathname + '?token=' + encodeURIComponent(datos.tokenGestion);
  waReservaEnviado_ = false;
  document.getElementById('rsvWaAlerta').classList.remove('is-enviado');
  document.getElementById('rsvWaTitulo').textContent = '⚠️ ATENCIÓN: FALTA UN PASO';
  document.getElementById('rsvWaTexto').textContent = 'Mandá tu reserva por WhatsApp para que el organizador la vea y la apruebe.';
  var linkWa = document.getElementById('rsvWhatsappLink');
  linkWa.href = 'https://wa.me/' + WHATSAPP_NUMERO_ADMIN_ + '?text=' + encodeURIComponent(construirMensajeWhatsapp_(datos));

  // La disponibilidad y la lista de cruces de esta categoría acaban de
  // cambiar de verdad (este turno ya no está libre) -- se invalida el
  // caché para que, si el jugador reserva otro turno en la misma
  // sesión, no vea un cupo/cruce que ya no existe (la próxima carga pide
  // datos frescos; retenerTurno_ igual revalida todo server-side pase lo
  // que pase acá).
  delete cache_.disponibilidad;
  delete cache_['cruces|' + datos.categoria];

  // La retención ya se usó -- se limpia todo el estado del wizard para
  // que la próxima vez que entren a "Reservar turno" arranque de cero.
  reservaCategoria_ = null;
  reservaPartido_ = null;
  reservaRetencion_ = null;
  reservaComprobante_ = null;
  borrarRetencionLocal_();
}
// "Volver a Reservas": el estado del wizard ya quedó limpio arriba, en
// reservarPintarExito_, apenas se pintó esta pantalla -- acá solo hace
// falta volver a mostrar el paso 1 (categoría) y repintar sus chips.
// A propósito NO se usa irA('reservar') ni cargarPantalla_ (eso
// dispararía calentarReservasApi_ de nuevo) -- ya estamos adentro de
// screen-reservar, así que alcanza con cambiar de paso, sin ningún
// pedido de red.
// Aviso de WhatsApp: al tocarlo se marca como enviado; si el jugador quiere
// salir de la pantalla sin haberlo tocado, se le recuerda antes.
var waReservaEnviado_ = false;
document.getElementById('rsvWhatsappLink').addEventListener('click', function () {
  waReservaEnviado_ = true;
  document.getElementById('rsvWaAlerta').classList.add('is-enviado');
  document.getElementById('rsvWaTitulo').textContent = '✅ ¡Gracias!';
  document.getElementById('rsvWaTexto').textContent = 'Si WhatsApp no se abrió o no llegaste a tocar "Enviar", apretá el botón de nuevo.';
});
function confirmarSalidaSinWhatsapp_() {
  if (waReservaEnviado_) return true;
  return window.confirm('Todavía no mandaste tu reserva por WhatsApp. Sin ese mensaje el organizador no se entera.\n\n¿Salir igual?');
}
document.getElementById('rsv-panel-exito').addEventListener('click', function (e) {
  var el = e.target.closest('[data-go], #rsvVolverAReservar, #rsvGestionarLink');
  if (!el) return;
  if (!confirmarSalidaSinWhatsapp_()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  waReservaEnviado_ = true; // ya avisado: no volver a preguntar
}, true);
document.getElementById('rsvVolverAReservar').addEventListener('click', function () {
  reservaCruces_ = [];
  reservarRenderCategorias_();
  reservarIrAPaso_('categoria');
});

// ============================================================
// Gestión de reserva vía ?token=... (link privado de cancelación)
// ============================================================
function reservaGestionToken_() {
  try { return new URLSearchParams(location.search).get('token'); } catch (e) { return null; }
}
function cargarReservaGestion_(token) {
  var cont = document.getElementById('rsvGestionContenido');
  cont.innerHTML = '<div class="state-loading">Cargando…</div>';
  reservasApiGet_('consultarReserva', { token: token }).then(function (r) {
    reservarPintarGestion_(r, token);
  }).catch(function (err) {
    cont.innerHTML = '<p class="state-empty">' + esc_((err && err.message) || 'No se encontró esa reserva.') + '</p>';
  });
}
var RSV_ESTADO_RESERVA_TX_ = {
  PENDIENTE_APROBACION: 'Pendiente de aprobación',
  RESERVADO: 'Reservado',
  RECHAZADO: 'Rechazado',
  CANCELADO: 'Cancelado',
  FINALIZADO: 'Finalizado',
};
var RSV_ESTADO_PAGO_TX_ = { SALDO_PENDIENTE: 'Falta saldo', PAGO_COMPLETO: 'Pago completo' };
function reservarPintarGestion_(r, token) {
  var cont = document.getElementById('rsvGestionContenido');
  var estado = r.estadoReserva;

  // Tres formas distintas de mostrar la plata, según el estado -- nunca
  // se muestra "falta saldo"/"saldo pendiente" salvo en RESERVADO o
  // FINALIZADO (los únicos donde ese dato sigue siendo información real
  // y accionable; en cualquier otro estado el turno ya no se juega, así
  // que "cuánto falta pagar" deja de tener sentido y solo confunde).
  var filasPago;
  var notaEstado = '';
  if (estado === 'CANCELADO') {
    // El jugador canceló algo que ya estaba aprobado: la seña se pierde,
    // eso sí es un hecho firme.
    filasPago = '<div class="rsv-summary-row"><span>Seña pagada</span><b>' + formatearMonto_(r.montoPagado) + ' (no reembolsable)</b></div>';
  } else if (estado === 'PENDIENTE_APROBACION') {
    // Todavía no se decidió nada -- se muestra la seña como un hecho
    // neutral (se pagó), sin afirmar si se devuelve o no.
    filasPago = '<div class="rsv-summary-row"><span>Seña pagada</span><b>' + formatearMonto_(r.montoPagado) + '</b></div>';
    notaEstado = '<p class="rsv-pendiente-note">Tu solicitud está pendiente de aprobación. Te vamos a confirmar por WhatsApp apenas el organizador la revise.</p>';
  } else if (estado === 'RECHAZADO') {
    // A propósito NO se afirma "no reembolsable" acá: un rechazo puede
    // deberse a muchos motivos (comprobante ilegible, datos que no
    // coinciden, etc.) y la devolución de la seña es una conversación
    // aparte con el organizador, no algo que la web deba dar por hecho.
    filasPago = '<div class="rsv-summary-row"><span>Seña pagada</span><b>' + formatearMonto_(r.montoPagado) + '</b></div>';
    notaEstado = '<p class="rsv-pendiente-note">Esta solicitud fue rechazada. El horario ya está disponible nuevamente. Si tenés dudas sobre tu seña, contactanos por WhatsApp.</p>';
  } else {
    // RESERVADO o FINALIZADO: acá sí importa cuánto falta pagar.
    filasPago = '<div class="rsv-summary-row"><span>Pago</span><b>' + esc_(RSV_ESTADO_PAGO_TX_[r.estadoPago] || r.estadoPago) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Pagado</span><b>' + formatearMonto_(r.montoPagado) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Saldo pendiente</span><b>' + formatearMonto_(r.saldoPendiente) + '</b></div>';
  }

  var html = notaEstado +
    '<div class="rsv-summary">' +
      '<div class="rsv-summary-row"><span>Categoría</span><b>' + esc_(r.categoria) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Cruce</span><b>' + esc_(r.parejaA) + ' vs ' + esc_(r.parejaB) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Fecha</span><b>' + esc_(formatearFechaLarga_(r.fecha)) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Horario</span><b>' + esc_(formatearHorarioSeguro_(r.horarioInicio)) + ' - ' + esc_(formatearHorarioSeguro_(r.horarioFin)) + '</b></div>' +
      '<div class="rsv-summary-row"><span>Estado</span><b>' + esc_(RSV_ESTADO_RESERVA_TX_[estado] || estado) + '</b></div>' +
      filasPago +
    '</div>';
  // Cancelar: SOLO disponible para RESERVADO -- lista blanca a propósito
  // (mismo criterio que el backend en mp360ReservasCancelar_), para que
  // un estado nuevo el día de mañana no quede cancelable por accidente.
  if (r.estadoReserva === 'RESERVADO') {
    html +=
      '<div id="rsv-cancel-zone">' +
        '<button class="back-row" id="rsvPedirCancelar" style="color:var(--warn)">Cancelar este turno</button>' +
        '<div id="rsv-cancel-confirm" hidden>' +
          '<p class="rsv-warn-text">Al cancelar el turno, la seña de $9.000 no es reembolsable y el horario volverá a quedar disponible.</p>' +
          '<div class="rsv-cancel-actions">' +
            '<button class="rsv-btn-ghost" id="rsvCancelarNo" type="button">No, mantener</button>' +
            '<button class="rsv-btn-danger" id="rsvCancelarSi" type="button">Sí, cancelar turno</button>' +
          '</div>' +
          '<p class="rsv-error" id="rsv-cancel-error" hidden></p>' +
        '</div>' +
      '</div>';
  }
  cont.innerHTML = html;
  if (r.estadoReserva !== 'RESERVADO') return;

  document.getElementById('rsvPedirCancelar').addEventListener('click', function () {
    document.getElementById('rsv-cancel-confirm').hidden = false;
    this.hidden = true;
  });
  document.getElementById('rsvCancelarNo').addEventListener('click', function () {
    document.getElementById('rsv-cancel-confirm').hidden = true;
    document.getElementById('rsvPedirCancelar').hidden = false;
  });
  document.getElementById('rsvCancelarSi').addEventListener('click', function () {
    if (reservaEnvioEnCurso_) return;
    reservaEnvioEnCurso_ = true;
    var btn = this;
    btn.disabled = true;
    btn.textContent = 'Cancelando…';
    reservasApiPost_('cancelarReserva', { token: token }).then(function () {
      reservaEnvioEnCurso_ = false;
      // El horario y el cruce quedan libres de nuevo -- mismo motivo que
      // en reservarPintarExito_.
      delete cache_.disponibilidad;
      delete cache_['cruces|' + r.categoria];
      cargarReservaGestion_(token);
    }).catch(function (err) {
      reservaEnvioEnCurso_ = false;
      btn.disabled = false;
      btn.textContent = 'Sí, cancelar turno';
      var errEl = document.getElementById('rsv-cancel-error');
      errEl.hidden = false;
      errEl.textContent = (err && err.message) || 'No se pudo cancelar. Probá de nuevo.';
    });
  });
}

// ============================================================
// Buscar mi reserva (teléfono + código, sin el link privado)
// ============================================================
// V1: para cuando el jugador cerró la app y no guardó el link de
// "Gestionar mi reserva". Requiere los DOS datos -- el backend
// (mp360ReservasBuscarPorTelefono_) ya rechaza si falta cualquiera de
// los dos o si no coinciden en la misma reserva.
function buscarReservaResetForm_() {
  document.getElementById('buscarTelefono').value = '';
  document.getElementById('buscarCodigo').value = '';
  document.getElementById('buscar-reserva-error').hidden = true;
  var btn = document.getElementById('buscarReservaBtn');
  btn.disabled = false;
  btn.textContent = 'Buscar mi reserva';
}
document.getElementById('buscarReservaBtn').addEventListener('click', function () {
  if (reservaEnvioEnCurso_) return; // evita doble click
  var err = document.getElementById('buscar-reserva-error');
  err.hidden = true;

  var telefono = document.getElementById('buscarTelefono').value.trim();
  var codigo = document.getElementById('buscarCodigo').value.trim();
  if (!telefono || !codigo) {
    err.hidden = false;
    err.textContent = 'Ingresá el teléfono y el código de tu reserva.';
    return;
  }

  reservaEnvioEnCurso_ = true;
  var btn = this;
  btn.disabled = true;
  btn.textContent = 'Buscando…';

  reservasApiPost_('buscarReserva', { telefono: telefono, codigo: codigo }).then(function (datos) {
    reservaEnvioEnCurso_ = false;
    buscarReservaResetForm_();
    // La búsqueda abre la gestión solo dentro de esta sesión. No dejamos
    // ?token= pegado en la barra: si el jugador actualiza la página debe
    // volver siempre a Inicio, no reaparecer en "Gestionar mi reserva".
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* no crítico */ }
    irA('reserva-gestion');
    reservarPintarGestion_(datos, datos.tokenGestion);
  }).catch(function (e) {
    reservaEnvioEnCurso_ = false;
    btn.disabled = false;
    btn.textContent = 'Buscar mi reserva';
    err.hidden = false;
    err.textContent = (e && e.message) || 'No se pudo buscar la reserva. Probá de nuevo.';
  });
});

// ============================================================
// Acceso general a la liga (contraseña compartida a toda la web)
// =======================================================================
// El HTML crudo muestra #access-gate y deja #app oculto por defecto --
// así nunca hay un parpadeo mostrando contenido protegido antes de que
// este script decida si hace falta pedir la contraseña. El backend
// (verificarAcceso/validarTokenAcceso, ver CodigoReservasAPI.gs) es el
// que de verdad conoce la contraseña -- acá nunca se guarda ni se
// compara contra un valor fijo en el código, solo se guarda el TOKEN que
// devuelve el servidor cuando acierta.
// ============================================================
var LS_ACCESO_ = 'mp360_acceso';
function leerAccesoGuardado_() {
  try {
    var raw = localStorage.getItem(LS_ACCESO_);
    if (!raw) return null;
    var datos = JSON.parse(raw);
    return (datos && datos.token && datos.version) ? datos : null;
  } catch (e) { return null; }
}
function guardarAcceso_(token, version) {
  try { localStorage.setItem(LS_ACCESO_, JSON.stringify({ token: token, version: version })); } catch (e) { /* sin storage no rompe nada -- solo vuelve a pedir la próxima vez */ }
}
function borrarAcceso_() {
  try { localStorage.removeItem(LS_ACCESO_); } catch (e) { /* nada que borrar si no hay storage */ }
}

var TEXTO_BTN_ACCESO_ = 'ENTRAR A LA LIGA';
document.getElementById('accesoBtn').addEventListener('click', function () {
  var err = document.getElementById('access-error');
  err.hidden = true;
  var clave = document.getElementById('accesoClave').value;
  if (!clave) { err.hidden = false; err.textContent = 'Ingresá la contraseña.'; return; }

  var btn = this;
  btn.disabled = true;
  btn.textContent = 'Verificando…';
  // El acceso es una lectura liviana: usamos GET+JSONP de respaldo.
  // En iPhone el POST directo a Apps Script podía quedarse esperando
  // hasta 25 s aunque el backend estuviera sano. GET permite caer al
  // respaldo JSONP y evita que la pantalla de entrada quede clavada.
  reservasApiGet_('verificarAcceso', { clave: clave }).then(function (r) {
    btn.disabled = false;
    btn.textContent = TEXTO_BTN_ACCESO_;
    guardarAcceso_(r.token, r.version);
    document.getElementById('access-gate').hidden = true;
    document.getElementById('app').hidden = false;
    arrancarRuteoInicial_(true);
  }).catch(function (e) {
    // ¿No es la clave de jugador? Puede ser la del organizador: con esa se
    // entra directo al panel (y el menú de organizador aparece solo en
    // este dispositivo). Los jugadores nunca ven ninguna opción de admin.
    var fallarAcceso = function () {
      btn.disabled = false;
      btn.textContent = TEXTO_BTN_ACCESO_;
      err.hidden = false;
      err.textContent = (e && e.message) || 'No se pudo verificar el acceso. Probá de nuevo.';
    };
    if (!USA_CLOUDFLARE_) { fallarAcceso(); return; }
    reservasApiPost_('adminLogin', { clave: clave }).then(function (r) {
      btn.disabled = false;
      btn.textContent = TEXTO_BTN_ACCESO_;
      guardarTokenOrganizador_(r.tokenAdmin);
      entrarComoOrganizador_ = true;
      document.getElementById('access-gate').hidden = true;
      document.getElementById('app').hidden = false;
      arrancarRuteoInicial_(true);
    }).catch(function () {
      e = new Error('Contraseña incorrecta.');
      fallarAcceso();
    });
  });
});
document.getElementById('accesoClave').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') document.getElementById('accesoBtn').click();
});

// ============================================================
// Panel de organizador (?admin=1 o "Más → Panel de organizador").
// Toda la lógica vive en organizador.js -- acá solo se lo abre.
// ============================================================
var LS_ORG_TOKEN_ = 'mp360_org_token';
var entrarComoOrganizador_ = false;
function hayOrganizador_() {
  try { return !!localStorage.getItem(LS_ORG_TOKEN_); } catch (e) { return false; }
}
function guardarTokenOrganizador_(t) {
  try { localStorage.setItem(LS_ORG_TOKEN_, t); } catch (e) { /* sin storage: pide la clave en el panel */ }
  actualizarMenuOrganizador_();
}
// La opción "Panel de organizador" del menú Más solo existe en los
// dispositivos donde el organizador ya entró con su clave.
function actualizarMenuOrganizador_() {
  document.querySelectorAll('.more-item-org').forEach(function (el) { el.hidden = !hayOrganizador_(); });
}
function esRutaAdmin_() {
  try { return new URLSearchParams(location.search).get('admin') === '1'; } catch (e) { return false; }
}
function mostrarPanelAdmin_() {
  irA('admin-reservas');
}

// ============================================================
// Arranque
// ============================================================
// Primero decide si hace falta pedir la contraseña general -- recién
// después de eso arranca cualquier otra cosa (ruteo admin o la app
// normal). Un acceso ya guardado entra directo, sin red: la validación
// contra el servidor pasa en segundo plano, sin bloquear nada (ver
// arrancarRuteoInicial_).
window.addEventListener('pageshow', function (e) {
  // Safari/iPhone puede restaurar una pantalla completa desde memoria sin
  // volver a ejecutar DOMContentLoaded. Si restaura "Tu reserva", la
  // normalizamos a Inicio para que refrescar/navegar no quede atrapado.
  if (!e.persisted) return;
  if (esRutaAdmin_()) { mostrarPanelAdmin_(); return; }
  try { history.replaceState(null, '', location.pathname); } catch (err) {}
  if (document.getElementById('app') && !document.getElementById('app').hidden) {
    irA('inicio');
  }
});

window.addEventListener('DOMContentLoaded', function () {
  if (esRutaAdmin_()) {
    // Entrada del organizador: la pantalla de clave habla del panel.
    TEXTO_BTN_ACCESO_ = 'ENTRAR AL PANEL';
    document.getElementById('accesoBtn').textContent = TEXTO_BTN_ACCESO_;
    document.querySelector('.access-title').textContent = 'Panel de organizador';
    document.querySelector('.access-sub').textContent = 'Ingresá tu clave de organizador.';
  }
  var guardado = leerAccesoGuardado_();
  if (guardado || hayOrganizador_()) {
    document.getElementById('access-gate').hidden = true;
    document.getElementById('app').hidden = false;
    arrancarRuteoInicial_();
  }
  // Si no hay acceso guardado, no hace falta hacer nada más acá: el
  // gate ya es lo único visible por defecto en el HTML crudo.
});

// saltarRevalidacion: true cuando se llega acá desde un login recién
// verificado (el token no puede estar desactualizado todavía -- ver el
// handler de accesoBtn). Sin este parámetro (el caso normal: acceso ya
// guardado de una visita anterior, revalidado en DOMContentLoaded), sí
// se revalida en segundo plano por si la contraseña general cambió
// desde entonces.
function arrancarRuteoInicial_(saltarRevalidacion) {
  var guardado = leerAccesoGuardado_();
  if (guardado && !saltarRevalidacion) {
    // Revalidación silenciosa en segundo plano: si la contraseña general
    // cambió desde que se guardó este acceso, no interrumpe la sesión
    // actual, pero deja de estar guardado para la próxima vez que abra
    // la web (ver obtenerVersionAccesoLiga_ en el backend).
    reservasApiPost_('validarTokenAcceso', { token: guardado.token, version: guardado.version }).then(function (r) {
      if (!r || !r.valido) borrarAcceso_();
    }).catch(function () { /* si falla la red no se toca nada -- no hay motivo para desconfiar */ });
  }
  actualizarMenuOrganizador_();
  if (esRutaAdmin_() || entrarComoOrganizador_) {
    entrarComoOrganizador_ = false;
    mostrarPanelAdmin_();
    return;
  }
  arrancarApp_();
}

function arrancarApp_() {
  // La app siempre arranca en Inicio. Safari/iPhone estaba restaurando
  // ?token= y reabriendo "Tu reserva" incluso después de limpiar la URL.
  // La gestión sigue disponible desde "Buscar mi reserva", pero un
  // refresh nunca puede rutear automáticamente a esa pantalla.
  var tokenGestion = null;
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* no crítico */ }

  // La gestión de una reserva (link privado ?token=...) es independiente
  // del bootstrap deportivo de abajo (CATEGORIAS/novedades/sponsors, que
  // vive en API_URL / CodigoWebApp.gs): solo necesita la Reservas API. Se
  // muestra YA, sin esperar a que ese bootstrap resuelva -- si esperara,
  // un bootstrap lento (la latencia real de Apps Script puede ser de
  // varios segundos) o caído dejaría al jugador viendo Inicio en vez de
  // su reserva, aunque el token sea perfectamente válido. Esto es lo que
  // causaba el bug: la pantalla de gestión quedaba tapada por Inicio
  // (visible por HTML mientras no se llame a irA()) hasta que bootstrap
  // terminara, y si fallaba, no aparecía nunca.
  if (tokenGestion) {
    irA('reserva-gestion');
    cargarReservaGestion_(tokenGestion);
  }

  // Normalizar la pantalla visible antes de cualquier pedido de red.
  // Así tampoco queda visible un DOM restaurado por Safari mientras
  // bootstrap está cargando.
  if (pantallaActual !== 'inicio') {
    var vieja = document.getElementById('screen-' + pantallaActual);
    if (vieja) vieja.hidden = true;
    pantallaActual = 'inicio';
  }
  var inicio = document.getElementById('screen-inicio');
  if (inicio) inicio.hidden = false;
  document.querySelectorAll('.nav-item').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-nav') === NAV_GRUPO.inicio);
  });

  // Arranque liviano: antes se disparaban "mas" + disponibilidad de
  // reservas + bootstrap al mismo tiempo. Esas llamadas competían con el
  // fixture por Apps Script justo cuando el jugador recién entraba.
  // Ahora solo bootstrap es crítico; las demás pantallas cargan cuando
  // realmente se abren. El keep-alive arranca más tarde, cuando la carga
  // inicial ya tuvo tiempo de terminar.
  setTimeout(function () { iniciarKeepAlive_(); }, 12000);

  // Pintado inmediato del selector de categoría con la última lista
  // conocida (localStorage, ver leerCategoriasCache_) mientras el
  // bootstrap real todavía viaja -- así el selector no se queda vacío
  // varios segundos en cada visita. Es solo un adelanto visual: el
  // apiFetch('bootstrap') de abajo sigue siendo la fuente de verdad y
  // pisa esto apenas responde (misma lógica de siempre, sin cambios).
  var categoriasCacheadas = leerCategoriasCache_();
  if (categoriasCacheadas && categoriasCacheadas.length) {
    CATEGORIAS = categoriasCacheadas;
    var guardadaCache = leerCategoriaGuardada_();
    categoriaActual = (guardadaCache && CATEGORIAS.indexOf(guardadaCache) !== -1) ? guardadaCache : null;
    actualizarSelectorInicio_();
  }

  apiFetch('bootstrap').then(function (boot) {
  boot = boot || {};
  CATEGORIAS = Array.isArray(boot.categorias) ? boot.categorias.filter(Boolean) : [];
  FECHAS_EN_JUEGO_ = boot.fechasEnJuego || null;
  guardarCategoriasCache_(CATEGORIAS);

  // Categoría guardada de una visita anterior: solo se respeta si sigue
  // existiendo en CATEGORIAS (la fuente de verdad real del backend).
  var guardada = leerCategoriaGuardada_();
  if (guardada && CATEGORIAS.indexOf(guardada) !== -1) {
    categoriaActual = guardada;
  } else {
    if (guardada) borrarCategoriaGuardada_();
    categoriaActual = null;
  }

  // El selector de categoría se pinta siempre, sin importar si el resto
  // del contenido de Inicio (novedades, sponsors, banner) falla.
  actualizarSelectorInicio_();

  // Las pantallas deportivas cargan bajo demanda. Evitamos precargar
  // tres endpoints apenas abre la app porque bajo carga real eso compite
  // con la navegación que el jugador está intentando usar.
  try {
    renderInicio_(boot.inicio || {});
  } catch (e) {
    console.error('No se pudo pintar el contenido dinámico de Inicio:', e);
  }
  cargarFotosInicio_();

  // Si había un token de gestión, la pantalla de esa reserva ya se
  // mostró arriba, antes de este bootstrap -- acá NO hay que pisarla
  // volviendo a Inicio. Este bootstrap solo dejó CATEGORIAS/novedades
  // listas por si el jugador navega a otra pantalla después.
  if (!tokenGestion) irA('inicio');
  }).catch(function (err) {
    // Mismo cuidado acá: si había token, la pantalla de gestión ya está
    // mostrada y no depende de este bootstrap -- no hay que reemplazar
    // Inicio por un error que ni siquiera se está mostrando.
    if (!tokenGestion) {
      document.getElementById('screen-inicio').innerHTML =
        '<p class="state-empty">No se pudo conectar con el servidor. Si esto persiste, revisá API_URL en app.js.</p>';
    }
    console.error(err);
  });
}
