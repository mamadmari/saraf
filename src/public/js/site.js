(function () {
  'use strict';
  var drawer = document.getElementById('navDrawer');
  var overlay = document.getElementById('drawerOverlay');
  var burger = document.getElementById('burger');
  var closeBtn = document.getElementById('drawerClose');
  function openDr() { if (!drawer) return; drawer.classList.add('open'); drawer.setAttribute('aria-hidden','false'); if (overlay) overlay.classList.add('show'); if (burger) burger.setAttribute('aria-expanded','true'); document.body.style.overflow = 'hidden'; }
  function closeDr() { if (!drawer) return; drawer.classList.remove('open'); drawer.setAttribute('aria-hidden','true'); if (overlay) overlay.classList.remove('show'); if (burger) burger.setAttribute('aria-expanded','false'); document.body.style.overflow = ''; }
  if (burger) burger.addEventListener('click', openDr);
  if (closeBtn) closeBtn.addEventListener('click', closeDr);
  if (overlay) overlay.addEventListener('click', closeDr);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDr(); });

  var hdr = document.getElementById('siteHeader');
  if (hdr) {
    var onScroll = function () { hdr.classList.toggle('scrolled', window.scrollY > 6); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
})();/* copy buttons (referral link etc.) */
(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('.copy-btn');
    if (!btn) return;
    e.preventDefault();
    var input = document.getElementById(btn.getAttribute('data-copy') || 'refInput');
    if (!input) return;
    var text = input.value || input.textContent || '';
    var done = function () {
      btn.classList.add('ok');
      var old = btn.innerHTML;
      btn.innerHTML = '<svg><use href="#si-check"/></svg>';
      setTimeout(function () { btn.classList.remove('ok'); btn.innerHTML = old; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { input.select(); document.execCommand('copy'); done(); });
    } else { input.select(); document.execCommand('copy'); done(); }
  });
})();

/*
 * Turn every wide table into stacked cards on phones.
 * Header labels are copied into data-label so no template has to change.
 */
(function () {
  'use strict';
  var LIMIT = 820;
  function stack(table, on) {
    if (on) {
      if (!table.dataset.stacked) {
        var ths = table.querySelectorAll('thead th');
        table.querySelectorAll('tbody tr').forEach(function (tr) {
          Array.prototype.forEach.call(tr.children, function (td, i) {
            if (td.tagName !== 'TD') return;
            var label = ths[i] ? ths[i].textContent.trim() : '';
            if (td.hasAttribute('colspan') || td.querySelector('.table')) label = '';
            td.setAttribute('data-label', label);
          });
        });
        table.dataset.stacked = '1';
      }
      table.classList.add('stacked');
    } else {
      table.classList.remove('stacked');
    }
  }
  function run() {
    var on = window.innerWidth <= LIMIT;
    document.querySelectorAll('.table-wrap > table.table, .data-scroll > table.table').forEach(function (t) {
      if (t.dataset.keep === '1') return;
      stack(t, on);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
  var timer;
  window.addEventListener('resize', function () { clearTimeout(timer); timer = setTimeout(run, 180); });
})();
/* wrap tables that are not inside a .table-wrap */
(function () {
  'use strict';
  function run() {
    document.querySelectorAll('table.table').forEach(function (t) {
      var p = t.parentElement;
      if (!p || p.classList.contains('table-wrap') || p.classList.contains('data-scroll')) return;
      var w = document.createElement('div');
      w.className = 'table-wrap';
      p.insertBefore(w, t);
      w.appendChild(t);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();