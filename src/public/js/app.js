(function () {
  'use strict';

  var burger = document.getElementById('burger');
  var nav = document.getElementById('navLinks');
  if (burger && nav) {
    burger.addEventListener('click', function () { nav.classList.toggle('open'); });
  }

  document.querySelectorAll('.flash').forEach(function (el) {
    setTimeout(function () { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; }, 6000);
    setTimeout(function () { el.remove(); }, 6600);
  });

  window.faNum = function (value, decimals) {
    var n = Number(value || 0);
    var d = decimals === undefined ? 0 : decimals;
    return n.toLocaleString('fa-IR', { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  window.enNum = function (value, decimals) {
    var n = Number(value || 0);
    var d = decimals === undefined ? 0 : decimals;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  };

  function csrf() {
    var el = document.querySelector('input[name="_csrf"]');
    return el ? el.value : '';
  }
  window.csrfToken = csrf;

  window.api = function (url, options) {
    options = options || {};
    options.headers = Object.assign({ 'Content-Type': 'application/json', 'x-csrf-token': csrf() }, options.headers || {});
    return fetch(url, options).then(function (res) {
      return res.json().then(function (data) {
        data.__status = res.status;
        return data;
      });
    });
  };

  // live ticker
  var track = document.querySelector('.ticker-track');
  if (track) {
    setInterval(function () {
      fetch('/api/ticker').then(function (r) { return r.json(); }).then(function (data) {
        if (!data.ok) return;
        var items = track.querySelectorAll('.ticker-item');
        if (!items.length) return;
        data.data.slice(0, items.length / 2).forEach(function (m, i) {
          var a = items[i];
          if (!a) return;
          var spans = a.querySelectorAll('span');
          if (spans[1]) spans[1].textContent = faNum(m.price, 0);
          if (spans[2]) {
            spans[2].textContent = m.change24h.toFixed(2) + '%';
            spans[2].className = m.change24h >= 0 ? 'up' : 'down';
          }
          var clone = items[i + items.length / 2];
          if (clone) clone.innerHTML = a.innerHTML;
        });
      }).catch(function () {});
    }, 8000);
  }
})();

(function () {
  var btn = document.getElementById('themeToggle');
  function current() { return document.documentElement.getAttribute('data-theme') || 'dark'; }
  function paint() { if (btn) btn.textContent = current() === 'light' ? '☀️' : '🌙'; }
  paint();
  if (btn) {
    btn.addEventListener('click', function () {
      var next = current() === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('saraf-theme', next); } catch (e) {}
      paint();
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', next === 'light' ? '#f4f7fc' : '#080d17');
    });
  }
})();

/* notifications live polling + panel: see /js/live.js */
