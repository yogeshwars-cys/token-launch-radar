// Token Launch Radar page. Reads window.RADAR (written by main.ts from lib/model.ts) and renders the board,
// a detail drawer per protocol, the "Already trading" scatter and the method note. No network, no libraries.
(function () {
  'use strict';
  var D = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  if (!D || !D.rows) { $('main').innerHTML = '<p class="empty">data.js is missing: run main.ts to write it next to this page.</p>'; return; }
  var S = D.stats, F = S.fit, rows = D.rows;
  var bySlug = {}; rows.forEach(function (r) { bySlug[r.slug] = r; });

  // ---------------------------------------------------------------- formatting
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function usd(x) {
    if (x >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
    if (x >= 1e6) return '$' + (x / 1e6).toFixed(x >= 1e8 ? 0 : 1) + 'M';
    if (x >= 1e3) return '$' + Math.round(x / 1e3) + 'K';
    if (x >= 100) return '$' + Math.round(x);
    if (x >= 0.01) return '$' + x.toFixed(2);
    return x > 0 ? 'under $0.01' : '$0';
  }
  function pct(g) {
    if (g === null) return '<span class="na">n/a</span>';
    var t = (g > 0 ? '+' : '') + (Math.abs(g) >= 100 ? Math.round(g).toLocaleString('en-US') : g.toFixed(1)) + '%';
    return '<span class="' + (g > 0 ? 'pos' : g < 0 ? 'neg' : '') + '">' + t + '</span>';
  }
  function age(d) {
    if (d === null) return '<span class="na">unknown</span>';
    return d < 60 ? d + ' d' : d < 730 ? Math.round(d / 30.44) + ' mo' : (d / 365.25).toFixed(1) + ' y';
  }
  function x2(v) { return '×' + v.toFixed(2); }
  function minutes(m) { return m < 60 ? m + ' min' : (m / 60).toFixed(1).replace(/\.0$/, '') + ' h'; }

  // ---------------------------------------------------------------- the value, recomputed here from the row's own figures
  // base = tvl * exp(a + b log10 tvl); momentum = exp(0.5 c tanh(g / 15)); time = 1 + 0.35 min(days, 1095) / 1095
  function derive(r) {
    var base = r.tvl_usd * Math.exp(F.a + F.b * Math.log10(r.tvl_usd));
    var m = Math.exp(0.5 * r.value.trust * Math.tanh((r.change_7d || 0) / 15));
    var t = r.age_days === null ? 1 : 1 + 0.35 * Math.min(r.age_days, 1095) / 1095;
    return { base: base, m: m, t: t, value: Math.max(1, Math.round(base * m * t)) };
  }
  var mismatches = rows.filter(function (r) { return Math.abs(derive(r).value / r.implied_value_usd - 1) > 0.001; }).length;

  // ---------------------------------------------------------------- header
  var watchCovered = rows.filter(function (r) { return r.watchlist; }).length;
  var flagged = rows.filter(function (r) { return r.outlier || r.link; }).length;
  $('metrics').innerHTML = [
    ['On the board', rows.length, ''],
    ['Watchlist covered', watchCovered, ' / ' + S.watchlist],
    ['High conviction', S.high_conviction, ''],
    ['Flagged', flagged, ''],
    ['Traded reference', S.reference, '']
  ].map(function (m) { return '<div><dt>' + m[0] + '</dt><dd>' + m[1] + '<small>' + m[2] + '</small></dd></div>'; }).join('');
  $('foot').innerHTML = 'Snapshot ' + esc(S.as_of) + ': ' + esc(S.source) + '. ' + S.protocols + ' protocols read. ' +
    'Implied values are this radar’s own claim from the record, not a forecast that a token will launch, and farm plans are educational, not financial advice. ' +
    'Every implied value on this page is recomputed in your browser from TVL, 7-day change and age: ' + (mismatches === 0 ? 'all ' + rows.length + ' match.' : mismatches + ' differ.');

  // ---------------------------------------------------------------- theme
  var root = document.documentElement, themeBtn = $('theme');
  function setTheme(t) { root.setAttribute('data-theme', t); themeBtn.textContent = t === 'dark' ? 'Light' : 'Dark'; try { localStorage.setItem('radar-theme', t); } catch (e) { /* private mode */ } }
  var saved = null; try { saved = localStorage.getItem('radar-theme'); } catch (e) { /* none */ }
  setTheme(saved || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  themeBtn.addEventListener('click', function () { setTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); });

  // ---------------------------------------------------------------- filters
  function options(el, label, values) {
    el.innerHTML = '<option value="">' + label + '</option>' + values.map(function (v) { return '<option value="' + esc(v[0]) + '">' + esc(v[0]) + ' (' + v[1] + ')</option>'; }).join('');
  }
  function tally(fn) {
    var m = {}; rows.forEach(function (r) { [].concat(fn(r)).forEach(function (k) { if (k) m[k] = (m[k] || 0) + 1; }); });
    return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
  }
  options($('cat'), 'All categories', tally(function (r) { return r.category || 'Uncategorised'; }));
  options($('chain'), 'All chains', tally(function (r) { return r.chains; }));
  options($('arch'), 'All archetypes', tally(function (r) { return r.archetype; }));

  var state = { q: '', cat: '', chain: '', arch: '', tvl: 0, wl: false, hc: false, fl: false, sort: 'rank', dir: 1, sel: null, view: 'board' };
  var KEYS = {
    rank: function (r) { return r.rank; }, name: function (r) { return r.name.toLowerCase(); },
    chains: function (r) { return r.chains.length; }, tvl: function (r) { return r.tvl_usd; },
    g7d: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; }, age: function (r) { return r.age_days === null ? -1 : r.age_days; },
    value: function (r) { return r.implied_value_usd; }, arch: function (r) { return r.archetype; }
  };
  function visible() {
    var q = state.q.trim().toLowerCase();
    var out = rows.filter(function (r) {
      if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.arch && r.archetype !== state.arch) return false;
      if (r.tvl_usd < state.tvl) return false;
      if (state.wl && !r.watchlist) return false;
      if (state.hc && !r.high_conviction) return false;
      if (state.fl && !(r.outlier || r.link)) return false;
      return true;
    });
    var key = KEYS[state.sort], dir = state.dir;
    return out.sort(function (a, b) { var x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || a.rank - b.rank; });
  }

  function badges(r) {
    var b = '';
    if (r.high_conviction) b += '<span class="b b-hc">High conviction</span>';
    if (r.outlier) b += '<span class="b b-out">Outlier</span>';
    if (r.link) b += '<span class="b b-link">Linked to ' + esc(r.link.symbol) + '</span>';
    if (r.watchlist) b += '<span class="b">Watchlist</span>';
    return '<div class="badges">' + b + '</div>';
  }

  function renderBoard() {
    var list = visible();
    $('rows').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' aria-current="true"' : '') + '>' +
        '<td class="num rank">' + r.rank + '</td>' +
        '<td><button type="button" class="pname" translate="no">' + esc(r.name) + '</button><span class="pcat">' + esc(r.category || 'Uncategorised') + '</span></td>' +
        '<td class="chains"><b>' + r.chains.length + '</b>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ', …' : '') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + age(r.age_days) + '</td>' +
        '<td class="num val"><b>' + usd(r.implied_value_usd) + '</b><small>' + usd(r.value_low_usd) + ' to ' + usd(r.value_high_usd) + '</small></td>' +
        '<td class="arch">' + esc(r.archetype) + '</td>' +
        '<td>' + badges(r) + '</td></tr>';
    }).join('');
    $('empty').hidden = list.length > 0;
    $('count').innerHTML = 'Showing <b>' + list.length + '</b> of <b>' + rows.length + '</b> protocols that record no token' +
      (list.length ? ', implied value ' + usd(list.reduce(function (s, r) { return s + r.implied_value_usd; }, 0)) + ' in total.' : '.');
    document.querySelectorAll('.board th[data-k]').forEach(function (th) {
      if (th.getAttribute('data-k') === state.sort) th.setAttribute('aria-sort', state.dir > 0 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
  }

  var form = $('filters');
  form.addEventListener('input', function () {
    state.q = $('q').value; state.cat = $('cat').value; state.chain = $('chain').value; state.arch = $('arch').value;
    state.tvl = +$('tvl').value; state.wl = $('wl').checked; state.hc = $('hc').checked; state.fl = $('fl').checked;
    renderBoard(); writeHash();
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); });
  form.addEventListener('reset', function () { setTimeout(function () { form.dispatchEvent(new Event('input')); }, 0); });
  $('empty-reset').addEventListener('click', function () { form.reset(); });

  document.querySelector('.board thead').addEventListener('click', function (e) {
    var th = e.target.closest('th[data-k]'); if (!th) return;
    var k = th.getAttribute('data-k');
    if (state.sort === k) state.dir = -state.dir;
    else { state.sort = k; state.dir = (k === 'rank' || k === 'name' || k === 'arch') ? 1 : -1; }
    renderBoard(); writeHash();
  });
  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]'); if (tr) openDetail(tr.getAttribute('data-slug'), true);
  });

  // ---------------------------------------------------------------- detail drawer
  function bar(fraction, cls) { return '<i class="' + (cls || '') + '" style="left:0;width:' + Math.max(0.5, Math.min(100, fraction * 100)).toFixed(1) + '%"></i>'; }
  function factorBar(v, lo, hi) {
    // a factor on a log scale from lo to hi, drawn from 1 outwards
    var p = function (x) { return (Math.log(x) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * 100; };
    var one = p(1), at = p(v);
    var l = Math.min(one, at), w = Math.max(0.6, Math.abs(at - one));
    return '<div class="bar one" style="--one:' + one.toFixed(1) + '%"><i class="' + (v >= 1 ? 'hi' : 'lo') + '" style="left:' + l.toFixed(1) + '%;width:' + w.toFixed(1) + '%"></i></div>';
  }
  function zBar(z) {
    if (z === null) return '<div class="bar zero"></div>';
    var w = Math.abs(z) / 6 * 50;
    return '<div class="bar zero"><i class="' + (Math.abs(z) > 1 ? (z > 0 ? 'hi' : 'lo') : '') + '" style="left:' + (z >= 0 ? 50 : 50 - w).toFixed(1) + '%;width:' + Math.max(0.6, w).toFixed(1) + '%"></i></div>';
  }

  var lastFocus = null;
  function openDetail(slug, focus) {
    var r = bySlug[slug]; if (!r) return;
    state.sel = slug; lastFocus = focus ? document.activeElement : lastFocus;
    var d = derive(r), dr = $('drawer');
    var zLabels = { tvl: 'TVL (log10)', g7d: '7-day change', age: 'Days tracked', chains: 'Chains' };
    var zRaw = { tvl: usd(r.tvl_usd), g7d: r.change_7d === null ? 'n/a' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%', age: r.age_days === null ? 'n/a' : r.age_days + ' d', chains: String(r.chains.length) };
    var steps = r.farm_steps.map(function (s, i) {
      var cut = s.lastIndexOf(' Cost: ');
      var act = cut > 0 ? s.slice(0, cut) : s;
      return '<li><input type="checkbox" id="st' + i + '"><label for="st' + i + '"><span class="act">' + esc(act) + '</span>' +
        '<span class="meta"><span>Cost <b>' + (r.farm.cost_usd[i] > 0 ? usd(r.farm.cost_usd[i]) : '$0') + '</b></span><span>Time <b>' + minutes(r.farm.minutes[i]) + '</b></span></span></label></li>';
    }).join('');
    var statGate = r.outlier
      ? '<div class="gate warn"><h4>Statistical gate: outlier</h4><p>Its figures score S = ' + r.unusualness.toFixed(2) + ', at or above the ' + S.s_threshold + ' that only 5% of traded protocols reach, so its 7-day move counts at ' + Math.round(r.value.trust * 100) + '% weight.</p></div>'
      : '<div class="gate ok"><h4>Statistical gate: within range</h4><p>S = ' + r.unusualness.toFixed(2) + ' against a threshold of ' + S.s_threshold + ' (the traded protocols’ 95th percentile); its 7-day move counts at ' + Math.round(r.value.trust * 100) + '% weight.</p></div>';
    var nameGate = r.link
      ? '<div class="gate link"><h4>Semantic gate: linked to a traded token (' + esc(r.link.symbol) + ')</h4><p>Its name matches ' + esc(r.link.name) + ' at ' + r.link.sim.toFixed(2) + ', above the ' + S.name_threshold.toFixed(2) + ' that unrelated token names reach by chance. It may be a product of that token rather than a launch of its own.</p></div>'
      : '<div class="gate ok"><h4>Semantic gate: no traded parent found</h4><p>No protocol that records a token has a name within ' + S.name_threshold.toFixed(2) + ' trigram cosine of this one.</p></div>';
    dr.innerHTML =
      '<div class="d-head"><div><h2 id="d-title" tabindex="-1" translate="no">' + esc(r.name) + '</h2><p class="d-meta">Rank ' + r.rank + ' of ' + rows.length + ' · ' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) + '</p></div>' +
      '<button type="button" class="ghost" id="close">Close</button></div>' +
      '<div class="d-value"><div class="big">' + usd(r.implied_value_usd) + '</div><span>range ' + usd(r.value_low_usd) + ' to ' + usd(r.value_high_usd) + '</span><span>' + esc(r.archetype) + '</span></div>' +
      badges(r) +
      '<section class="d-sec"><h3>How the value is built</h3><div class="bars">' +
        '<span class="lab">Curve value<small>' + usd(r.tvl_usd) + ' TVL × ' + r.value.multiple.toFixed(3) + '</small></span><div class="bar">' + bar(d.base / (d.base * Math.max(1, d.m) * d.t)) + '</div><span class="v">' + usd(d.base) + '</span>' +
        '<span class="lab">Momentum<small>7-day ' + zRaw.g7d + ', trust ' + r.value.trust.toFixed(2) + '</small></span>' + factorBar(d.m, 0.6, 1.66) + '<span class="v">' + x2(d.m) + '</span>' +
        '<span class="lab">Time with no token<small>' + (r.age_days === null ? 'age unknown' : r.age_days + ' days, cap 1,095') + '</small></span>' + factorBar(d.t, 0.6, 1.66) + '<span class="v">' + x2(d.t) + '</span>' +
        '<span class="lab"><b>Implied value</b></span><div class="bar">' + bar(d.value / (d.base * Math.max(1, d.m) * d.t), 'hi') + '</div><span class="v"><b>' + usd(r.implied_value_usd) + '</b></span>' +
      '</div><p class="verify">Recomputed here from this row’s TVL, 7-day change and age: <b>' + usd(d.value) + '</b>' + (Math.abs(d.value / r.implied_value_usd - 1) <= 0.001 ? ', the same as the board.' : ', which differs from the board.') + '</p></section>' +
      '<section class="d-sec"><h3>Where it sits in its category</h3><p>Robust z-scores (median and MAD) against its category where it has 8 or more values, otherwise against all protocols; clipped at ±6.</p><div class="bars">' +
        ['tvl', 'g7d', 'age', 'chains'].map(function (k) { return '<span class="lab">' + zLabels[k] + '<small>' + zRaw[k] + ' vs ' + esc(r.scale_from[k]) + '</small></span>' + zBar(r.z[k]) + '<span class="v">' + (r.z[k] === null ? 'n/a' : (r.z[k] > 0 ? '+' : '') + r.z[k].toFixed(2)) + '</span>'; }).join('') +
      '</div></section>' +
      '<section class="d-sec"><h3>The two gates</h3><div class="gates">' + statGate + nameGate + '</div></section>' +
      '<section class="d-sec"><h3>High conviction</h3>' + (r.high_conviction
        ? '<p><b>Yes.</b> TVL at or above the floor, a non-negative week, no flag and at least six months tracked all agree.</p>'
        : '<p>Not high conviction. Missing:</p><ul class="conv">' + r.conviction_misses.map(function (m) { return '<li class="b">' + esc(m) + '</li>'; }).join('') + '</ul>') + '</section>' +
      '<section class="d-sec"><h3>Looks like</h3><p>Traded protocols with the nearest deviation code (Hamming distance, then TVL). They explain the shape; they do not move the value.</p>' +
        '<table class="like"><thead><tr><th>Protocol</th><th>Token</th><th class="num">Bits apart</th><th class="num">mcap / TVL</th></tr></thead><tbody>' +
        r.lookalikes.map(function (l) { return '<tr><td>' + esc(l.name) + '</td><td class="mono">' + esc(l.symbol) + '</td><td class="num">' + l.distance + '</td><td class="num">' + x2(l.multiple) + '</td></tr>'; }).join('') +
        '</tbody></table></section>' +
      '<section class="d-sec"><h3>Farm plan: ' + esc(r.regime) + ' regime</h3>' +
        '<dl class="totals"><div><dt>Gas budget</dt><dd>' + usd(r.farm_cost_usd) + '</dd></div><div><dt>Hands-on</dt><dd>' + r.farm_hours + ' h</dd></div><div><dt>Hold</dt><dd>' + r.farm_weeks + ' wk' + (r.farm_wait_weeks ? ' +' + r.farm_wait_weeks : '') + '</dd></div><div><dt>Position</dt><dd>' + usd(r.farm_position_usd) + '</dd></div></dl>' +
        '<ol class="plan">' + steps + '</ol><p class="est">Gas figures are estimates: ' + esc(r.farm_tx_cost) + ' a transaction on ' + esc(r.farm_chain) + ', the cheapest chain it lists. Capital is not a cost but is at risk.</p></section>';
    dr.hidden = false; $('scrim').hidden = false;
    $('close').addEventListener('click', closeDetail);
    if (focus) $('d-title').focus();
    renderBoard(); writeHash();
  }
  function closeDetail() {
    var was = state.sel;
    state.sel = null; $('drawer').hidden = true; $('scrim').hidden = true; renderBoard(); writeHash();
    // the board re-renders, so return focus to the same row's fresh button
    var back = document.querySelector('#rows tr[data-slug="' + was + '"] .pname') || (document.contains(lastFocus) ? lastFocus : null);
    if (back) back.focus();
  }
  $('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) {
    if (!state.sel) return;
    if (e.key === 'Escape') { closeDetail(); return; }
    if (e.key !== 'Tab') return; // keep focus inside the open dialog
    var f = $('drawer').querySelectorAll('button, input, [tabindex="-1"]'), first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !$('drawer').contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  });

  // ---------------------------------------------------------------- tabs
  var tabs = ['board', 'trading', 'method'];
  function show(view) {
    state.view = view;
    tabs.forEach(function (t) {
      var on = t === view;
      $('tab-' + t).setAttribute('aria-selected', on); $('tab-' + t).tabIndex = on ? 0 : -1; $('view-' + t).hidden = !on;
    });
    if (view === 'trading') drawScatter();
    writeHash();
  }
  document.querySelector('.tabs').addEventListener('click', function (e) { var b = e.target.closest('[role=tab]'); if (b) show(b.id.slice(4)); });
  document.querySelector('.tabs').addEventListener('keydown', function (e) {
    var i = tabs.indexOf(state.view);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { var n = tabs[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3]; show(n); $('tab-' + n).focus(); }
  });

  // ---------------------------------------------------------------- "Already trading" scatter
  var drawn = false;
  function drawScatter() {
    if (drawn) return; drawn = true;
    var W = 880, H = 540, L = 64, R = 20, T = 20, B = 52, svg = $('scatter');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var tr = D.traded, lx = function (v) { return Math.log10(v); };
    var xs = tr.map(function (t) { return lx(t.tvl_usd); }), ys = tr.map(function (t) { return lx(t.mcap_usd / t.tvl_usd); });
    var x0 = 6.5, x1 = Math.ceil(Math.max.apply(null, xs.concat(rows.map(function (r) { return lx(r.tvl_usd); })))), y0 = Math.floor(Math.min.apply(null, ys)), y1 = Math.ceil(Math.max.apply(null, ys));
    var px = function (x) { return L + (x - x0) / (x1 - x0) * (W - L - R); }, py = function (y) { return T + (y1 - y) / (y1 - y0) * (H - T - B); };
    var g = '<g class="grid">', ax = '<g class="ax">';
    for (var x = Math.ceil(x0); x <= x1; x++) { g += '<line x1="' + px(x) + '" x2="' + px(x) + '" y1="' + T + '" y2="' + (H - B) + '"/>'; ax += '<text x="' + px(x) + '" y="' + (H - B + 16) + '" text-anchor="' + (x === x1 ? 'end' : 'middle') + '">$' + ['10M', '100M', '1B', '10B', '100B', '1T'][x - 7] + '</text>'; }
    for (var y = y0; y <= y1; y++) { g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + py(y) + '" y2="' + py(y) + '"/>'; ax += '<text x="' + (L - 8) + '" y="' + (py(y) + 4) + '" text-anchor="end">×' + (y < 0 ? Math.pow(10, y).toFixed(-y) : Math.pow(10, y)) + '</text>'; }
    ax += '<text class="t" x="' + ((L + W - R) / 2) + '" y="' + (H - 10) + '" text-anchor="middle">TVL (log scale)</text><text class="t" transform="translate(16 ' + ((T + H - B) / 2) + ') rotate(-90)" text-anchor="middle">Market cap / TVL (log scale)</text></g>';
    var curve = function (off) { var p = ''; for (var x = x0; x <= x1 + 1e-9; x += 0.1) { var yy = (F.a + F.b * x + off) / Math.LN10; p += (p ? 'L' : 'M') + px(x).toFixed(1) + ' ' + py(yy).toFixed(1); } return p; };
    var pts = tr.map(function (t, i) { return '<circle class="pt" cx="' + px(xs[i]).toFixed(1) + '" cy="' + py(ys[i]).toFixed(1) + '" r="4"><title>' + esc(t.name) + ' (' + esc(t.symbol) + '): TVL ' + usd(t.tvl_usd) + ', mcap ' + usd(t.mcap_usd) + ', ×' + (t.mcap_usd / t.tvl_usd).toFixed(2) + '</title></circle>'; }).join('');
    var cands = rows.map(function (r) { var yv = lx(r.implied_value_usd / r.tvl_usd); return yv < y0 || yv > y1 ? '' : '<circle class="cand" cx="' + px(lx(r.tvl_usd)).toFixed(1) + '" cy="' + py(yv).toFixed(1) + '" r="2.5"><title>' + esc(r.name) + ' (records no token): implied ' + usd(r.implied_value_usd) + '</title></circle>'; }).join('');
    var key = '<g class="key" transform="translate(' + (W - R - 250) + ' ' + (T + 10) + ')"><circle class="pt" cx="6" cy="0" r="4"/><text x="16" y="4">Traded token (' + tr.length + ')</text>' +
      '<circle class="cand" cx="6" cy="20" r="3"/><text x="16" y="24">Board protocol at its implied value</text><path class="fit" d="M0 40 H14"/><text x="18" y="44">Fitted curve</text><path class="band" d="M0 60 H14"/><text x="18" y="64">25th to 75th percentile of residuals</text></g>';
    svg.insertAdjacentHTML('beforeend', g + '</g>' + ax + '<path class="band" d="' + curve(Math.log(S.fit.low)) + '"/><path class="band" d="' + curve(Math.log(S.fit.high)) + '"/>' + cands + pts + '<path class="fit" d="' + curve(0) + '"/>' + key);
    $('scatter-cap').textContent = 'Each amber point is a protocol whose token trades (mcap above 0). The line is the least-squares fit used for every value on the board; mint rings are the board’s protocols placed at their implied value.';
  }
  $('trading-notes').innerHTML =
    '<h2>Already trading</h2><p>These ' + S.reference + ' protocols record a token with a market cap. They never appear on the board: they are the reference that every curve and threshold is calibrated on.</p>' +
    '<dl class="kv"><dt>Curve</dt><dd>ln(mcap/TVL) = ' + F.a.toFixed(3) + ' ' + (F.b < 0 ? '− ' : '+ ') + Math.abs(F.b).toFixed(3) + ' log10 TVL</dd><dt>Fitted on</dt><dd>n = ' + F.n + '</dd><dt>Residual SD</dt><dd>' + F.sd.toFixed(2) + ' (ln units)</dd>' +
    '<dt>Value range</dt><dd>' + x2(F.low) + ' to ' + x2(F.high) + '</dd><dt>Outlier threshold</dt><dd>S ≥ ' + S.s_threshold + '</dd><dt>Name-link threshold</dt><dd>cos ≥ ' + S.name_threshold.toFixed(2) + '</dd></dl>' +
    '<p>The <b>statistical gate</b> flags a board protocol when its mean squared robust z-score reaches the level only 5% of traded protocols reach: ' + S.outliers + ' flagged. The <b>semantic gate</b> links a protocol to a traded token when its name is closer to that token’s protocol than 95% of unrelated token names get by chance, compared across all ' + S.tokened + ' protocols that record a token: ' + S.links + ' linked.</p>' +
    '<p>Bigger pools carry a smaller multiple: the slope is negative because much of a large TVL is pass-through deposits.</p>';

  // ---------------------------------------------------------------- method note
  $('method').innerHTML = [
    ['Scope', 'The board holds every protocol that records no token (no CoinGecko id and no symbol), with the watchlist’s exclusions applied but not its ' + usd(S.floor_usd) + ' floor: no CEX, liquid staking or restaking, restaked BTC or bridge categories, no versioned names, no wrapped, staked or staking products and no names that begin with an exchange. That gives <b>' + S.rule_rows + '</b> rows, all ' + S.watchlist + ' watchlist protocols included' + (S.added_from_watchlist.length ? ' (' + S.added_from_watchlist.length + ' added from the list)' : ', none added by hand') + '. Only this step adds or removes rows. “Records no token” is the record, not a claim that none exists.'],
    ['Geometry', 'Four features: log10 TVL, 7-day change, days tracked and number of chains. Each is scaled by its category’s median and MAD × 1.4826 when the category has 8 or more values (' + S.geometry_categories + ' categories do), otherwise by all ' + S.protocols + ' protocols. When over half the values tie, as with one-chain protocols, the MAD is zero and the standard deviation stands in. Every z is clipped to ±6, because one week reads +4,448%.'],
    ['Statistical gate', 'S is the mean of z² over the features the record carries. The threshold is the 95th percentile of S over the traded protocols, ' + S.s_threshold + ', a 5% false-alarm budget set by data. ' + S.outliers + ' board protocols reach it. Trust in the 7-day move is c = 1 / (1 + max(0, S − 1)), so an unusual week counts for less.'],
    ['Semantic gate', 'Names are compared by character-trigram cosine after dropping generic words (finance, protocol, capital, network, labs, dao, money, fi, market, the). The threshold, ' + S.name_threshold.toFixed(2) + ', is the 95th percentile of each tokened protocol’s best match with a protocol of a different token. ' + S.links + ' board protocols reach it and are shown as linked to that ticker. This catches products of a traded token that the record misses.'],
    ['Deviation code', 'Each protocol gets 8 bits: per feature, one for the sign of z and one for |z| above 1. Common codes are named in words (large and steady, small and surging, and so on) and the nearest traded codes are shown as look-alikes. Measured by leave-one-out on the traded set, adjusting the value by look-alikes gives a median log error of <b>' + S.loo.lookalike + '</b> against <b>' + S.loo.curve + '</b> for the curve alone, so they explain and never price.'],
    ['Value', 'An ordinary least-squares fit of ln(mcap/TVL) on log10 TVL over the ' + F.n + ' traded protocols gives a = ' + F.a.toFixed(3) + ', b = ' + F.b.toFixed(3) + ', residual SD ' + F.sd.toFixed(2) + '. Base value is TVL × exp(a + b log10 TVL). Two bounded, multiplicative corrections follow: momentum exp(0.5 c tanh(g / 15)) between ×0.61 and ×1.65, and time with no token 1 + 0.35 min(days, 1,095) / 1,095, up to +35% (' + S.age_unknown + ' rows have no age and get ×1). The range shown is the 25th to 75th percentile of the curve’s residuals, ' + x2(F.low) + ' to ' + x2(F.high) + '. Category offsets were tested and left out: shrunk offsets score <b>' + S.loo.category + '</b> against <b>' + S.loo.curve + '</b> by leave-one-out. No protocol name appears anywhere in the model.'],
    ['Governance', 'Recorded figures (TVL, 7-day change, age) alone move a value. Inferred signals (the outlier flag, the name link, the archetype and the look-alikes) only add friction: a badge, a sentence in the detail view, an extra first step in the farm plan, and exclusion from high conviction. High conviction needs all of: TVL at or above the floor, a non-negative week, no flag, and a known age of at least six months. ' + S.high_conviction + ' rows qualify.'],
    ['Farm plans', 'The plan’s shape follows the regime: surging (7-day z above 1) enters small and reviews weekly; shrinking (below −1) waits two weeks of stable TVL and sets an exit trigger; steady follows the standard plan. The category picks the action, the cheapest listed chain sets the gas estimate, and the time tracked sets the hold (12 weeks under 6 months, 8 under 18 months, 6 beyond). The gas budget is computed from transactions × cost, never typed in.'],
    ['Ranking', 'Rows sort by implied value, ties by TVL then slug, so ranks run 1 to ' + rows.length + ' and values never rise down the board. The lowest-ranked watchlist protocol sits at rank ' + S.lowest_watch_rank + ': the protocols ranked between the watchlist entries are the smaller ones the floor leaves out.']
  ].map(function (p) { return '<section><h2>' + p[0] + '</h2><p>' + p[1] + '</p></section>'; }).join('');

  // ---------------------------------------------------------------- deep links: #view=board&hc=1&p=slug&sort=value
  function writeHash() {
    var p = [];
    if (state.view !== 'board') p.push('view=' + state.view);
    ['wl', 'hc', 'fl'].forEach(function (k) { if (state[k]) p.push(k + '=1'); });
    ['q', 'cat', 'chain', 'arch'].forEach(function (k) { if (state[k]) p.push(k + '=' + encodeURIComponent(state[k])); });
    if (state.tvl) p.push('tvl=' + state.tvl);
    if (state.sort !== 'rank' || state.dir !== 1) p.push('sort=' + state.sort + (state.dir < 0 ? '-' : ''));
    if (state.sel) p.push('p=' + encodeURIComponent(state.sel));
    var h = p.length ? '#' + p.join('&') : ' ';
    if (location.hash !== h) history.replaceState(null, '', h === ' ' ? location.pathname + location.search : h);
  }
  function readHash() {
    var h = {}; location.hash.slice(1).split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) h[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    $('wl').checked = h.wl === '1'; $('hc').checked = h.hc === '1'; $('fl').checked = h.fl === '1';
    $('q').value = h.q || ''; $('cat').value = h.cat || ''; $('chain').value = h.chain || ''; $('arch').value = h.arch || ''; $('tvl').value = h.tvl || '0';
    if (h.sort) { state.sort = h.sort.replace('-', ''); state.dir = /-$/.test(h.sort) ? -1 : 1; if (!KEYS[state.sort]) { state.sort = 'rank'; state.dir = 1; } }
    form.dispatchEvent(new Event('input'));
    show(tabs.indexOf(h.view) >= 0 ? h.view : 'board');
    if (h.p && bySlug[h.p]) openDetail(h.p, false);
  }
  readHash();
  $('main').removeAttribute('aria-busy');
})();
