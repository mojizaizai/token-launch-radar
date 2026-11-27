// Token Launch Radar: renders window.RADAR (written beside this page by main.ts).
// No network, no framework: filter, sort and the per-protocol detail view run on the
// rows the program shipped. The location hash carries the view (#p=<slug> opens a
// protocol, #cat=<category> starts filtered), so a screenshot can name its view.
'use strict';

const R = window.RADAR;
const rows = R.rows;
const bySlug = new Map(rows.map((r) => [r.slug, r]));
const $ = (id) => document.getElementById(id);

function money(n) {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n;
}
function pct(g) {
  if (g === null || g === undefined) return '—';
  const v = g; // the snapshot's change_7d is already in per cent
  return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
}
function ageLabel(days) {
  if (days === null || days === undefined) return '—';
  if (days >= 730) return (days / 365.25).toFixed(1) + ' yrs';
  if (days >= 60) return Math.round(days / 30.4) + ' mo';
  return days + ' d';
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderStats() {
  const m = R.model;
  const xf = (e) => '×' + Math.exp(e).toFixed(2);
  const stats = [
    { v: String(R.protocols_total), k: 'protocols scanned', s: 'every protocol at or above $5M TVL in the sealed snapshot' },
    { v: String(R.watchlist_size), k: 'watchlist covered', s: 'no token recorded, TVL at or above the $50M floor — all on the board' },
    { v: String(R.early_size), k: 'early finds', s: 'the same screen below the floor: where a radar earns its keep' },
    { v: xf(m.leave_one_out.median_abs_log_err), k: 'model error, leave-one-out', s: 'median miss on traded protocols the fit never saw; the naive multiple misses by ' + xf(m.baseline_leave_one_out.median_abs_log_err) },
    { v: Math.round(m.leave_one_out.within_2x * 100) + '%', k: 'within 2× out of sample', s: 'walk-forward check: ' + Math.round(m.walk_forward.within_2x * 100) + '% within 2× on the newest ' + m.walk_forward.test + ' listings' },
  ];
  $('stats').innerHTML = stats
    .map((s) => `<div class="stat"><div class="v">${s.v}</div><div class="k">${s.k}</div><div class="s">${s.s}</div></div>`)
    .join('');
  $('asOf').textContent = R.as_of;
  $('mComps').textContent = String(m.comps);
  $('mBoot').textContent = String(m.bootstrap_rounds);
  $('mValid').textContent =
    `Fitted on ${m.comps} traded protocols and tested two ways it cannot cheat. Leave-one-out: refit without ` +
    `each protocol in turn and price the one left out — median miss ${xf(m.leave_one_out.median_abs_log_err)}, ` +
    `${Math.round(m.leave_one_out.within_2x * 100)}% of prices land within 2× of the market's own. Walk-forward: fit the ` +
    `oldest ${m.walk_forward.train} listings, price the newest ${m.walk_forward.test} — median miss ${xf(m.walk_forward.median_abs_log_err)}. ` +
    `The naive yardstick (every protocol at the traded set's median multiple) misses by ${xf(m.baseline_leave_one_out.median_abs_log_err)} ` +
    `leave-one-out, so the fit earns its keep; the honest reading of all three numbers is that a launch price is a ` +
    `range, which is why every row carries one.`;
  $('catChips').innerHTML = m.categories
    .filter((c) => c.comps >= 2)
    .map((c) => `<span class="chip"><b>${esc(c.category)}</b> ${c.offset >= 0 ? '+' : ''}${c.offset.toFixed(2)} · n=${c.comps}</span>`)
    .join('');
}

function fillFilters() {
  const cats = [...new Set(rows.map((r) => r.category || 'Uncategorized'))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
}

function currentRows() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('cat').value;
  const chain = $('chain').value;
  const watchOnly = $('watchOnly').checked;
  const earlyOnly = $('earlyOnly').checked;
  let out = rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q) && !r.slug.includes(q)) return false;
    if (cat && (r.category || 'Uncategorized') !== cat) return false;
    if (chain && !r.chains.includes(chain)) return false;
    if (watchOnly && !r.watchlist) return false;
    if (earlyOnly && r.watchlist) return false;
    return true;
  });
  const sort = $('sort').value;
  const key = {
    rank: (r) => -r.implied_value_usd,
    tvl: (r) => -r.tvl_usd,
    growth: (r) => -(r.change_7d ?? -1e9),
    age: (r) => -(r.age_days ?? -1),
    multiple: (r) => -r.implied_multiple,
  }[sort];
  out = [...out].sort((a, b) => key(a) - key(b) || a.rank - b.rank);
  return out;
}

function render() {
  const out = currentRows();
  $('count').textContent = out.length + ' of ' + rows.length + ' protocols';
  $('empty').hidden = out.length > 0;
  $('rows').innerHTML = out
    .map(
      (r) => `<tr data-slug="${esc(r.slug)}">
        <td class="num rank">${r.rank}</td>
        <td><span class="name">${esc(r.name)}</span>${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}<br><span class="slug">${esc(r.slug)}</span></td>
        <td class="cat">${esc(r.category || 'Uncategorized')}</td>
        <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</td>
        <td class="num">${money(r.tvl_usd)}</td>
        <td class="num ${r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down'}">${pct(r.change_7d)}</td>
        <td class="num">${ageLabel(r.age_days)}</td>
        <td class="num value">${money(r.implied_value_usd)}</td>
        <td class="num ci">${money(r.ci_low_usd)} – ${money(r.ci_high_usd)}</td>
        <td class="num">${r.implied_multiple.toFixed(2)}×</td>
      </tr>`,
    )
    .join('');
  for (const tr of document.querySelectorAll('#rows tr')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.slug, true));
  }
}

function openDetail(slug, push) {
  const r = bySlug.get(slug);
  if (!r) return;
  const d = $('detail');
  const factor = Math.exp(r.category_offset);
  const lo = Math.log(Math.max(2, r.ci_low_usd));
  const hi = Math.log(r.ci_high_usd);
  const pt = Math.log(r.implied_value_usd);
  const span = Math.max(1e-9, hi - lo);
  const left = ((lo - lo) / span) * 100;
  const width = 100;
  const pointLeft = ((pt - lo) / span) * 100;
  d.innerHTML = `
    <button class="close" id="closeDetail">Close ✕</button>
    <h2>${esc(r.name)} ${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}</h2>
    <div class="sub">${esc(r.slug)} · ${esc(r.category || 'Uncategorized')} · ${esc(r.chains.join(', '))} · rank #${r.rank} of ${rows.length}</div>
    <div class="grid">
      <div>
        <h3>Implied launch value</h3>
        <div class="big">${money(r.implied_value_usd)}</div>
        <div class="cibar"><div class="range" style="left:${left}%;width:${width}%"></div><div class="point" style="left:${pointLeft}%"></div></div>
        <div class="cilabels"><span>${money(r.ci_low_usd)}</span><span>90% bootstrap range</span><span>${money(r.ci_high_usd)}</span></div>
        <div class="kv"><span>Global fit for its TVL, growth and age</span><b>${money(r.base_value_usd)}</b></div>
        <div class="kv"><span>Category adjustment (${esc(r.category || 'Uncategorized')})</span><b>×${factor.toFixed(2)}</b></div>
        <div class="kv"><span>TVL in the snapshot</span><b>${money(r.tvl_usd)}</b></div>
        <div class="kv"><span>Implied multiple</span><b>${r.implied_multiple.toFixed(2)}× TVL</b></div>
        <div class="kv"><span>Seven-day TVL change</span><b>${pct(r.change_7d)}</b></div>
        <div class="kv"><span>Tracked with no token recorded for</span><b>${ageLabel(r.age_days)}</b></div>
      </div>
      <div>
        <h3>How to farm it</h3>
        <ol class="farm">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      </div>
    </div>`;
  d.hidden = false;
  $('closeDetail').addEventListener('click', () => {
    d.hidden = true;
    if (push) history.replaceState(null, '', location.pathname);
  });
  d.scrollIntoView({ block: 'nearest' });
}

function applyHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('cat')) $('cat').value = h.get('cat');
  if (h.get('watch') === '1') $('watchOnly').checked = true;
  render();
  if (h.get('p')) openDetail(h.get('p'), false);
}

for (const id of ['q', 'cat', 'chain', 'watchOnly', 'earlyOnly', 'sort']) {
  $(id).addEventListener('input', render);
  $(id).addEventListener('change', render);
}
renderStats();
fillFilters();
applyHash();
