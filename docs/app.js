// Form D Tracker: loads docs/data/filings.csv once, then filters, sorts and draws in the browser.
// Plain JavaScript plus d3 (for CSV parsing, number formats and the charts). No build step.

const SECTORS = ['Technology', 'Health care', 'Energy', 'Manufacturing', 'Business Services', 'Retail & restaurants',
  'Financial services', 'Real estate', 'Agriculture', 'Travel', 'Other'];
const HINTS = {
  companies: 'Corporations only, one row per company, likely noise hidden. A green "Raised before" tag means an earlier Form D, a sign the company is growing.',
  funds: 'One row per fund, ranked by fund number: a Fund IV comes from a more established firm than a Fund I. Amounts are target fund sizes.',
  all: 'Every new Form D, noise included. Flagged rows say why they are probably not hiring.'
};
const PAGE = 100;

// Everything the reader can change lives in `state`; render() redraws from it.
const defaults = () => ({ view: 'companies', q: '', days: '30', sector: '', fund: '', state: '', min: null, sort: null, noise: false, again: false, limit: PAGE });
let state = defaults();
let filings = [];

const $ = (id) => document.getElementById(id);
const money = (v) => v == null || isNaN(v) ? '—' : (v === 0 ? '$0' : '$' + d3.format('.3~s')(v).replace('G', 'B'));
const count = (v) => v == null ? '—' : d3.format(',')(v);
const titleCase = (s) => (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
// ALL-CAPS names become Title Case; legal suffixes, roman numerals and vowel-less acronyms stay as-is
const KEEP = new Set(['LLC', 'LP', 'LLP', 'LLLP', 'L.P.', 'L.L.C.', 'GP', 'USA', 'US', 'U.S.', 'AI', 'REIT', 'SPV', 'BDC', 'NA', 'N.A.', 'PBC', 'SA', 'AG', 'NV', 'BV', 'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'I', 'V', 'X']);
function readable(name) {
  if (!name || name !== name.toUpperCase() || !/[A-Z]{2}/.test(name)) return name;
  return name.replace(/[A-Z0-9.&'-]+/g, (w) => {
    if (KEEP.has(w) || !/[AEIOUY]/.test(w) || /\d/.test(w)) return w === 'INC' ? 'Inc' : w;
    return w[0] + w.slice(1).toLowerCase();
  });
}
// Contacts look like "DAVID SMITH (Executive Officer)": fix the name part only
const readableContact = (c) => c.replace(/^[^(]+/, (n) => readable(n.trim()) + ' ');
// US places keep the state code ("Austin, TX"); elsewhere show the country ("Lagos, Nigeria")
const placeName = (code) => PLACES[code] || code;
const fmtDate = (s) => d3.utcFormat('%b %-d, %Y')(new Date(s + 'T00:00:00Z'));
const secUrl = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${acc}-index.htm`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const link = (href, text) => { const a = el('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };

// ---------- filtering ----------
function filtered() {
  const view = state.view;
  const min = state.min != null ? Number(state.min) : (view === 'companies' ? 1e6 : 0);
  const noise = state.noise || view === 'all';
  const okFlag = (r) => !r.flag || (view === 'funds' && r.flag === 'Parallel vehicle');
  const q = state.q.trim().toLowerCase();
  const latest = d3.max(filings, (r) => r.filed);
  const cutoff = new Date(Date.parse(latest + 'T00:00:00Z') - Number(state.days) * 864e5).toISOString().slice(0, 10);
  let rows = filings.filter((r) =>
    r.filed > cutoff &&
    (view === 'all' || (view === 'funds' ? r.kind === 'Fund' : r.kind === 'Company')) &&
    (noise || okFlag(r)) &&
    (!state.again || r.past_raises > 0) &&
    (view !== 'companies' || noise || r.entity === 'Corp') &&
    (!min || (r.amount ?? 0) >= min) &&
    (!state.sector || r.sector === state.sector) &&
    (!state.fund || r.fund_type === state.fund) &&
    (!state.state || r.state === state.state) &&
    (!q || r.company.toLowerCase().includes(q) || r.city.toLowerCase().includes(q) || r.industry.toLowerCase().includes(q)))
    .map((r) => ({ ...r, vehicles: 1 }));
  if (view === 'companies') {
    // One row per company, at its latest filing
    const seen = new Set();
    rows = rows.sort((a, b) => d3.descending(a.filed, b.filed)).filter((r) => !seen.has(r.cik) && seen.add(r.cik));
  }
  if (view === 'funds') {
    // One row per fund family: keep the main (non-parallel) vehicle, count the rest, take the largest target
    rows = Array.from(d3.group(rows, (r) => r.fund_key || r.accession).values(), (g) => {
      const main = g.slice().sort((a, b) => (!!a.flag - !!b.flag) || d3.ascending(a.filed, b.filed))[0];
      const amts = g.map((r) => r.amount).filter((a) => a != null);
      return { ...main, vehicles: g.length, amount: amts.length ? d3.max(amts) : null };
    });
  }
  return rows;
}

function sorted(rows) {
  const sort = state.sort || (state.view === 'funds' ? 'fundno' : 'date');
  const newest = (a, b) => d3.descending(a.filed, b.filed);
  rows = rows.slice();
  if (sort === 'amount') rows.sort((a, b) => ((b.amount || 0) - (a.amount || 0)) || newest(a, b));
  else if (sort === 'again') rows.sort((a, b) => (b.past_raises - a.past_raises) || newest(a, b));
  else if (sort === 'fundno') rows.sort((a, b) => ((b.fund_no ?? -1) - (a.fund_no ?? -1)) || newest(a, b));
  else rows.sort(newest);
  return rows;
}

// ---------- drawing ----------
function amountText(r) { return r.amount == null ? 'Open-ended' : money(r.amount) + (r.kind === 'Fund' ? ' target' : ''); }

// Under the name: fund number and merged vehicles, or the raised-before tag with expandable history
function extras(r) {
  const box = el('div');
  if (r.kind === 'Fund') {
    const bits = [];
    if (r.fund_no != null) bits.push('Fund #' + r.fund_no);
    if (r.vehicles > 1) bits.push(r.vehicles + ' vehicles merged');
    if (bits.length) box.appendChild(el('small', null, bits.join(' · ')));
  } else if (r.history) {
    const items = r.history.split(';').map((h) => h.split('|'));
    if (r.past_raises > 0) box.appendChild(el('span', 'again', 'Raised before'));
    const det = el('details', 'hist');
    det.appendChild(el('summary', null, `See ${items.length} earlier Form D${items.length > 1 ? 's' : ''}`));
    const ul = el('ul');
    for (const [d, amt, acc] of items.slice(0, 12)) {
      const li = el('li');
      li.append(link(secUrl(r.cik, acc), fmtDate(d)), ': ' + (amt === '' ? 'amount not given' : money(Number(amt)) + ' sold'));
      ul.appendChild(li);
    }
    if (items.length > 12) ul.appendChild(el('li', null, `…and ${items.length - 12} more`));
    det.appendChild(ul); box.appendChild(det);
  }
  return box;
}

// Nothing matched: say so and offer one-click ways out
function emptyState() {
  const box = el('div', 'empty');
  box.appendChild(el('p', null, 'Nothing matches these filters.'));
  if (state.days !== '365') {
    const b = el('button', 'btn', 'Search the last 12 months'); b.type = 'button';
    b.onclick = () => set('days', '365'); box.appendChild(b);
  }
  const r = el('button', 'btn', 'Reset all filters'); r.type = 'button';
  r.onclick = () => { state = { ...defaults(), view: state.view }; render(); }; box.appendChild(r);
  return box;
}

function drawList(rows) {
  const tb = $('table').querySelector('tbody'), cards = $('cards');
  tb.replaceChildren(); cards.replaceChildren();
  if (!rows.length) {
    const td = tb.insertRow().insertCell(); td.colSpan = 7; td.className = 'empty';
    td.appendChild(emptyState());
    cards.appendChild(emptyState());
  }
  for (const r of rows.slice(0, state.limit)) {
    const url = secUrl(r.cik, r.accession);
    const tr = tb.insertRow();
    const c0 = tr.insertCell(); c0.className = 'nowrap'; c0.textContent = fmtDate(r.filed);
    const co = tr.insertCell(); co.className = 'co'; co.append(link(url, r.company), extras(r));
    if (r.flag) co.appendChild(el('span', 'flag', r.flag));
    const c2 = tr.insertCell(); c2.className = 'nowrap'; c2.textContent = r.place;
    tr.insertCell().textContent = r.kind === 'Fund' ? (r.fund_type || 'Fund') : r.industry;
    const am = tr.insertCell(); am.className = 'num'; am.textContent = amountText(r);
    tr.insertCell().textContent = r.contact || '—';
    tr.insertCell().appendChild(link(r.website_url, 'Website'));

    // Phone layout: one card per row
    const c = el('div', 'cardrow');
    const top = el('div', 'top');
    const nm = el('span', 'name'); nm.appendChild(link(url, r.company));
    top.append(nm, el('span', 'amt', amountText(r)));
    c.append(top, el('div', 'meta', [fmtDate(r.filed), r.place, r.kind === 'Fund' ? r.fund_type : r.industry].filter(Boolean).join(' · ')));
    if (r.contact) c.appendChild(el('div', null, r.contact));
    c.appendChild(extras(r));
    const links = el('div'); links.appendChild(link(r.website_url, 'Website'));
    if (r.flag) links.append(' ', el('span', 'flag', r.flag));
    c.appendChild(links); cards.appendChild(c);
  }
  const more = $('more');
  more.hidden = rows.length <= state.limit;
  more.textContent = `Showing ${count(Math.min(rows.length, state.limit))} of ${count(rows.length)}. Load more`;
}

const tip = {
  show(ev, lines) {
    const t = $('tip');
    t.replaceChildren(...lines.map((l, i) => { const d = el('div', null, l); if (!i) d.style.fontWeight = '600'; return d; }));
    t.hidden = false;
    let x = ev.clientX + 12;
    if (x + t.offsetWidth > window.innerWidth) x = ev.clientX - t.offsetWidth - 12;
    t.style.left = Math.max(0, x) + 'px'; t.style.top = (ev.clientY + 12) + 'px';
  },
  hide() { $('tip').hidden = true; }
};

function hbar(box, rows, label, onClick, selected) {
  box.replaceChildren();
  if (!rows.length) { box.textContent = 'Nothing matches these filters.'; return; }
  const W = box.clientWidth || 320, barH = 22, gap = 6;
  const svg = d3.select(box).append('svg').attr('role', 'img');
  const probe = svg.append('g');
  const widest = d3.max(rows, (r) => probe.append('text').text(r[label]).node().getComputedTextLength()) || 60;
  const valW = d3.max(rows, (r) => probe.append('text').text(count(r.count)).node().getComputedTextLength()) || 30;
  probe.remove();
  const left = Math.min(widest + 10, W * 0.45), H = rows.length * (barH + gap);
  svg.attr('height', H).attr('viewBox', `0 0 ${W} ${H}`);
  const x = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.count) || 1]).range([0, Math.max(10, W - left - valW - 10)]);
  const g = svg.selectAll('g').data(rows).join('g').attr('transform', (r, i) => `translate(0,${i * (barH + gap)})`);
  g.append('text').attr('x', left - 8).attr('y', barH / 2).attr('dy', '0.35em').attr('text-anchor', 'end').text((r) => r[label]);
  g.append('rect').attr('class', 'bar').attr('x', left).attr('height', barH).attr('rx', 3)
    .attr('width', (r) => Math.max(1, x(r.count)))
    .style('fill', (r) => selected && selected !== r[label] ? 'var(--dim)' : 'var(--accent)')
    .on('mousemove', (ev, r) => tip.show(ev, [r[label], count(r.count) + ' filings', money(r.total) + ' raised']))
    .on('mouseleave', tip.hide)
    .on('click', (ev, r) => onClick(r));
  g.append('text').attr('x', (r) => left + x(r.count) + 6).attr('y', barH / 2).attr('dy', '0.35em').text((r) => count(r.count));
}

function weekChart(box, rows) {
  box.replaceChildren();
  const weeks = Array.from(d3.rollup(rows, (v) => ({ count: v.length, total: d3.sum(v, (r) => r.amount || 0) }),
    (r) => d3.utcMonday.floor(new Date(r.filed + 'T00:00:00Z')).toISOString().slice(0, 10)), ([week, s]) => ({ week, ...s }))
    .sort((a, b) => d3.ascending(a.week, b.week));
  if (!weeks.length) { box.textContent = 'Nothing matches these filters.'; return; }
  const W = box.clientWidth || 600, H = 200, m = { t: 8, r: 8, b: 24, l: 40 };
  const svg = d3.select(box).append('svg').attr('height', H).attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img');
  const x = d3.scaleBand().domain(weeks.map((r) => r.week)).range([m.l, W - m.r]).padding(0.2);
  const y = d3.scaleLinear().domain([0, d3.max(weeks, (r) => r.count) || 1]).nice().range([H - m.b, m.t]);
  svg.append('g').attr('class', 'grid-line').attr('transform', `translate(${m.l},0)`)
    .call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(d3.format('~s'))).call((g) => g.select('.domain').remove());
  const fmt = (s) => d3.utcFormat('%b %-d')(new Date(s + 'T00:00:00Z'));
  const every = Math.ceil(weeks.length / Math.max(1, Math.floor((W - m.l) / 56)));
  svg.append('g').attr('transform', `translate(0,${H - m.b})`)
    .call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickFormat((s, i) => i % every ? '' : fmt(s)));
  svg.append('g').selectAll('rect').data(weeks).join('rect')
    .attr('x', (r) => x(r.week)).attr('width', x.bandwidth()).attr('y', (r) => y(r.count)).attr('height', (r) => Math.max(0, y(0) - y(r.count)))
    .style('fill', 'var(--accent)')
    .on('mousemove', (ev, r) => tip.show(ev, ['Week of ' + fmt(r.week), count(r.count) + ' filings', money(r.total) + ' raised']))
    .on('mouseleave', tip.hide);
}

function render() {
  const view = state.view, funds = view === 'funds';
  // Sync the controls with the state
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  $('wrap-sector').hidden = funds; $('wrap-fund').hidden = !funds;
  $('wrap-noise').hidden = view === 'all'; $('wrap-again').hidden = funds;
  $('f-q').value = state.q; $('f-days').value = state.days; $('f-sector').value = state.sector;
  $('f-fund').value = state.fund; $('f-state').value = state.state;
  $('f-min').value = state.min != null ? state.min : (view === 'companies' ? '1000000' : '0');
  $('f-sort').value = state.sort || (funds ? 'fundno' : 'date');
  $('f-sort').querySelector('[value=fundno]').hidden = !funds;
  $('f-sort').querySelector('[value=again]').hidden = funds;
  $('f-noise').checked = state.noise; $('f-again').checked = state.again;
  // Show how many of the tucked-away filters are changed from the default
  const extra = (state.min != null) + state.again + state.noise;
  $('f-more').textContent = extra ? `More filters (${extra})` : 'More filters';
  $('f-more').classList.toggle('active', extra > 0);
  $('th-amount').textContent = funds ? 'Target' : 'Raised';

  const rows = sorted(filtered());
  const amts = rows.map((r) => r.amount).filter((a) => a != null && a > 0);
  const top = d3.greatest(d3.rollups(rows, (v) => v.length, (r) => r.state), (d) => d[1]);
  drawSummary(rows, top);
  saveUrl();

  drawList(rows);
  weekChart($('chart-week'), rows);
  const mixKey = funds ? (r) => r.fund_type || 'Not given' : (r) => r.sector;
  const mix = Array.from(d3.rollup(rows, (v) => ({ count: v.length, total: d3.sum(v, (r) => r.amount || 0) }), mixKey), ([group, s]) => ({ group, ...s }))
    .sort((a, b) => b.count - a.count);
  $('h-mix').textContent = funds ? 'By fund type' : 'By sector';
  const curMix = funds ? state.fund : state.sector;
  hbar($('chart-mix'), mix, 'group', (r) => set(funds ? 'fund' : 'sector', curMix === r.group ? '' : r.group), curMix);
  const states = Array.from(d3.rollup(rows, (v) => ({ count: v.length, total: d3.sum(v, (r) => r.amount || 0) }), (r) => r.state || '—'), ([st, s]) => ({ state: st, ...s }))
    .sort((a, b) => b.count - a.count).slice(0, 15);
  hbar($('chart-state'), states, 'state', (r) => set('state', state.state === r.state ? '' : r.state), state.state);
}

// One line instead of stat cards: how many, what they are, over what window
function drawSummary(rows, top) {
  const view = state.view, n = rows.length;
  const min = state.min != null ? Number(state.min) : (view === 'companies' ? 1e6 : 0);
  const days = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last 12 months' }[state.days];
  const noun = view === 'companies' ? (n === 1 ? 'company' : 'companies') : view === 'funds' ? (n === 1 ? 'new fund' : 'new funds') : (n === 1 ? 'filing' : 'filings');
  const what = view === 'companies' ? (min ? `raised ${money(min)}+` : 'raised money') : view === 'funds' ? (min ? `targeting ${money(min)}+` : 'launched') : 'were filed';
  const where = state.state ? ` in ${placeName(state.state)}` : (top && n ? `. Most in ${placeName(top[0])}` : '');
  const box = $('summary'); box.replaceChildren();
  const b = el('b', null, `${count(n)} ${noun}`);
  box.append(b, ` ${what} in the ${days}${where}.`);
  box.appendChild(el('br'));
  box.appendChild(el('span', 'muted', HINTS[view]));
}

function set(key, value) { state = { ...state, [key]: value, limit: PAGE }; render(); }

// Filters live in the URL (?view=funds&state=TX...) so a search can be bookmarked or shared
const URL_KEYS = ['view', 'q', 'days', 'sector', 'fund', 'state', 'min', 'sort', 'noise', 'again'];
function saveUrl() {
  const d = defaults(), p = new URLSearchParams();
  for (const k of URL_KEYS) if (state[k] != null && state[k] !== d[k] && state[k] !== '') p.set(k, state[k] === true ? '1' : state[k]);
  try { history.replaceState(null, '', p.toString() ? '?' + p : location.pathname); } catch (e) { /* some embedded viewers block this */ }
}
function loadUrl() {
  const p = new URLSearchParams(location.search);
  for (const k of URL_KEYS) if (p.has(k)) state[k] = (k === 'noise' || k === 'again') ? p.get(k) === '1' : p.get(k);
  if (!['companies', 'funds', 'all'].includes(state.view)) state.view = 'companies';
}

// ---------- controls ----------
function wire() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    state = { ...state, view: b.dataset.view, min: null, sector: '', fund: '', sort: null, again: false, limit: PAGE }; render();
  }));
  let timer;
  $('f-q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => set('q', e.target.value), 250); });
  for (const [id, key] of [['f-days', 'days'], ['f-sector', 'sector'], ['f-fund', 'fund'], ['f-state', 'state'], ['f-min', 'min'], ['f-sort', 'sort']]) {
    $(id).addEventListener('change', (e) => set(key, e.target.value));
  }
  $('f-noise').addEventListener('change', (e) => set('noise', e.target.checked));
  $('f-again').addEventListener('change', (e) => set('again', e.target.checked));
  $('f-clear').addEventListener('click', () => { state = defaults(); render(); });
  $('f-more').addEventListener('click', () => {
    const open = $('more-filters').hidden;
    $('more-filters').hidden = !open; $('f-more').setAttribute('aria-expanded', String(open));
  });
  $('more').addEventListener('click', () => { state.limit += PAGE; render(); });
  // Load more automatically when the button scrolls into view
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !$('more').hidden) $('more').click(); }, { rootMargin: '300px' }).observe($('more'));
  $('download').addEventListener('click', () => {
    const rows = sorted(filtered()).map(({ amount, place, website_url, vehicles, ...r }) => r);
    const blob = new Blob([d3.csvFormat(rows)], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'form-d-' + state.view + '.csv'; a.click();
  });
  let resize;
  window.addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(render, 200); });
}

// ---------- load ----------
async function main() {
  const [rows, meta] = await Promise.all([d3.csv('data/filings.csv'), d3.json('data/meta.json')]);
  filings = rows.map((r) => {
    const fund = r.kind === 'Fund';
    return {
      ...r,
      // Companies: amount sold. Funds: target size, since new funds usually report $0 sold.
      amount: fund ? (r.offering_amt === '' ? null : Number(r.offering_amt)) : (Number(r.amount_sold) || 0),
      past_raises: Number(r.past_raises) || 0,
      fund_no: r.fund_no === '' ? null : Number(r.fund_no),
      company: readable(r.company),
      // SEC labels like "Other Technology" read better as "Technology"
      industry: r.industry.replace(/^Other (?=\S)/, ''),
      contact: r.contact ? readableContact(r.contact).trim() : '',
      place: titleCase(r.city) + (r.state ? ', ' + placeName(r.state) : ''),
      // DuckDuckGo's "\" prefix jumps straight to the top result, usually the company's homepage
      website_url: 'https://duckduckgo.com/?q=' + encodeURIComponent('\\' + r.company + ' ' + titleCase(r.city) + ' official site')
    };
  });
  $('updated').textContent = 'Filings through ' + fmtDate(meta.latest_filed) + '.';
  for (const s of SECTORS) $('f-sector').add(new Option(s, s));
  const byState = d3.rollups(filings, (v) => v.length, (r) => r.state).filter((d) => d[0]).sort((a, b) => b[1] - a[1]);
  // US states first by count, then other countries
  const us = byState.filter(([s]) => !PLACES[s]), abroad = byState.filter(([s]) => PLACES[s]);
  for (const [s, n] of us) $('f-state').add(new Option(`${s} (${count(n)})`, s));
  if (abroad.length) {
    const g = document.createElement('optgroup'); g.label = 'Outside the US';
    for (const [s, n] of abroad.sort((a, b) => d3.ascending(PLACES[a[0]], PLACES[b[0]]))) g.appendChild(new Option(`${PLACES[s]} (${count(n)})`, s));
    $('f-state').appendChild(g);
  }
  $('table-note').textContent = 'Company names open the SEC filing. "Website" jumps to the top web result for the company, usually its homepage. More rows load as you scroll.';
  loadUrl();
  if (state.min != null || state.again || state.noise) { $('more-filters').hidden = false; $('f-more').setAttribute('aria-expanded', 'true'); }
  wire();
  render();
}

main().catch((e) => { $('table-note').textContent = 'Couldn’t load the data: ' + e.message; });
