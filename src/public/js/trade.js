(function () {
  'use strict';
  var T = window.TRADE;
  if (!T) return;

  var side = (new URLSearchParams(location.search).get('side') === 'sell') ? 'sell' : 'buy';
  var type = 'limit';

  function fmt(n, d) { return Number(n || 0).toLocaleString('fa-IR', { maximumFractionDigits: d === undefined ? 0 : d }); }

  // ---------------- chart
  var chartEl = document.getElementById('chart');
  var chart = null;
  var series = null;
  var interval = 900;

  function initChart() {
    if (!window.LightweightCharts || !chartEl) return;
    chart = LightweightCharts.createChart(chartEl, {
      layout: { background: { color: 'transparent' }, textColor: '#8497b5', fontFamily: 'Vazirmatn, sans-serif' },
      grid: { vertLines: { color: '#152136' }, horzLines: { color: '#152136' } },
      rightPriceScale: { borderColor: '#1e2c45' },
      timeScale: { borderColor: '#1e2c45', timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 },
      width: chartEl.clientWidth,
      height: chartEl.clientHeight || 400
    });
    series = chart.addCandlestickSeries({
      upColor: '#12d18e', downColor: '#ff5c6c', borderVisible: false,
      wickUpColor: '#12d18e', wickDownColor: '#ff5c6c'
    });
    function sizeChart() {
      if (chart) chart.applyOptions({ width: chartEl.clientWidth, height: chartEl.clientHeight || 400 });
    }
    sizeChart();
    window.addEventListener('resize', sizeChart);
    setTimeout(sizeChart, 300);
  }

  function loadCandles() {
    fetch('/api/candles/' + T.symbol + '?seconds=' + interval + '&limit=200')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.ok || !series || !data.data.length) return;
        series.setData(data.data);
      })
      .catch(function () {});
  }

  initChart();
  loadCandles();
  setInterval(loadCandles, 60000);

  document.querySelectorAll('#intervalTabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('#intervalTabs button').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      interval = Number(b.getAttribute('data-i'));
      loadCandles();
    });
  });

  // ---------------- order book
  function renderBook(bids, asks) {
    var askEl = document.getElementById('asks');
    var bidEl = document.getElementById('bids');
    var maxQty = 1;
    asks.concat(bids).forEach(function (l) { if (l.q > maxQty) maxQty = l.q; });
    var askRows = asks.slice(0, 10).reverse().map(function (l) {
      var pct = Math.min(100, (l.q / maxQty) * 100);
      return '<div class="book-row ask"><span class="bar" style="width:' + pct + '%"></span>' +
        '<span class="p down">' + fmt(l.p) + '</span><span class="muted">' + fmt(l.q, T.qtyScale) + '</span></div>';
    }).join('');
    var bidRows = bids.slice(0, 10).map(function (l) {
      var pct = Math.min(100, (l.q / maxQty) * 100);
      return '<div class="book-row bid"><span class="bar" style="width:' + pct + '%"></span>' +
        '<span class="p up">' + fmt(l.p) + '</span><span class="muted">' + fmt(l.q, T.qtyScale) + '</span></div>';
    }).join('');
    askEl.innerHTML = askRows || '<div class="empty tiny">—</div>';
    bidEl.innerHTML = bidRows || '<div class="empty tiny">—</div>';
    if (asks.length && bids.length) {
      var mid = (Number(asks[0].p) + Number(bids[0].p)) / 2;
      document.getElementById('midPrice').textContent = fmt(mid);
      document.getElementById('lastPrice').textContent = fmt(mid);
    }
  }

  function renderTrades(list) {
    document.getElementById('lastTrades').innerHTML = list.slice(0, 8).map(function (t) {
      return '<div class="book-row"><span class="' + (t.side === 'buy' ? 'up' : t.side === 'sell' ? 'down' : 'muted') + '">' +
        fmt(t.p) + '</span><span class="muted">' + fmt(t.q, T.qtyScale) + '</span></div>';
    }).join('') || '<div class="empty tiny">معامله‌ای ثبت نشده</div>';
  }

  renderBook(T.initialBookBids, T.initialBookAsks);
  renderTrades(T.initialTrades);

  function poll() {
    fetch('/api/book/' + T.symbol).then(function (r) { return r.json(); }).then(function (d) {
      if (d.ok) {
        renderBook(
          d.bids.map(function (l) { return { p: l.price, q: l.qty, s: l.system }; }),
          d.asks.map(function (l) { return { p: l.price, q: l.qty, s: l.system }; })
        );
      }
    }).catch(function () {});
    fetch('/api/trades/' + T.symbol).then(function (r) { return r.json(); }).then(function (d) {
      if (d.ok) {
        renderTrades(d.data.map(function (t) { return { p: t.price, q: t.qty, side: t.side }; }));
      }
    }).catch(function () {});
  }
  setInterval(poll, 7000);

  // ---------------- order form
  var priceInput = document.getElementById('priceInput');
  var qtyInput = document.getElementById('qtyInput');
  var totalText = document.getElementById('totalText');
  var form = document.getElementById('orderForm');
  var msg = document.getElementById('formMsg');
  var submitBtn = document.getElementById('submitBtn');

  function currentPrice() {
    return type === 'limit' ? (Number(priceInput.value) || 0) : (side === 'buy' ? T.bestAsk : T.bestBid) * 1 || T.lastPrice;
  }

  function updateTotal() {
    var p = currentPrice();
    var q = Number(qtyInput.value) || 0;
    totalText.textContent = fmt(p * q) + ' تومان';
  }

  function setSide(next) {
    side = next;
    document.querySelectorAll('#orderSide button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-side') === side);
    });
    if (submitBtn) {
      submitBtn.className = 'btn btn-block ' + (side === 'buy' ? 'btn-buy' : 'btn-sell');
      submitBtn.textContent = side === 'buy' ? 'ثبت سفارش خرید' : 'ثبت سفارش فروش';
    }
    updateTotal();
  }

  document.querySelectorAll('#orderSide button').forEach(function (b) {
    b.addEventListener('click', function () { setSide(b.getAttribute('data-side')); });
  });
  setSide(side);

  document.querySelectorAll('#orderType button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('#orderType button').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      type = b.getAttribute('data-type');
      document.getElementById('priceGroup').style.display = type === 'limit' ? 'block' : 'none';
      updateTotal();
    });
  });

  document.querySelectorAll('.range-row button').forEach(function (b) {
    b.addEventListener('click', function () {
      var pct = Number(b.getAttribute('data-pct')) / 100;
      var p = currentPrice();
      if (!p) return;
      if (side === 'buy') {
        qtyInput.value = ((T.quoteBal * pct) / p).toFixed(Math.min(8, T.qtyScale));
      } else {
        qtyInput.value = (T.baseBal * pct).toFixed(Math.min(8, T.qtyScale));
      }
      updateTotal();
    });
  });

  if (priceInput) priceInput.addEventListener('input', updateTotal);
  if (qtyInput) qtyInput.addEventListener('input', updateTotal);

  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!submitBtn) return;
      msg.textContent = '';
      submitBtn.disabled = true;
      var payload = {
        market: T.symbol,
        side: side,
        type: type,
        qty: String(qtyInput.value || '0').replace(/,/g, ''),
        price: type === 'limit' ? String(priceInput.value || '0').replace(/,/g, '') : '0'
      };
      window.api('/api/orders', { method: 'POST', body: JSON.stringify(payload) }).then(function (res) {
        submitBtn.disabled = false;
        if (res.ok) {
          msg.textContent = 'سفارش با موفقیت ثبت شد';
          msg.className = 'hint center mt1 up';
          setTimeout(function () { location.reload(); }, 900);
        } else {
          msg.textContent = res.error || 'خطا در ثبت سفارش';
          msg.className = 'hint center mt1 down';
        }
      }).catch(function () {
        submitBtn.disabled = false;
        msg.textContent = 'ارتباط با سرور برقرار نشد';
        msg.className = 'hint center mt1 down';
      });
    });
  }

  document.querySelectorAll('[data-cancel]').forEach(function (b) {
    b.addEventListener('click', function () {
      window.api('/api/orders/' + b.getAttribute('data-cancel'), { method: 'DELETE' }).then(function (res) {
        if (res.ok) location.reload();
        else alert(res.error || 'خطا');
      });
    });
  });

  document.querySelectorAll('.tabs-line a').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      document.querySelectorAll('.tabs-line a').forEach(function (x) { x.classList.remove('active'); });
      a.classList.add('active');
      var tab = a.getAttribute('data-tab');
      document.getElementById('openOrders').style.display = tab === 'open' ? 'block' : 'none';
      document.getElementById('historyOrders').style.display = tab === 'history' ? 'block' : 'none';
    });
  });
})();
