/**
 * =======================================================================
 * LIGA MASTER PÁDEL 360 — Panel de organizador
 * =======================================================================
 * Reemplaza a la planilla de Google: reservas (aprobar, rechazar, pagos,
 * WhatsApp), agenda de canchas, resultados, parejas y fixture, horarios
 * (bloqueos, grilla semanal, precios) y contenido de la app.
 *
 * Usa el Worker de Cloudflare (BACKEND_URL de app.js). Se entra con la
 * contraseña de organizador; la sesión queda guardada 30 días en este
 * dispositivo (botón "Salir" para cerrarla).
 * =======================================================================
 */
(function () {
  'use strict';

  var LS_TOKEN = 'mp360_org_token';
  var TABS = [
    { id: 'inicio', tx: 'Inicio' },
    { id: 'reservas', tx: 'Reservas' },
    { id: 'agenda', tx: 'Agenda' },
    { id: 'resultados', tx: 'Resultados' },
    { id: 'atrasados', tx: 'Atrasados' },
    { id: 'parejas', tx: 'Parejas' },
    { id: 'horarios', tx: 'Horarios' },
    { id: 'contenido', tx: 'Contenido' },
  ];
  var DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  var EST_TX = { PENDIENTE_APROBACION: 'Pendiente', RESERVADO: 'Confirmada', RECHAZADO: 'Rechazada', CANCELADO: 'Cancelada', FINALIZADO: 'Jugada' };

  var st = {
    tab: 'inicio',
    filtroReservas: 'pendientes',
    busqueda: '',
    agendaDesde: null,
    catResultados: null,
    fechaAbierta: {},
    catParejas: null,
    editPareja: null,
    volverAtrasados: false,
    atrasados: null,
    resumen: null,
  };
  var root = null;

  // ------------------------------------------------------------ util
  function $(sel) { return root.querySelector(sel); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function token() { try { return localStorage.getItem(LS_TOKEN) || ''; } catch (e) { return ''; } }
  function refrescarMenu() { if (typeof actualizarMenuOrganizador_ === 'function') actualizarMenuOrganizador_(); }
  function guardarToken(t) { try { localStorage.setItem(LS_TOKEN, t); } catch (e) {} refrescarMenu(); }
  function borrarToken() { try { localStorage.removeItem(LS_TOKEN); } catch (e) {} refrescarMenu(); }
  function plata(n) { return '$' + Number(n || 0).toLocaleString('es-AR'); }
  function fechaCorta(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return DIAS_CORTOS[d.getDay()] + ' ' + m[3] + '/' + m[2];
  }
  function hoyISO() {
    var d = new Date(Date.now() - 3 * 3600e3);
    return d.toISOString().slice(0, 10);
  }
  function sumarDias(iso, n) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function telWa(tel) {
    var d = String(tel || '').replace(/\D/g, '');
    if (d.indexOf('54') === 0 && d.length > 11) d = d.slice(2);
    if (d.charAt(0) === '9' && d.length === 11) d = d.slice(1);
    if (d.charAt(0) === '0') d = d.slice(1);
    return '549' + d;
  }
  function linkWa(tel, texto) { return 'https://wa.me/' + telWa(tel) + '?text=' + encodeURIComponent(texto); }

  function toast(msg, tipo) {
    document.querySelectorAll('.org-toast').forEach(function (v) { v.remove(); });
    var t = document.createElement('div');
    t.className = 'org-toast' + (tipo === 'error' ? ' is-error' : '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('show'); }, 10);
    setTimeout(function () { t.classList.remove('show'); setTimeout(function () { t.remove(); }, 300); }, tipo === 'error' ? 4500 : 2600);
  }

  // ------------------------------------------------------------ API
  function api(accion, datos) {
    var cuerpo = Object.assign({ tokenAdmin: token() }, datos || {});
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
    return fetch(BACKEND_URL + '?accion=' + encodeURIComponent(accion), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(cuerpo),
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (r) {
      clearTimeout(timer);
      return r.json();
    }, function () {
      clearTimeout(timer);
      throw new Error('No hay conexión con el servidor. Revisá internet y probá de nuevo.');
    }).then(function (p) {
      if (!p || !p.ok) {
        var msg = (p && p.error) || 'Error desconocido';
        if (/sesión de organizador venció|Contraseña de administrador incorrecta/.test(msg) && accion !== 'adminLogin') {
          borrarToken();
          pintarLogin('Tu sesión venció. Entrá de nuevo.');
        }
        throw new Error(msg);
      }
      return p.data;
    });
  }
  // Ejecuta una acción mostrando "…" en el botón y un aviso al terminar.
  function conBoton(btn, promesa, okMsg) {
    var original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    return promesa.then(function (d) {
      if (okMsg) toast(okMsg);
      return d;
    }).catch(function (e) {
      toast(e.message, 'error');
      throw e;
    }).finally(function () {
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = original; }
    });
  }

  // ------------------------------------------------------------ imágenes
  function comprimir(file, ladoMax, tipo) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var e = Math.min(1, ladoMax / Math.max(img.naturalWidth, img.naturalHeight));
        var cv = document.createElement('canvas');
        cv.width = Math.round(img.naturalWidth * e); cv.height = Math.round(img.naturalHeight * e);
        var cx = cv.getContext('2d');
        if (tipo === 'image/jpeg') { cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); }
        cx.drawImage(img, 0, 0, cv.width, cv.height);
        resolve({ base64: cv.toDataURL(tipo, 0.82), mime: tipo });
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('No se pudo abrir esa imagen.')); };
      img.src = url;
    });
  }
  function subirImagen(file, esLogo) {
    return comprimir(file, esLogo ? 600 : 1600, esLogo ? 'image/png' : 'image/jpeg').then(function (r) {
      return api('adminSubirArchivo', { base64: r.base64, mime: r.mime, nombre: file.name });
    });
  }

  // ------------------------------------------------------------ armazón
  function abrir() {
    root = document.getElementById('org-root');
    if (!root) return;
    if (typeof BACKEND_URL === 'undefined' || !BACKEND_URL) {
      root.innerHTML = '<div class="org-card"><h3>Panel en preparación</h3><p class="org-muted">El panel de organizador funciona cuando la app está conectada al servidor nuevo (Cloudflare). Mientras tanto, seguí usando la planilla.</p><a class="back-row" href="./">‹ Volver a la app</a></div>';
      return;
    }
    if (!token()) { pintarLogin(); return; }
    pintarMarco();
  }

  function pintarLogin(aviso) {
    root.innerHTML =
      '<div class="org-login org-card">' +
        '<h2>Panel de organizador</h2>' +
        '<p class="org-muted">Entrá con tu contraseña de organizador.</p>' +
        (aviso ? '<p class="rsv-error">' + esc(aviso) + '</p>' : '') +
        '<div class="rsv-field"><label for="orgClave">Contraseña</label>' +
        '<input type="password" id="orgClave" autocomplete="current-password" placeholder="••••••••"></div>' +
        '<p class="rsv-error" id="orgLoginErr" hidden></p>' +
        '<button class="doc-card-btn org-btn-full" id="orgEntrar" type="button">Entrar</button>' +
        '<a class="back-row" href="./">‹ Volver a la app</a>' +
      '</div>';
    var input = $('#orgClave'), btn = $('#orgEntrar');
    function entrar() {
      var err = $('#orgLoginErr');
      err.hidden = true;
      if (!input.value) { err.hidden = false; err.textContent = 'Escribí la contraseña.'; return; }
      btn.disabled = true; btn.textContent = 'Entrando…';
      api('adminLogin', { clave: input.value }).then(function (d) {
        guardarToken(d.tokenAdmin);
        pintarMarco();
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Entrar';
        err.hidden = false; err.textContent = e.message;
      });
    }
    btn.addEventListener('click', entrar);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') entrar(); });
    setTimeout(function () { input.focus(); }, 50);
  }

  function pintarMarco() {
    root.innerHTML =
      '<div class="org-top">' +
        '<a class="back-row" href="./">‹ Ir a la app</a>' +
        '<span class="org-top-acc">' +
          '<button class="org-link" data-org="actualizar" type="button">↻ Actualizar</button>' +
          '<button class="org-link" data-org="salir" type="button">Salir</button>' +
        '</span>' +
      '</div>' +
      '<nav class="org-tabs" id="orgTabs">' + TABS.map(function (t) {
        return '<button class="chip" data-org-tab="' + t.id + '" type="button">' + t.tx + '<span class="org-badge" data-badge="' + t.id + '" hidden></span></button>';
      }).join('') + '</nav>' +
      '<div id="orgVista"></div>';
    root.onclick = manejarClick;
    root.oninput = alEscribirBusqueda;
    root.onchange = manejarCambio;
    irTab(st.tab);
  }

  // Cada vez que cambiás de pantalla sube el número: lo que llegue tarde de la anterior se descarta.
  var genVista = 0;
  function apiVista(accion, datos) {
    var g = genVista;
    return api(accion, datos).then(function (r) { if (g !== genVista) return new Promise(function () {}); return r; },
      function (e) { if (g !== genVista) return new Promise(function () {}); throw e; });
  }
  function irTab(tab) {
    st.tab = tab;
    root.querySelectorAll('[data-org-tab]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-org-tab') === tab); });
    var activo = root.querySelector('[data-org-tab="' + tab + '"]');
    if (activo && activo.scrollIntoView) activo.scrollIntoView({ block: 'nearest', inline: 'center' });
    var v = $('#orgVista');
    v.innerHTML = '<div class="state-loading">Cargando…</div>';
    ({ inicio: vInicio, reservas: vReservas, agenda: vAgenda, resultados: vResultados, atrasados: vAtrasados, parejas: vParejas, horarios: vHorarios, contenido: vContenido })[tab]();
  }
  function vista() { return $('#orgVista'); }
  function errorVista(e) { if (!vista()) return; vista().innerHTML = '<p class="state-empty">' + esc(e.message) + '</p><button class="rsv-copy-btn" data-org="recargar" type="button">Reintentar</button>'; }
  function actualizarBadge(n) {
    var b = root && root.querySelector('[data-badge="reservas"]');
    if (!b) return;
    b.hidden = !n;
    b.textContent = n;
  }

  // ============================================================ INICIO
  function vInicio() {
    genVista++;
    apiVista('adminResumen').then(function (d) {
      st.resumen = d;
      actualizarBadge(d.pendientes);
      var fechas = d.categorias.map(function (c) { return c.fechaEnJuego; }).filter(function (x) { return x; });
      var fechaComun = fechas.length && fechas.every(function (x) { return x === fechas[0]; }) ? fechas[0] : '';
      vista().innerHTML =
        '<div class="org-stats">' +
          '<button class="org-stat' + (d.pendientes ? ' is-alert' : '') + '" data-org="ir-pendientes" type="button"><b>' + d.pendientes + '</b><span>Reservas para aprobar</span></button>' +
          '<button class="org-stat" data-org="ir-proximas" type="button"><b>' + d.proximas + '</b><span>Turnos confirmados por jugar</span></button>' +
          '<button class="org-stat' + (d.porCerrar ? ' is-alert' : '') + '" data-org="ir-porcerrar" type="button"><b>' + (d.porCerrar || 0) + '</b><span>Jugados con pagos o resultado pendiente</span></button>' +
        '</div>' +
        '<button class="org-card org-atr-ini" data-org="ir-atrasados" type="button" id="orgAtrIni"><b>Partidos atrasados</b><span class="org-muted">Contando…</span></button>' +
        '<div class="org-card">' +
          '<h3>Fecha en juego</h3>' +
          '<p class="org-muted">Hasta qué fecha del fixture pueden reservar los jugadores (incluye partidos atrasados).</p>' +
          '<div class="org-row"><input type="number" min="1" class="org-input org-num" id="orgFejTodas" value="' + esc(fechaComun) + '" placeholder="N°">' +
          '<button class="rsv-btn-aprobar" data-org="fej-todas" type="button">Aplicar a todas</button></div>' +
        '</div>' +
        '<div class="org-card"><h3>Categorías</h3>' +
          '<div class="org-table">' + d.categorias.map(function (c) {
            var pct = c.partidos ? Math.round(100 * c.jugados / c.partidos) : 0;
            return '<div class="org-cat-row">' +
              '<div><b>' + esc(c.nombre) + '</b><span class="org-muted">' + c.parejasActivas + ' parejas · ' + c.jugados + '/' + c.partidos + ' partidos jugados</span>' +
              '<div class="org-bar"><i style="width:' + pct + '%"></i></div></div>' +
              '<label class="org-fej">Fecha<input type="number" min="1" class="org-input org-num" data-fej-cat="' + esc(c.nombre) + '" value="' + esc(c.fechaEnJuego == null ? '' : c.fechaEnJuego) + '"></label>' +
            '</div>';
          }).join('') + '</div>' +
        '</div>';
      var gi = genVista;
      api('adminAtrasados').then(function (a) {
        if (gi !== genVista) return; var b = $('#orgAtrIni'); if (!b) return;
        var t = a.totales, n = t.partidosSinReservar;
        b.innerHTML = '<b>' + (n ? n + (n === 1 ? ' partido atrasado sin reservar' : ' partidos atrasados sin reservar') : 'Sin atrasados por reservar 🎉') + '</b>' +
          '<span class="org-muted">' + (n ? (t.tocaAvisar ? t.tocaAvisar + (t.tocaAvisar === 1 ? ' pareja para avisar' : ' parejas para avisar') + ' · tocá para mandarles el WhatsApp' : 'Ya les avisaste a todas esta semana') :
            (t.enCamino ? t.enCamino + ' ya reservaron o falta cerrar' : 'Todas las categorías al día')) + '</span>';
      }).catch(function () {});
    }).catch(errorVista);
  }

  // ============================================================ ATRASADOS
  // Partidos de fechas anteriores a la que está en juego que no tienen resultado.
  // Se ordena por pareja: a cada una se le manda UN WhatsApp con todos los
  // partidos que debe y el contacto de cada rival. Cada envío queda anotado.
  var LINK_LIGA = 'https://masterpadel360.github.io/liga-master-padel-360/';
  function telLindo(t) {
    var d = String(t || '');
    return d.length === 10 ? d.slice(0, 3) + ' ' + d.slice(3, 6) + ' ' + d.slice(6) : d;
  }
  function lineaContactos(cs) {
    return '📲 ' + (cs && cs.length ? cs.map(function (c) { return (c.nombre ? c.nombre + ' ' : '') + c.telefono; }).join(' · ') : '[sin número cargado]');
  }
  function msgPareja(p) {
    var n = p.partidos.length;
    return 'Buenas, ¿cómo están? 👋 Les escribo de la Liga Master Pádel 360.\n\n' +
      (n === 1 ? 'Tienen pendiente este partido (' + p.categoria + '):\n' : 'Tienen *' + n + ' partidos pendientes* (' + p.categoria + '):\n') +
      p.partidos.map(function (x) { return '• ' + nomFecha(x.fecha) + ': vs *' + x.rival + '*\n   ' + lineaContactos(x.rivalContactos); }).join('\n') + '\n\n' +
      (n === 1 ? 'Les dejo el contacto de sus rivales: coordinen y resérvenlo desde la app así no se atrasa más 🎾\n'
        : 'Les dejo el contacto de cada rival: coordinen y resérvenlos desde la app así no se atrasan más 🎾\n') +
      LINK_LIGA + '\n\n¡Gracias!';
  }
  function txtAviso(p, ahora) {
    if (!p.ultimoAviso) return 'Nunca avisado';
    var d = Math.floor((ahora - p.ultimoAviso) / 864e5);
    return 'Avisado ' + (d <= 0 ? 'hoy' : d === 1 ? 'ayer' : 'hace ' + d + ' días') + ' · ' + p.avisos + (p.avisos === 1 ? ' aviso' : ' avisos');
  }
  function tarjetaDeuda(p, ahora) {
    var ids = p.partidos.map(function (x) { return x.idPartido; }).join(',');
    var botones = p.contactos.map(function (c) {
      return '<a class="org-wa-btn" href="' + esc(linkWa(c.telefono, msgPareja(p))) + '" target="_blank" rel="noopener" data-org="avisar-wa" data-id="' + esc(p.idPareja) + '" data-tel="' + esc(c.telefono) + '" data-ids="' + esc(ids) + '">' +
        'WhatsApp a ' + esc(String(c.nombre || 'jugador').split(' ')[0]) + ' <span>' + esc(telLindo(c.telefono)) + (c.origen === 'reserva' ? ' · de una reserva' : '') + '</span></a>';
    }).join('');
    return '<div class="org-card org-deuda' + (p.tocaAvisar ? '' : ' is-avisada') + '" data-deuda="' + esc(p.idPareja) + '">' +
      '<div class="org-res-head"><span class="org-res-cruce">' + esc(p.nombre) + '</span><span class="org-pill">' + p.partidos.length + (p.partidos.length === 1 ? ' partido' : ' partidos') + '</span></div>' +
      '<p class="org-muted">' + esc(p.categoria) + ' · <span class="org-deuda-aviso">' + esc(txtAviso(p, ahora)) + '</span></p>' +
      '<div>' + p.partidos.map(function (x) {
        return '<div class="org-atr org-atr-sin"><span class="org-atr-f">F' + x.fecha + '</span><span class="org-atr-tx"><span>vs <b>' + esc(x.rival) + '</b></span>' +
          '<small>' + esc(lineaContactos(x.rivalContactos)) + '</small></span></div>';
      }).join('') + '</div>' +
      (p.contactos.length ? '<div class="org-deuda-btns">' + botones + '</div>'
        : '<p class="rsv-error">No hay ningún teléfono de esta pareja. Cargalos para poder mandarles el WhatsApp.</p>') +
      '<div class="org-row org-wrap">' +
        '<button class="org-link" data-org="copiar-atrasados" data-texto="' + esc(msgPareja(p)) + '" type="button">Copiar mensaje</button>' +
        '<button class="org-link" data-org="tel-pareja-atr" data-id="' + esc(p.idPareja) + '" type="button">' + (p.contactos.length ? 'Editar teléfonos' : 'Cargar teléfonos') + '</button>' +
      '</div>' +
    '</div>';
  }
  var ETAPA_ATR = { aprobar: ['res', 'Reserva para aprobar'], reservado: ['ok', 'Reservado'], resultado: ['res', 'Ya jugaron · falta el resultado'] };
  function vAtrasados() {
    genVista++; var g = genVista;
    apiVista('adminAtrasados').then(function (d) {
      st.atrasados = d;
      var orden = {}; d.categorias.forEach(function (c, i) { orden[c.categoria] = i; });
      var todas = [];
      d.categorias.forEach(function (c) { todas = todas.concat(c.parejas); });
      todas.sort(function (a, b) { return b.partidos.length - a.partidos.length || orden[a.categoria] - orden[b.categoria] || String(a.idPareja).localeCompare(String(b.idPareja)); });
      var toca = todas.filter(function (p) { return p.tocaAvisar; }), recientes = todas.filter(function (p) { return !p.tocaAvisar; });
      var enCamino = d.categorias.filter(function (c) { return c.enCamino.length; });
      var t = d.totales;
      vista().innerHTML =
        '<div class="org-stats">' +
          '<div class="org-stat' + (t.partidosSinReservar ? ' is-alert' : '') + '"><b>' + t.partidosSinReservar + '</b><span>Atrasados sin reservar</span></div>' +
          '<div class="org-stat' + (t.tocaAvisar ? ' is-alert' : '') + '"><b>' + t.tocaAvisar + '</b><span>Parejas para avisar</span></div>' +
          '<div class="org-stat"><b>' + t.enCamino + '</b><span>Ya reservaron o falta cerrar</span></div>' +
        '</div>' +
        '<p class="org-muted">Partidos de fechas anteriores a la que está en juego que todavía no se reservaron. Cada pareja recibe un solo mensaje con todo lo que debe y el contacto de sus rivales. Al tocar WhatsApp queda anotado el aviso; a la semana vuelven a aparecer acá.</p>' +
        '<h3 class="org-sec-tit">Toca avisar · ' + toca.length + '</h3>' +
        (toca.length ? toca.map(function (p) { return tarjetaDeuda(p, d.ahora); }).join('') : '<p class="state-empty">' + (todas.length ? 'Ya les avisaste a todas esta semana 👌' : 'No hay partidos atrasados sin reservar 🎉') + '</p>') +
        (recientes.length ? '<details class="org-mes"><summary><b>Avisados hace poco · ' + recientes.length + '</b><span class="org-muted">menos de ' + d.diasReaviso + ' días</span></summary>' +
          recientes.map(function (p) { return tarjetaDeuda(p, d.ahora); }).join('') + '</details>' : '') +
        (enCamino.length ? '<details class="org-mes"><summary><b>Ya reservaron o falta cerrar · ' + t.enCamino + '</b>' +
          '<span class="org-muted">' + (t.faltaAprobar ? t.faltaAprobar + ' para aprobar · ' : '') + (t.faltaResultado ? t.faltaResultado + ' sin resultado' : '') + '</span></summary>' +
          enCamino.map(function (c) {
            return '<div class="org-card"><h3>' + esc(c.categoria) + '</h3>' + c.enCamino.map(function (x) {
              var e = ETAPA_ATR[x.etapa] || ETAPA_ATR.reservado;
              return '<div class="org-atr org-atr-' + e[0] + '"><span class="org-atr-f">F' + x.fecha + '</span><span class="org-atr-tx"><span><b>' + esc(x.parejaA) + '</b> vs <b>' + esc(x.parejaB) + '</b></span>' +
                '<small>' + esc(e[1]) + ' · ' + esc(fechaCorta(x.reserva.fecha)) + ' ' + esc(x.reserva.horarioInicio) + '</small></span></div>';
            }).join('') + '</div>';
          }).join('') + '</details>' : '');
    }).catch(function (e) { if (g === genVista) errorVista(e); });
  }
  function buscarDeuda(id) {
    var d = st.atrasados, r = null;
    if (d) d.categorias.forEach(function (c) { c.parejas.forEach(function (p) { if (p.idPareja === id) r = p; }); });
    return r;
  }

  // ============================================================ RESERVAS
  var FILTROS_RES = [
    ['pendientes', 'Para aprobar'], ['proximas', 'Confirmadas'], ['porcerrar', 'Por cerrar'],
    ['completas', 'Completas'], ['rechazadas', 'Rechazadas y canceladas'], ['historial', 'Historial'],
  ];
  var VACIO_RES = {
    pendientes: 'No hay reservas para aprobar. 🙌',
    proximas: 'No hay turnos confirmados por jugar.',
    porcerrar: 'No hay partidos jugados con pagos o resultado pendiente. 🙌',
    completas: 'Todavía no hay reservas completas (jugadas, pagadas y con resultado).',
    rechazadas: 'No hay reservas rechazadas ni canceladas.',
    historial: 'No se encontraron reservas.',
  };
  var AYUDA_RES = {
    proximas: 'Turnos aprobados que todavía no se jugaron.',
    porcerrar: 'Partidos ya jugados: tildá quién pagó y cargá el resultado. Cuando esté todo, pasan a "Completas".',
    completas: 'Jugadas, pagadas al 100% y con resultado cargado.',
    rechazadas: 'Reservas rechazadas y turnos cancelados (por ejemplo, partidos suspendidos por lluvia). Esos cruces y horarios ya quedaron libres para reservar de nuevo.',
  };
  function vReservas() {
    genVista++;
    var f = st.filtroReservas;
    var cab =
      '<div class="org-subtabs"' + (st.busqueda ? ' hidden' : '') + '>' + FILTROS_RES.map(function (x) {
        return '<button class="chip' + (f === x[0] ? ' active' : '') + '" data-org-filtro="' + x[0] + '" type="button">' + x[1] + '</button>';
      }).join('') + '</div>' +
      (AYUDA_RES[f] && !st.busqueda ? '<p class="org-muted org-ayuda-res">' + AYUDA_RES[f] + '</p>' : '') +
      '<div id="orgListaRes"><div class="state-loading">Cargando…</div></div>';
    vista().innerHTML = barraBusqueda() + cab;
    var activa = root.querySelector('[data-org-filtro="' + f + '"]');
    if (activa && activa.scrollIntoView) activa.scrollIntoView({ block: 'nearest', inline: 'center' });
    if (st.busqueda) { pintarBusqueda(); return; }
    apiVista('adminReservas', { filtro: f }).then(function (lista) {
      if (f === 'pendientes') actualizarBadge(lista.length);
      var cont = $('#orgListaRes'); if (!cont) return;
      if (!lista.length) { cont.innerHTML = '<p class="state-empty">' + VACIO_RES[f] + '</p>'; return; }
      if (f === 'pendientes' || f === 'proximas') { cont.innerHTML = lista.map(tarjetaReserva).join(''); completarFechas(); return; }
      cont.innerHTML = '<p class="org-muted">' + lista.length + ' reserva(s)</p>' + porMes(lista); completarFechas();
    }).catch(errorVista);
  }

  // ------------------------------------------------------------ BUSCADOR
  // Buscador fijo arriba de Reservas: filtra mientras escribís, en TODAS las
  // reservas (confirmadas, por cerrar, jugadas…), sin importar tildes ni mayúsculas.
  var cacheBusqueda = null; // { ts, lista }
  function normalizar(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  function barraBusqueda() {
    return '<div class="org-buscador">' +
      '<span class="org-buscador-ico" aria-hidden="true">🔍</span>' +
      '<input class="org-input" id="orgBuscar" type="search" autocomplete="off" enterkeyhint="search" placeholder="Buscar jugador, pareja, teléfono o código" value="' + esc(st.busqueda) + '">' +
      '<button class="org-buscador-x" data-org="limpiar-busqueda" type="button" aria-label="Borrar búsqueda"' + (st.busqueda ? '' : ' hidden') + '>✕</button>' +
    '</div>';
  }
  function todasLasReservas() {
    if (cacheBusqueda && Date.now() - cacheBusqueda.ts < 60000) return Promise.resolve(cacheBusqueda.lista);
    return api('adminReservas', { filtro: 'historial' }).then(function (lista) {
      cacheBusqueda = { ts: Date.now(), lista: lista };
      return lista;
    });
  }
  function coincide(r, palabras, digitos) {
    var texto = normalizar([r.nombreSolicitante, r.parejaA, r.parejaB, (r.jugadores || []).join(' '), r.categoria, r.codigoReserva, r.idReserva].join(' '));
    var porTexto = palabras.every(function (w) { return texto.indexOf(w) !== -1; });
    var porTel = digitos.length >= 4 && String(r.telefonoSolicitante || '').replace(/\D/g, '').indexOf(digitos) !== -1;
    return porTexto || porTel;
  }
  // Primero lo que está en juego (confirmadas y por cerrar), después el resto.
  var PRIORIDAD_EST = { RESERVADO: 0, FINALIZADO: 0, PENDIENTE_APROBACION: 1, RECHAZADO: 2, CANCELADO: 2 };
  function pintarBusqueda() {
    var cont = $('#orgListaRes');
    if (!cont) return;
    var q = st.busqueda;
    var palabras = normalizar(q).split(/\s+/).filter(Boolean);
    var digitos = q.replace(/\D/g, '');
    if (!cacheBusqueda) cont.innerHTML = '<div class="state-loading">Buscando…</div>';
    todasLasReservas().then(function (lista) {
      if (st.busqueda !== q || !$('#orgListaRes')) return; // ya escribió otra cosa
      var res = lista.filter(function (r) { return coincide(r, palabras, digitos); });
      res.sort(function (a, b) {
        var pa = PRIORIDAD_EST[a.estadoReserva], pb = PRIORIDAD_EST[b.estadoReserva];
        if (pa !== pb) return (pa === undefined ? 3 : pa) - (pb === undefined ? 3 : pb);
        return String(b.fecha).localeCompare(String(a.fecha));
      });
      cont.innerHTML = res.length
        ? '<p class="org-muted">' + res.length + ' resultado' + (res.length === 1 ? '' : 's') + ' para "' + esc(q) + '"</p>' + res.map(tarjetaReserva).join('')
        : '<p class="state-empty">No encontré reservas con "' + esc(q) + '".</p>';
      completarFechas();
    }).catch(function (e) { cont.innerHTML = '<p class="state-empty">' + esc(e.message) + '</p>'; });
  }
  var timerBusqueda = null;
  function alEscribirBusqueda(e) {
    if (!e.target || e.target.id !== 'orgBuscar') return;
    var antes = st.busqueda;
    st.busqueda = e.target.value.trim();
    var x = root.querySelector('.org-buscador-x'); if (x) x.hidden = !st.busqueda;
    if (!!antes !== !!st.busqueda) { // entra o sale del modo búsqueda: repinto sin perder el foco
      var sub = root.querySelector('.org-subtabs'); if (sub) sub.hidden = !!st.busqueda;
      var ay = root.querySelector('.org-ayuda-res'); if (ay) ay.hidden = !!st.busqueda;
      if (!st.busqueda) { clearTimeout(timerBusqueda); recargarListaFiltro(); return; }
    }
    clearTimeout(timerBusqueda);
    timerBusqueda = setTimeout(pintarBusqueda, 150);
  }
  function recargarListaFiltro() {
    vReservas();
    var nuevo = $('#orgBuscar');
    if (nuevo) nuevo.focus();
  }

  var MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  // Agrupa las reservas por mes del partido (el más reciente primero y abierto).
  function porMes(lista) {
    var grupos = {}, orden = [];
    lista.forEach(function (r) {
      var k = String(r.fecha || '').slice(0, 7);
      if (!grupos[k]) { grupos[k] = []; orden.push(k); }
      grupos[k].push(r);
    });
    orden.sort().reverse();
    return orden.map(function (k, i) {
      var p = k.split('-');
      var titulo = p.length === 2 ? MESES[Number(p[1]) - 1] + ' ' + p[0] : 'Sin fecha';
      return '<details class="org-mes"' + (i === 0 ? ' open' : '') + '><summary><b>' + esc(titulo) + '</b><span class="org-muted">' + grupos[k].length + '</span></summary>' +
        grupos[k].map(tarjetaReserva).join('') + '</details>';
    }).join('');
  }

  function mensajeWa(r, tipo) {
    var base = r.categoria + ': ' + r.parejaA + ' vs ' + r.parejaB + '\n📅 ' + fechaCorta(r.fecha) + ' · ' + r.horarioInicio + ' a ' + r.horarioFin + '';
    var nombre = (r.nombreSolicitante || '').split(' ')[0];
    if (tipo === 'aprobada') return '¡Hola ' + nombre + '! Tu reserva de la Liga Master Pádel 360 quedó CONFIRMADA ✅\n\n' + base + '\nCódigo: ' + r.codigoReserva + '\n\nSaldo a abonar al terminar el partido: ' + plata(r.saldoPendiente) + '.\nRecuerden transferirlo al mismo alias de la reserva (' + ((st.resumen && st.resumen.config && st.resumen.config.alias) || 'masterpadel.360') + ') y mandar los comprobantes junto con el resultado del partido. 🎾';
    if (tipo === 'rechazada') return 'Hola ' + nombre + ', no pudimos confirmar tu solicitud de reserva de la Liga Master Pádel 360:\n\n' + base + '\n\nEl horario quedó libre otra vez. Escribime así lo resolvemos.';
    return 'Hola ' + nombre + '! Te recuerdo tu partido de la Liga Master Pádel 360 🎾\n\n' + base + (r.estadoPago !== 'PAGO_COMPLETO' ? '\nSaldo pendiente: ' + plata(r.saldoPendiente) : '');
  }

  function seccionPagos(r) {
    if (!r.jugadores) return '';
    var cuota = Math.round(r.valorTotal / 4);
    var pagados = r.pagados.filter(Boolean).length;
    var filas = r.jugadores.map(function (j, i) {
      var esSena = r.senaIndice === i;
      var pago = r.pagados[i];
      return '<div class="org-pago' + (pago ? ' is-pagado' : '') + '">' +
        '<span class="org-pago-nombre">' + esc(j || ('Jugador ' + (i + 1))) + (esSena ? ' <span class="org-pill org-pill-sena">Seña</span>' : '') + '</span>' +
        (esSena ? '<span class="org-muted org-mini">Pagó con la seña</span>' :
          '<button class="org-toggle' + (pago ? ' is-on' : '') + '" data-org="pago-jug" data-id="' + esc(r.idReserva) + '" data-i="' + i + '" data-pagado="' + (pago ? '0' : '1') + '" type="button">' + (pago ? '✓ Pagó' : 'Marcar pagó') + '</button>') +
        (r.senaIndice === null || r.senaIndice === undefined ? '<button class="org-link" data-org="pago-sena" data-id="' + esc(r.idReserva) + '" data-i="' + i + '" type="button">Seña</button>' : '') +
      '</div>';
    }).join('');
    return '<div class="org-bloque">' +
      '<div class="org-bloque-tit"><b>Pagos</b><span class="org-muted">' + pagados + '/4 · ' + plata(cuota) + ' c/u' + (pagados === 4 ? ' · ✅ completo' : ' · falta ' + plata(r.valorTotal - Math.round(r.valorTotal * pagados / 4))) + '</span></div>' +
      (r.senaIndice === null || r.senaIndice === undefined ? (function () {
        var g = adivinarSena(r.nombreSolicitante, r.jugadores);
        return g === null
          ? '<p class="org-muted org-mini">No reconocí quién pagó la seña (' + esc(r.nombreSolicitante) + '): tocá "Seña" al lado de esa persona.</p>'
          : '<div class="org-sena-sug"><span>La seña la pagó <b>' + esc(r.jugadores[g]) + '</b> (reservó como ' + esc(r.nombreSolicitante) + ').</span>' +
            '<button class="rsv-btn-aprobar" data-org="pago-sena" data-id="' + esc(r.idReserva) + '" data-i="' + g + '" type="button">Confirmar seña</button></div>';
      })() : '') +
      filas +
      (pagados < 4 ? '<button class="org-link" data-org="pago" data-completo="1" data-id="' + esc(r.idReserva) + '" type="button">Marcar todos pagados</button>' : '') +
    '</div>';
  }
  // Adivina quién pagó la seña aunque el nombre esté escrito distinto (Giuliana / Giulliana, Supicciati / Supicciatti).
  function normNombre(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zñ\s]/g, ' ').replace(/(.)\1+/g, '$1'); }
  function casiIgual(a, b) {
    if (a === b) return true;
    if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, dif = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++dif > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return dif + (a.length - i) + (b.length - j) <= 1;
  }
  function adivinarSena(nombre, jugadores) {
    var pal = normNombre(nombre).split(/\s+/).filter(function (w) { return w.length >= 3; });
    var pts = (jugadores || []).map(function (j) {
      var pj = normNombre(j).split(/\s+/).filter(Boolean);
      return pal.filter(function (w) { return pj.some(function (x) { return casiIgual(w, x); }); }).length;
    });
    var max = Math.max.apply(null, pts.concat([0]));
    if (!max || pts.filter(function (n) { return n === max; }).length > 1) return null;
    return pts.indexOf(max);
  }
  function seccionResultado(r) {
    var p = r.partido;
    if (!p) return '';
    var jugado = p.estado === 'JUGADO';
    var gan = jugado ? (p.ganadorId === p.parejaAId ? r.parejaA : r.parejaB) : '';
    return '<div class="org-bloque" data-partido="' + esc(r.idPartido) + '">' +
      '<div class="org-bloque-tit"><b>Resultado</b><span class="org-muted">' + (jugado ? '✅ Ganó ' + esc(gan) : 'Sin cargar') + '</span></div>' +
      '<div class="org-sets">' + [1, 2, 3].map(function (i) {
        return '<input class="org-input org-set" inputmode="numeric" data-set="' + i + '" value="' + esc(p['set' + i]) + '" placeholder="' + (i === 3 ? 'STB' : 'Set ' + i) + '" aria-label="Set ' + i + '">';
      }).join('') +
      '<button class="rsv-btn-aprobar org-guardar-set" data-org="guardar-resultado-res" type="button">Guardar</button></div>' +
      '<p class="org-muted org-mini">Sets del lado de ' + esc(r.parejaA) + '. Escribí solo los números: 64 = 6-4, 76 = 7-6, 112 = 11-2.</p>' +
    '</div>';
  }

  // ---- Número de fecha del fixture de cada partido (para que se vea en reservas y agenda) ----
  // Se arma con los partidos de todas las categorías y se guarda unos minutos.
  var fixCarga = null;
  function cargarFechasFixture() {
    if (st.fixFechas && Date.now() - st.fixFechasTs < 5 * 60 * 1000) return Promise.resolve(st.fixFechas);
    if (fixCarga) return fixCarga;
    fixCarga = obtenerCategorias().then(function (cats) {
      return Promise.all(cats.map(function (c) { return api('adminPartidos', { categoria: c }).catch(function () { return null; }); }));
    }).then(function (rs) {
      var m = {};
      rs.forEach(function (d) { if (d && d.partidos) d.partidos.forEach(function (p) { m[p.idPartido] = { n: p.fecha, enJuego: d.fechaEnJuego, estado: p.estado }; }); });
      st.fixFechas = m; st.fixFechasTs = Date.now(); fixCarga = null; return m;
    }, function (e) { fixCarga = null; throw e; });
    return fixCarga;
  }
  function nomFecha(n) { n = Number(n); return n > 100 ? ({ 101: 'Cuartos de final', 102: 'Semifinal', 103: 'Final' })[n] || 'Playoffs' : 'Fecha ' + n; }
  function txtFecha(id) {
    var x = st.fixFechas && st.fixFechas[id]; if (!x || x.n == null) return '';
    // "Atrasado" solo si todavía no tiene resultado; si ya se jugó, solo se muestra la fecha.
    var atr = x.enJuego != null && Number(x.n) < Number(x.enJuego) && x.estado !== 'JUGADO';
    return nomFecha(x.n) + (atr && x.n <= 100 ? ' · atrasado' : '');
  }
  function tagFecha(r) {
    if (!r || !r.idPartido) return '';
    var t = txtFecha(r.idPartido);
    return '<span class="org-fecha-fix' + (/atrasado/.test(t) ? ' is-atrasada' : '') + '" data-fix="' + esc(r.idPartido) + '">' + esc(t) + '</span>';
  }
  // Completa las etiquetas que quedaron vacías (si todavía no se habían cargado las fechas).
  function completarFechas() {
    if (!root || !root.querySelector('[data-fix]')) return;
    cargarFechasFixture().then(function () {
      root.querySelectorAll('[data-fix]').forEach(function (el) {
        var t = txtFecha(el.getAttribute('data-fix'));
        el.textContent = t; el.classList.toggle('is-atrasada', /atrasado/.test(t));
      });
    }).catch(function () {});
  }

  function tarjetaReserva(r) {
    var e = r.estadoReserva;
    var acciones = '';
    if (e === 'PENDIENTE_APROBACION') {
      acciones =
        '<button class="rsv-btn-ghost" data-org="rechazar" data-id="' + esc(r.idReserva) + '" type="button">Rechazar</button>' +
        '<button class="rsv-btn-aprobar" data-org="aprobar" data-id="' + esc(r.idReserva) + '" type="button">Aprobar</button>';
    } else if (e === 'RESERVADO' || e === 'FINALIZADO') {
      acciones = '<a class="rsv-btn-ghost org-wa" href="' + esc(linkWa(r.telefonoSolicitante, mensajeWa(r, 'recordatorio'))) + '" target="_blank" rel="noopener">WhatsApp</a>';
    }
    var etiqueta = r.etapa === 'completas' ? 'Completa' : r.etapa === 'porcerrar' ? 'Por cerrar' : (EST_TX[e] || e);
    var conDetalle = e === 'RESERVADO' || e === 'FINALIZADO';
    return '<div class="admin-card org-res org-est-' + e + (r.etapa ? ' org-etapa-' + r.etapa : '') + '" data-res-card="' + esc(r.idReserva) + '" data-res=\'' + esc(JSON.stringify(r)) + '\'>' +
      '<div class="org-res-head"><span class="org-pill">' + esc(etiqueta) + '</span><span class="org-muted">' + esc(r.idReserva) + ' · ' + esc(r.codigoReserva) + '</span></div>' +
      '<div class="org-res-cruce">' + esc(r.parejaA) + ' <span class="org-muted">vs</span> ' + esc(r.parejaB) + '</div>' +
      '<div class="org-res-meta">' + tagFecha(r) + '<span>' + esc(r.categoria) + '</span><span>📅 ' + esc(fechaCorta(r.fecha)) + ' ' + esc(r.horarioInicio) + '–' + esc(r.horarioFin) + '</span></div>' +
      '<div class="org-res-meta"><span>👤 ' + esc(r.nombreSolicitante) + '</span><a href="tel:' + esc(r.telefonoSolicitante) + '">📞 ' + esc(r.telefonoSolicitante) + '</a>' +
        (conDetalle ? '' : '<span>Seña ' + plata(r.montoPagado) + '</span>') + '</div>' +
      (r.comprobanteUrl ? '<a class="admin-comprobante-link" href="' + esc(r.comprobanteUrl) + '" target="_blank" rel="noopener">Ver comprobante</a>' : '<span class="hint-line">Sin comprobante</span>') +
      (conDetalle ? seccionPagos(r) + seccionResultado(r) : '') +
      (acciones ? '<div class="admin-card-actions">' + acciones + '</div>' : '') +
      (e === 'RESERVADO' || (e === 'FINALIZADO' && !(r.partido && r.partido.estado === 'JUGADO')) ? '<button class="org-link org-danger" data-org="cancelar-res" data-id="' + esc(r.idReserva) + '" data-jugada="' + (e === 'FINALIZADO' ? '1' : '') + '" type="button">' + (e === 'FINALIZADO' ? 'Cancelar reserva (no se jugó)' : 'Cancelar turno') + '</button>' : '') +
      '<button class="org-link org-danger org-eliminar" data-org="eliminar-res" data-id="' + esc(r.idReserva) + '" type="button">Eliminar del sistema</button>' +
      '<div class="org-tras" hidden></div>' +
    '</div>';
  }

  function datosTarjeta(el) {
    var card = el.closest('[data-res-card]');
    try { return { card: card, r: JSON.parse(card.getAttribute('data-res')) }; } catch (e) { return { card: card, r: null }; }
  }
  // Repinta una sola tarjeta (después de tildar un pago o cargar un resultado),
  // sin recargar toda la lista ni perder la posición.
  function repintarTarjeta(card, r) {
    var tmp = document.createElement('div');
    tmp.innerHTML = tarjetaReserva(r);
    card.replaceWith(tmp.firstChild); completarFechas();
  }

  function accionReserva(el, accion) {
    var x = datosTarjeta(el), id = el.getAttribute('data-id');
    if (accion === 'rechazar' && !confirm('¿Rechazar la reserva ' + id + '? El horario y el cruce quedan libres.')) return;
    var nombreAccion = accion === 'aprobar' ? 'aprobarReserva' : 'rechazarReserva';
    conBoton(el, api(nombreAccion, { idReserva: id }), accion === 'aprobar' ? 'Reserva aprobada ✅' : 'Reserva rechazada').then(function () {
      var r = x.r || {};
      var tras = x.card.querySelector('.org-tras');
      x.card.querySelectorAll('.admin-card-actions, .admin-comprobante-link').forEach(function (n) { n.remove(); });
      x.card.querySelector('.org-pill').textContent = accion === 'aprobar' ? 'Confirmada' : 'Rechazada';
      x.card.classList.add('is-hecha');
      tras.hidden = false;
      tras.innerHTML = '<a class="rsv-btn-aprobar org-wa org-btn-full" href="' + esc(linkWa(r.telefonoSolicitante, mensajeWa(r, accion === 'aprobar' ? 'aprobada' : 'rechazada'))) + '" target="_blank" rel="noopener">Avisar por WhatsApp a ' + esc((r.nombreSolicitante || '').split(' ')[0]) + '</a>';
      var b = root.querySelector('[data-badge="reservas"]');
      if (b && Number(b.textContent) > 0) actualizarBadge(Number(b.textContent) - 1);
    }).catch(function () {});
  }

  // ============================================================ AGENDA
  function vAgenda() {
    genVista++;
    if (!st.agendaDesde) st.agendaDesde = hoyISO();
    apiVista('adminAgenda', { desde: st.agendaDesde, dias: 7 }).then(function (d) {
      st.cantidadCanchas = d.cantidadCanchas;
      var html =
        '<div class="org-row org-nav-sem">' +
          '<button class="rsv-copy-btn" data-org="sem-prev" type="button">‹</button>' +
          '<b>' + esc(fechaCorta(d.desde)) + ' al ' + esc(fechaCorta(d.hasta)) + '</b>' +
          '<button class="rsv-copy-btn" data-org="sem-next" type="button">›</button>' +
          (d.desde !== hoyISO() ? '<button class="org-link" data-org="sem-hoy" type="button">Hoy</button>' : '') +
        '</div>';
      html += d.dias.map(function (dia) {
        var titulo = '<div class="org-row org-spread"><h3>' + esc(dia.diaSemana) + ' ' + esc(fechaCorta(dia.fecha).slice(4)) + '</h3>' +
          '<button class="org-link" data-org="turnos-dia" data-fecha="' + dia.fecha + '" type="button">+ Turnos este día</button></div>';
        var clases = dia.clases.length ? '<div class="org-clases-dia">' + dia.clases.map(function (k) {
          return '<span class="org-tag org-tag-clase">' + esc(k.profe || 'Clase') + ' ' + esc(k.inicio) + '–' + esc(k.fin) + (k.canchas > 1 ? ' (' + k.canchas + ' canchas)' : '') + '</span>';
        }).join('') + '</div>' : '';
        var hayAlgo = dia.franjas.length || dia.otras.length || dia.bloqueos.length;
        if (!hayAlgo) return '<div class="org-dia is-vacio">' + titulo + clases + '<p class="org-muted">Sin turnos de liga.</p></div>';
        return '<div class="org-dia">' + titulo + clases +
          dia.franjas.map(function (fr) {
            return '<div class="org-franja">' +
              '<div class="org-franja-head"><b>' + fr.inicio + '–' + fr.fin + '</b>' + (fr.especial ? '<span class="org-pill">Especial</span>' : '') +
              '<span class="org-libres' + (fr.libres ? '' : ' is-lleno') + '">' + (fr.libres ? fr.libres + ' libre' + (fr.libres > 1 ? 's' : '') : 'Completo') + ' / ' + fr.canchas + '</span>' +
              '<button class="org-link" data-org="bloquear-franja" data-fecha="' + dia.fecha + '" data-ini="' + fr.inicio + '" data-fin="' + fr.fin + '" type="button">Bloquear</button></div>' +
              fr.reservas.map(lineaAgenda).join('') +
              fr.bloqueos.map(lineaBloqueo).join('') +
            '</div>';
          }).join('') +
          (dia.otras.length ? '<div class="org-franja"><div class="org-franja-head"><b>Fuera de grilla</b></div>' + dia.otras.map(lineaAgenda).join('') + '</div>' : '') +
          dia.bloqueos.filter(function (b) { return !dia.franjas.some(function (fr) { return fr.bloqueos.some(function (x) { return x.id === b.id; }); }); }).map(lineaBloqueo).join('') +
        '</div>';
      }).join('');
      vista().innerHTML = html; completarFechas();
    }).catch(errorVista);
  }
  function lineaAgenda(r) {
    return '<div class="org-ag-linea org-est-' + r.estadoReserva + '">' +
      '<span class="org-cancha">C' + esc(r.cancha) + '</span>' +
      '<span class="org-ag-tx"><b>' + esc(r.parejaA) + ' vs ' + esc(r.parejaB) + '</b>' + tagFecha(r) + '<span class="org-muted">' + esc(r.categoria) + ' · ' + esc(r.horarioInicio) + ' · ' + esc(EST_TX[r.estadoReserva]) + (r.estadoPago === 'PAGO_COMPLETO' ? ' · Pagado' : '') + '</span></span>' +
      '<a class="org-link" href="' + esc(linkWa(r.telefonoSolicitante, mensajeWa(r, 'recordatorio'))) + '" target="_blank" rel="noopener" title="WhatsApp">💬</a>' +
    '</div>';
  }
  function lineaBloqueo(b) {
    return '<div class="org-ag-linea is-bloqueo" data-bloqueo=\'' + esc(JSON.stringify(b)) + '\'><span class="org-cancha">' + (b.cancha === 'TODAS' ? 'Todas' : 'C' + esc(b.cancha)) + '</span>' +
      '<span class="org-ag-tx"><b>' + (b.fecha ? esc(fechaCorta(b.fecha)) + ' · ' : '') + 'Bloqueado ' + esc(b.horaInicio) + '–' + esc(b.horaFin) + '</b><span class="org-muted">' + esc(b.motivo || 'Sin motivo') + '</span></span>' +
      '<button class="org-link" data-org="editar-bloqueo" type="button">Mover</button>' +
      '<button class="org-link org-danger" data-org="borrar-bloqueo" data-id="' + esc(b.id) + '" type="button">Quitar</button></div>';
  }
  function opcionesCancha(sel) {
    var n = st.cantidadCanchas || (st.resumen && st.resumen.config && st.resumen.config.cantidadCanchas) || 3;
    var out = '<option value="TODAS"' + (sel === 'TODAS' ? ' selected' : '') + '>Todas las canchas</option>';
    for (var i = 1; i <= n; i++) out += '<option value="' + i + '"' + (String(sel) === String(i) ? ' selected' : '') + '>Cancha ' + i + '</option>';
    return out;
  }
  // Formulario chico (aparece debajo del elemento tocado) para crear o mover un bloqueo.
  function formBloqueo(ancla, b) {
    var viejo = root.querySelector('.org-form-bloqueo');
    if (viejo) viejo.remove();
    var div = document.createElement('div');
    div.className = 'org-subform org-form-bloqueo';
    div.innerHTML =
      '<h4>' + (b.id ? 'Mover bloqueo' : 'Bloquear horario') + '</h4>' +
      '<div class="org-grid2">' +
        '<label>Día<input type="date" class="org-input" data-b="fecha" value="' + esc(b.fecha) + '"></label>' +
        '<label>Cancha<select class="org-input" data-b="cancha">' + opcionesCancha(b.cancha || 'TODAS') + '</select></label>' +
        '<label>Desde<input type="time" class="org-input" data-b="horaInicio" value="' + esc(b.horaInicio) + '"></label>' +
        '<label>Hasta<input type="time" class="org-input" data-b="horaFin" value="' + esc(b.horaFin) + '"></label>' +
      '</div>' +
      '<input class="org-input" data-b="motivo" placeholder="Motivo (ej: Recupero clase Gabriel)" value="' + esc(b.motivo || '') + '">' +
      '<div class="org-row"><button class="rsv-btn-aprobar" data-org="guardar-bloqueo" data-id="' + esc(b.id || '') + '" type="button">' + (b.id ? 'Guardar cambios' : 'Bloquear') + '</button>' +
      '<button class="rsv-btn-ghost" data-org="cerrar-form" type="button">Cancelar</button></div>';
    ancla.insertAdjacentElement('afterend', div);
    div.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ============================================================ RESULTADOS
  function vResultados() {
    var g = ++genVista;
    obtenerCategorias().then(function (cats) {
      if (g !== genVista) return;
      if (!st.catResultados || cats.indexOf(st.catResultados) === -1) st.catResultados = cats[0];
      var cab = '<div class="org-subtabs">' + cats.map(function (c) {
        return '<button class="chip' + (c === st.catResultados ? ' active' : '') + '" data-org-catres="' + esc(c) + '" type="button">' + esc(c) + '</button>';
      }).join('') + '</div><p class="org-muted">Sets del lado de la primera pareja. Escribí solo los números: 64 = 6-4, 76 = 7-6, 112 = 11-2.</p><div id="orgPartidos"><div class="state-loading">Cargando…</div></div>';
      vista().innerHTML = cab;
      return apiVista('adminPartidos', { categoria: st.catResultados }).then(pintarPartidos);
    }).catch(function (e) { if (g === genVista) errorVista(e); });
  }
  function obtenerCategorias() {
    if (st.resumen) return Promise.resolve(st.resumen.categorias.map(function (c) { return c.nombre; }));
    return api('adminResumen').then(function (d) { st.resumen = d; return d.categorias.map(function (c) { return c.nombre; }); });
  }
  function pintarPartidos(d) {
    var porFecha = {};
    var orden = [];
    d.partidos.forEach(function (p) { if (!porFecha[p.fecha]) { porFecha[p.fecha] = []; orden.push(p.fecha); } porFecha[p.fecha].push(p); });
    var abierta = st.fechaAbierta[d.categoria] || d.fechaEnJuego || orden[orden.length - 1];
    var html =
      '<div class="org-card org-row">' +
        '<label class="org-fej">Fecha en juego<input type="number" min="1" class="org-input org-num" data-fej-cat="' + esc(d.categoria) + '" value="' + esc(d.fechaEnJuego == null ? '' : d.fechaEnJuego) + '"></label>' +
        '<span class="org-muted">Los jugadores pueden reservar partidos hasta esta fecha.</span>' +
      '</div>';
    if (!orden.length) {
      html += '<p class="state-empty">Esta categoría todavía no tiene fixture. Generalo desde la pestaña Parejas.</p>';
    }
    html += orden.map(function (n) {
      var lista = porFecha[n];
      var jugados = lista.filter(function (p) { return p.estado === 'JUGADO'; }).length;
      return '<details class="org-fecha"' + (Number(n) === Number(abierta) ? ' open' : '') + ' data-fecha-num="' + n + '">' +
        '<summary><b>' + nomFecha(n) + '</b><span class="org-muted">' + jugados + '/' + lista.length + ' jugados</span>' + (Number(n) === Number(d.fechaEnJuego) ? '<span class="org-pill">En juego</span>' : '') + '</summary>' +
        lista.map(filaPartido).join('') +
      '</details>';
    }).join('');
    var cp = $('#orgPartidos'); if (cp) cp.innerHTML = html;
  }
  function filaPartido(p) {
    var gana = function (id) { return p.estado === 'JUGADO' && p.ganadorId === id ? ' is-ganador' : ''; };
    return '<div class="org-partido" data-partido="' + esc(p.idPartido) + '">' +
      '<div class="org-partido-parejas">' +
        '<span class="' + gana(p.parejaAId) + '">' + esc(p.parejaA) + '</span>' +
        '<span class="' + gana(p.parejaBId) + '">' + esc(p.parejaB) + '</span>' +
        (p.wo ? '<span class="org-pill">W.O. · baja</span>' : '') +
      '</div>' +
      '<div class="org-sets">' +
        [1, 2, 3].map(function (i) {
          return '<input class="org-input org-set" inputmode="numeric" data-set="' + i + '" value="' + esc(p['set' + i]) + '" placeholder="' + (i === 3 ? 'STB' : 'Set ' + i) + '" aria-label="Set ' + i + '">';
        }).join('') +
        '<button class="rsv-btn-aprobar org-guardar-set" data-org="guardar-resultado" type="button">Guardar</button>' +
      '</div>' +
      (p.reserva ? '<div class="org-muted org-mini">Reserva: ' + esc(fechaCorta(p.reserva.fecha)) + ' ' + esc(p.reserva.horarioInicio) + ' · ' + esc(EST_TX[p.reserva.estado]) + '</div>' : '') +
    '</div>';
  }

  // Dar de baja: muestra qué partidos quedan como están, cuáles gana el rival
  // 6-0 6-0 por W.O. y qué reservas se cancelan; recién ahí lo hace.
  function darDeBajaConWo(btn, idPareja) {
    return conBoton(btn, api('adminDarDeBaja', { idPareja: idPareja, simular: true })).then(function (r) {
      var lineas = ['¿Dar de baja a ' + r.pareja + ' (' + r.categoria + ')?', ''];
      lineas.push('Partidos ya jugados (' + r.jugados.length + '): quedan como están.');
      r.jugados.forEach(function (x) { lineas.push('  · Fecha ' + x.fecha + ' vs ' + x.rival + (x.gano ? ' (ganó)' : ' (perdió)')); });
      lineas.push('', 'Partidos que faltaban (' + r.wo.length + '): los gana el rival 6-0 6-0 por W.O.');
      r.wo.forEach(function (x) { lineas.push('  · Fecha ' + x.fecha + ' → gana ' + x.rival); });
      if (r.reservasCanceladas.length) {
        lineas.push('', '⚠️ Reservas de cancha que se cancelan (' + r.reservasCanceladas.length + '):');
        r.reservasCanceladas.forEach(function (x) {
          lineas.push('  · ' + fechaCorta(x.fecha) + ' ' + x.horarioInicio + ' · cancha ' + x.cancha + (x.montoPagado ? ' · pagaron $' + Number(x.montoPagado).toLocaleString('es-AR') + ' (ver devolución)' : ''));
        });
      }
      if (!confirm(lineas.join('\n'))) return;
      return conBoton(btn, api('adminDarDeBaja', { idPareja: idPareja }), 'Pareja dada de baja · ' + r.wo.length + ' W.O. cargados').then(function () {
        st.editPareja = null; st.resumen = null; st.fixFechas = null; vParejas();
      });
    });
  }

  // ============================================================ PAREJAS
  function vParejas() {
    genVista++;
    apiVista('adminParejas').then(function (d) {
      var cats = d.categorias;
      if (!st.catParejas || cats.indexOf(st.catParejas) === -1) st.catParejas = cats[0];
      var lista = d.parejas.filter(function (p) { return p.categoria === st.catParejas; });
      var activas = lista.filter(function (p) { return p.estado === 'ACTIVA'; }).length;
      var opciones = function (sel) { return cats.map(function (c) { return '<option' + (c === sel ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join(''); };
      var ed = st.editPareja;
      vista().innerHTML =
        '<div class="org-subtabs">' + cats.map(function (c) {
          return '<button class="chip' + (c === st.catParejas ? ' active' : '') + '" data-org-catpar="' + esc(c) + '" type="button">' + esc(c) + '</button>';
        }).join('') + '</div>' +
        '<div class="org-card" id="orgFormPareja">' +
          '<h3>' + (ed ? 'Editar pareja ' + esc(ed.id) : 'Agregar pareja') + '</h3>' +
          '<div class="org-grid2">' +
            '<input class="org-input" id="pj1" placeholder="Jugador 1" value="' + esc(ed ? ed.jugador1 : '') + '">' +
            '<input class="org-input" id="pj2" placeholder="Jugador 2" value="' + esc(ed ? ed.jugador2 : '') + '">' +
            '<select class="org-input" id="pcat">' + opciones(ed ? ed.categoria : st.catParejas) + '</select>' +
            '<select class="org-input" id="pest"><option value="ACTIVA">Activa</option><option value="BAJA"' + (ed && ed.estado === 'BAJA' ? ' selected' : '') + '>De baja</option></select>' +
          '</div>' +
          '<div class="org-grid2">' + [1, 2].map(function (i) {
            var nom = ed && ed['jugador' + i] ? String(ed['jugador' + i]).split(' ')[0] : 'jugador ' + i;
            var sug = ed && !ed['telefono' + i] ? (ed.telefonosReservas || []).filter(function (x) { return x.jugador === i; })[0] : null;
            return '<label>Celular de ' + esc(nom) +
              '<input class="org-input" id="ptel' + i + '" type="tel" inputmode="tel" autocomplete="off" placeholder="351 618 3879" value="' + esc(ed ? telLindo(ed['telefono' + i]) : '') + '">' +
              (sug ? '<span class="org-tel-sug">En una reserva dejó ' + esc(telLindo(sug.telefono)) + ' <button class="org-link" data-org="usar-tel" data-campo="ptel' + i + '" data-tel="' + esc(sug.telefono) + '" type="button">Usar</button></span>' : '') +
            '</label>';
          }).join('') + '</div>' +
          (ed ? (ed.telefonosReservas || []).filter(function (x) { return !x.jugador; }).map(function (x) {
            return '<p class="org-muted org-mini">También reservó con ' + esc(telLindo(x.telefono)) + ' a nombre de "' + esc(x.nombre) + '" (no se sabe cuál de los dos es).</p>';
          }).join('') : '') +
          '<p class="org-muted org-mini">Característica + número, sin 0 ni 15 (se corrige solo). Se usan para avisarles por WhatsApp de los partidos atrasados.</p>' +
          '<div class="org-row">' +
            '<button class="rsv-btn-aprobar" data-org="guardar-pareja" type="button">' + (ed ? 'Guardar cambios' : 'Agregar') + '</button>' +
            (ed ? '<button class="rsv-btn-ghost" data-org="cancelar-edicion" type="button">Cancelar</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="org-card">' +
          '<div class="org-row org-spread"><h3>' + esc(st.catParejas) + ' · ' + activas + ' activas</h3>' +
          '<button class="rsv-copy-btn" data-org="generar-fixture" type="button">Generar fixture</button></div>' +
          (lista.length ? lista.map(function (p) {
            return '<div class="org-pareja' + (p.estado === 'BAJA' ? ' is-baja' : '') + '">' +
              '<span class="org-muted">' + esc(p.id) + '</span>' +
              '<span class="org-pareja-tx">' + esc(p.jugador1) + ' / ' + esc(p.jugador2) + (p.estado === 'BAJA' ? ' <em>(baja)</em>' : '') +
                '<small class="org-pareja-tel' + (p.telefono1 || p.telefono2 ? '' : ' is-sin') + '">' + (p.telefono1 || p.telefono2 ? '📲 ' + [p.telefono1, p.telefono2].filter(Boolean).map(telLindo).join(' · ') : 'Sin celulares cargados') + '</small></span>' +
              '<button class="org-link" data-org="editar-pareja" data-pareja=\'' + esc(JSON.stringify(p)) + '\' type="button">Editar</button>' +
              (p.estado === 'ACTIVA' ? '<button class="org-link org-danger" data-org="baja-pareja" data-id="' + esc(p.id) + '" type="button">Dar de baja</button>' : '') +
            '</div>';
          }).join('') : '<p class="state-empty">Sin parejas en esta categoría.</p>') +
        '</div>' +
        '<div class="org-card"><h3>Categorías</h3>' +
          '<div class="org-row"><input class="org-input" id="nuevaCat" placeholder="Nueva categoría (ej: 5ta Masculino)">' +
          '<button class="rsv-copy-btn" data-org="crear-cat" type="button">Crear</button></div>' +
          '<div class="org-row org-wrap">' + cats.map(function (c) {
            return '<span class="org-tag">' + esc(c) + ' <button class="org-link org-danger" data-org="borrar-cat" data-cat="' + esc(c) + '" type="button" title="Eliminar">✕</button></span>';
          }).join('') + '</div>' +
          '<p class="org-muted org-mini">Solo se puede eliminar una categoría vacía (sin parejas ni partidos).</p>' +
        '</div>';
    }).catch(errorVista);
  }

  // ============================================================ HORARIOS
  var DIAS_SEL = [[1, 'Lunes'], [2, 'Martes'], [3, 'Miércoles'], [4, 'Jueves'], [5, 'Viernes'], [6, 'Sábado'], [0, 'Domingo']];
  // Máximo de canchas ocupadas a la vez por clases (misma cuenta que el servidor).
  function clasesSimultaneas(clasesDia, ini, fin) {
    var rel = (clasesDia || []).filter(function (k) { return k.inicio < fin && ini < k.fin; });
    var puntos = [ini].concat(rel.map(function (k) { return k.inicio > ini ? k.inicio : ini; }));
    var max = 0;
    puntos.forEach(function (p) {
      var n = 0;
      rel.forEach(function (k) { if (k.inicio <= p && p < k.fin) n += Number(k.canchas) || 1; });
      if (n > max) max = n;
    });
    return max;
  }
  function libresPorClases(dia, ini, fin) {
    if (fin === '00:00') fin = '24:00'; // turno que termina a la medianoche
    if (!ini || !fin || fin <= ini) return null;
    var clasesDia = (st.clases || []).filter(function (k) { return Number(k.dia) === Number(dia); });
    return Math.max(0, (st.cantidadCanchas || 3) - clasesSimultaneas(clasesDia, ini, fin));
  }
  function vHorarios() {
    genVista++;
    Promise.all([apiVista('adminBloqueos'), apiVista('adminGrilla'), apiVista('adminResumen')]).then(function (r) {
      var bloqueos = r[0], grilla = r[1], cfg = r[2].config;
      st.resumen = r[2];
      st.clases = grilla.clases;
      st.cantidadCanchas = grilla.cantidadCanchas;
      var porDia = {};
      grilla.clases.forEach(function (k) { (porDia[k.dia] = porDia[k.dia] || []).push(k); });
      var sab = hoyISO();
      while (new Date(sab + 'T12:00:00Z').getUTCDay() !== 6) sab = sumarDias(sab, 1);
      vista().innerHTML =
        // ---- Turnos especiales para un día
        '<div class="org-card" id="orgEspeciales"><h3>Turnos especiales para un día</h3>' +
          '<p class="org-muted">Para abrir horarios extra un día puntual (ej: "este sábado de 9 a 21"). Te armo los turnos y te digo cuántas canchas quedan libres en cada uno.</p>' +
          '<div class="org-grid2">' +
            '<label>Día<input type="date" class="org-input" id="teFecha" value="' + esc(st.fechaEspecial || sab) + '"></label>' +
            '<label>Duración<select class="org-input" id="teDur"><option value="90" selected>90 minutos</option><option value="60">60 minutos</option><option value="120">120 minutos</option></select></label>' +
            '<label>Desde<input type="time" class="org-input" id="teDesde" value="09:00"></label>' +
            '<label>Hasta<input type="time" class="org-input" id="teHasta" value="21:00"></label>' +
          '</div>' +
          '<button class="rsv-copy-btn" data-org="calcular-turnos" type="button">Ver turnos y canchas libres</button>' +
          '<div id="teResultado"></div>' +
          (grilla.turnosEspeciales.length ? '<h4>Próximos turnos especiales</h4>' + grilla.turnosEspeciales.map(function (t) {
            return '<div class="org-ag-linea"><span class="org-cancha">' + t.canchas + 'c</span><span class="org-ag-tx"><b>' + esc(fechaCorta(t.fecha)) + ' · ' + esc(t.inicio) + '–' + esc(t.fin) + '</b></span>' +
              '<button class="org-link org-danger" data-org="borrar-especial" data-id="' + t.id + '" type="button">Quitar</button></div>';
          }).join('') : '') +
        '</div>' +
        // ---- Bloqueos puntuales
        '<div class="org-card" id="orgBloqueos"><div class="org-row org-spread"><h3>Bloqueos puntuales</h3>' +
          '<button class="rsv-copy-btn" data-org="nuevo-bloqueo" type="button">+ Bloquear</button></div>' +
          '<p class="org-muted">Un horario de un día puntual que no se puede reservar (ej: recuperar una clase el miércoles de 21 a 22). Los podés mover o quitar.</p>' +
          '<div id="orgListaBloqueos">' + (bloqueos.length ? bloqueos.map(lineaBloqueo).join('') : '<p class="org-muted">No hay bloqueos próximos.</p>') + '</div>' +
        '</div>' +
        // ---- Clases fijas
        '<div class="org-card"><div class="org-row org-spread"><h3>Clases fijas (todas las semanas)</h3>' +
          '<button class="rsv-copy-btn" data-org="nueva-clase" type="button">+ Clase</button></div>' +
          '<p class="org-muted">Tus clases y las de los profes. Ocupan canchas: con esto calculo cuántas quedan para la liga.</p>' +
          '<div id="orgFormClase"></div>' +
          DIAS_SEL.map(function (d) {
            var ks = porDia[d[0]] || [];
            if (!ks.length) return '';
            return '<div class="org-gdia"><b>' + d[1] + '</b>' + ks.map(function (k) {
              return '<div class="org-ag-linea" data-clase=\'' + esc(JSON.stringify(k)) + '\'><span class="org-cancha">' + k.canchas + 'c</span>' +
                '<span class="org-ag-tx"><b>' + esc(k.inicio) + '–' + esc(k.fin) + '</b><span class="org-muted">' + esc(k.profe || 'Clase') + '</span></span>' +
                '<button class="org-link" data-org="editar-clase" type="button">Editar</button>' +
                '<button class="org-link org-danger" data-org="borrar-clase" data-id="' + k.id + '" type="button">✕</button></div>';
            }).join('') + '</div>';
          }).join('') +
        '</div>' +
        // ---- Grilla semanal
        '<div class="org-card"><h3>Turnos de la liga (todas las semanas)</h3>' +
          '<p class="org-muted">Los horarios que se ofrecen para reservar. "Libres" = canchas que dejan las clases fijas; nunca se ofrecen más que esas.</p>' +
          '<div id="orgGrilla">' + grilla.dias.map(function (dia) {
            return '<div class="org-gdia" data-gdia="' + dia.dia + '"><div class="org-row org-spread"><b>' + esc(dia.nombre) + '</b><button class="org-link" data-org="g-agregar" type="button">+ turno</button></div>' +
              dia.franjas.map(function (f) { return filaGrilla(f, dia.dia); }).join('') + '</div>';
          }).join('') + '</div>' +
          '<button class="rsv-btn-aprobar org-btn-full" data-org="guardar-grilla" type="button">Guardar turnos</button>' +
        '</div>' +
        // ---- Precios
        '<div class="org-card"><h3>Precios y reglas</h3>' +
          '<div class="org-grid2">' +
            campoCfg('valor_turno', 'Valor del turno ($)', cfg.valorTurno, 'number') +
            campoCfg('monto_sena', 'Seña ($)', cfg.montoSena, 'number') +
            campoCfg('alias', 'Alias para transferir', cfg.alias, 'text') +
            campoCfg('cantidad_canchas', 'Canchas del club', cfg.cantidadCanchas, 'number') +
            campoCfg('ventana_dias', 'Se puede reservar hasta (días)', cfg.ventanaDias, 'number') +
            campoCfg('retencion_minutos', 'Minutos para subir comprobante', cfg.retencionMinutos, 'number') +
          '</div>' +
          '<button class="rsv-btn-aprobar" data-org="guardar-config" type="button">Guardar</button>' +
          '<p class="org-muted org-mini">El precio nuevo se aplica a las reservas que se hagan desde ahora.</p>' +
        '</div>';
    }).catch(errorVista);
  }
  function filaGrilla(f, dia) {
    var libres = libresPorClases(dia, f.inicio, f.fin);
    return '<div class="org-gfila"><input type="time" class="org-input" data-g="inicio" value="' + esc(f.inicio || '') + '">' +
      '<span>a</span><input type="time" class="org-input" data-g="fin" value="' + esc(f.fin === '24:00' ? '00:00' : (f.fin || '')) + '">' +
      '<input type="number" min="1" class="org-input org-num" data-g="canchas" value="' + esc(f.canchas || (libres || 2)) + '" title="Canchas para la liga"><span class="org-muted">canchas</span>' +
      '<span class="org-libres-clases' + (libres !== null && Number(f.canchas) > libres ? ' is-aviso' : '') + '" data-g="libres">' + (libres === null ? '' : 'libres: ' + libres) + '</span>' +
      '<button class="org-link org-danger" data-org="g-quitar" type="button" title="Quitar">✕</button></div>';
  }
  function campoCfg(clave, etiqueta, valor, tipo) {
    return '<label>' + esc(etiqueta) + '<input class="org-input" type="' + tipo + '" data-cfg="' + clave + '" value="' + esc(valor) + '"></label>';
  }
  function formClase(k) {
    var cont = $('#orgFormClase');
    cont.innerHTML = '<div class="org-subform">' +
      '<h4>' + (k.id ? 'Editar clase' : 'Nueva clase fija') + '</h4>' +
      '<div class="org-grid2">' +
        '<label>Día<select class="org-input" id="kDia">' + DIAS_SEL.map(function (d) { return '<option value="' + d[0] + '"' + (Number(k.dia) === d[0] ? ' selected' : '') + '>' + d[1] + '</option>'; }).join('') + '</select></label>' +
        '<label>Profe<input class="org-input" id="kProfe" value="' + esc(k.profe || '') + '" placeholder="Gabriel, Dani…"></label>' +
        '<label>Desde<input type="time" class="org-input" id="kIni" value="' + esc(k.inicio || '') + '"></label>' +
        '<label>Hasta<input type="time" class="org-input" id="kFin" value="' + esc(k.fin || '') + '"></label>' +
        '<label>Canchas que ocupa<input type="number" min="1" class="org-input" id="kCanchas" value="' + esc(k.canchas || 1) + '"></label>' +
      '</div>' +
      '<div class="org-row"><button class="rsv-btn-aprobar" data-org="guardar-clase" data-id="' + esc(k.id || '') + '" type="button">Guardar</button>' +
      '<button class="rsv-btn-ghost" data-org="cerrar-form-clase" type="button">Cancelar</button></div></div>';
    cont.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function pintarCalculoTurnos(d) {
    st.calculo = d;
    $('#teResultado').innerHTML = '<div class="org-subform"><h4>' + esc(d.diaSemana) + ' ' + esc(fechaCorta(d.fecha).slice(4)) + ' · elegí cuáles agregar</h4>' +
      d.turnos.map(function (t, i) {
        var marcar = t.libres > 0 && !t.choca;
        return '<div class="org-gfila" data-te="' + i + '"><label class="org-check"><input type="checkbox" data-te-on' + (marcar ? ' checked' : '') + '> <b>' + t.inicio + '–' + t.fin + '</b></label>' +
          '<input type="number" min="1" max="' + d.cantidadCanchas + '" class="org-input org-num" data-te-canchas value="' + Math.max(1, t.libres) + '">' +
          '<span class="org-libres-clases' + (t.libres ? '' : ' is-aviso') + '">libres: ' + t.libres + '</span>' +
          (t.choca ? '<span class="org-muted org-mini">ya hay turno ' + esc(t.choca) + '</span>' : '') + '</div>';
      }).join('') +
      '<button class="rsv-btn-aprobar org-btn-full" data-org="crear-turnos" type="button">Agregar turnos marcados</button></div>';
  }

  // ============================================================ CONTENIDO
  function vContenido() {
    genVista++;
    apiVista('adminContenido').then(function (d) {
      var novedades = d.contenido.filter(function (x) { return x.tipo === 'NOVEDAD'; });
      var premios = d.contenido.filter(function (x) { return x.tipo.indexOf('PREMIO') === 0; });
      vista().innerHTML =
        bloqueTextos('NOVEDAD', 'Novedades de Inicio', 'Los avisos que ven todos al entrar a la app.', novedades) +
        bloqueTextos('PREMIOS', 'Premios', 'Lo que se muestra en Más → Premios.', premios) +
        '<div class="org-card" id="orgPlayoffs"><h3>Playoffs</h3><p class="org-muted">Cargando…</p></div>' +
        '<div class="org-card"><h3>Sponsors</h3>' +
          d.sponsors.map(function (s) {
            return '<div class="org-item" data-sponsor=\'' + esc(JSON.stringify(s)) + '\'>' +
              (s.logoUrlVista ? '<img class="org-logo" src="' + esc(s.logoUrlVista) + '" alt="">' : '<span class="org-logo org-logo-vacio">Sin logo</span>') +
              '<span class="org-item-tx"><b>' + esc(s.nombre) + '</b>' + (s.destacado ? '<span class="org-pill">Destacado</span>' : '') + (s.activo ? '' : '<span class="org-muted"> (oculto)</span>') + '</span>' +
              '<button class="org-link" data-org="editar-sponsor" type="button">Editar</button>' +
              '<button class="org-link org-danger" data-org="borrar-sponsor" data-id="' + s.id + '" type="button">✕</button>' +
            '</div>';
          }).join('') +
          '<div class="org-subform" id="formSponsor">' +
            '<h4 id="formSponsorTit">Agregar sponsor</h4>' +
            '<input type="hidden" id="spId">' +
            '<input class="org-input" id="spNombre" placeholder="Nombre">' +
            '<input class="org-input" id="spLink" placeholder="Link (Instagram o web)">' +
            '<label class="org-file">Logo<input type="file" accept="image/*" id="spLogoFile"></label>' +
            '<input type="hidden" id="spLogo">' +
            '<div class="org-row"><label class="org-check"><input type="checkbox" id="spDest"> Destacado</label>' +
            '<label class="org-check"><input type="checkbox" id="spActivo" checked> Visible</label>' +
            '<input type="number" class="org-input org-num" id="spOrden" placeholder="Orden"></div>' +
            '<button class="rsv-btn-aprobar" data-org="guardar-sponsor" type="button">Guardar sponsor</button>' +
          '</div>' +
        '</div>' +
        '<div class="org-card"><h3>Galería de fotos</h3>' +
          '<div class="org-grid2"><input class="org-input" id="fotoEtiqueta" placeholder="Etiqueta (ej: Fecha 5)"><input class="org-input" id="fotoTitulo" placeholder="Título (opcional)"></div>' +
          '<label class="org-file org-btn-full">Subir fotos<input type="file" accept="image/*" multiple id="fotoFiles"></label>' +
          '<div class="org-fotos">' + d.fotos.map(function (f) {
            return '<div class="org-foto"><img src="' + esc(f.urlVista) + '" alt="" loading="lazy"><span>' + esc(f.categoria || f.titulo) + '</span>' +
              '<button class="org-link org-danger" data-org="borrar-foto" data-id="' + f.id + '" type="button">✕</button></div>';
          }).join('') + '</div>' +
        '</div>';
      cargarEditorPlayoffs(d.playoffsMensaje);
    }).catch(errorVista);
  }

  // ---------- Playoffs: llave por categoría (se guarda como JSON en playoffs_mensaje)
  var PO_RONDAS = {
    6: [['Cuartos', [['c1', '3°', '6°'], ['c2', '4°', '5°']]], ['Semis', [['s1', '1°', 'Gan. 4°/5°'], ['s2', '2°', 'Gan. 3°/6°']]], ['Final', [['f', 'Gan. semi 1', 'Gan. semi 2']]]],
    4: [['Semis', [['s1', '1°', '4°'], ['s2', '2°', '3°']]], ['Final', [['f', 'Gan. semi 1', 'Gan. semi 2']]]]
  };
  function cargarEditorPlayoffs(tx) {
    var o = null;
    try { o = JSON.parse(tx); } catch (e) {}
    st.po = o && o.playoffs ? o : { playoffs: 1, aviso: tx || '', cats: {} };
    if (!st.po.cats) st.po.cats = {};
    var g = genVista;
    api('adminParejas').then(function (d) {
      if (g !== genVista) return;
      st.poCats = d.categorias;
      st.poParejas = d.parejas.filter(function (p) { return p.estado === 'ACTIVA'; });
      pintarEditorPlayoffs();
    }).catch(function (err) { var c = $('#orgPlayoffs'); if (c) c.innerHTML = '<h3>Playoffs</h3><p class="state-empty">' + esc(err.message) + '</p>'; });
  }
  function poCat(nombre) {
    var c = st.po.cats[nombre];
    if (!c) c = st.po.cats[nombre] = { formato: /7ma fem/i.test(nombre) ? 4 : 6, partidos: {} };
    if (!c.partidos) c.partidos = {};
    return c;
  }
  function pintarEditorPlayoffs() {
    var cont = $('#orgPlayoffs');
    if (!cont) return;
    var cats = st.poCats || [];
    if (!st.catPo || cats.indexOf(st.catPo) === -1) st.catPo = cats[0];
    var cat = poCat(st.catPo), formato = Number(cat.formato) === 4 ? 4 : 6;
    var nombres = st.poParejas.filter(function (p) { return p.categoria === st.catPo; }).map(function (p) { return p.jugador1 + ' / ' + p.jugador2; });
    cont.innerHTML = '<h3>Playoffs</h3><p class="org-muted">Lo que cargues acá se ve en Más → Playoffs. Si una categoría no tiene nombres, a los jugadores les sale "Próximamente".</p>' +
      '<label class="org-muted">Aviso general (opcional)</label>' +
      '<textarea class="org-input" id="poAviso" rows="2" placeholder="Ej.: Los playoffs se juegan el sábado 13/12">' + esc(st.po.aviso || '') + '</textarea>' +
      '<div class="org-subtabs">' + cats.map(function (c) {
        return '<button class="chip' + (c === st.catPo ? ' active' : '') + '" data-org-catpo="' + esc(c) + '" type="button">' + esc(c) + '</button>';
      }).join('') + '</div>' +
      '<select class="org-input" id="poFormato"><option value="6"' + (formato === 6 ? ' selected' : '') + '>Top 6 (cuartos 3-6 y 4-5, semis, final)</option><option value="4"' + (formato === 4 ? ' selected' : '') + '>Top 4 (semis 1-4 y 2-3, final)</option></select>' +
      '<datalist id="poLista">' + nombres.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>' +
      PO_RONDAS[formato].map(function (r) {
        return '<h4>' + r[0] + '</h4>' + r[1].map(function (m) {
          var p = cat.partidos[m[0]] || {};
          return '<div class="org-subform" data-po-k="' + m[0] + '">' +
            '<input class="org-input" data-po="a" list="poLista" placeholder="' + esc(m[1]) + '" value="' + esc(p.a || '') + '">' +
            '<input class="org-input" data-po="b" list="poLista" placeholder="' + esc(m[2]) + '" value="' + esc(p.b || '') + '">' +
            '<div class="org-grid2">' +
              '<input class="org-input" data-po="cuando" placeholder="Día y hora (opcional)" value="' + esc(p.cuando || '') + '">' +
              '<input class="org-input" data-po="res" placeholder="Resultado: 6-3 6-4" value="' + esc(p.res || '') + '">' +
            '</div>' +
            '<select class="org-input" data-po="gana"><option value="">Ganador: todavía no</option>' +
              '<option value="a"' + (p.gana === 'a' ? ' selected' : '') + '>Ganó la de arriba (' + esc(m[1]) + ')</option>' +
              '<option value="b"' + (p.gana === 'b' ? ' selected' : '') + '>Ganó la de abajo (' + esc(m[2]) + ')</option></select>' +
          '</div>';
        }).join('');
      }).join('') +
      '<button class="rsv-btn-aprobar org-btn-full" data-org="guardar-playoffs" type="button">Guardar playoffs</button>' +
      '<div class="org-subform"><h4>Reservas de ' + esc(st.catPo) + '</h4>' +
      '<p class="org-muted">Cuando la fase regular está cerrada: los cruces con las dos parejas se pueden reservar como cualquier partido y los partidos viejos que quedaron ya no. ' +
      'Al cargar el resultado de un cruce, el ganador pasa solo a la ronda siguiente.</p>' +
      '<button class="rsv-copy-btn org-btn-full" data-org="armar-playoffs" type="button">Pasar ' + esc(st.catPo) + ' a playoffs (habilitar reservas)</button></div>';
  }
  function leerEditorPlayoffs() {
    var cont = $('#orgPlayoffs');
    if (!cont || !st.po || !st.catPo) return;
    st.po.aviso = $('#poAviso').value.trim();
    var cat = poCat(st.catPo);
    cat.formato = Number($('#poFormato').value) === 4 ? 4 : 6;
    cont.querySelectorAll('[data-po-k]').forEach(function (b) {
      var p = {};
      b.querySelectorAll('[data-po]').forEach(function (i) { var v = i.value.trim(); if (v) p[i.getAttribute('data-po')] = v; });
      cat.partidos[b.getAttribute('data-po-k')] = p;
    });
  }
  function bloqueTextos(tipo, titulo, ayuda, items) {
    return '<div class="org-card" data-bloque-tipo="' + tipo + '"><h3>' + esc(titulo) + '</h3><p class="org-muted">' + esc(ayuda) + '</p>' +
      items.map(function (x) {
        return '<div class="org-texto" data-cont-id="' + x.id + '">' +
          '<input class="org-input" data-c="titulo" value="' + esc(x.titulo) + '" placeholder="Título">' +
          '<textarea class="org-input" data-c="texto" rows="2" placeholder="Texto">' + esc(x.texto) + '</textarea>' +
          '<div class="org-row"><label class="org-check"><input type="checkbox" data-c="activo"' + (x.activo ? ' checked' : '') + '> Visible</label>' +
          '<input type="number" class="org-input org-num" data-c="orden" value="' + esc(x.orden) + '" title="Orden">' +
          '<button class="rsv-btn-aprobar" data-org="guardar-texto" type="button">Guardar</button>' +
          '<button class="org-link org-danger" data-org="borrar-texto" type="button">Eliminar</button></div>' +
        '</div>';
      }).join('') +
      '<button class="rsv-copy-btn" data-org="nuevo-texto" type="button">+ Agregar</button>' +
    '</div>';
  }

  // ============================================================ EVENTOS
  function manejarClick(e) {
    var tab = e.target.closest('[data-org-tab]');
    if (tab) { st.volverAtrasados = false; irTab(tab.getAttribute('data-org-tab')); return; }
    var f = e.target.closest('[data-org-filtro]');
    if (f) { st.filtroReservas = f.getAttribute('data-org-filtro'); st.busqueda = ''; vReservas(); return; }
    var cr = e.target.closest('[data-org-catres]');
    if (cr) { st.catResultados = cr.getAttribute('data-org-catres'); vResultados(); return; }
    var cp = e.target.closest('[data-org-catpar]');
    if (cp) { st.catParejas = cp.getAttribute('data-org-catpar'); st.editPareja = null; st.volverAtrasados = false; vParejas(); return; }
    var cpo = e.target.closest('[data-org-catpo]');
    if (cpo) { leerEditorPlayoffs(); st.catPo = cpo.getAttribute('data-org-catpo'); pintarEditorPlayoffs(); return; }
    var el = e.target.closest('[data-org]');
    if (!el) return;
    var a = el.getAttribute('data-org');
    cacheBusqueda = null; // cualquier cambio (pago, resultado, cancelar…) refresca la búsqueda
    var H = HANDLERS[a];
    if (H) H(el, e);
  }

  var HANDLERS = {
    actualizar: function (el) {
      el.textContent = 'Actualizando…';
      if (window.mp360ActualizarApp) window.mp360ActualizarApp({ admin: '1' }); else location.reload();
    },
    salir: function () { if (confirm('¿Cerrar la sesión de organizador en este dispositivo?')) { borrarToken(); pintarLogin(); } },
    recargar: function () { irTab(st.tab); },
    'ir-atrasados': function () { irTab('atrasados'); },
    'copiar-atrasados': function (el) {
      var t = el.getAttribute('data-texto') || '';
      try { navigator.clipboard.writeText(t).then(function () { toast('Copiado ✅'); }, function () { toast('No se pudo copiar', 'error'); }); } catch (e) { toast('No se pudo copiar', 'error'); }
    },
    // El link abre WhatsApp solo (no se frena); acá solo se anota el aviso.
    'avisar-wa': function (el) {
      var id = el.getAttribute('data-id');
      api('adminRegistrarAviso', { idPareja: id, telefono: el.getAttribute('data-tel'), idsPartidos: (el.getAttribute('data-ids') || '').split(',').filter(Boolean) }).then(function (r) {
        var p = buscarDeuda(id);
        if (p) { p.avisos = r.avisos; p.mensajes = r.mensajes; p.ultimoAviso = r.ultimoAviso; p.tocaAvisar = false; }
        var card = root.querySelector('[data-deuda="' + id + '"]');
        if (card) {
          card.classList.add('is-avisada');
          var tx = card.querySelector('.org-deuda-aviso');
          if (tx) tx.textContent = txtAviso({ ultimoAviso: r.ultimoAviso, avisos: r.avisos }, r.ultimoAviso) + ' ✅';
        }
        el.classList.add('is-hecho');
      }).catch(function (e) { toast('No se pudo anotar el aviso: ' + e.message, 'error'); });
    },
    'tel-pareja-atr': function (el) {
      var p = buscarDeuda(el.getAttribute('data-id'));
      if (!p) return;
      st.editPareja = { id: p.idPareja, categoria: p.categoria, jugador1: p.jugador1, jugador2: p.jugador2, estado: 'ACTIVA', telefono1: p.telefono1, telefono2: p.telefono2, telefonosReservas: p.telefonosReservas };
      st.catParejas = p.categoria; st.volverAtrasados = true;
      irTab('parejas'); window.scrollTo(0, 0);
    },
    'usar-tel': function (el) {
      var i = $('#' + el.getAttribute('data-campo'));
      if (i) { i.value = telLindo(el.getAttribute('data-tel')); i.focus(); }
      var sug = el.closest('.org-tel-sug'); if (sug) sug.remove();
    },
    'ir-pendientes': function () { st.filtroReservas = 'pendientes'; irTab('reservas'); },
    'ir-proximas': function () { st.filtroReservas = 'proximas'; irTab('reservas'); },
    'ir-porcerrar': function () { st.filtroReservas = 'porcerrar'; irTab('reservas'); },
    'fej-todas': function (el) {
      var v = $('#orgFejTodas').value;
      if (!v) { toast('Escribí el número de fecha.', 'error'); return; }
      conBoton(el, api('adminFechaEnJuegoTodas', { fecha: Number(v) }), 'Fecha ' + v + ' en juego para todas las categorías').then(function () { st.resumen = null; st.fixFechas = null; vInicio(); }).catch(function () {});
    },
    'limpiar-busqueda': function () { st.busqueda = ''; vReservas(); },
    aprobar: function (el) { accionReserva(el, 'aprobar'); },
    rechazar: function (el) { accionReserva(el, 'rechazar'); },

    'cancelar-res': function (el) {
      var msj = el.getAttribute('data-jugada')
        ? '¿Cancelar esta reserva? Usalo si el partido no se jugó (lluvia, suspensión). El cruce vuelve a quedar libre para que lo reserven de nuevo.'
        : '¿Cancelar este turno confirmado? El horario y el cruce vuelven a quedar libres.';
      if (!confirm(msj)) return;
      conBoton(el, api('adminCancelarReserva', { idReserva: el.getAttribute('data-id') }), 'Turno cancelado').then(vReservas).catch(function () {});
    },
    'eliminar-res': function (el) {
      if (!confirm('¿Eliminar esta reserva del sistema para siempre? No se puede deshacer. (Si solo no se jugó, usá "Cancelar").')) return;
      conBoton(el, api('adminEliminarReserva', { idReserva: el.getAttribute('data-id') }), 'Reserva eliminada').then(vReservas).catch(function () {});
    },
    'sem-prev': function () { st.agendaDesde = sumarDias(st.agendaDesde, -7); vAgenda(); },
    'sem-next': function () { st.agendaDesde = sumarDias(st.agendaDesde, 7); vAgenda(); },
    'sem-hoy': function () { st.agendaDesde = hoyISO(); vAgenda(); },



    'guardar-resultado': function (el) {
      var fila = el.closest('[data-partido]');
      var sets = {};
      fila.querySelectorAll('[data-set]').forEach(function (i) { sets['set' + i.getAttribute('data-set')] = i.value.trim(); });
      var det = el.closest('details');
      if (det) st.fechaAbierta[st.catResultados] = det.getAttribute('data-fecha-num');
      st.fixFechas = null; conBoton(el, api('adminGuardarResultado', Object.assign({ idPartido: fila.getAttribute('data-partido') }, sets))).then(function (r) {
        toast(r.estado === 'JUGADO' ? 'Resultado guardado ✅ La tabla ya se actualizó.' : 'Guardado (el partido sigue pendiente).');
        return api('adminPartidos', { categoria: st.catResultados }).then(pintarPartidos);
      }).catch(function () {});
    },
    'editar-pareja': function (el) { st.editPareja = JSON.parse(el.getAttribute('data-pareja')); st.volverAtrasados = false; vParejas(); window.scrollTo(0, 0); },
    'cancelar-edicion': function () { st.editPareja = null; if (st.volverAtrasados) { st.volverAtrasados = false; irTab('atrasados'); return; } vParejas(); },
    'guardar-pareja': function (el) {
      var datos = { categoria: $('#pcat').value, jugador1: $('#pj1').value, jugador2: $('#pj2').value, estado: $('#pest').value,
        telefono1: $('#ptel1').value, telefono2: $('#ptel2').value };
      if (st.editPareja) datos.id = st.editPareja.id;
      // Pasar de activa a "De baja": primero se guardan los otros cambios y
      // después se da de baja con W.O. (mostrando antes qué va a pasar).
      if (st.editPareja && st.editPareja.estado === 'ACTIVA' && datos.estado === 'BAJA') {
        datos.estado = 'ACTIVA';
        conBoton(el, api('adminGuardarPareja', datos)).then(function () { return darDeBajaConWo(el, datos.id); }).catch(function () {});
        return;
      }
      var reactivar = st.editPareja && st.editPareja.estado === 'BAJA' && datos.estado === 'ACTIVA';
      if (reactivar && !confirm('¿Volver a activar esta pareja?\n\nLos partidos que se le habían dado por W.O. a sus rivales vuelven a quedar pendientes (sin resultado).')) return;
      conBoton(el, api('adminGuardarPareja', datos), st.editPareja ? 'Pareja actualizada' : 'Pareja agregada').then(function (r) {
        if (r && r.advertencias && r.advertencias.length) toast(r.advertencias.join(' '), 'error');
        st.editPareja = null; st.resumen = null; st.fixFechas = null;
        if (st.volverAtrasados) { st.volverAtrasados = false; irTab('atrasados'); return; }
        vParejas();
      }).catch(function () {});
    },
    'baja-pareja': function (el) { darDeBajaConWo(el, el.getAttribute('data-id')); },
    'generar-fixture': function (el) {
      var cat = st.catParejas;
      conBoton(el, api('adminGenerarFixture', { categoria: cat })).then(function (r) {
        if (!r.requiereConfirmacion) { toast('Fixture generado: ' + r.fechas + ' fechas, ' + r.partidos + ' partidos'); st.resumen = null; return; }
        var msg = '"' + cat + '" ya tiene fixture (' + r.existentes + ' partidos, ' + r.jugados + ' ya jugados con resultado).\n\n' +
          'Generarlo de nuevo BORRA todos esos partidos y sus resultados y arma uno nuevo desde cero con las parejas activas.' +
          (r.reservasFuturas ? '\n\n⚠️ Hay ' + r.reservasFuturas + ' reserva(s) futuras de esta categoría que van a quedar apuntando a partidos viejos.' : '') +
          '\n\n¿Seguro que querés regenerarlo?';
        if (!confirm(msg)) return;
        return conBoton(el, api('adminGenerarFixture', { categoria: cat, confirmar: true })).then(function (r2) {
          toast('Fixture nuevo: ' + r2.fechas + ' fechas, ' + r2.partidos + ' partidos'); st.resumen = null;
        });
      }).catch(function () {});
    },
    'crear-cat': function (el) {
      var n = $('#nuevaCat').value.trim();
      if (!n) { toast('Escribí el nombre.', 'error'); return; }
      conBoton(el, api('adminCrearCategoria', { nombre: n }), 'Categoría creada').then(function () { st.resumen = null; st.catParejas = n; vParejas(); }).catch(function () {});
    },
    'borrar-cat': function (el) {
      var n = el.getAttribute('data-cat');
      if (!confirm('¿Eliminar la categoría "' + n + '"?')) return;
      conBoton(el, api('adminEliminarCategoria', { nombre: n }), 'Categoría eliminada').then(function () { st.resumen = null; st.catParejas = null; vParejas(); }).catch(function () {});
    },

    'g-quitar': function (el) { el.closest('.org-gfila').remove(); },
    pago: function (el) {
      var x = datosTarjeta(el);
      conBoton(el, api('adminMarcarPago', { idReserva: el.getAttribute('data-id'), completo: true }), 'Todos pagados 💰').then(function (d) {
        x.r.pagados = d.pagados; x.r.estadoPago = 'PAGO_COMPLETO'; x.r.saldoPendiente = 0;
        repintarTarjeta(x.card, x.r);
      }).catch(function () {});
    },
    'pago-jug': function (el) {
      var x = datosTarjeta(el), i = Number(el.getAttribute('data-i')), pagado = el.getAttribute('data-pagado') === '1';
      conBoton(el, api('adminPagoJugador', { idReserva: el.getAttribute('data-id'), indice: i, pagado: pagado })).then(function (d) {
        x.r.pagados = d.pagados; x.r.senaIndice = d.senaIndice;
        x.r.estadoPago = d.completo ? 'PAGO_COMPLETO' : 'SALDO_PENDIENTE';
        x.r.saldoPendiente = x.r.valorTotal - Math.round(x.r.valorTotal * d.pagados.filter(Boolean).length / 4);
        repintarTarjeta(x.card, x.r);
        if (d.completo) toast('Pagos completos 💰');
      }).catch(function () {});
    },
    'pago-sena': function (el) {
      var x = datosTarjeta(el), i = Number(el.getAttribute('data-i'));
      conBoton(el, api('adminPagoJugador', { idReserva: el.getAttribute('data-id'), indice: i, esSena: true }), 'Seña asignada').then(function (d) {
        x.r.pagados = d.pagados; x.r.senaIndice = d.senaIndice;
        repintarTarjeta(x.card, x.r);
      }).catch(function () {});
    },
    'guardar-resultado-res': function (el) {
      var x = datosTarjeta(el), bloque = el.closest('[data-partido]');
      var sets = {};
      bloque.querySelectorAll('[data-set]').forEach(function (i) { sets['set' + i.getAttribute('data-set')] = i.value.trim(); });
      st.fixFechas = null; conBoton(el, api('adminGuardarResultado', Object.assign({ idPartido: bloque.getAttribute('data-partido') }, sets))).then(function (r) {
        x.r.partido = Object.assign({}, x.r.partido, { estado: r.estado, set1: r.set1, set2: r.set2, set3: r.set3, ganadorId: r.ganadorId });
        repintarTarjeta(x.card, x.r);
        toast(r.estado === 'JUGADO' ? 'Resultado guardado ✅ Ya se ve en resultados y posiciones.' : 'Guardado (el partido sigue sin resultado completo).');
      }).catch(function () {});
    },
    'turnos-dia': function (el) { st.fechaEspecial = el.getAttribute('data-fecha'); irTab('horarios'); },
    'bloquear-franja': function (el) {
      formBloqueo(el.closest('.org-franja'), { fecha: el.getAttribute('data-fecha'), horaInicio: el.getAttribute('data-ini'), horaFin: el.getAttribute('data-fin'), cancha: '1', motivo: '' });
    },
    'nuevo-bloqueo': function () {
      formBloqueo($('#orgBloqueos .org-row'), { fecha: hoyISO(), horaInicio: '21:00', horaFin: '22:00', cancha: '1', motivo: '' });
    },
    'editar-bloqueo': function (el) {
      var linea = el.closest('[data-bloqueo]');
      formBloqueo(linea, JSON.parse(linea.getAttribute('data-bloqueo')));
    },
    'cerrar-form': function (el) { var f = el.closest('.org-form-bloqueo'); if (f) f.remove(); },
    'guardar-bloqueo': function (el) {
      var f = el.closest('.org-form-bloqueo'), id = el.getAttribute('data-id');
      var v = function (k) { return f.querySelector('[data-b="' + k + '"]').value; };
      var datos = { id: id, fecha: v('fecha'), horaInicio: v('horaInicio'), horaFin: v('horaFin'), cancha: v('cancha'), motivo: v('motivo') };
      conBoton(el, api(id ? 'adminEditarBloqueo' : 'adminCrearBloqueo', datos), id ? 'Bloqueo movido' : 'Horario bloqueado').then(function () { irTab(st.tab); }).catch(function () {});
    },
    'borrar-bloqueo': function (el) {
      if (!confirm('¿Quitar este bloqueo? El horario vuelve a estar disponible para reservar.')) return;
      conBoton(el, api('adminEliminarBloqueo', { id: el.getAttribute('data-id') }), 'Bloqueo quitado').then(function () { irTab(st.tab); }).catch(function () {});
    },
    'calcular-turnos': function (el) {
      st.fechaEspecial = $('#teFecha').value;
      conBoton(el, api('adminCalcularTurnos', { fecha: $('#teFecha').value, desde: $('#teDesde').value, hasta: $('#teHasta').value, duracion: Number($('#teDur').value) })).then(pintarCalculoTurnos).catch(function () {});
    },
    'crear-turnos': function (el) {
      var d = st.calculo; if (!d) return;
      var turnos = [];
      root.querySelectorAll('[data-te]').forEach(function (fila) {
        if (!fila.querySelector('[data-te-on]').checked) return;
        var t = d.turnos[Number(fila.getAttribute('data-te'))];
        turnos.push({ inicio: t.inicio, fin: t.fin, canchas: Number(fila.querySelector('[data-te-canchas]').value) });
      });
      if (!turnos.length) { toast('Marcá al menos un turno.', 'error'); return; }
      conBoton(el, api('adminCrearTurnosFecha', { fecha: d.fecha, turnos: turnos }), turnos.length + ' turno(s) agregados ✅').then(function () { st.calculo = null; vHorarios(); }).catch(function () {});
    },
    'borrar-especial': function (el) {
      if (!confirm('¿Quitar este turno especial?')) return;
      conBoton(el, api('adminEliminarTurnoFecha', { id: el.getAttribute('data-id') }), 'Turno quitado').then(vHorarios).catch(function () {});
    },
    'nueva-clase': function () { formClase({ dia: 1, inicio: '19:00', fin: '20:00', canchas: 1 }); },
    'editar-clase': function (el) { formClase(JSON.parse(el.closest('[data-clase]').getAttribute('data-clase'))); },
    'cerrar-form-clase': function () { $('#orgFormClase').innerHTML = ''; },
    'guardar-clase': function (el) {
      var datos = { id: el.getAttribute('data-id') || undefined, dia: Number($('#kDia').value), inicio: $('#kIni').value, fin: $('#kFin').value, canchas: Number($('#kCanchas').value), profe: $('#kProfe').value };
      conBoton(el, api('adminGuardarClase', datos), 'Clase guardada').then(vHorarios).catch(function () {});
    },
    'borrar-clase': function (el) {
      if (!confirm('¿Eliminar esta clase fija?')) return;
      conBoton(el, api('adminEliminarClase', { id: el.getAttribute('data-id') }), 'Clase eliminada').then(vHorarios).catch(function () {});
    },
    'g-agregar': function (el) {
      var gd = el.closest('[data-gdia]');
      gd.insertAdjacentHTML('beforeend', filaGrilla({ inicio: '', fin: '', canchas: '' }, gd.getAttribute('data-gdia')));
    },
    'guardar-grilla': function (el) {
      var franjas = [];
      root.querySelectorAll('[data-gdia]').forEach(function (d) {
        var dia = Number(d.getAttribute('data-gdia'));
        d.querySelectorAll('.org-gfila').forEach(function (fila) {
          var ini = fila.querySelector('[data-g="inicio"]').value, fin = fila.querySelector('[data-g="fin"]').value;
          if (!ini && !fin) return;
          franjas.push({ dia: dia, inicio: ini, fin: fin, canchas: Number(fila.querySelector('[data-g="canchas"]').value) });
        });
      });
      if (!confirm('¿Guardar los turnos? Las reservas ya hechas no se tocan; el cambio afecta lo que se ofrece desde ahora.')) return;
      conBoton(el, api('adminGuardarGrilla', { franjas: franjas }), 'Turnos guardados').then(vHorarios).catch(function () {});
    },


    'guardar-config': function (el) {
      var valores = {};
      root.querySelectorAll('[data-cfg]').forEach(function (i) { valores[i.getAttribute('data-cfg')] = i.value; });
      conBoton(el, api('adminGuardarConfig', { valores: valores }), 'Guardado').catch(function () {});
    },
    'nuevo-texto': function (el) {
      var bloque = el.closest('[data-bloque-tipo]');
      conBoton(el, api('adminGuardarContenido', { tipo: bloque.getAttribute('data-bloque-tipo'), titulo: 'Nuevo', texto: '', orden: 99, activo: false })).then(vContenido).catch(function () {});
    },
    'guardar-texto': function (el) {
      var item = el.closest('[data-cont-id]'), bloque = el.closest('[data-bloque-tipo]');
      var g = function (c) { return item.querySelector('[data-c="' + c + '"]'); };
      conBoton(el, api('adminGuardarContenido', { id: item.getAttribute('data-cont-id'), tipo: bloque.getAttribute('data-bloque-tipo'), titulo: g('titulo').value, texto: g('texto').value, orden: g('orden').value, activo: g('activo').checked }), 'Guardado').catch(function () {});
    },
    'borrar-texto': function (el) {
      if (!confirm('¿Eliminar este texto?')) return;
      conBoton(el, api('adminEliminarContenido', { id: el.closest('[data-cont-id]').getAttribute('data-cont-id') }), 'Eliminado').then(vContenido).catch(function () {});
    },
    'guardar-playoffs': function (el) {
      leerEditorPlayoffs();
      conBoton(el, api('adminGuardarConfig', { valores: { playoffs_mensaje: JSON.stringify(st.po) } }), 'Playoffs guardados').catch(function () {});
    },
    'armar-playoffs': function (el) {
      leerEditorPlayoffs();
      var cat = st.catPo;
      if (!confirm('¿Pasar ' + cat + ' a playoffs?\n\nSe habilitan para reservar los cruces que ya tienen las dos parejas. Los partidos de la fase regular que quedaron sin jugar ya no se pueden reservar.')) return;
      conBoton(el, api('adminGuardarConfig', { valores: { playoffs_mensaje: JSON.stringify(st.po) } })
        .then(function () { return api('adminArmarPlayoffs', { categoria: cat }); })
        .then(function (r) { st.resumen = null; return api('adminResumen').then(function (d) { cargarEditorPlayoffs(d.config.playoffsMensaje); return r; }); }))
        .then(function (r) { toast(cat + ' en playoffs: ' + r.creados + (r.creados === 1 ? ' cruce habilitado' : ' cruces habilitados') + ' para reservar'); })
        .catch(function () {});
    },
    'editar-sponsor': function (el) {
      var s = JSON.parse(el.closest('[data-sponsor]').getAttribute('data-sponsor'));
      $('#formSponsorTit').textContent = 'Editar sponsor';
      $('#spId').value = s.id; $('#spNombre').value = s.nombre; $('#spLink').value = s.link || '';
      $('#spLogo').value = s.logo_url || ''; $('#spDest').checked = !!s.destacado; $('#spActivo').checked = !!s.activo; $('#spOrden').value = s.orden || '';
      $('#formSponsor').scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    'guardar-sponsor': function (el) {
      var datos = { id: $('#spId').value || undefined, nombre: $('#spNombre').value, link: $('#spLink').value, logoUrl: $('#spLogo').value, destacado: $('#spDest').checked, activo: $('#spActivo').checked, orden: $('#spOrden').value };
      var archivo = $('#spLogoFile').files[0];
      var paso = archivo ? subirImagen(archivo, true).then(function (r) { datos.logoUrl = r.valor; }) : Promise.resolve();
      conBoton(el, paso.then(function () { return api('adminGuardarSponsor', datos); }), 'Sponsor guardado').then(vContenido).catch(function () {});
    },
    'borrar-sponsor': function (el) {
      if (!confirm('¿Eliminar este sponsor?')) return;
      conBoton(el, api('adminEliminarSponsor', { id: el.getAttribute('data-id') }), 'Eliminado').then(vContenido).catch(function () {});
    },
    'borrar-foto': function (el) {
      if (!confirm('¿Eliminar esta foto de la galería?')) return;
      conBoton(el, api('adminEliminarFoto', { id: el.getAttribute('data-id') }), 'Foto eliminada').then(vContenido).catch(function () {});
    },
  };

  function manejarCambio(e) {
    var t = e.target;
    var fila = t.closest && t.closest('[data-gdia] .org-gfila');
    if (fila && (t.getAttribute('data-g') === 'inicio' || t.getAttribute('data-g') === 'fin')) {
      var dia = fila.closest('[data-gdia]').getAttribute('data-gdia');
      var ini = fila.querySelector('[data-g="inicio"]').value, fin = fila.querySelector('[data-g="fin"]').value;
      var lib = libresPorClases(dia, ini, fin), canchas = fila.querySelector('[data-g="canchas"]');
      if (lib !== null && !canchas.value) canchas.value = lib;
      var lbl = fila.querySelector('[data-g="libres"]');
      lbl.textContent = lib === null ? '' : 'libres: ' + lib;
      lbl.classList.toggle('is-aviso', lib !== null && Number(canchas.value) > lib);
      return;
    }
    if (t.id === 'poFormato') { leerEditorPlayoffs(); pintarEditorPlayoffs(); return; }
    if (t.hasAttribute('data-fej-cat')) {
      var cat = t.getAttribute('data-fej-cat');
      st.fixFechas = null;
      api('adminFechaEnJuego', { categoria: cat, fecha: t.value === '' ? '' : Number(t.value) }).then(function () {
        toast(cat + ': fecha ' + (t.value || '—') + ' en juego');
        st.resumen = null;
      }).catch(function (err) { toast(err.message, 'error'); });
      return;
    }
    if (t.id === 'fotoFiles' && t.files.length) {
      var archivos = Array.prototype.slice.call(t.files);
      var etiqueta = $('#fotoEtiqueta').value, titulo = $('#fotoTitulo').value;
      toast('Subiendo ' + archivos.length + ' foto(s)…');
      archivos.reduce(function (p, f) {
        return p.then(function () {
          return subirImagen(f, false).then(function (r) { return api('adminGuardarFoto', { url: r.valor, categoria: etiqueta, titulo: titulo }); });
        });
      }, Promise.resolve()).then(function () { toast('Fotos subidas 📸'); vContenido(); }).catch(function (err) { toast(err.message, 'error'); });
    }
  }

  window.Organizador = { abrir: abrir };
})();
