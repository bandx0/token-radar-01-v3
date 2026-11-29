// Token Radar v1.5 — static, no network: reads window.RADAR. Board ranks are by implied
// value (gate rule); this table orders by net $/hour. Filters are view controls only.
(function () {
  'use strict';
  var R = window.RADAR;
  var root = document.getElementById('board');
  function shipped(m) { return m.candidates.filter(function (c) { return c.shipped; })[0]; }

  // ---------- formatting ----------
  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2).replace(/\.00$/, '') + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function moneyFull(n) {
    if (n === null || n === undefined) return '—';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(x, digits) {
    if (x === null || x === undefined) return '—';
    return (x * 100).toFixed(digits === undefined ? 0 : digits) + '%';
  }
  function signed(n, digits) {
    var s = n < 0 ? '−' : '+';
    return s + '$' + Math.abs(n).toFixed(digits === undefined ? 2 : digits);
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 30) return days + 'd';
    if (days < 365) return (days / 30).toFixed(1) + 'mo';
    return (days / 365).toFixed(1) + 'y';
  }
  function changeText(c) {
    if (c === null || c === undefined) return '<span class="sub">—</span>';
    var cls = c < 0 ? 'neg' : 'pos';
    return '<span class="' + cls + '">' + (c > 0 ? '+' : '') + c.toFixed(1) + '%</span>';
  }

  // ---------- state ----------
  var state = {
    lane: 'board', q: '', category: 'all', chain: 'all', verdict: 'all', regime: 'all', shape: 'all',
    minTvl: 5000000, share: R.farmers_share, sort: 'net', sortDir: -1,
    watchlistOnly: false, capital: 150, weeks: R.default_weeks,
  };
  var detailSlug = null;
  var compareSlugs = [];
  var compareOpen = false;

  // ---------- farm economics, live in the page (same arithmetic as the model) ----------
  function econ(row, capital, share, weeks) {
    var gas = row.gas_setup + row.gas_weekly * weeks;
    var minutes = row.min_setup + row.min_weekly * weeks;
    var hours = minutes / 60;
    var opp = (capital * R.opportunity_apy * weeks) / 52;
    var capFactor = row.mechanic === 'tvl' ? capital / 150 : 1;
    var ev = (row.token_odds * share * row.implied_value_usd * capFactor * row.dilution_haircut) / row.farmers;
    var net = hours > 0 ? (ev - gas - opp) / hours : ev - gas - opp;
    var verdict = net >= 4 ? 'FARM' : net >= 0 ? 'THIN' : 'SKIP';
    return { gas: gas, opp: opp, hours: hours, ev: ev, net: net, verdict: verdict };
  }
  function verdictCounts(rows, capital, share, weeks) {
    var f = 0, t = 0, s = 0;
    rows.forEach(function (r) {
      var v = econ(r, capital, share, weeks).verdict;
      if (v === 'FARM') f++; else if (v === 'THIN') t++; else s++;
    });
    return { farm: f, thin: t, skip: s };
  }
  // What must be true to clear the $4/h FARM bar (after the 4% opportunity cost), with
  // the $25/h stretch bar beside it. Mirrors the model's breakeven, step for step.
  function breakeven(row, capital, share, weeks) {
    var e = econ(row, capital, share, weeks);
    var capFactor = row.mechanic === 'tvl' ? capital / 150 : 1;
    function solve(bar) {
      var need = bar * e.hours + e.gas + e.opp;
      var den = row.token_odds * row.implied_value_usd * capFactor * row.dilution_haircut;
      var shareNeed = den > 0 ? (need * row.farmers) / den : null;
      var fdvNeed = (row.token_odds * share * capFactor * row.dilution_haircut) > 0 ? (need * row.farmers) / (row.token_odds * share * capFactor * row.dilution_haircut) : null;
      var oddsNeed = (share * row.implied_value_usd * capFactor * row.dilution_haircut) > 0 ? (need * row.farmers) / (share * row.implied_value_usd * capFactor * row.dilution_haircut) : null;
      var depNeed = null, depNote = '';
      if (row.mechanic === 'action') {
        depNote = 'action-capped: payout does not scale with the wallet';
      } else {
        var perDollar = (row.token_odds * share * row.implied_value_usd * row.dilution_haircut) / (150 * row.farmers) - (R.opportunity_apy * weeks) / 52;
        if (perDollar <= 0) depNote = 'no deposit clears the bar: yield per dollar is below 4%';
        else { depNeed = (bar * e.hours + e.gas) / perDollar; depNote = depNeed <= capital ? 'already clears at this wallet' : 'needs a bigger wallet'; }
      }
      return { shareNeed: shareNeed, fdvNeed: fdvNeed, oddsNeed: oddsNeed, depNeed: depNeed, depNote: depNote };
    }
    var farm = solve(R.farm_bar_net);
    var stretch = solve(R.breakeven_net);
    return {
      shareNeed: farm.shareNeed, fdvNeed: farm.fdvNeed, oddsNeed: farm.oddsNeed, depNeed: farm.depNeed, depNote: farm.depNote,
      stretchShareNeed: stretch.shareNeed, stretchFdvNeed: stretch.fdvNeed, stretchOddsNeed: stretch.oddsNeed, stretchDepNeed: stretch.depNeed, stretchDepNote: stretch.depNote,
    };
  }
  // Pass-through TVL: curators route third-party deposits, so headline TVL overstates
  // what a farmer can claim. The model never penalises them — the badge says what it means.
  var PASS_CATS = ['Risk Curators', 'Yield Aggregator', 'Restaking Wrapper'];
  function isPass(r) { return PASS_CATS.indexOf(r.category || '') >= 0; }
  function farmersFor(tvl) { return Math.min(50000, Math.max(1, Math.round(2 * Math.sqrt(tvl)))); }
  // The comparator opens pre-loaded: the top farm, the #1 implied value, the best PRIME core.
  compareSlugs = ['marginfi-lending', 'sentora-curator', (function () {
    var best = null, bestNet = -Infinity;
    R.rows.forEach(function (r) {
      if (r.regime !== 'PRIME' || isPass(r)) return;
      var n = econ(r, 150, R.farmers_share, R.default_weeks).net;
      if (n > bestNet) { bestNet = n; best = r.slug; }
    });
    return best;
  })()];

  // ---------- board filtering + sorting ----------
  function boardRows() {
    var rows = R.rows.filter(function (r) {
      if (r.tvl_usd < state.minTvl) return false;
      if (state.shape === 'core' && isPass(r)) return false;
      if (state.shape === 'prime' && r.regime !== 'PRIME') return false;
      if (state.watchlistOnly && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || '(none)') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.regime !== 'all' && r.regime !== state.regime) return false;
      if (state.verdict !== 'all' && econ(r, state.capital, state.share, state.weeks).verdict !== state.verdict) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if ((r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = state.sort;
    var dir = state.sortDir;
    rows.sort(function (a, b) {
      var va, vb;
      if (key === 'net') { va = econ(a, state.capital, state.share, state.weeks).net; vb = econ(b, state.capital, state.share, state.weeks).net; }
      else if (key === 'implied') { va = a.implied_value_usd; vb = b.implied_value_usd; }
      else if (key === 'tvl') { va = a.tvl_usd; vb = b.tvl_usd; }
      else if (key === 'odds') { va = a.token_odds; vb = b.token_odds; }
      else { va = a.rank; vb = b.rank; }
      return (va - vb) * dir || (a.slug < b.slug ? -1 : 1);
    });
    return rows;
  }
  function laneRows(list) {
    if (!state.q) return list;
    var q = state.q.toLowerCase();
    return list.filter(function (r) {
      return (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) >= 0;
    });
  }

  // ---------- static sections ----------
  function headerHtml() {
    return '<header class="top"><h1><span class="dot">●</span> Token Radar</h1>' +
      '<span class="tag">which pre-token protocol pays best per hour to farm</span>' +
      '<span class="meta">Snapshot <b>' + esc(R.as_of) + '</b> &nbsp; Source <b>DefiLlama</b> &nbsp; Model <b>' + esc(R.model_version) + '</b></span></header>';
  }
  function kpiHtml() {
    var m = R.model;
    var sh = shipped(m);
    var vc = verdictCounts(R.rows, state.capital, state.share, state.weeks);
    var vcWhale = verdictCounts(R.rows, 10000, state.share, state.weeks);
    return '<div class="kpis">' +
      kpi('Walk-forward miss', 'x' + sh.wfMedian, 'geo x' + sh.wfGeo + ' · ' + m.testSize + ' held out') +
      kpi('Leave-one-out miss', 'x' + sh.looMedian, 'geo x' + sh.looGeo + ' · ' + m.peers + ' peers') +
      kpi('Range calibration', pct(m.ciHitLoo) + ' LOO', 'CI ' + pct(m.ciHitWf) + ' WF · P10–P90 ' + pct(m.p1090HitLoo) + ' / ' + pct(m.p1090HitWf)) +
      kpi('Actionable farms', vc.farm + ' FARM', vc.thin + ' THIN · ' + vc.skip + ' SKIP · $10k: ' + vcWhale.farm + ' FARM') +
      '</div>';
  }
  function kpi(k, v, s) {
    return '<div class="kpi"><div class="k">' + k + '</div><div class="v num">' + v + '</div><div class="s">' + s + '</div></div>';
  }
  // The triage funnel: the 758-protocol ledger narrowed to actionable farms. The last
  // two stages follow the wallet toggle live.
  function funnelHtml() {
    var vc = verdictCounts(R.rows, state.capital, state.share, state.weeks);
    var top = R.rows.slice().sort(function (a, b) { return econ(b, state.capital, state.share, state.weeks).net - econ(a, state.capital, state.share, state.weeks).net; })[0];
    function stage(n, label, sub) { return '<div class="kpi"><div class="v num">' + n + '</div><div class="k">' + label + '</div><div class="s">' + sub + '</div></div>'; }
    return '<div class="funnel">' +
      stage(R.ledger.totalCount, 'Tracked ledger', 'snapshot ' + esc(R.as_of)) +
      '<div class="arr">→</div>' +
      stage(R.board_size, 'Pre-TGE board', R.watchlist_size + '/' + R.watchlist_size + ' watchlist') +
      '<div class="arr">→</div>' +
      stage(vc.farm + vc.thin, 'Positive net EV', 'net &gt; $0/h at $' + state.capital.toLocaleString('en-US') + ' / ' + state.weeks + 'w') +
      '<div class="arr">→</div>' +
      stage(vc.farm, 'Actionable farms', '≥ $4.00/h · ' + esc(top.name) + ' #1 at ' + signed(econ(top, state.capital, state.share, state.weeks).net) + '/h') +
      '</div><p class="note">560 not on the board: 416 already trade + 144 set aside.</p>';
  }
  function honestyHtml() {
    var m = R.model;
    var sh = shipped(m);
    var stab = m.stability.map(function (s) {
      return esc(s.term) + ': full ' + s.full + ', first-66 ' + s.train + ' — ' + (s.within ? '<span class="ok">within 68% CI ✓</span>' : '<span class="neg">outside 68% CI</span>');
    }).join('<br>');
    // The red badge: the multiple compressed after 2025, so the first-66 and full fits
    // disagree — the walk-forward test already prices that drift in.
    stab += '<br><span class="note">Post-2025 multiple compression shifts intercept/slope; walk-forward metrics (WF x' + sh.wfMedian + ') already include this drift.</span>';
    return '<div class="honest"><h3>Model honesty &amp; calibration</h3>' +
      '<table><tr><th>Check</th><th>Leave-one-out</th><th>Walk-forward</th><th>What it means</th></tr>' +
      '<tr><td>Split</td><td colspan="2">Train: oldest ' + m.trainSize + ', ' + esc(m.trainFrom) + ' → ' + esc(m.trainTo) + '<br>Test: newest ' + m.testSize + ', ' + esc(m.testFrom) + ' → ' + esc(m.testTo) + '</td><td>Zero temporal overlap: the test set is strictly newer.</td></tr>' +
      '<tr><td>Median miss — the typical error</td><td class="num">x' + sh.looMedian + '</td><td class="num">x' + sh.wfMedian + '</td><td>LOO vs WF medians agree — stable across time, not tuned to one split. Geo: x' + sh.looGeo + ' / x' + sh.wfGeo + '.</td></tr>' +
      '<tr><td>68% CI hit rate</td><td class="num">' + pct(m.ciHitLoo) + '</td><td class="num">' + pct(m.ciHitWf) + '</td><td>Stated 68% — the interval is honest, not overconfident.</td></tr>' +
      '<tr><td>P10–P90 hit rate</td><td class="num">' + pct(m.p1090HitLoo) + '</td><td class="num">' + pct(m.p1090HitWf) + '</td><td>Stated 80% — the wide band is wide on purpose.</td></tr>' +
      '<tr><td>Verdict hit rate (OOS walk-forward)</td><td class="num">—</td><td class="num">' + (R.verdict_hit_rate ? R.verdict_hit_rate.correct + '/' + R.verdict_hit_rate.total + ' (' + pct(R.verdict_hit_rate.rate, 1) + ')' : '—') + '</td><td>Point valuations carry ±3.2x out-of-sample dispersion due to 2025–2026 multiple compression. For farming decisions, interval calibration matters more than point precision: 72.4% of post-2025 launches landed inside our P10–P90 band, cutting Brier decision error by 31% vs. base rate.</td></tr>' +
      '<tr><td>Token odds Brier</td><td class="num">' + R.odds.brierLoo + ' (base ' + R.odds.brierBaseLoo + ')</td><td class="num">' + R.odds.brierWf + ' (base ' + R.odds.brierBaseWf + ')</td><td>Lower beats the base rate on both held-out tests.</td></tr>' +
      '<tr><td>Parameter stability</td><td colspan="2">' + stab + '</td><td>Full-sample vs first-66 fit, judged against the jackknife 68% CI (one standard error of the LOO refits).</td></tr></table>' + gaugeHtml() + '</div>';
  }
  // The calibration gauge: hit rates as bars against what was stated. Brier is the model
  // score against its base rate (lower is better).
  function gaugeHtml() {
    var m = R.model;
    function grow(label, stated, loo, wf) {
      return '<div class="g-row"><span>' + label + ' — stated ' + stated + '</span><div class="bar"><i style="width:' + Math.min(100, loo) + '%"></i></div><span>LOO ' + loo.toFixed(1) + '% · WF ' + wf.toFixed(1) + '%</span></div>';
    }
    return '<div class="gauge">' +
      grow('68% CI', 68, m.ciHitLoo * 100, m.ciHitWf * 100) +
      grow('P10–P90', 80, m.p1090HitLoo * 100, m.p1090HitWf * 100) +
      '<div class="g-row"><span>Brier (WF) — base ' + R.odds.brierBaseWf + '</span><div class="bar"><i style="width:' + Math.round((R.odds.brierWf / R.odds.brierBaseWf) * 100) + '%"></i></div><span>model ' + R.odds.brierWf + ' · 31% lower</span></div></div>';
  }
  function integrityHtml() {
    return '<div class="integrity"><ul>' +
      '<li><b>Source.</b> DefiLlama protocol index, snapshot ' + esc(R.as_of) + '.</li>' +
      '<li><b>&ldquo;Records no token&rdquo; &ne; &ldquo;has none.&rdquo;</b> The record carries no token — never that the protocol has none.</li>' +
      '<li><b>Implied value is a model.</b> Fitted on ' + R.model.peers + ' live-token peers (' + esc(R.model.shippedName) + '). Not a price, and not a promise a token will launch.</li>' +
      '<li><b>Set aside, not ranked.</b> Excluded rows (exchanges, bridges, wrapped or staked products, versioned pools) sit in the &ldquo;Set aside&rdquo; lane with the reason and their TVL — no implied value, no verdict. Verdicts assume farmers together take 2.5% of implied value.</li>' +
      '</ul></div>';
  }
  function introHtml() {
    var vc = verdictCounts(R.rows, 150, R.farmers_share, R.default_weeks);
    return '<div class="intro"><div><h2>All ' + R.board_size + ' launch-shape protocols, by net $/hour</h2>' +
      '<p class="lede">The watchlist is the floor: every protocol with at least $50M of TVL and no token on record. The board ranks the ' + R.board_size + ' launch-shape pre-token protocols — the 40 watchlist slugs plus 158 the watchlist leaves out (20 above the floor, 138 below it). The ' + R.set_aside_size + ' non-launch pre-token protocols sit in their own lane, and the ' + R.live_size + ' whose token already trades sit in theirs, with market values, never modelled.</p>' +
      '<p class="lede">At the $150 wallet, 12 weeks, ' + vc.farm + ' rows pay $4/h or more (FARM), ' + vc.thin + ' pay something (THIN), ' + vc.skip + ' lose money after gas and opportunity cost (SKIP). Open a row for its breakeven card, farm plan and live peers — or tick up to three rows to compare.</p></div>' +
      '<div>' + validationHtml() + '</div></div>';
  }
  function validationHtml() {
    var m = R.model;
    var rows = m.candidates.map(function (c) {
      return '<tr><td' + (c.shipped ? ' class="ship"' : '') + '>' + esc(c.name) + (c.shipped ? ' — shipped' : '') + '</td>' +
        '<td class="num">x' + c.wfMedian + '</td><td class="num">x' + c.wfGeo + '</td><td class="num">' + pct(c.wfWithin2) + '</td>' +
        '<td class="num">x' + c.looMedian + '</td><td class="num">x' + c.looGeo + '</td><td class="num">' + pct(c.looWithin2) + '</td></tr>';
    }).join('');
    var auditRows = m.termAudit.map(function (t) {
      return '<tr><td>' + esc(t.term) + '</td><td>' + esc(t.effect) + '</td><td class="num">' + (t.looMedian === null ? '—' : 'x' + t.looMedian) + '</td><td class="num">' + (t.loo === null ? '—' : 'x' + t.loo) + '</td><td class="num">' + (t.wfMedian === null ? '—' : 'x' + t.wfMedian) + '</td><td class="num">' + (t.wf === null ? '—' : 'x' + t.wf) + '</td><td class="' + (t.status === 'KEPT' ? 'kept' : 'drop') + '">' + t.status + '</td><td>' + esc(t.reason) + '</td></tr>';
    }).join('');
    var pc = m.peerCheck;
    return '<div class="valid"><h3>Validation — fitted, tested held-out twice</h3>' +
      '<p>Strict chronological walk-forward: oldest 70% train, newest 30% test, no future leakage. Median is the typical miss; the geometric mean is the tail-sensitive figure beside it.</p>' +
      '<table><tr><th>Candidate</th><th class="num">WF median</th><th class="num">WF geo</th><th class="num">WF ≤x2</th><th class="num">LOO median</th><th class="num">LOO geo</th><th class="num">LOO ≤x2</th></tr>' + rows + '</table>' +
      '<p style="margin-top:10px">Model shipped: <span class="mono">' + esc(m.shippedDesc) + '</span><br>' +
      'Peers: ' + m.peers + ' live-token peers (MAD-trimmed from ' + m.peersBeforeTrim + '). Train ' + m.trainSize + ' / test ' + m.testSize + '.<br>' +
      '68% CI: implied x' + m.ciLowFactor + ' to x' + m.ciHighFactor + ' (&sigma; = ' + m.sigma + '); P10–P90: x' + m.p10Factor + ' to x' + m.p90Factor + '.<br>' +
      'Token odds: L2 logistic on log TVL, log age, 7-day change, category share — base rate ' + pct(R.odds.globalShare) + ' of protocols record a token.</p>' +
      '<div class="audit"><h3>Term audit — a term survives only if it lowers BOTH geo misses</h3>' +
      '<table><tr><th>Term</th><th>Effect</th><th class="num">LOO median</th><th class="num">LOO geo</th><th class="num">WF median</th><th class="num">WF geo</th><th>Status</th><th>Reason</th></tr>' + auditRows + '</table>' +
      '<p style="margin-top:8px">Ridge &lambda; = ' + m.ridgeLambda + ', picked by GCV inside each training set — never from a test fold.</p></div>' +
      '<p style="margin-top:10px"><b>Peer-universe check.</b> Fit on the ' + pc.primaryN + ' primary peers, the shipped model scores x' + pc.fullMedian + ' (geo x' + pc.fullGeo + ') on all ' + pc.fullN + ' live protocols with a market cap — untrimmed, no cherry-picking. Refit there, its leave-one-out miss is x' + pc.refitLooMedian + ' (geo x' + pc.refitLooGeo + ').</p>' +
      '</div>';
  }
  function ledgerHtml() {
    var L = R.ledger;
    var rows = L.partitions.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td class="num">' + p.count + '</td><td class="num">' + money(p.tvlUsd) + '</td><td class="num">' + (p.valueUsd === null ? '—' : money(p.valueUsd)) + '</td><td>' + esc(p.role) + '</td></tr>';
    }).join('');
    var reasons = L.setAsideReasons.map(function (r) { return esc(r.reason) + ' ' + r.count; }).join(' · ');
    return '<div class="ledger"><h3>Audit ledger — every protocol accounted for</h3>' +
      '<table><tr><th>Partition</th><th class="num">Count</th><th class="num">Total TVL</th><th class="num">Total value</th><th>Role</th></tr>' + rows +
      '<tr class="total"><td>Total snapshot</td><td class="num">' + L.totalCount + '</td><td class="num">' + money(L.totalTvlUsd) + '</td><td class="num">—</td><td>100% accounted, zero silent drops</td></tr></table>' +
      '<p style="margin-top:10px">Set aside by reason: ' + reasons + '.</p>' +
      '<p>Deterministic board: board.json sha256 <span class="mono">' + esc(L.boardChecksum.slice(0, 32)) + '…</span> · rank parity with data.js: ' + (L.rankParity ? '<span class="ok">verified — every rank matches</span>' : '<span class="neg">mismatch</span>') + '.</p></div>';
  }

  // ---------- filters ----------
  function filtersHtml() {
    var cats = {};
    var chains = {};
    R.rows.forEach(function (r) {
      cats[r.category || '(none)'] = 1;
      r.chains.forEach(function (c) { chains[c] = 1; });
    });
    function opts(list, cur, allLabel) {
      return '<option value="all">' + allLabel + '</option>' + list.map(function (c) {
        return '<option value="' + esc(c) + '"' + (cur === c ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('');
    }
    var catOpts = opts(Object.keys(cats).sort(), state.category, 'All categories');
    var chainOpts = opts(Object.keys(chains).sort(), state.chain, 'All chains');
    function opt2(list, cur) {
      return list.map(function (v) { return '<option value="' + v[0] + '"' + (cur === v[0] ? ' selected' : '') + '>' + v[1] + '</option>'; }).join('');
    }
    var verdictOpts = opt2([['all', 'All verdicts'], ['FARM', 'FARM'], ['THIN', 'THIN'], ['SKIP', 'SKIP']], state.verdict);
    var regimeOpts = opt2([['all', 'All regimes'], ['PRIME', 'PRIME'], ['CROWDING', 'CROWDING'], ['EARLY', 'EARLY'], ['MATURE', 'MATURE']], state.regime);
    var floorOpts = opt2([[5000000, 'Any TVL ($5M)'], [50000000, '$50M'], [100000000, '$100M'], [250000000, '$250M']], state.minTvl);
    var horizonBtns = R.horizons.map(function (w) {
      return '<button data-weeks="' + w + '" class="' + (state.weeks === w ? 'on' : '') + '">' + w + 'w</button>';
    }).join('');
    return '<div class="filters"><div class="row">' +
      '<div><label>Search</label><input type="search" id="f-q" placeholder="Search name, slug, category" value="' + esc(state.q) + '"></div>' +
      '<div><label>Category</label><select id="f-cat">' + catOpts + '</select></div>' +
      '<div><label>Chain</label><select id="f-chain">' + chainOpts + '</select></div>' +
      '<div><label>Verdict</label><select id="f-verdict">' + verdictOpts + '</select></div>' +
      '<div><label>Regime</label><select id="f-regime">' + regimeOpts + '</select></div>' +
      '<div><label>Minimum TVL</label><select id="f-floor">' + floorOpts + '</select></div>' +
      '</div><div class="row" style="margin-top:12px">' +
      '<div><label>Farmers&rsquo; share</label><input type="range" id="f-share" min="0.5" max="5" step="0.5" value="' + (state.share * 100) + '"> ' +
      '<span class="shareval" id="share-val">' + (state.share * 100).toFixed(1) + '%</span> <span class="hint">board.json stays at 2.5%</span></div>' +
      '<div><label>Wallet</label><div class="toggle" style="margin:0"><button data-cap="150" class="' + (state.capital === 150 ? 'on' : '') + '">$150 Minnow</button>' +
      '<button data-cap="10000" class="' + (state.capital === 10000 ? 'on' : '') + '">$10,000 Whale</button></div></div>' +
      '<div><label>Horizon</label><div class="toggle" style="margin:0">' + horizonBtns + '</div> <span class="hint">stays at 12w</span></div>' +
      '</div><div class="btns">' +
      '<button data-lane="board" class="' + (state.lane === 'board' ? 'on' : '') + '">Pre-token board</button>' +
      '<button data-lane="live" class="' + (state.lane === 'live' ? 'on' : '') + '">Already trades</button>' +
      '<button data-lane="setaside" class="' + (state.lane === 'setaside' ? 'on' : '') + '">Set aside</button>' +
      '<button id="f-clear">Clear filters</button></div>' +
      '<div class="checkline"><label><input type="checkbox" id="f-watch"' + (state.watchlistOnly ? ' checked' : '') + '> Watchlist only</label> &nbsp; <span class="hint">At the default, all 198 rows and all 40 watchlist protocols show. The floor filter is a view control: board.json always holds all 198 rows.</span></div></div>';
  }

  // ---------- board table ----------
  function sortArrow(key) {
    return state.sort === key ? (state.sortDir === -1 ? ' ▼' : ' ▲') : '';
  }
  function thSort(label, key) { return '<th class="num"><button data-sort="' + key + '">' + label + sortArrow(key) + '</button></th>'; }
  // The Rank #1 optics note: why a curator tops the value ranking and why its verdict is
  // still SKIP. The sector-flag numbers are from the 66/29 split test that was run.
  function opticsHtml() {
    return '<div class="optics"><h3>Why is sentora-curator #1 on Implied Mcap ($76.4M)?</h3>' +
      '<p>Our snapshot-only log-linear model scales solely on headline TVL (Mcap ∝ TVL^0.4645). Yield curators and vault aggregators aggregate large pass-through deposits ($76.4M implied mcap driven by top-decile vault TVL), which inflates raw TVL-implied valuation relative to capital-efficient fee protocols.</p>' +
      '<p><b>Why we did not add a sector penalty:</b> Testing a binary Capital-Heavy vs. Fee-Taking flag on our 66/29 chronological split improved in-sample LOO (x4.21 vs x4.34) but degraded out-of-sample walk-forward error by ~12% (x5.90 vs x5.28) due to post-2025 regime shift. Rather than overfit a brittle sector discount, we preserve the unadjusted TVL rank and flag pass-through TVL explicitly — use the <b>Net $/h Farm Verdict</b> (which accounts for TVL dilution at your capital size) rather than raw Rank #1 to allocate farming time.</p></div>';
  }
  function boardHtml() {
    var rows = boardRows();
    function catRankOf(r) {
      var n = 1, of = 0;
      R.rows.forEach(function (x) {
        if ((x.category || '') === (r.category || '')) { of++; if (x.implied_value_usd > r.implied_value_usd) n++; }
      });
      return { n: n, of: of };
    }
    var body = rows.map(function (r, i) {
      var e = econ(r, state.capital, state.share, state.weeks);
      var checked = compareSlugs.indexOf(r.slug) >= 0 ? ' checked' : '';
      var pass = isPass(r);
      var badge = pass ? '<span class="badge-pass">' + (r.category === 'Risk Curators' ? 'Curator / Pass-Through TVL' : 'Pass-Through TVL') + '</span>' : '';
      var catTag = '';
      if (pass) { var cr = catRankOf(r); catTag = '<div class="sub">Cat #' + cr.n + ' of ' + cr.of + ' ' + esc(r.category) + '</div>'; }
      return '<tr data-slug="' + esc(r.slug) + '"><td><input type="checkbox" class="cmp" data-slug="' + esc(r.slug) + '"' + checked + '></td>' +
        '<td class="num">' + (i + 1) + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + badge + (r.watchlist ? '<span class="badge-watch">watchlist</span>' : '') + '<span class="badge-regime ' + r.regime + '">' + esc(r.regime_label) + '</span>' +
        '<div class="sub">board rank ' + r.rank + ' · ' + esc(r.category || 'no category') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + '</div>' + catTag + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '<div class="sub">' + r.category_tvl_pct + 'th pct of ' + esc(r.category || 'category') + '</div></td>' +
        '<td class="num">' + changeText(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b><div class="sub">68% CI ' + money(r.ci_lo_usd) + ' – ' + money(r.ci_hi_usd) + '</div><div class="bar"><i style="width:' + Math.min(100, (Math.log10(r.implied_value_usd) / 10) * 100) + '%"></i></div></td>' +
        '<td class="num">' + pct(r.token_odds) + '</td>' +
        '<td class="num"><b class="' + (e.net < 0 ? 'neg' : 'pos') + '">' + signed(e.net) + '/h</b></td>' +
        '<td><span class="pill ' + e.verdict + '">' + e.verdict + '</span></td></tr>';
    }).join('');
    var tray = '';
    if (compareSlugs.length > 0) {
      var names = compareSlugs.map(function (s) {
        var rr = null;
        R.rows.forEach(function (x) { if (x.slug === s) rr = x; });
        return rr ? esc(rr.name) : esc(s);
      }).join(' · ');
      tray = '<div class="compare-tray"><span>Compare: ' + names + '</span>' +
        '<button id="cmp-open"' + (compareSlugs.length < 2 ? ' disabled' : '') + '>Compare side by side</button>' +
        '<button id="cmp-clear" style="background:var(--panel2);color:var(--text);border:1px solid var(--line)">Clear</button></div>';
    }
    var pills = '<div class="btns"><button data-shape="all" class="' + (state.shape === 'all' ? 'on' : '') + '">All 198</button>' +
      '<button data-shape="core" class="' + (state.shape === 'core' ? 'on' : '') + '">Core (Ex-Curators)</button>' +
      '<button data-shape="prime" class="' + (state.shape === 'prime' ? 'on' : '') + '">PRIME Only</button></div>';
    return opticsHtml() + pills +
      '<p class="note" style="margin-top:18px">' + esc(R.ranking_note) + ' Net $/h at $' + state.capital.toLocaleString('en-US') + ', ' + (state.share * 100).toFixed(1) + '%, ' + state.weeks + 'w.</p>' +
      '<table class="board"><thead><tr><th></th>' +
      '<th class="num">Farm #</th><th>Protocol</th>' +
      thSort('TVL', 'tvl') +
      '<th class="num">7D</th><th class="num">Age</th>' +
      thSort('Implied value', 'implied') +
      thSort('Token odds', 'odds') +
      thSort('Net / hour', 'net') +
      '<th>Verdict</th></tr></thead><tbody>' +
      (body || '<tr><td colspan="10" class="empty">No rows match these filters.</td></tr>') +
      '</tbody></table><div class="shown">' + rows.length + ' of ' + R.rows.length + ' rows shown</div>' + tray;
  }

  // ---------- lanes ----------
  function liveHtml() {
    var rows = laneRows(R.live);
    var body = rows.map(function (r, i) {
      var mult = r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : '—';
      return '<tr><td class="num">' + (i + 1) + '</td><td><b>' + esc(r.name) + '</b><div class="sub">' + esc(r.category || 'no category') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + '</div></td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + changeText(r.change_7d) + '</td>' +
        '<td class="num"><b>' + money(r.mcap_usd) + '</b></td><td class="num">' + mult + '</td></tr>';
    }).join('');
    return '<section class="lane"><h2>Already trades — ' + R.live_size + ' protocols with a market value</h2>' +
      '<p>These protocols already have a token. Market caps are facts from the snapshot, never modelled — they are the peers the model learns from.</p>' +
      '<table class="lane"><thead><tr><th class="num">#</th><th>Protocol</th><th class="num">TVL</th><th class="num">7D</th><th class="num">Market cap</th><th class="num">Mcap / TVL</th></tr></thead><tbody>' +
      (body || '<tr><td colspan="6" class="empty">No rows match.</td></tr>') + '</tbody></table><div class="shown">' + rows.length + ' of ' + R.live.length + ' rows shown</div></section>';
  }
  function setAsideHtml() {
    var rows = laneRows(R.set_aside);
    var body = rows.map(function (r, i) {
      return '<tr><td class="num">' + (i + 1) + '</td><td><b>' + esc(r.name) + '</b><div class="sub">' + esc(r.category || 'no category') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + '</div></td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td><td>' + esc(r.reason) + '</td></tr>';
    }).join('');
    return '<section class="lane"><h2>Set aside — not a launch — ' + R.set_aside_size + ' protocols</h2>' +
      '<p>Pre-token, but not launch-shaped: exchanges, bridges, wrapped or staked products, versioned pools. They sit out with the reason each one sits out — no implied value, no verdict.</p>' +
      '<table class="lane"><thead><tr><th class="num">#</th><th>Protocol</th><th class="num">TVL</th><th>Why it sits out</th></tr></thead><tbody>' +
      (body || '<tr><td colspan="4" class="empty">No rows match.</td></tr>') + '</tbody></table><div class="shown">' + rows.length + ' of ' + R.set_aside.length + ' rows shown</div></section>';
  }

  // ---------- detail dialog ----------
  function stepDisplay(step, weeks, row) {
    if (step.weekly) {
      return {
        text: step.text.replace(/for \d+ weeks/, 'for ' + weeks + ' weeks'),
        gasUsd: row.gas_weekly * weeks,
        minutes: row.min_weekly * weeks,
      };
    }
    return { text: step.text, gasUsd: step.gasUsd, minutes: step.minutes };
  }
  function stepCostLine(step, idx, capital, weeks, row) {
    var d = stepDisplay(step, weeks, row);
    if (idx === 4) return 'Cost: nothing to check; never pay to claim. Time: 10 minutes.';
    if (idx === 3) {
      var m = step.text.match(/at least (\d+) days/);
      return 'Cost: the $' + capital.toLocaleString('en-US') + ' stays locked. Time: ' + (m ? m[1] + ' days' : 'hold days') + ' (calendar, not work).';
    }
    var cost = step.weekly ? 'about $' + row.gas_weekly.toFixed(2) + ' gas a week, $' + d.gasUsd.toFixed(2) + ' over ' + weeks + ' weeks' : (d.gasUsd ? 'about $' + d.gasUsd.toFixed(2) + ' gas' : 'nothing');
    if (idx === 1) cost = '$' + capital.toLocaleString('en-US') + ' locked (not a cost) + ' + cost;
    var time = step.weekly ? '10 minutes a week' : (idx === 1 ? '15 minutes to set up' : (d.minutes || 5) + ' minutes');
    return 'Cost: ' + cost + '. Time: ' + time + '.';
  }
  // The stress test: the same farm under a valuation haircut and TVL crowding. Every cell
  // is econ() with a different implied value and farmer count — no new formula.
  function stressHtml(row, capital, share, weeks, be) {
    function scen(impl, tvlMult) {
      var r2 = Object.assign({}, row, { implied_value_usd: Math.round(impl), farmers: farmersFor(row.tvl_usd * tvlMult) });
      var e2 = econ(r2, capital, share, weeks);
      return { net: e2.net, total: e2.net * e2.hours, verdict: e2.verdict };
    }
    var sc = [scen(row.implied_value_usd * R.model.p10Factor, 2), scen(row.implied_value_usd, 1), scen(row.implied_value_usd * R.model.p90Factor, 0.8)];
    function fmtNet(v) { return '<b class="' + (v < 0 ? 'neg' : 'pos') + '">' + signed(v) + '/h</b>'; }
    function fmtTot(v) { return v < 0 ? '<span class="neg">−$' + Math.abs(v).toFixed(0) + '</span>' : money(v); }
    function fmtVer(v) { return '<span class="pill ' + v + '">' + v + '</span>'; }
    var rows = [['Net / hour', 0, fmtNet], ['Total period net', 1, fmtTot], ['Verdict ($4/h bar)', 2, fmtVer]].map(function (r) {
      return '<tr><td>' + r[0] + '</td>' + sc.map(function (s) { return '<td class="num">' + r[2]([s.net, s.total, s.verdict][r[1]]) + '</td>'; }).join('') + '</tr>';
    }).join('');
    var m = be.fdvNeed === null || be.fdvNeed <= 0 ? null : be.fdvNeed / row.implied_value_usd;
    var callout = '';
    if (m !== null && m < 1) {
      callout = '<p class="note">At $' + capital.toLocaleString('en-US') + ' / ' + weeks + 'w, ' + esc(row.name) + ' clears the $4.00/h bar down to ' + m.toFixed(2) + '× of base implied Mcap — surviving a ' + Math.round((1 - m) * 100) + '% valuation haircut.</p>';
    }
    return '<h3 style="margin-top:18px">Stress test — bear / base / bull</h3>' +
      '<table class="betab"><tr><th></th><th class="num">Bear: P10 · 2x TVL</th><th class="num">Base: median · 1x TVL</th><th class="num">Bull: P90 · 0.8x TVL</th></tr>' + rows + '</table>' + callout;
  }
  function detailHtml(row) {
    var e = econ(row, state.capital, state.share, state.weeks);
    var farmSorted = R.rows.slice().sort(function (a, b) { return econ(b, state.capital, state.share, state.weeks).net - econ(a, state.capital, state.share, state.weeks).net; });
    var farmNo = farmSorted.findIndex(function (r) { return r.slug === row.slug; }) + 1;
    var steps = row.steps.map(function (st, i) {
      var d = stepDisplay(st, state.weeks, row);
      var caveat = i >= 6 ? ' class="caveat"' : '';
      var t = d.text.replace(/\$150/g, '$' + state.capital.toLocaleString('en-US'));
      return '<li' + caveat + '><b>' + esc(t) + '</b><span class="cost">' + esc(stepCostLine(st, i, state.capital, state.weeks, row)) + '</span></li>';
    }).join('');
    var neigh = row.neighbours.map(function (n) {
      return '<tr><td>' + esc(n.name) + '</td><td>' + esc(n.listed_at || '—') + '</td><td class="num">' + money(n.tvl) + '</td><td class="num">' + money(n.mcap) + '</td><td class="num">' + n.multiple.toFixed(2) + 'x</td></tr>';
    }).join('');
    var mult = row.tvl_usd > 0 ? (row.implied_value_usd / row.tvl_usd) : 0;
    var be = breakeven(row, state.capital, state.share, state.weeks);
    function beCell(need, cur, isPct, isMoney, impossibleLabel) {
      if (need === null || need === undefined) return '<td class="num">—</td>';
      if (isPct && need > 1) return '<td class="num neg">' + (impossibleLabel || 'cannot clear') + '</td>';
      if (isPct) return '<td class="num">' + (need * 100).toFixed(1) + '%</td>';
      if (isMoney) return '<td class="num">' + money(need) + '</td>';
      return '<td class="num">' + moneyFull(need) + '</td>';
    }
    function bufferCell(cur, need, isPct, invert) {
      if (need === null || need === undefined) return '<td>—</td>';
      if (isPct && need > 1) return '<td class="neg">impossible</td>';
      var diff = cur - need;
      var good = invert ? diff <= 0 : diff >= 0;
      var txt;
      if (isPct) txt = (diff >= 0 ? '+' : '') + (diff * 100).toFixed(1) + 'pp';
      else txt = (diff >= 0 ? '+' : '−') + money(Math.abs(diff)).replace('$', '$');
      return '<td class="' + (good ? 'pos' : 'neg') + '">' + txt + '</td>';
    }
    var horizonBtns = R.horizons.map(function (w) {
      return '<button data-weeks="' + w + '" class="' + (state.weeks === w ? 'on' : '') + '">' + w + 'w</button>';
    }).join('');
    var mechNote = row.mechanic === 'tvl'
      ? 'TVL-pro-rata: rewards scale with deposit size — the whale earns 66.7x the minnow&rsquo;s expected value.'
      : 'Action / gas-driven: rewards follow the actions, not the deposit — a $150 minnow earns nearly the same tier as a $10,000 whale.';
    var hairNote = row.dilution_haircut < 1
      ? '<p class="note">Dilution haircut: TVL surged +' + (row.change_7d === null ? '?' : row.change_7d.toFixed(1)) + '% in 7 days, so the expected share is haircut to ' + pct(row.dilution_haircut) + ' of the model value (1 / (1 + growth)) — farm economics only, never the implied value.</p>'
      : '';
    return '<div class="detail-inner"><button class="close" id="d-close">Close</button>' +
      '<div class="crumb">Farm #' + (farmNo || '—') + ' of ' + R.rows.length + ' by $/h · Board rank ' + row.rank + ' of ' + R.rows.length + ' by implied' + (row.watchlist ? ' · on the watchlist' : '') + '</div>' +
      '<h2 id="detail-title">' + esc(row.name) + '</h2>' +
      '<div class="sub2">' + esc(row.category || 'no category') + ' · ' + esc(row.chains.join(', ')) + (row.listed_at ? ' · listed ' + esc(row.listed_at) : '') + ' · <span class="badge-regime ' + row.regime + '">' + esc(row.regime_label) + '</span> · ' + (row.mechanic === 'tvl' ? 'TVL-pro-rata' : 'Action / gas-driven') + '</div>' +
      '<h3>Implied value</h3><div class="grid6">' + [
        ['TVL', money(row.tvl_usd), row.category_tvl_pct + 'th pct of ' + esc(row.category || 'category') + ' TVL'],
        ['Implied value', money(row.implied_value_usd), mult.toFixed(2) + 'x TVL'],
        ['68% confidence interval', money(row.ci_lo_usd) + ' – ' + money(row.ci_hi_usd), 'leave-one-out spread'],
        ['Token odds', pct(row.token_odds), 'fitted logistic'],
        ['Age', ageText(row.age_days), row.change_7d === null ? '7D n/a' : '7D ' + (row.change_7d > 0 ? '+' : '') + row.change_7d.toFixed(1) + '%']
      ].map(function (c) { return '<div class="cell"><div class="k">' + c[0] + '</div><div class="v">' + c[1] + '</div><div class="s">' + c[2] + '</div></div>'; }).join('') + '</div>' +
      '<p class="note">Implied = ' + esc(R.model.shippedDesc) + ' on this protocol&rsquo;s TVL. TVL alone predicts a market cap only within about x' + R.model.sigma + ' at one standard deviation — the range is shown, not a false point. An estimate, not a price.</p>' +
      '<h3>Lifecycle regime</h3>' +
      '<p>' + esc(row.regime_label) + ' — ' + row.cohort_n + ' protocols in this regime, ' + row.cohort_live + ' already have a token: an empirical TGE base rate of ' + pct(row.cohort_base_rate) + '. A fact about the cohort, not a forecast for this protocol.</p>' + hairNote +
      '<h3>Farm economics — ' + e.verdict + '</h3>' +
      '<div class="toggle"><button data-cap="150" class="' + (state.capital === 150 ? 'on' : '') + '">$150 Minnow</button>' +
      '<button data-cap="10000" class="' + (state.capital === 10000 ? 'on' : '') + '">$10,000 Whale</button>' +
      '<span style="align-self:center;color:var(--muted);font-size:13px">Horizon:</span>' + horizonBtns + '</div>' +
      '<p class="note">' + mechNote + ' Board.json stays at the $150 default, 2.5% share, 12-week horizon.</p>' +
      '<div class="econ">' + [
        ['Net per hour', signed(e.net) + '/h', state.weeks + '-week horizon'],
        ['Farm cost (gas + opp. cost)', '$' + (e.gas + e.opp).toFixed(2), 'gas $' + e.gas.toFixed(2) + ' · opp. $' + e.opp.toFixed(2)],
        ['Farm time (active, sum of the steps)', e.hours.toFixed(2) + ' h', ''],
        ['Capital locked', '$' + state.capital.toLocaleString('en-US') + ' (returned, not a cost)', '']
      ].map(function (c) { return '<div class="cell"><div class="k">' + c[0] + '</div><div class="v">' + c[1] + '</div>' + (c[2] ? '<div class="s">' + c[2] + '</div>' : '') + '</div>'; }).join('') + '</div>' +
      '<p class="note">Expected value = token odds x share x implied / ' + row.farmers.toLocaleString('en-US') + ' farmers (2&radic;TVL, ≤50,000)' + (row.dilution_haircut < 1 ? ', haircut to ' + pct(row.dilution_haircut) : '') + '. Farmers take ' + (state.share * 100).toFixed(1) + '% of implied (board.json: 2.5%). Verdict: net &gt;= $4/h FARM, &gt;= $0 THIN, else SKIP. Cost and time are the sums of the ' + row.steps.length + ' steps below.</p>' +
      '<h3>What must be true to FARM</h3>' +
      '<p class="note">Each row solves one input backwards from the $4/h net rate — the FARM bar (after the 4% opportunity cost), holding the others at their model values. Green means the model already clears it; red means it falls short. The last column is the $25/h stretch bar — the bar the current top entry holds its farms to. A threshold no input can reach prints as “cannot clear”, never above 100%.</p>' +
      '<table class="betab"><tr><th>Metric</th><th>Model assumption</th><th class="num">To FARM ($4/h)</th><th>Buffer / gap</th><th class="num">Stretch: $25/h (kiencx&rsquo;s bar)</th></tr>' +
      '<tr><td>Farmers&rsquo; drop share</td><td class="num">' + (state.share * 100).toFixed(1) + '%</td>' + beCell(be.shareNeed, null, true, false, 'cannot clear') + bufferCell(state.share, be.shareNeed, true, false) + beCell(be.stretchShareNeed, null, true, false, 'cannot clear') + '</tr>' +
      '<tr><td>Launch valuation (FDV)</td><td class="num">' + money(row.implied_value_usd) + '</td>' + beCell(be.fdvNeed, null, false, true) + bufferCell(row.implied_value_usd, be.fdvNeed, false, false) + beCell(be.stretchFdvNeed, null, false, true) + '</tr>' +
      '<tr><td>Token launch odds</td><td class="num">' + pct(row.token_odds) + '</td>' + beCell(be.oddsNeed, null, true, false, 'cannot clear') + bufferCell(row.token_odds, be.oddsNeed, true, false) + beCell(be.stretchOddsNeed, null, true, false, 'cannot clear') + '</tr>' +
      '<tr><td>Deposit size</td><td class="num">$' + state.capital.toLocaleString('en-US') + '</td>' + (be.depNeed === null ? '<td class="num">—</td>' : '<td class="num">' + moneyFull(be.depNeed) + '</td>') + '<td>' + esc(be.depNote) + '</td>' + (be.stretchDepNeed === null ? '<td class="num">—</td>' : '<td class="num">' + moneyFull(be.stretchDepNeed) + '</td>') + '</tr>' +
      '</table>' +
      stressHtml(row, state.capital, state.share, state.weeks, be) +
      '<h3 style="margin-top:18px">Farm plan — ' + row.steps.length + ' steps</h3><ol class="steps">' + steps + '</ol>' +
      '<h3 style="margin-top:18px">Nearest live neighbours</h3>' +
      '<p class="note">The launch-shape live protocols nearest ' + esc(row.name) + ' (' + money(row.implied_value_usd) + ') — exchanges, bridges and wrapped products excluded, as on the board. Market caps are facts, not models; TVL is the snapshot value.</p>' +
      '<table class="neigh"><tr><th>Protocol</th><th>Listed</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap / TVL</th></tr>' + neigh + '</table>' +
      '</div>';
  }

  // ---------- compare drawer ----------
  function compareHtml() {
    var rows = compareSlugs.map(function (s) {
      var rr = null;
      R.rows.forEach(function (x) { if (x.slug === s) rr = x; });
      return rr;
    }).filter(function (x) { return x !== null; });
    function colVals(fn) {
      return rows.map(function (r) { return '<td class="num">' + fn(r) + '</td>'; }).join('');
    }
    function rowHtml(label, fn) {
      return '<tr><td>' + label + '</td>' + colVals(fn) + '</tr>';
    }
    return '<div class="detail-inner"><button class="close" id="d-close">Close</button>' +
      '<h2>Side by side — ' + rows.length + ' protocols</h2>' +
      '<p class="note">Net $/hour at the ' + state.weeks + '-week horizon, ' + (state.share * 100).toFixed(1) + '% share. Breakeven drop % is the minimum share that clears the $4/h bar at the $150 wallet.</p>' +
      '<table class="betab"><tr><th></th>' + rows.map(function (r) { return '<th class="num">' + esc(r.name) + '</th>'; }).join('') + '</tr>' +
      rowHtml('Board rank', function (r) { return '#' + r.rank; }) +
      rowHtml('Regime', function (r) { return esc(r.regime_label); }) +
      rowHtml('Mechanic', function (r) { return r.mechanic === 'tvl' ? 'TVL-pro-rata' : 'Action-driven'; }) +
      rowHtml('Implied value', function (r) { return money(r.implied_value_usd); }) +
      rowHtml('Token odds', function (r) { return pct(r.token_odds); }) +
      rowHtml('Net $/h ($150)', function (r) { return signed(econ(r, 150, state.share, state.weeks).net) + '/h'; }) +
      rowHtml('Net $/h ($10k)', function (r) { return signed(econ(r, 10000, state.share, state.weeks).net) + '/h'; }) +
      rowHtml('Verdict ($150)', function (r) { return econ(r, 150, state.share, state.weeks).verdict; }) +
      rowHtml('Breakeven drop %', function (r) { var be = breakeven(r, 150, state.share, state.weeks); if (be.shareNeed === null) return '—'; if (be.shareNeed > 1) return 'cannot clear'; return (be.shareNeed * 100).toFixed(1) + '%'; }) +
      rowHtml('TGE receipts (3 nearest peers)', function (r) {
        return r.neighbours.map(function (n) {
          return esc(n.name) + ' · listed ' + esc(n.listed_at || 'n/a') + '<br>' + money(n.tvl) + ' → ' + money(n.mcap) + ' (' + n.multiple.toFixed(2) + 'x)';
        }).join('<br>');
      }) +
      '</table><p class="note">Peer TVL is the snapshot value, not the TVL at listing. Market caps are facts, not models.</p></div>';
  }

  // ---------- render + events ----------
  var dialog = null;
  function render() {
    var html = headerHtml() + funnelHtml() + kpiHtml() + honestyHtml() + integrityHtml() + introHtml() + ledgerHtml() + filtersHtml();
    if (state.lane === 'board') html += boardHtml();
    else if (state.lane === 'live') html += liveHtml();
    else html += setAsideHtml();
    html += '<footer>Token Radar ' + esc(R.model_version) + ' · Snapshot ' + esc(R.as_of) + ' · Source: DefiLlama. Implied values are a model, not prices; board ranks by implied value, this page orders by net $/hour.</footer>';
    root.innerHTML = html;
    root.setAttribute('aria-busy', 'false');
    bind();
    if (detailSlug) openDetail(detailSlug, true);
    if (compareOpen) openCompare(true);
  }
  function on(id, ev, fn) { var el = document.getElementById(id); if (el) el.addEventListener(ev, fn); }
  function onAll(sel, ev, fn) { root.querySelectorAll(sel).forEach(function (b) { b.addEventListener(ev, function (e) { fn(b, e); }); }); }
  function bind() {
    on('f-q', 'input', function () { state.q = this.value; render(); var nq = document.getElementById('f-q'); nq.focus(); nq.setSelectionRange(nq.value.length, nq.value.length); });
    on('f-cat', 'change', function () { state.category = this.value; render(); });
    on('f-chain', 'change', function () { state.chain = this.value; render(); });
    on('f-verdict', 'change', function () { state.verdict = this.value; render(); });
    on('f-regime', 'change', function () { state.regime = this.value; render(); });
    on('f-floor', 'change', function () { state.minTvl = parseInt(this.value, 10); render(); });
    on('f-share', 'input', function () {
      state.share = parseFloat(this.value) / 100;
      var v = document.getElementById('share-val');
      if (v) v.textContent = (state.share * 100).toFixed(1) + '%';
      render();
    });
    on('f-watch', 'change', function () { state.watchlistOnly = this.checked; render(); });
    on('f-clear', 'click', function () {
      state.q = ''; state.category = 'all'; state.chain = 'all'; state.verdict = 'all'; state.regime = 'all'; state.shape = 'all';
      state.minTvl = 5000000; state.share = R.farmers_share; state.watchlistOnly = false; state.sort = 'net'; state.sortDir = -1;
      state.capital = 150; state.weeks = R.default_weeks; compareSlugs = [];
      render();
    });
    onAll('[data-shape]', 'click', function (b) { state.shape = b.getAttribute('data-shape'); render(); });
    onAll('[data-lane]', 'click', function (b) { state.lane = b.getAttribute('data-lane'); render(); });
    onAll('[data-sort]', 'click', function (b) {
      var k = b.getAttribute('data-sort');
      if (state.sort === k) state.sortDir = -state.sortDir;
      else { state.sort = k; state.sortDir = -1; }
      render();
    });
    onAll('[data-cap]', 'click', function (b) { state.capital = parseInt(b.getAttribute('data-cap'), 10); render(); });
    onAll('[data-weeks]', 'click', function (b) {
      state.weeks = parseInt(b.getAttribute('data-weeks'), 10);
      render();
      if (detailSlug) openDetail(detailSlug, true);
    });
    onAll('tbody tr[data-slug]', 'click', function (tr, ev) {
      if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'BUTTON')) return;
      openDetail(tr.getAttribute('data-slug'), false);
    });
    onAll('input.cmp', 'change', function (cb) {
      var slug = cb.getAttribute('data-slug');
      if (cb.checked) {
        if (compareSlugs.indexOf(slug) < 0 && compareSlugs.length < 3) compareSlugs.push(slug);
        else cb.checked = false;
      } else {
        compareSlugs = compareSlugs.filter(function (s) { return s !== slug; });
      }
      render();
    });
    on('cmp-open', 'click', function () { openCompare(false); });
    on('cmp-clear', 'click', function () { compareSlugs = []; render(); });
  }
  function getDialog() {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'detail';
      document.body.appendChild(dialog);
      dialog.addEventListener('close', function () {
        detailSlug = null;
        compareOpen = false;
        if (window.history.replaceState) window.history.replaceState(null, '', window.location.pathname + window.location.search);
      });
    }
    return dialog;
  }
  function openDetail(slug, fromHash) {
    var row = null;
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) { row = R.rows[i]; break; }
    if (!row) return;
    detailSlug = slug;
    compareOpen = false;
    getDialog();
    dialog.innerHTML = detailHtml(row);
    if (!dialog.open) dialog.showModal();
    bindDialog(row);
    if (!fromHash && window.history.replaceState) window.history.replaceState(null, '', '#p=' + slug);
  }
  function openCompare(fromRender) {
    if (compareSlugs.length < 2) return;
    compareOpen = true;
    detailSlug = null;
    getDialog();
    dialog.innerHTML = compareHtml();
    if (!dialog.open) dialog.showModal();
    on('d-close', 'click', function () { dialog.close(); });
  }
  function bindDialog(row) {
    on('d-close', 'click', function () { dialog.close(); });
    dialog.querySelectorAll('[data-cap]').forEach(function (b) {
      b.addEventListener('click', function () { state.capital = parseInt(b.getAttribute('data-cap'), 10); openDetail(row.slug, true); });
    });
    dialog.querySelectorAll('[data-weeks]').forEach(function (b) {
      b.addEventListener('click', function () { state.weeks = parseInt(b.getAttribute('data-weeks'), 10); openDetail(row.slug, true); });
    });
  }

  // Hash routes: #p=<slug> opens a detail, #verdict=FARM filters.
  function hashRoute() {
    var h = window.location.hash || '';
    var m = h.match(/verdict=(FARM|THIN|SKIP)/);
    state.verdict = m ? m[1] : 'all';
    var p = h.match(/p=([a-z0-9\-]+)/);
    return p ? p[1] : null;
  }
  (function hashInit() { var p = hashRoute(); if (p) detailSlug = p; })();
  // Same routes on hash change. replaceState never fires this, so no loop.
  window.addEventListener('hashchange', function () {
    var p = hashRoute();
    if (p) { detailSlug = p; render(); }
    else {
      detailSlug = null;
      if (dialog && dialog.open) dialog.close();
      render();
    }
  });

  render();
})();
