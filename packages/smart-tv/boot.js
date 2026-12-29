// Runs before the app, in syntax any TV runs: says when the TV is too old for
// the app, and shows what stopped the app starting, as a TV has no console.
(function () {
  var agent = navigator.userAgent;
  var portuguese = /^pt(?:-|$)/i.test(navigator.language || '');
  function label(en, pt) {
    return portuguese ? pt : en;
  }
  var chrome = /Chrome\/(\d+)/.exec(agent);
  var tizen = /Tizen (\d+)/.exec(agent);
  var old = chrome ? +chrome[1] < 94 : tizen ? +tizen[1] < 7 : false;
  var BACK = [8, 27, 461, 10009];
  var overlay = null;
  var failure = null;

  function started() {
    var root = document.getElementById('root');
    return !!root && root.childNodes.length > 0;
  }

  function exit() {
    var webos = window.webOSSystem || window.PalmSystem;
    if (webos && typeof webos.platformBack === 'function') webos.platformBack();
    else if (window.tizen && window.tizen.application)
      window.tizen.application.getCurrentApplication().exit();
  }

  function close() {
    if (overlay) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  function show(title, text, actions) {
    close();
    overlay = document.createElement('div');
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'venaryo-tv-dialog');
    overlay.setAttribute('aria-describedby', 'venaryo-tv-detail');
    overlay.style.cssText =
      'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'padding:64px;background:#09090b;color:#fff;font:28px/1.5 sans-serif;text-align:center';
    var brand = document.createElement('div');
    brand.textContent = 'VENARYO';
    brand.style.cssText =
      'font-size:22px;font-weight:700;letter-spacing:.2em;color:#ef9d70;margin-bottom:28px';
    var heading = document.createElement('h1');
    heading.id = 'venaryo-tv-dialog';
    heading.style.cssText = 'font-size:44px;font-weight:700;margin-bottom:24px';
    heading.textContent = title;
    var body = document.createElement('div');
    body.id = 'venaryo-tv-detail';
    body.style.cssText =
      'max-width:1200px;margin-bottom:40px;color:#bbb;white-space:pre-wrap;word-break:break-word';
    body.textContent = text;
    var row = document.createElement('div');
    for (var i = 0; i < actions.length; i++) {
      var button = document.createElement('button');
      button.textContent = actions[i][0];
      button.onclick = actions[i][1];
      button.style.cssText =
        'margin:0 12px;padding:16px 40px;border-radius:999px;border:3px solid #fff;' +
        'background:transparent;color:#fff;font:inherit;outline:none';
      button.onfocus = function () {
        this.style.background = '#fff';
        this.style.color = '#000';
      };
      button.onblur = function () {
        this.style.background = 'transparent';
        this.style.color = '#fff';
      };
      row.appendChild(button);
    }
    overlay.appendChild(brand);
    overlay.appendChild(heading);
    overlay.appendChild(body);
    overlay.appendChild(row);
    document.body.appendChild(overlay);
    row.firstChild.focus();
  }

  function showFailure() {
    show(
      label('Venaryo could not start', 'O Venaryo não conseguiu abrir'),
      label(
        'Try again. If this keeps happening, check for a newer TV package.',
        'Tente de novo. Se continuar, confira se há uma versão mais recente do app para sua TV.'
      ),
      [
        [
          label('Try again', 'Tentar de novo'),
          function () {
            location.reload();
          },
        ],
        [label('Exit', 'Sair'), exit],
      ]
    );
  }

  function fail() {
    if (failure || started()) return;
    failure = true;
    // A recovered startup must not show an error. Never display raw URLs/tokens.
    setTimeout(function () {
      if (!started() && !overlay) showFailure();
    }, 3000);
  }

  window.addEventListener(
    'error',
    function (e) {
      var el = e.target;
      if (
        (el && (el.tagName === 'SCRIPT' || el.tagName === 'LINK')) ||
        e.message
      )
        fail();
    },
    true
  );
  window.addEventListener('unhandledrejection', fail);

  // The app doesn't see keys while this is up.
  window.addEventListener(
    'keydown',
    function (e) {
      if (!overlay) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (BACK.indexOf(e.keyCode) >= 0) return exit();
      var buttons = overlay.getElementsByTagName('button');
      var at = Array.prototype.indexOf.call(buttons, document.activeElement);
      if (e.keyCode === 13) {
        if (at >= 0) buttons[at].click();
        return;
      }
      var step =
        e.keyCode === 37 || e.keyCode === 38
          ? -1
          : e.keyCode === 39 || e.keyCode === 40
            ? 1
            : 0;
      if (step)
        buttons[Math.max(0, Math.min(buttons.length - 1, at + step))].focus();
    },
    true
  );

  if (old)
    document.addEventListener('DOMContentLoaded', function () {
      show(
        label(
          'This TV may not support Venaryo',
          'Esta TV pode não ser compatível com o Venaryo'
        ),
        label(
          'This package targets webOS 23 and Tizen 7 or later. Playback and controls may not work on older TVs.',
          'Este pacote foi pensado para webOS 23 e Tizen 7 ou mais recentes. Em TVs anteriores, o vídeo ou os controles podem não funcionar.'
        ),
        [
          [
            label('Try anyway', 'Abrir mesmo assim'),
            function () {
              close();
              if (failure && !started()) showFailure();
            },
          ],
          [label('Exit', 'Sair'), exit],
        ]
      );
    });
})();
