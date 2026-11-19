/* Saraf live helpers: real-time notifications, money formatting, Persian words, Jalali date picker */
(function () {
  'use strict';

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function toEnDigits(v) {
    return String(v == null ? '' : v).replace(/[۰-۹]/g, function (d) { return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); });
  }

  /* ------------------------------------------------ money formatting */
  function formatMoney(raw) {
    var digits = toEnDigits(raw).replace(/[^0-9]/g, '');
    if (!digits) return '';
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  var yekan = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
  var dahgan = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
  var dahyek = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
  var sadgan = ['', 'صد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
  var scale = ['', ' هزار', ' میلیون', ' میلیارد', ' هزار میلیارد'];

  function three(n) {
    var out = [];
    var s = Math.floor(n / 100), r = n % 100;
    if (s) out.push(sadgan[s]);
    if (r >= 10 && r < 20) out.push(dahyek[r - 10]);
    else {
      var d = Math.floor(r / 10), u = r % 10;
      if (d) out.push(dahgan[d]);
      if (u) out.push(yekan[u]);
    }
    return out.join(' و ');
  }

  function faWords(value) {
    var num = Math.floor(Number(toEnDigits(String(value).replace(/,/g, ''))) || 0);
    if (!num) return 'صفر';
    var neg = num < 0;
    num = Math.abs(num);
    var parts = [], i = 0;
    while (num > 0) {
      var chunk = num % 1000;
      if (chunk) parts.unshift(three(chunk) + (scale[i] || ''));
      num = Math.floor(num / 1000);
      i++;
    }
    return (neg ? 'منفی ' : '') + parts.join(' و ');
  }
  window.faWords = faWords;

  function bindMoney(root) {
    (root || document).querySelectorAll('input[data-money]').forEach(function (input) {
      if (input.__moneyBound) return;
      input.__moneyBound = true;
      var sync = function () {
        var next = formatMoney(input.value);
        if (next !== input.value) input.value = next;
        var holder = input.form ? input.form.querySelector('[data-money-words]') : null;
        if (holder) {
          var amount = Number(toEnDigits(input.value.replace(/,/g, ''))) || 0;
          holder.textContent = amount ? (faWords(amount) + ' تومان') : '';
        }
      };
      input.addEventListener('input', sync);
      input.addEventListener('blur', sync);
      sync();
    });
  }
  window.sarafBindMoney = bindMoney;

  /* ------------------------------------------------ Jalali date picker */
  function div(a, b) { return Math.trunc(a / b); }
  function mod(a, b) { return a - Math.trunc(a / b) * b; }
  function jalCal(jy) {
    var breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
    var bl = breaks.length, gy = jy + 621, leapJ = -14, jp = breaks[0], jm, jump, leap, n, i;
    if (jy < jp || jy >= breaks[bl - 1]) throw new Error('year out of range');
    for (i = 1; i < bl; i++) {
      jm = breaks[i]; jump = jm - jp;
      if (jy < jm) break;
      leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
      jp = jm;
    }
    n = jy - jp;
    leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
    if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
    var leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
    var march = 20 + leapJ - leapG;
    if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
    leap = mod(mod(n + 1, 33) - 1, 4);
    if (leap === -1) leap = 4;
    return { leap: leap, gy: gy, march: march };
  }
  function g2d(gy, gm, gd) {
    var d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
    return d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  }
  function d2g(jdn) {
    var j = 4 * jdn + 139361631;
    j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
    var i = div(mod(j, 1461), 4) * 5 + 308;
    var gd = div(mod(i, 153), 5) + 1, gm = mod(div(i, 153), 12) + 1;
    var gy = div(j, 1461) - 100100 + div(8 - gm, 6);
    return { gy: gy, gm: gm, gd: gd };
  }
  function j2d(jy, jm, jd) {
    var r = jalCal(jy);
    return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
  }
  function d2j(jdn) {
    var gy = d2g(jdn).gy, jy = gy - 621, r = jalCal(jy), jdn1f = g2d(gy, 3, r.march), jm, jd, k;
    k = jdn - jdn1f;
    if (k >= 0) {
      if (k <= 185) { jm = 1 + div(k, 31); jd = mod(k, 31) + 1; return { jy: jy, jm: jm, jd: jd }; }
      k -= 186;
    } else {
      jy -= 1; k += 179;
      if (r.leap === 1) k += 1;
    }
    jm = 7 + div(k, 30); jd = mod(k, 30) + 1;
    return { jy: jy, jm: jm, jd: jd };
  }
  function jMonthLen(jy, jm) {
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    return jalCal(jy).leap === 0 ? 30 : 29;
  }
  var J_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
  var J_DAYS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function openPicker(input, pop) {
    var rawValue = toEnDigits(input.value);
    var today = d2j(g2d(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()));
    var pick = rawValue.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    var cur = pick
      ? { jy: Number(pick[1]), jm: Number(pick[2]), jd: Number(pick[3]) }
      : today;
    if (!cur.jy || cur.jy < 1200 || cur.jy > 1600 || cur.jm < 1 || cur.jm > 12 || cur.jd < 1 || cur.jd > 31) cur = today;
    if (pick) input.value = cur.jy + '/' + pad2(cur.jm) + '/' + pad2(cur.jd);
    var view = { jy: cur.jy, jm: cur.jm };

    var maxAge = Number(input.getAttribute('data-jminage')) || 0;
    var jdnMax = j2d(today.jy, today.jm, today.jd);
    var jdnMin = null;
    if (maxAge > 0) {
      var minJy = today.jy - maxAge;
      var minJd = Math.min(today.jd, jMonthLen(minJy, today.jm));
      jdnMin = j2d(minJy, today.jm, minJd);
    }
    function draw() {
      var len = jMonthLen(view.jy, view.jm);
      var firstJdn = j2d(view.jy, view.jm, 1);
      var startDow = mod(firstJdn + 1, 7);
      var cells = [];
      for (var b = 0; b < startDow; b++) cells.push('');
      for (var d = 1; d <= len; d++) cells.push(d);
      var html = '<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.08)">'
        + '<button type="button" class="jp-prev" style="border:0;background:none;font-size:16px;cursor:pointer">›</button>'
        + '<b style="font-size:12.5px">' + J_MONTHS[view.jm - 1] + ' ' + view.jy + '</b>'
        + '<button type="button" class="jp-next" style="border:0;background:none;font-size:16px;cursor:pointer">‹</button>'
        + '</div>';
      html += '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px;padding:6px">';
      J_DAYS.forEach(function (w) { html += '<div style="text-align:center;font-size:10px;opacity:.6">' + w + '</div>'; });
      cells.forEach(function (d) {
        if (!d) { html += '<div></div>'; return; }
        var jdn = j2d(view.jy, view.jm, d);
        var out = jdn > jdnMax || (jdnMin !== null && jdn < jdnMin);
        var on = (d === cur.jd && view.jy === cur.jy && view.jm === cur.jm && !out);
        var style = 'border:0;font:inherit;font-size:11.5px;padding:5px 0;border-radius:8px;';
        if (out) style += 'cursor:not-allowed;opacity:.28;background:transparent';
        else style += 'cursor:pointer;' + (on ? 'background:#2563eb;color:#fff' : 'background:transparent');
        html += '<button type="button"' + (out ? ' disabled' : (' data-jd="' + d + '"')) + ' style="' + style + '">' + d + '</button>';
      });
      html += '</div>';
      pop.innerHTML = html;
      pop.querySelector('.jp-prev').onclick = function () { view.jm--; if (view.jm < 1) { view.jm = 12; view.jy--; } draw(); };
      pop.querySelector('.jp-next').onclick = function () { view.jm++; if (view.jm > 12) { view.jm = 1; view.jy++; } draw(); };
      Array.prototype.forEach.call(pop.querySelectorAll('[data-jd]'), function (btn) {
        btn.onclick = function () {
          var jd = Number(btn.getAttribute('data-jd'));
          input.value = view.jy + '/' + pad2(view.jm) + '/' + pad2(jd);
          input.dispatchEvent(new Event('change', { bubbles: true }));
          pop.style.display = 'none';
        };
      });
    }
    draw();
    pop.style.display = '';
  }

  function bindJDate(root) {
    (root || document).querySelectorAll('input[data-jdate]').forEach(function (input) {
      if (input.__jBound) return;
      input.__jBound = true;
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('readonly', 'readonly');
      var pop = document.createElement('div');
      pop.className = 'jdp-pop';
      pop.style.cssText = 'position:absolute;z-index:9999;display:none;width:230px;background:#fff;color:#111;border:1px solid rgba(0,0,0,.14);border-radius:12px;box-shadow:0 16px 36px rgba(0,0,0,.2)';
      document.body.appendChild(pop);
      function place() {
        var r = input.getBoundingClientRect();
        pop.style.top = (r.bottom + window.scrollY + 4) + 'px';
        pop.style.left = Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 240)) + 'px';
      }
      input.addEventListener('focus', function () { place(); openPicker(input, pop); });
      input.addEventListener('click', function () { place(); openPicker(input, pop); });
      document.addEventListener('click', function (e) {
        if (pop.style.display === 'none') return;
        if (pop.contains(e.target) || e.target === input) return;
        pop.style.display = 'none';
      });
    });
  }
  window.sarafBindJDate = bindJDate;

  /* ------------------------------------------------ notifications */
  function initNotifications() {
    var bells = document.querySelectorAll('a.icon-btn[href="/account/notifications"]');
    if (!bells.length) return;
    var onNotifPage = location.pathname.indexOf('/account/notifications') === 0;
    var lastId = 0;
    try { lastId = Number(localStorage.getItem('saraf-last-notif') || 0) || 0; } catch (e) {}
    var audioCtx = null;

    function beep() {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.05;
        o.connect(g); g.connect(audioCtx.destination); o.start();
        setTimeout(function () { o.stop(); }, 160);
      } catch (e) {}
    }
    function toast(text) {
      var el = document.createElement('div');
      el.className = 'flash info';
      el.style.cssText = 'position:fixed;bottom:80px;left:16px;right:16px;z-index:9999;max-width:420px;margin:0 auto;box-shadow:0 10px 30px rgba(0,0,0,.35);cursor:pointer';
      el.textContent = text;
      el.onclick = function () { location.href = '/account/notifications'; };
      document.body.appendChild(el);
      setTimeout(function () { el.style.opacity = '0'; el.style.transition = '.4s'; }, 6000);
      setTimeout(function () { el.remove(); }, 6600);
    }
    function paint(count) {
      document.querySelectorAll('.icon-btn .dot, .mobile-nav .badge, .dr-link .badge').forEach(function (el) {
        if (count > 0) { el.textContent = String(count).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[Number(d)]; }); el.style.display = ''; }
        else el.style.display = 'none';
      });
    }
    function timeFa(iso) {
      try { return new Date(iso).toLocaleString('fa-IR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
      catch (e) { return ''; }
    }

    var panel = document.createElement('div');
    panel.id = 'notifPanel';
    panel.dir = 'rtl';
    panel.style.cssText = 'position:fixed;top:66px;left:10px;right:10px;max-width:380px;margin:0 auto;z-index:9998;background:#fff;border:1px solid rgba(0,0,0,.12);border-radius:14px;box-shadow:0 18px 40px rgba(0,0,0,.22);display:none;overflow:hidden';
    panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid rgba(0,0,0,.08)">'
      + '<b style="font-size:13px">اعلان‌ها</b><a href="/account/notifications" style="font-size:11.5px">همه اعلان‌ها</a></div>'
      + '<div id="notifList" style="max-height:330px;overflow:auto"></div>';
    document.body.appendChild(panel);

    var open = false;
    function toggle(show) {
      open = show === undefined ? !open : show;
      panel.style.display = open ? '' : 'none';
    }
    bells.forEach(function (b) { b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); toggle(); }); });
    document.addEventListener('click', function (e) {
      if (!open) return;
      if (panel.contains(e.target)) return;
      if (e.target.closest && e.target.closest('a.icon-btn[href="/account/notifications"]')) return;
      toggle(false);
    });

    function render(items) {
      var list = document.getElementById('notifList');
      if (!list) return;
      if (!items || !items.length) {
        list.innerHTML = '<div style="padding:18px;text-align:center;color:#888;font-size:12px">اعلانی ندارید</div>';
        return;
      }
      list.innerHTML = items.map(function (n) {
        return '<a href="/account/notifications" style="display:block;padding:9px 12px;border-bottom:1px solid rgba(0,0,0,.06);text-decoration:none;color:#111">'
          + '<div style="font-size:12.5px;font-weight:700">' + escapeHtml(n.title) + (n.read_at ? '' : ' <span style="color:#e11d48;font-size:10px">جدید</span>') + '</div>'
          + '<div style="font-size:11.5px;opacity:.75;margin-top:2px">' + escapeHtml(String(n.body || '').slice(0, 100)) + '</div>'
          + '<div style="font-size:10px;opacity:.5;margin-top:3px">' + timeFa(n.created_at) + '</div></a>';
      }).join('');
    }

    function poll() {
      fetch('/api/notifications/unread', { headers: { accept: 'application/json' }, cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.ok) return;
          paint(d.count);
          render(d.latest);
          var items = d.latest || [];
          var maxId = items.reduce(function (m, n) { return Math.max(m, Number(n.id) || 0); }, 0);
          if (lastId && maxId > lastId) {
            var fresh = items.filter(function (n) { return Number(n.id) > lastId; });
            if (fresh.length) {
              beep();
              toast(fresh.length === 1 ? fresh[0].title : fresh.length + ' اعلان جدید دارید');
            }
          }
          if (maxId > lastId) {
            lastId = maxId;
            try { localStorage.setItem('saraf-last-notif', String(lastId)); } catch (e) {}
          }
        })
        .catch(function () {});
    }
    poll();
    setInterval(poll, 10000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  }

  function boot() {
    bindMoney(document);
    bindJDate(document);
    if (window.__auth) initNotifications();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();