// Form D Tracker: loads docs/data/filings.csv once, then filters, sorts and draws in the browser.
// Plain JavaScript; d3 is only used for CSV parsing and number/date formats. Styling is Tailwind classes.

const SECTORS = ['Technology', 'Health care', 'Energy', 'Manufacturing', 'Business Services', 'Retail & restaurants',
  'Financial services', 'Real estate', 'Agriculture', 'Travel', 'Other'];
const HINTS = {
  companies: 'Corporations only, one row per company, likely noise hidden. Click a row for the named contact and past raises.',
  funds: 'One row per fund (parallel vehicles merged), ranked by fund number: a Fund IV comes from a more established firm than a Fund I. Amounts are target fund sizes.',
  all: 'Every new Form D, noise included. Flagged rows say why they are probably not hiring.'
};
const PAGE = 100;

// Everything the reader can change lives in `state`; render() redraws from it.
const defaults = () => ({ view: 'companies', q: '', days: '30', sector: '', fund: '', state: '', min: null, sort: null, noise: false, again: false, limit: PAGE });
let state = defaults();
let filings = [];
let latest = '';
let current = [];   // rows currently listed, so a click can find its row

const $ = (id) => document.getElementById(id);
const money = (v) => v == null || isNaN(v) ? '—' : (v === 0 ? '$0' : '$' + d3.format('.3~s')(v).replace('G', 'B'));
const count = (v) => v == null ? '—' : d3.format(',')(v);
const titleCase = (s) => (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const fmtDate = (s) => d3.utcFormat('%b %-d, %Y')(new Date(s + 'T00:00:00Z'));
const secUrl = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${acc}-index.htm`;
// Values from the data go into HTML strings, so escape them
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ALL-CAPS names become Title Case; legal suffixes, roman numerals and vowel-less acronyms stay as-is
const KEEP = new Set(['LLC', 'LP', 'LLP', 'LLLP', 'L.P.', 'L.L.C.', 'GP', 'USA', 'US', 'U.S.', 'AI', 'REIT', 'SPV', 'BDC', 'NA', 'N.A.', 'PBC', 'SA', 'AG', 'NV', 'BV', 'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'I', 'V', 'X']);
function readable(name) {
  if (!name || name !== name.toUpperCase() || !/[A-Z]{2}/.test(name)) return name;
  return name.replace(/[A-Z0-9.&'-]+/g, (w) => {
    if (KEEP.has(w) || !/[AEIOUY]/.test(w) || /\d/.test(w)) return w;
    return w[0] + w.slice(1).toLowerCase();
  });
}
// US places keep the state code ("Austin, TX"); elsewhere show the country ("Lagos, Nigeria")
const placeName = (code) => PLACES[code] || code;

// ---------- filtering ----------
function filterRows(view) {
  const min = state.min != null ? Number(state.min) : (view === 'companies' ? 1e6 : 0);
  const noise = state.noise || view === 'all';
  const okFlag = (r) => !r.flag || (view === 'funds' && r.flag === 'Parallel vehicle');
  const q = state.q.trim().toLowerCase();
  const cutoff = new Date(Date.parse(latest + 'T00:00:00Z') - Number(state.days) * 864e5).toISOString().slice(0, 10);
  let rows = filings.filter((r) =>
    r.filed > cutoff &&
    (view === 'all' || (view === 'funds' ? r.kind === 'Fund' : r.kind === 'Company')) &&
    (noise || okFlag(r)) &&
    (!state.again || view === 'funds' || r.past_raises > 0) &&
    (view !== 'companies' || noise || r.entity === 'Corp') &&
    (!min || (r.amount ?? 0) >= min) &&
    (view === 'funds' || !state.sector || r.sector === state.sector) &&
    (view !== 'funds' || !state.fund || r.fund_type === state.fund) &&
    (!state.state || r.state === state.state) &&
    (!q || r.search.includes(q)))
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

const sortKey = () => state.sort || (state.view === 'funds' ? 'fundno' : 'date');
function sorted(rows) {
  const sort = sortKey();
  const newest = (a, b) => d3.descending(a.filed, b.filed);
  rows = rows.slice();
  if (sort === 'amount') rows.sort((a, b) => ((b.amount || 0) - (a.amount || 0)) || newest(a, b));
  else if (sort === 'fundno') rows.sort((a, b) => ((b.fund_no ?? -1) - (a.fund_no ?? -1)) || newest(a, b));
  else rows.sort(newest);
  return rows;
}

// ---------- drawing ----------
const amountText = (r) => r.amount == null ? 'Open-ended' : money(r.amount);
const contactParts = (c) => { const m = /^(.*?)\s*\((.*)\)\s*$/.exec(c || ''); return m ? [m[1], m[2]] : [c || '—', '']; };

function badge(r) {
  if (r.kind === 'Fund') {
    const bits = [];
    if (r.fund_no != null) bits.push('Fund #' + r.fund_no);
    if (r.vehicles > 1) bits.push(r.vehicles + ' vehicles');
    return bits.length ? `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm bg-light-secondary text-light-on-secondary font-label text-label-sm">${esc(bits.join(' · '))}</span>` : '';
  }
  if (r.past_raises > 0) return `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm bg-success text-on-success font-label text-label-sm">${r.past_raises} prior ${r.past_raises === 1 ? 'raise' : 'raises'}</span>`;
  return '';
}
const flagTag = (r) => r.flag ? `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-label text-label-sm">${esc(r.flag)}</span>` : '';
const links = (r) => `
  <a href="${esc(secUrl(r.cik, r.accession))}" target="_blank" rel="noopener noreferrer" data-stop class="fd-link text-light-primary"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">open_in_new</span>SEC Form D</a>
  <a href="${esc(r.website_url)}" target="_blank" rel="noopener noreferrer" data-stop class="fd-link text-light-on-surface"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">language</span>Website</a>`;

function drawList(rows) {
  const shown = rows.slice(0, state.limit);
  current = shown;
  const empty = !rows.length;
  $('empty-state').classList.toggle('hidden', !empty);
  $('empty-state').classList.toggle('flex', empty);
  $('empty-year-btn').hidden = state.days === '365';
  $('tablewrap').hidden = empty;
  $('cards').hidden = empty;

  $('tbody').innerHTML = shown.map((r, i) => {
    const [name, role] = contactParts(r.contact);
    return `<tr data-i="${i}" tabindex="0" class="hover:bg-light-surface-container-low focus:bg-light-surface-container-low cursor-pointer">
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex items-center gap-gutter-sm flex-wrap"><span class="font-title text-title-md text-light-on-surface">${esc(r.company)}</span>${badge(r)}${flagTag(r)}</div></td>
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex flex-col gap-gutter-xs">
        <span class="font-body text-body-md text-light-on-surface">${esc(r.place)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(r.kind === 'Fund' ? (r.fund_type || 'Fund') : r.industry)}</span>
      </div></td>
      <td class="px-gutter-md py-gutter-md align-top text-right"><span class="font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap">${esc(amountText(r))}</span></td>
      <td class="px-gutter-md py-gutter-md align-top"><span class="font-mono text-mono-sm tabular-nums text-light-on-surface-variant whitespace-nowrap">${esc(fmtDate(r.filed))}</span></td>
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex flex-col gap-gutter-xs">
        <span class="font-body text-body-md text-light-on-surface">${esc(name)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(role)}</span>
      </div></td>
      <td class="px-gutter-md py-gutter-md align-top text-right"><div class="inline-flex items-center justify-end gap-gutter-xs">${links(r)}</div></td>
    </tr>`;
  }).join('');

  // Phone: one card per row
  $('cards').innerHTML = shown.map((r, i) => {
    const [name, role] = contactParts(r.contact);
    return `<li data-i="${i}" tabindex="0" class="rounded border border-light-outline-variant bg-light-surface-container-lowest p-gutter-md flex flex-col gap-gutter-xs cursor-pointer">
      <div class="flex items-start justify-between gap-gutter-sm">
        <span class="font-title text-title-md text-light-on-surface">${esc(r.company)}</span>
        <span class="font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap">${esc(amountText(r))}</span>
      </div>
      <span class="font-body text-body-sm text-light-on-surface-variant">${esc([fmtDate(r.filed), r.place, r.kind === 'Fund' ? r.fund_type : r.industry].filter(Boolean).join(' · '))}</span>
      ${r.contact ? `<span class="font-body text-body-sm text-light-on-surface">${esc(name)}${role ? ` <span class="text-light-on-surface-variant">· ${esc(role)}</span>` : ''}</span>` : ''}
      <div class="flex flex-wrap items-center gap-gutter-xs">${badge(r)}${flagTag(r)}</div>
      <div class="flex flex-wrap gap-gutter-xs pt-gutter-xs">${links(r)}</div>
    </li>`;
  }).join('');

  $('more').hidden = rows.length <= state.limit;
  $('more').textContent = `Showing ${count(shown.length)} of ${count(rows.length)} · Load more`;
}

function openDrawer(r) {
  const [name, role] = contactParts(r.contact);
  const fund = r.kind === 'Fund';
  $('drawer-title').textContent = r.company;
  $('drawer-subtitle').textContent = [r.place, fund ? r.fund_type : r.industry].filter(Boolean).join(' · ');
  $('drawer-cik').textContent = 'SEC CIK ' + r.cik;
  $('drawer-amount').textContent = amountText(r) + (r.amount == null ? '' : fund ? ' target' : ' sold');
  $('drawer-date').textContent = 'Filed ' + fmtDate(r.filed);
  $('drawer-sec').href = secUrl(r.cik, r.accession);
  $('drawer-web').href = r.website_url;
  $('drawer-contact').textContent = name;
  $('drawer-role').textContent = role;
  $('drawer-place').textContent = r.place;
  $('drawer-flag').classList.toggle('hidden', !r.flag);
  $('drawer-flag').textContent = r.flag ? 'Likely noise: ' + r.flag : '';

  const b = $('drawer-badge');
  b.className = 'inline-flex items-center px-gutter-sm py-0.5 rounded-sm font-label text-label-sm ' +
    (fund ? 'bg-light-secondary text-light-on-secondary' : r.past_raises > 0 ? 'bg-success text-on-success' : 'bg-light-surface-container text-light-on-surface-variant');
  b.textContent = fund ? (r.fund_no != null ? 'Fund #' + r.fund_no : 'New fund') + (r.vehicles > 1 ? ` · ${r.vehicles} vehicles merged` : '')
    : r.past_raises > 0 ? `${r.past_raises} prior ${r.past_raises === 1 ? 'raise' : 'raises'}` : 'First Form D since 2019';

  // Earlier Form Ds from the same company (same CIK), newest first: "date|amount|accession;..."
  const items = r.history ? r.history.split(';').map((h) => h.split('|')) : [];
  $('drawer-hist-heading').textContent = fund ? 'Earlier Form Ds' : 'Other Form D filings (2019 to now)';
  $('drawer-hist').innerHTML = items.length ? items.map(([d, amt, acc]) => `
    <li class="p-gutter-md flex items-center justify-between gap-gutter-md">
      <a href="${esc(secUrl(r.cik, acc))}" target="_blank" rel="noopener noreferrer" class="font-body text-body-sm text-light-primary hover:underline">Form D · ${esc(fmtDate(d))}</a>
      <span class="font-mono text-mono-md text-light-on-surface tabular-nums">${amt === '' ? 'Not given' : esc(money(Number(amt)))}</span>
    </li>`).join('')
    : `<li class="p-gutter-md font-body text-body-sm text-light-on-surface-variant">${fund ? 'Earlier funds from the same firm are not linked yet.' : 'No earlier Form D filings recorded since 2019.'}</li>`;

  $('drawer-backdrop').classList.remove('hidden');
  $('drawer').classList.remove('hidden'); $('drawer').classList.add('flex');
  $('drawer-close').focus();
}
function closeDrawer() {
  $('drawer').classList.add('hidden'); $('drawer').classList.remove('flex');
  $('drawer-backdrop').classList.add('hidden');
}

function render() {
  const view = state.view, funds = view === 'funds';
  // Sync the controls with the state
  document.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  $('view-hint').textContent = HINTS[view];
  $('wrap-sector').hidden = funds; $('wrap-fund').hidden = !funds;
  $('wrap-noise').hidden = view === 'all'; $('wrap-again').hidden = funds;
  if (document.activeElement !== $('f-q')) $('f-q').value = state.q;
  $('f-days').value = state.days; $('f-sector').value = state.sector;
  $('f-fund').value = state.fund; $('f-state').value = state.state;
  $('f-min').value = state.min != null ? state.min : (view === 'companies' ? '1000000' : '0');
  $('min-label').textContent = funds ? 'Target fund size' : 'Amount raised';
  $('th-amount').textContent = funds ? 'Target' : 'Raised';
  $('f-sort').value = sortKey();
  $('f-sort').querySelector('[value=fundno]').hidden = !funds;
  $('f-noise').checked = state.noise; $('f-again').checked = state.again;
  document.querySelectorAll('.fd-sort').forEach((b) => {
    const on = b.dataset.sort === sortKey();
    b.classList.toggle('text-light-primary', on); b.classList.toggle('text-light-on-surface-variant', !on);
    b.querySelector('.material-symbols-outlined').textContent = on ? 'arrow_downward' : '';
    b.closest('th').setAttribute('aria-sort', on ? 'descending' : 'none');
  });

  const lists = { companies: filterRows('companies'), funds: filterRows('funds'), all: filterRows('all') };
  for (const v in lists) $('count-' + v).textContent = count(lists[v].length);
  const rows = sorted(lists[view]);
  const d = defaults();
  const active = state.q || state.state || state.sector || state.fund || state.days !== d.days || state.min != null || state.again || state.noise;
  $('reset-btn').classList.toggle('hidden', !active);
  const days = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last 12 months' }[state.days];
  $('results-summary').textContent = `${count(rows.length)} in the ${days}${state.state ? ' in ' + placeName(state.state) : ''}`;
  drawList(rows);
  saveUrl();
}

// The stat strip describes the last 30 days as a whole, not the current filters
function drawStats() {
  const corp = (r) => r.kind === 'Company' && !r.flag && r.entity === 'Corp' && r.amount >= 1e6;
  const cutoff = (n) => new Date(Date.parse(latest + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
  const c30 = cutoff(30), c7 = cutoff(7);
  const companies = new Set(filings.filter((r) => corp(r) && r.filed > c30).map((r) => r.cik));
  const week = new Set(filings.filter((r) => corp(r) && r.filed > c7).map((r) => r.cik));
  const funds = new Set(filings.filter((r) => r.kind === 'Fund' && r.filed > c30 && (!r.flag || r.flag === 'Parallel vehicle')).map((r) => r.fund_key || r.accession));
  $('stat-companies').textContent = count(companies.size);
  $('stat-companies-week').textContent = `+${count(week.size)} this week`;
  $('stat-funds').textContent = count(funds.size);
  $('stat-noise').textContent = count(filings.filter((r) => r.flag && r.filed > c30).length);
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
  document.querySelectorAll('[role=tab]').forEach((b) => b.addEventListener('click', () => {
    state = { ...state, view: b.dataset.view, min: null, sort: null, limit: PAGE }; render();
  }));
  let timer;
  $('search-form').addEventListener('submit', (e) => { e.preventDefault(); set('q', $('f-q').value); });
  $('f-q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => set('q', e.target.value), 250); });
  for (const [id, key] of [['f-days', 'days'], ['f-sector', 'sector'], ['f-fund', 'fund'], ['f-state', 'state'], ['f-min', 'min'], ['f-sort', 'sort']]) {
    $(id).addEventListener('change', (e) => set(key, e.target.value));
  }
  document.querySelectorAll('.fd-sort').forEach((b) => b.addEventListener('click', () => set('sort', b.dataset.sort)));
  $('f-noise').addEventListener('change', (e) => set('noise', e.target.checked));
  $('f-again').addEventListener('change', (e) => set('again', e.target.checked));
  const reset = () => { state = { ...defaults(), view: state.view }; render(); };
  $('reset-btn').addEventListener('click', reset);
  $('empty-reset-btn').addEventListener('click', reset);
  $('empty-year-btn').addEventListener('click', () => set('days', '365'));
  $('more').addEventListener('click', () => { state.limit += PAGE; render(); });
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !$('more').hidden) $('more').click(); }, { rootMargin: '300px' }).observe($('more'));

  // Click or Enter on a row/card opens the drawer; the link buttons inside don't
  const open = (e) => {
    if (e.target.closest('[data-stop]')) return;
    const el = e.target.closest('[data-i]');
    if (el && (e.type === 'click' || e.key === 'Enter')) openDrawer(current[Number(el.dataset.i)]);
  };
  for (const id of ['tbody', 'cards']) { $(id).addEventListener('click', open); $(id).addEventListener('keydown', open); }
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
}

// ---------- load ----------
async function main() {
  const [rows, meta] = await Promise.all([d3.csv('data/filings.csv'), d3.json('data/meta.json')]);
  filings = rows.map((r) => {
    const fund = r.kind === 'Fund';
    const company = readable(r.company);
    const contact = r.contact ? r.contact.replace(/^[^(]+/, (n) => readable(n.trim()) + ' ').trim() : '';
    const industry = r.industry.replace(/^Other (?=\S)/, '');   // "Other Technology" reads better as "Technology"
    const place = titleCase(r.city) + (r.state ? ', ' + placeName(r.state) : '');
    return {
      ...r, company, contact, industry, place,
      // Companies: amount sold. Funds: target size, since new funds usually report $0 sold.
      amount: fund ? (r.offering_amt === '' ? null : Number(r.offering_amt)) : (Number(r.amount_sold) || 0),
      past_raises: Number(r.past_raises) || 0,
      fund_no: r.fund_no === '' ? null : Number(r.fund_no),
      search: [company, r.city, industry, contact].join(' ').toLowerCase(),
      // DuckDuckGo's "\" prefix jumps straight to the top result, usually the company's homepage
      website_url: 'https://duckduckgo.com/?q=' + encodeURIComponent('\\' + company + ' ' + titleCase(r.city) + ' official site')
    };
  });
  latest = meta.latest_filed;
  $('badge-range').textContent = `${d3.utcFormat('%b %Y')(new Date(meta.earliest_filed + 'T00:00:00Z'))} – ${d3.utcFormat('%b %-d, %Y')(new Date(latest + 'T00:00:00Z'))}`;
  $('updated').textContent = 'Updated ' + d3.timeFormat('%b %-d, %-I:%M %p')(new Date(meta.built_at)) + ' · filings through ' + fmtDate(latest);
  for (const s of SECTORS) $('f-sector').add(new Option(s, s));
  // US states first by count, then other countries
  const byState = d3.rollups(filings, (v) => v.length, (r) => r.state).filter((d) => d[0]).sort((a, b) => b[1] - a[1]);
  for (const [s, n] of byState.filter(([s]) => !PLACES[s])) $('f-state').add(new Option(`${s} (${count(n)})`, s));
  const abroad = byState.filter(([s]) => PLACES[s]).sort((a, b) => d3.ascending(PLACES[a[0]], PLACES[b[0]]));
  if (abroad.length) {
    const g = document.createElement('optgroup'); g.label = 'Outside the US';
    for (const [s, n] of abroad) g.appendChild(new Option(`${PLACES[s]} (${count(n)})`, s));
    $('f-state').appendChild(g);
  }
  loadUrl();
  wire();
  drawStats();
  render();
}

main().catch((e) => { $('results-summary').textContent = 'Couldn’t load the data: ' + e.message; });
