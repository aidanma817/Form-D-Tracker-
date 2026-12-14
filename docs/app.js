// Form D Tracker: loads docs/data/filings.csv once, then filters, sorts and draws in the browser.
// Plain JavaScript; d3 is only used for CSV parsing and number/date formats. Styling is Tailwind classes.

const SECTORS = ['Technology', 'Health care', 'Aerospace & defense', 'Energy & climate', 'Oil, gas & mining', 'Manufacturing', 'Business Services', 'Retail & restaurants',
  'Financial services', 'Real estate', 'Agriculture', 'Travel', 'Other'];
const HINTS = {
  companies: 'One row per company, at its latest raise. Click a row for the named contact and past raises.',
  funds: 'One row per fund (parallel vehicles merged), ranked by fund number: a Fund IV comes from a more established firm than a Fund I. Venture capital and private equity only; pick Hedge fund or Other in Fund type to see those. Amounts are target fund sizes. Company filters (sector, hiring, H-1B, stage, raised before) don\'t apply here.',
  all: 'Every new Form D, noise included. Flagged rows say why they are probably not hiring.',
  browse: 'The map shows startups raising $1M+ (likely noise, public companies and corporate deals hidden) and follows every filter above, Date filed included. Click a bubble or a row to see the list.',
  saved: 'Companies and funds you saved, kept in this browser only (no account, nothing is sent anywhere). Each shows its latest Form D from the last 12 months, whatever the filters say. "New filing" means it filed again since you saved or last opened it.',
  people: 'Everyone named on the Form Ds of the companies and funds above (executives, directors, general partners), one row per name. Sector, hiring, H-1B, stage and "raised before" only exist for companies, so with any of them on, fund people drop out. Two people with the same name show as one, and LinkedIn links are searches, so check the match.'
};
const VIEW_NAMES = { companies: 'Companies', funds: 'New VC & PE funds', all: 'Every filing', people: 'People', saved: 'Saved', browse: 'Map & trends' };
const PAGE = 100;

// Everything the reader can change lives in `state`; render() redraws from it.
const defaults = () => ({ view: 'companies', q: '', days: '30', sector: '', fund: '', state: '', min: null, sort: null, noise: false, again: false, visa: '', junior: false, hiring: false, entry: false, intern: false, newonly: false, startup: true, stage: '', by: 'month', from: '', to: '', metro: '',
  mapview: 'metro', mapby: 'companies', limit: PAGE });
let state = defaults();
let filings = [];
let latest = '';
let current = [];
let jobsByCik = new Map();   // company CIK -> its public job board (pipeline/fetch_jobs.py)
let h1bYears = '';   // e.g. "FY2024–26", the fiscal years the H-1B counts cover
let markets = new Map();  // job market name -> [lon, lat], from data/places.csv
let usMap = null;         // state shapes (data/us-states.json), loaded the first time the map is drawn
// Search: every word typed must start a word in the name, city, industry or a person's name,
// so "ai" finds "Harvey AI" but not "Mountain View", and "robot" still finds "Robotics"
function matcher(q) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return () => true;
  // Two letters or fewer ("ai", "ar") must be a whole word, or "ai" would also find Aikido
  const res = words.map((w) => new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (w.length <= 2 ? '(?![a-z0-9])' : '')));
  return (r) => res.every((re) => re.test(r.search));
}

// ---------- Saved companies and "new since your last visit" ----------
// Both live in this browser's localStorage: no account, and nothing leaves the reader's device.
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private browsing or blocked: works for this visit only */ } }
};
let saved = store.get('fdt-saved', {});   // CIK -> { name, saved: date saved, seen: latest filing date the reader has seen }
let lastVisit = '';                        // latest filing date in the data on the reader's previous visit ('' on a first visit)
const isSaved = (r) => !!saved[r.cik];
const newFiling = (r) => !!saved[r.cik] && r.filed > saved[r.cik].seen;   // a saved company filed again
const isNew = (r) => !!lastVisit && r.filed > lastVisit;
function toggleSave(r) {
  if (saved[r.cik]) delete saved[r.cik];
  else saved[r.cik] = { name: r.company, saved: latest, seen: r.filed };
  store.set('fdt-saved', saved);
}
// The marks stay until the data changes, so reloading the page the same day doesn't clear them
function noteVisit() {
  const v = store.get('fdt-visit', {});
  if (v.cur !== latest) { lastVisit = v.cur || ''; store.set('fdt-visit', { prev: lastVisit, cur: latest }); }
  else lastVisit = v.prev || '';
}
// Saved view: each saved company or fund at its latest filing, any date; only the search applies
function savedRows(search = true) {
  const q = search ? state.q.trim().toLowerCase() : '', byCik = new Map();
  const hit = matcher(q);
  for (const r of filings) if (saved[r.cik] && hit(r)) {
    const b = byCik.get(r.cik);
    if (!b || r.filed > b.filed) byCik.set(r.cik, { ...r, vehicles: 1 });
  }
  return [...byCik.values()];
}
const saveBtn = (r) => `<button type="button" data-save data-stop aria-pressed="${isSaved(r)}" class="fd-link ${isSaved(r) ? 'text-light-primary' : 'text-light-on-surface-variant'}" title="${isSaved(r) ? 'Remove from Saved' : 'Save to come back to it (kept in this browser)'}"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">${isSaved(r) ? 'bookmark_added' : 'bookmark'}</span>${isSaved(r) ? 'Saved' : 'Save'}</button>`;
const newTag = (r) => newFiling(r) ? tag('bg-light-secondary text-light-on-secondary', 'New filing', 'Filed again since you saved or last opened it')
  : isNew(r) ? tag('bg-light-primary text-light-on-primary', 'New', `Filed since your last visit (data through ${fmtDate(lastVisit)})`) : '';

let shownRows = []; // every row in the current view, for Download CSV   // rows currently listed, so a click can find its row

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
// People's names: fix ALL-CAPS and all-lowercase words ("john SMITH" -> "John Smith"), leave mixed case alone
const personName = (n) => (n || '').split(/\s+/).map((w) =>
  (w === w.toLowerCase() || (w === w.toUpperCase() && w.length > 2)) ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w).join(' ');
// LinkedIn people search for "name + company" (Form D has no profile links). Legal suffixes only add noise to the search.
const shortCompany = (c) => c.replace(/[,.]?\s+(inc|corp|corporation|llc|l\.?l\.?c|l\.?p|lp|ltd|co|company|holdings)\.?$/i, '').replace(/,$/, '');
const linkedinUrl = (name, company) => 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(name + ' ' + shortCompany(company));
// US places keep the state code ("Austin, TX"); elsewhere show the country ("Lagos, Nigeria")
const placeName = (code) => PLACES[code] || code;

// ---------- filtering ----------
// The Funds tab is "New VC & PE funds": hedge and other funds only show when the Fund type filter asks for them
const VC_PE = ['Venture Capital Fund', 'Private Equity Fund'];
const FUND_TYPES = ['all', ...VC_PE, 'Hedge Fund', 'Other Investment Fund'];
const fundTypeOk = (r) => !state.fund ? VC_PE.includes(r.fund_type) : state.fund === 'all' || r.fund_type === state.fund;
const fundsTabName = () => !state.fund || VC_PE.includes(state.fund) ? 'New VC & PE funds' : 'New funds';
// perCompany=false keeps every raise (Browse adds them up); the Companies tab shows one row per company
function filterRows(view, perCompany = true) {
  const min = state.min != null ? Number(state.min) : (view === 'companies' ? 1e6 : 0);
  const noise = state.noise || view === 'all';
  const okFlag = (r) => !r.flag || (view === 'funds' && r.flag === 'Parallel vehicle');
  const hit = matcher(state.q);
  const days = DAY_OPTIONS.includes(String(state.days)) ? Number(state.days) : 30;
  const cutoff = new Date(Date.parse(latest + 'T00:00:00Z') - days * 864e5).toISOString().slice(0, 10);
  const inDates = state.from || state.to
    ? (r) => (!state.from || r.filed >= state.from) && (!state.to || r.filed <= state.to)
    : (r) => r.filed > cutoff;
  let rows = filings.filter((r) =>
    inDates(r) &&
    (view === 'all' || (view === 'funds' ? r.kind === 'Fund' : r.kind === 'Company')) &&
    (noise || okFlag(r)) &&
    (!state.again || view === 'funds' || r.past_raises > 0) &&
    (!state.visa || view === 'funds' || (r.h1b && r.h1b.lcas >= Number(state.visa))) &&
    (!state.junior || view === 'funds' || (r.h1b && r.h1b.junior > 0)) &&
    (!state.hiring || view === 'funds' || (r.jobs && r.jobs.us > 0)) &&
    (!state.entry || view === 'funds' || (r.jobs && r.jobs.usNewgrad > 0)) &&
    (!state.intern || view === 'funds' || (r.jobs && r.jobs.usIntern > 0)) &&
    (!state.newonly || isNew(r)) &&
    (!state.startup || view !== 'companies' || !r.established) &&
    (view !== 'companies' || noise || r.entity === 'Corp') &&
    (view === 'funds' || !state.sector || r.sector === state.sector) &&
    (view !== 'funds' || fundTypeOk(r)) &&
    (!state.state || r.state === state.state) &&
    (!state.metro || r.metro === state.metro) &&
    hit(r))
    .map((r) => ({ ...r, vehicles: 1 }));
  if (view !== 'funds') {
    // Two new Form Ds from one company on the same day are one raise: add the amounts up
    rows = Array.from(d3.group(rows, (r) => r.cik + '|' + r.filed).values(), (g) => g.length === 1 ? g[0] : mergeDay(g));
  }
  // Companies: apply the minimum to each raise before keeping one row per company, so a big raise isn't hidden by a later small one
  if (view === 'companies' && min) rows = rows.filter((r) => (r.amount ?? 0) >= min);
  // Estimated stage: one stage per company, from its latest raise in the list (after same-day filings are added up),
  // so a company that grew from Early to Late this year shows under Late only, not under both
  if (state.stage && view !== 'funds') {
    const latestOf = new Map();
    for (const r of rows) if (r.kind === 'Company' && (!latestOf.has(r.cik) || r.filed > latestOf.get(r.cik).filed)) latestOf.set(r.cik, r);
    const keep = new Set([...latestOf.values()].filter((r) => stageOf(r).name === state.stage).map((r) => r.cik));
    rows = rows.filter((r) => r.kind === 'Company' && keep.has(r.cik));
  }
  if (view === 'companies' && perCompany) {
    // One row per company, at its latest filing
    const seen = new Set();
    rows = rows.sort((a, b) => d3.descending(a.filed, b.filed)).filter((r) => !seen.has(r.cik) && seen.add(r.cik));
  }
  if (view === 'funds' && perCompany) {
    // One row per fund family: keep the main (non-parallel) vehicle, count the rest, take the largest target
    rows = Array.from(d3.group(rows, (r) => r.fund_key || r.accession).values(), (g) => {
      // Shortest name wins a tie, so "Nebari ... Fund III, LP" stands for its "International" and "(Cayman)" twins
      const main = g.slice().sort((a, b) => (!!a.flag - !!b.flag) || d3.ascending(a.filed, b.filed) || (a.company.length - b.company.length))[0];
      const amts = g.map((r) => r.amount).filter((a) => a != null);
      return { ...main, vehicles: g.length, amount: amts.length ? d3.max(amts) : null, sold: d3.max(g, (r) => r.sold || 0) };
    });
  }
  // Open-ended funds (no target given) stay in the funds list whatever the minimum
  return min ? rows.filter((r) => (r.amount == null && r.kind === 'Fund' && view === 'funds') || (r.amount ?? 0) >= min) : rows;
}

function mergeDay(g) {
  const main = g.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0))[0];
  const people = [];
  for (const r of g) for (const p of r.people) if (!people.some((q) => q.name === p.name)) people.push(p);
  const inv = g.map((r) => r.investors).filter((v) => v != null);
  return { ...main, amount: d3.sum(g, (r) => r.amount || 0), investors: inv.length ? d3.sum(inv) : null,
    people, same_day: g.map((r) => r.accession), total_raised: d3.max(g, (r) => r.total_raised) };
}

// People view: one row per person, from the companies and funds that match the filters.
// The same name on several Form Ds (Vinod Khosla on every Khosla fund) is one row listing all of them.
// Key: lowercase, no punctuation, no middle initials or Jr/Sr/III.
const personKey = (n) => n.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
  .filter((w, i, a) => w && !(i > 0 && i < a.length - 1 && w.length === 1) && !['jr', 'sr', 'ii', 'iii', 'iv'].includes(w)).join(' ');
// Filters that only mean something for companies (funds have no sector, job board, H-1B record or stage)
const companyOnly = () => !!(state.sector || state.visa || state.junior || state.hiring || state.entry || state.intern || state.again || state.stage);
function peopleRows() {
  const orgs = [...filterRows('companies'), ...(companyOnly() ? [] : filterRows('funds'))].sort((a, b) => d3.descending(a.filed, b.filed));
  const byName = new Map();
  for (const o of orgs) for (const p of o.people) {
    const k = personKey(p.name);
    if (!k || !/[a-z]/.test(k)) continue;
    const row = byName.get(k);
    // orgs are newest first, so the first one seen is the latest filing
    if (!row) byName.set(k, { ...p, org: o, orgs: [o] });
    else if (!row.orgs.some((x) => x.company === o.company)) row.orgs.push(o);
  }
  return [...byName.values()];
}

const sortKey = () => state.sort || (state.view === 'funds' ? 'fundno' : 'date');
function sorted(rows) {
  const sort = sortKey();
  const newest = (a, b) => d3.descending(a.filed, b.filed);
  rows = rows.slice();
  const size = (r) => r.amount ?? r.sold ?? 0;   // funds with no target sort by what they've raised so far
  if (sort === 'amount') rows.sort((a, b) => (size(b) - size(a)) || newest(a, b));
  else if (sort === 'fundno') rows.sort((a, b) => ((b.fund_no ?? -1) - (a.fund_no ?? -1)) || newest(a, b));
  else rows.sort(newest);
  return rows;
}

// ---------- drawing ----------
// Funds that give no target size: say so, and show what they've raised instead (Blackstone Capital Partners Asia III: $10.3B)
const amountText = (r) => r.amount == null ? 'Size not disclosed' : money(r.amount);
const soldLine = (r) => r.kind === 'Fund' && r.sold > 0
  ? `<span class="font-mono text-mono-sm tabular-nums text-light-on-surface-variant whitespace-nowrap" title="Amount the fund reports selling to investors so far">${esc(money(r.sold))} raised</span>` : '';
// Under the amount: running total since 2019, when the company has raised before
const totalLine = (r) => r.kind === 'Company' && r.total_raised > (r.amount || 0)
  ? `<span class="font-mono text-mono-sm tabular-nums text-light-on-surface-variant whitespace-nowrap">${esc(money(r.total_raised))} since 2019</span>` : '';
const contactParts = (c) => { const m = /^(.*?)\s*\((.*)\)\s*$/.exec(c || ''); return m ? [m[1], m[2]] : [c || '—', '']; };

// Estimated stage. Form D never says "Series A" or "Series B", so this is a guess from what it does say:
// how much the company has reported selling on new Form Ds since 2019 (this raise included) and how many raises that was.
const STAGES = [
  { name: 'Seed', max: 5e6, about: 'under $5M raised' },
  { name: 'Early', max: 40e6, about: '$5M–$40M raised' },
  { name: 'Growth', max: 250e6, about: '$40M–$250M raised' },
  { name: 'Late', max: Infinity, about: '$250M+ raised' }
];
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
function stageOf(r) {
  const total = Math.max(r.total_raised || 0, r.amount || 0);
  const s = STAGES.find((x) => total < x.max);
  const nth = r.past_raises + 1;
  // Form Ds up to this one (the total adds them all up); filings less than 60 days apart count as one raise
  const forms = new Set([r.accession, ...(r.same_day || []),
    ...(r.history ? r.history.split(';').map((h) => h.split('|')).filter(([d]) => d <= r.filed).map(([, , acc]) => acc) : [])]).size;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return { ...s, total, nth, forms,
    text: `${s.name} stage (est.)`,
    raises: (nth === 1 ? 'First raise on record' : `${ordinal(nth)} raise since 2019`) + (forms > nth ? ` (${forms} Form Ds)` : ''),
    why: `Estimate, not the actual round: ${money(total)} reported sold on ${plural(forms, 'Form D')} since 2019 (${s.about})` +
      (forms > nth ? `, counted as ${plural(nth, 'raise')} because filings less than 60 days apart are usually one round` : '') +
      '. Form D does not say Series A, B, etc.' };
}
const tag = (cls, text, title = '') => `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm ${cls} font-label text-label-sm whitespace-nowrap"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
// H-1B tiers: 1-2 filings in three years is often one person (a founder), so it gets a lighter, outlined tag
const h1bTier = (n) => n >= 10 ? 'frequent' : n >= 3 ? 'some' : 'few';
const h1bTag = (r) => r.h1b ? tag(h1bTier(r.h1b.lcas) === 'few' ? 'border border-light-outline-variant text-light-primary' : 'bg-light-primary-container text-light-on-primary',
  `H-1B filings: ${count(r.h1b.lcas)}`,
  `${count(r.h1b.lcas)} certified H-1B labor applications in ${h1bYears} (US Dept of Labor), matched by ${r.h1b.match}. Shows the company has sponsored before, not that it sponsors new grads or how many visas were granted` +
  (h1bTier(r.h1b.lcas) === 'few' ? '. Only 1-2 in three years, which can be a single hire.' : '')) +
  (r.h1b.junior > 0 ? tag('border border-light-outline-variant text-light-primary', 'Sponsored junior hires',
    `${count(r.h1b.junior)} of its ${count(r.h1b.lcas)} H-1B filings were at the Labor Dept's entry wage level (Level I), so it has sponsored people at the start of their careers, not only experienced hires`) : '') : '';
const money0 = (n) => n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : '$' + Math.round(n / 1e3) + 'k';
const stageTag = (r) => {
  if (r.kind !== 'Company') return '';
  if (r.established) return tag('bg-light-surface-container text-light-on-surface-variant', r.established, 'Not a startup round');
  const s = stageOf(r);
  return tag('border border-light-outline-variant text-light-on-surface-variant', s.text, s.why);
};

// Drawer: what the company's job board says, and how sure we are it's the right board
function jobsHtml(r) {
  const j = r.jobs;
  const careers = 'https://duckduckgo.com/?q=' + encodeURIComponent(r.company + ' careers');
  if (!j) return `<span class="font-title text-title-md text-light-on-surface">No job board found</span>
    <span class="font-body text-body-sm text-light-on-surface-variant">We look for a Greenhouse, Lever or Ashby board under the company's name. Many companies use another job site, post only on LinkedIn, or haven't posted jobs yet.</span>
    <a href="${esc(careers)}" target="_blank" rel="noopener noreferrer" class="fd-link text-light-primary"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">travel_explore</span>Search for a careers page</a>`;
  const away = j.roles - j.us;
  const head = j.us > 0
    ? `${count(j.us)} open US ${j.us === 1 ? 'role' : 'roles'} on ${ATS[j.ats]}` + (j.usNewgrad ? ` · ${count(j.usNewgrad)} new-grad` : '') + (j.usIntern ? ` · ${count(j.usIntern)} ${j.usIntern === 1 ? 'internship' : 'internships'}` : '') + (away ? ` · ${count(away)} more outside the US` : '')
    : j.roles > 0 ? `${count(j.roles)} open ${j.roles === 1 ? 'role' : 'roles'} on ${ATS[j.ats]}, none in the US`
    : `${ATS[j.ats]} job board found, no open roles listed right now`;
  return `<span class="font-title text-title-md text-light-on-surface">${esc(head)}</span>
    ${j.titles.length ? `<span class="font-label text-label-sm text-light-on-surface-variant">${j.entry ? 'Entry-level and intern roles first' : 'A few of the open roles'}</span>
    <ul class="list-disc pl-5 font-body text-body-sm text-light-on-surface">${j.titles.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    <a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer" class="fd-link text-light-primary"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">work</span>${j.roles > 0 ? 'See all open roles' : 'Open the job board'}</a>
    <span class="font-body text-body-sm text-light-on-surface-variant">New-grad means the job title says new grad, junior, entry-level or similar; internships include co-ops and apprenticeships. Both go by job title, so they're a floor: plenty of plain "Engineer" roles hire new grads too. A role with no location, or just "Remote", counts as US when the company is.</span>
    <span class="font-body text-body-sm text-light-on-surface-variant">Checked ${esc(fmtDate(j.checked))}. We found this board by guessing from the company name and kept it because ${esc(HOW[j.how] || j.how)}, so check it's the right company.</span>`;
}

// Show our sector where it says more than the Form D box ("Aerospace & defense" rather than "Technology" for Stoke Space)
// Rows show the same sector names as the Sector filter; the drawer adds the industry box ticked on the Form D
const label = (r) => r.sector || r.industry;
const checkTag = (r) => r.check ? tag('bg-light-error-container text-light-on-error-container', 'Check: first filing $100M+',
  'This company has no earlier Form D since 2019 and reports $100M+ on its first one. That can be a real large round, or a typo on the filing: check the SEC form.') : '';
const badge = (r) => newTag(r) + kindBadge(r) + checkTag(r);
function kindBadge(r) {
  if (r.kind === 'Fund') {
    const bits = [];
    if (r.fund_no != null) bits.push('Fund #' + r.fund_no);
    if (r.vehicles > 1) bits.push(r.vehicles + ' vehicles');
    return bits.length ? `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm bg-light-secondary text-light-on-secondary font-label text-label-sm">${esc(bits.join(' · '))}</span>` : '';
  }
  const prior = r.past_raises > 0 ? tag('bg-success text-on-success', `${r.past_raises} prior ${r.past_raises === 1 ? 'raise' : 'raises'}`) : '';
  return prior + hiringTag(r) + stageTag(r) + h1bTag(r);
}
// Open roles on the company's Greenhouse, Lever or Ashby board, when we could match one
// US roles only; entry-level first, since that is what most people using this are looking for
const hiringTag = (r) => r.jobs && r.jobs.us > 0 ? tag('fd-hiring',
  `Hiring: ${r.jobs.usNewgrad ? count(r.jobs.usNewgrad) + ' new-grad · ' : ''}${r.jobs.usIntern ? count(r.jobs.usIntern) + ' intern · ' : ''}${count(r.jobs.us)} ${r.jobs.us === 1 ? 'role' : 'roles'}`,
  `${count(r.jobs.us)} open US ${r.jobs.us === 1 ? 'role' : 'roles'} on ${ATS[r.jobs.ats]}` +
  (r.jobs.usEntry ? `: ${count(r.jobs.usNewgrad)} full-time new-grad or junior and ${count(r.jobs.usIntern)} internship or co-op by job title (at least: plain titles can take new grads too)` : ', none with an entry-level or intern title') +
  (r.jobs.roles > r.jobs.us ? `. ${count(r.jobs.roles - r.jobs.us)} more outside the US` : '') + `. Checked ${fmtDate(r.jobs.checked)}`) : '';
const ATS = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby' };
const HOW = { 'Greenhouse board name matches': 'the company name on the board matches',
  "a job is in the company's city or state": "at least one job is in the company's city or state",
  "a job is in the company's city": "at least one job is in the company's city",
  "board name is the company's full name": "the board uses the company's full name" };
const flagTag = (r) => r.flag ? `<span class="inline-flex items-center px-gutter-sm py-0.5 rounded-sm bg-light-error-container text-light-on-error-container font-label text-label-sm">${esc(r.flag)}</span>` : '';
const links = (r) => saveBtn(r) + `
  <a href="${esc(secUrl(r.cik, r.accession))}" target="_blank" rel="noopener noreferrer" data-stop class="fd-link text-light-primary"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">open_in_new</span>SEC Form D</a>
  <a href="${esc(r.website_url)}" target="_blank" rel="noopener noreferrer" data-stop class="fd-link text-light-on-surface" title="Web search for the company's homepage (Form D lists no website)"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">travel_explore</span>Find website</a>`;

// "12 new since your last visit · Show only new"
function drawNewNote(rows, off) {
  const n = rows.filter(isNew).length;
  $('new-note').hidden = off || !lastVisit || (!n && !state.newonly);
  if ($('new-note').hidden) return;
  $('new-note').innerHTML = state.newonly
    ? `<span>Showing only the ${esc(count(n))} filed since your last visit.</span> <button type="button" data-newonly class="fd-btn-sm">Show all</button>`
    : `<span><b class="font-title">${esc(count(n))} new</b> since your last visit (filed after ${esc(fmtDate(lastVisit))}).</span> <button type="button" data-newonly class="fd-btn-sm">Show only new</button>`;
}

function drawEmpty(empty, lists) {
  $('empty-state').classList.toggle('hidden', !empty);
  $('empty-state').classList.toggle('flex', empty);
  if (state.view === 'saved' && !state.q.trim()) {
    $('empty-title').textContent = 'Nothing saved yet';
    $('empty-text').textContent = 'Tap Save on any company or fund to keep it here. Saved companies stay in this browser, and get a "New filing" tag when they file again.';
    $('empty-clear-btn').hidden = $('empty-year-btn').hidden = true; $('empty-other').innerHTML = '';
    return;
  }
  // A search with no hits is usually a typo or a name spelled differently: offer to clear it first
  const q = state.q.trim();
  $('empty-title').textContent = q ? `Nothing matches “${q}”` : 'No Form D filings match those filters';
  $('empty-text').textContent = q ? 'Search matches the start of words in company names, cities, industries and people\'s names. It can\'t search what a company does, because Form D has no description. Check the spelling or try a shorter word.' : 'Try widening your location, sector, date or amount.';
  $('empty-clear-btn').hidden = !q;
  $('empty-year-btn').hidden = state.days === '365' || !!(state.from || state.to);
  // A search like "Khosla" can match nothing here but plenty in another tab: offer to jump there
  $('empty-other').innerHTML = !empty ? '' : Object.keys(lists).filter((v) => v !== state.view && lists[v].length)
    .map((v) => `<button type="button" class="fd-btn" data-goto="${v}">See ${esc(count(lists[v].length))} in ${esc(VIEW_NAMES[v])}</button>`).join(' ');
}

// "Also on: Khosla Ventures VIII, Khosla Ventures Seed F + 2 more"
function alsoOn(p) {
  const rest = p.orgs.slice(1);
  if (!rest.length) return '';
  const names = rest.slice(0, 3).map((o) => o.company).join(', ') + (rest.length > 3 ? ` + ${rest.length - 3} more` : '');
  return `<span class="font-body text-body-sm text-light-on-surface-variant" title="${esc(rest.map((o) => o.company).join('\n'))}">Also on: ${esc(names)}</span>`;
}

function drawPeople(rows) {
  const shown = rows.slice(0, state.limit);
  current = shown.map((p) => p.org);
  const li = (p) => `<a href="${esc(linkedinUrl(p.name, p.org.company))}" target="_blank" rel="noopener noreferrer" data-stop class="fd-link text-light-primary" title="LinkedIn search, may match the wrong person"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">person_search</span>LinkedIn</a>`;
  $('ptbody').innerHTML = shown.map((p, i) => `<tr data-i="${i}" tabindex="0" class="hover:bg-light-surface-container-low focus:bg-light-surface-container-low cursor-pointer">
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex flex-col gap-gutter-xs">
        <span class="font-title text-title-md text-light-on-surface">${esc(p.name)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(p.role)}</span></div></td>
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex flex-col gap-gutter-xs">
        <span class="font-body text-body-md text-light-on-surface">${esc(p.org.company)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(amountText(p.org))} · ${esc(p.org.kind === 'Fund' ? (p.org.fund_type || 'Fund') : label(p.org))}</span>
        ${alsoOn(p)}</div></td>
      <td class="px-gutter-md py-gutter-md align-top font-body text-body-md text-light-on-surface">${esc(p.org.place)}</td>
      <td class="px-gutter-md py-gutter-md align-top"><span class="font-mono text-mono-sm tabular-nums text-light-on-surface-variant whitespace-nowrap">${esc(fmtDate(p.org.filed))}</span></td>
      <td class="px-gutter-md py-gutter-md align-top text-right">${li(p)}</td>
    </tr>`).join('');
  $('pcards').innerHTML = shown.map((p, i) => `<li data-i="${i}" tabindex="0" class="rounded border border-light-outline-variant bg-light-surface-container-lowest p-gutter-md flex flex-col gap-gutter-xs cursor-pointer">
      <span class="font-title text-title-md text-light-on-surface">${esc(p.name)}</span>
      <span class="font-body text-body-sm text-light-on-surface-variant">${esc(p.role)}</span>
      <span class="font-body text-body-sm text-light-on-surface">${esc(p.org.company)} · ${esc(amountText(p.org))}</span>
      ${alsoOn(p)}
      <span class="font-body text-body-sm text-light-on-surface-variant">${esc(fmtDate(p.org.filed) + ' · ' + p.org.place)}</span>
      <div class="pt-gutter-xs">${li(p)}</div>
    </li>`).join('');
  $('more').hidden = rows.length <= state.limit;
  $('more').textContent = `Showing ${count(shown.length)} of ${count(rows.length)} · Load more`;
}

function drawList(rows) {
  const shown = rows.slice(0, state.limit);
  current = shown;

  $('tbody').innerHTML = shown.map((r, i) => {
    const [name, role] = contactParts(r.contact);
    return `<tr data-i="${i}" tabindex="0" class="hover:bg-light-surface-container-low focus:bg-light-surface-container-low cursor-pointer">
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex items-center gap-gutter-sm flex-wrap"><span class="font-title text-title-md text-light-on-surface">${esc(r.company)}</span>${badge(r)}${flagTag(r)}</div></td>
      <td class="px-gutter-md py-gutter-md align-top"><div class="flex flex-col gap-gutter-xs">
        <span class="font-body text-body-md text-light-on-surface">${esc(r.place)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(r.kind === 'Fund' ? (r.fund_type || 'Fund') : label(r))}</span>
      </div></td>
      <td class="px-gutter-md py-gutter-md align-top text-right"><div class="flex flex-col gap-gutter-xs items-end">
        <span class="font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap">${esc(amountText(r))}</span>
        ${totalLine(r)}${soldLine(r)}
      </div></td>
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
        <span class="flex flex-col items-end"><span class="font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap">${esc(amountText(r))}</span>${totalLine(r)}${soldLine(r)}</span>
      </div>
      <span class="font-body text-body-sm text-light-on-surface-variant">${esc([fmtDate(r.filed), r.place, r.kind === 'Fund' ? r.fund_type : label(r)].filter(Boolean).join(' · '))}</span>
      ${r.contact ? `<span class="font-body text-body-sm text-light-on-surface">${esc(name)}${role ? ` <span class="text-light-on-surface-variant">· ${esc(role)}</span>` : ''}</span>` : ''}
      <div class="flex flex-wrap items-center gap-gutter-xs">${badge(r)}${flagTag(r)}</div>
      <div class="flex flex-wrap gap-gutter-xs pt-gutter-xs">${links(r)}</div>
    </li>`;
  }).join('');

  $('more').hidden = rows.length <= state.limit;
  $('more').textContent = `Showing ${count(shown.length)} of ${count(rows.length)} · Load more`;
}

let drawerRow = null;      // the row shown in the drawer, for its Save button
function drawSaveBtn() {
  const on = isSaved(drawerRow);
  $('drawer-save').setAttribute('aria-pressed', String(on));
  $('drawer-save').innerHTML = `<span class="material-symbols-outlined text-[16px]" aria-hidden="true">${on ? 'bookmark_added' : 'bookmark'}</span><span>${on ? 'Saved' : 'Save'}</span>`;
}
let drawerOpener = null;   // the row or card that opened the drawer, so closing it returns focus there
function openDrawer(r) {
  drawerOpener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const fund = r.kind === 'Fund';
  $('drawer-title').textContent = r.company;
  $('drawer-subtitle').textContent = [r.place, fund ? r.fund_type : label(r), !fund && r.industry !== label(r) ? `Form D industry: ${r.industry}` : ''].filter(Boolean).join(' · ');
  $('drawer-cik').textContent = 'SEC CIK ' + r.cik;
  $('drawer-amount').textContent = fund
    ? (r.amount == null ? 'Size not disclosed' : money(r.amount) + ' target') + (r.sold > 0 ? ` · ${money(r.sold)} raised so far` : '')
    : amountText(r) + ' sold';
  $('drawer-date').textContent = 'Filed ' + fmtDate(r.filed);
  $('drawer-sec').href = secUrl(r.cik, r.accession);
  $('drawer-web').href = r.website_url;
  drawerRow = r; drawSaveBtn();
  // Opening a saved company that filed again clears its "New filing" tag (the list redraws on the next change)
  if (newFiling(r)) { saved[r.cik].seen = r.filed; store.set('fdt-saved', saved); }
  const facts = [
    r.same_day && r.same_day.length > 1 ? ['Form Ds that day', `${r.same_day.length} (amounts added up)`] : null,
    !fund && r.total_raised ? ['Total raised since 2019', money(r.total_raised)] : null,
    !fund && !r.established ? ['Stage (estimate)', `${stageOf(r).name} · ${stageOf(r).raises.replace(' on record', '')}`] : null,
    r.investors != null ? ['Investors so far', count(r.investors)] : null,
    r.first_sale ? ['First sale', r.first_sale === 'yet to occur' ? 'Not yet' : fmtDate(r.first_sale)] : null
  ].filter(Boolean);
  $('drawer-facts').innerHTML = facts.map(([k, v]) => `<div class="flex flex-col"><dt class="text-light-on-surface-variant">${esc(k)}</dt><dd class="font-mono text-mono-md tabular-nums text-light-on-surface">${esc(v)}</dd></div>`).join('');
  $('drawer-people-heading').textContent = r.people.length > 1 ? `${r.people.length} people on this Form D` : 'People on this Form D';
  $('drawer-people').innerHTML = r.people.length ? r.people.map((p) => `
    <li class="p-gutter-md flex items-start justify-between gap-gutter-md">
      <div class="flex flex-col gap-gutter-xs"><span class="font-title text-title-md text-light-on-surface">${esc(p.name)}</span>
        <span class="font-body text-body-sm text-light-on-surface-variant">${esc(p.role)}</span></div>
      <a href="${esc(linkedinUrl(p.name, r.company))}" target="_blank" rel="noopener noreferrer" class="fd-link text-light-primary shrink-0" title="LinkedIn search, may match the wrong person"><span class="material-symbols-outlined text-[15px]" aria-hidden="true">person_search</span>LinkedIn</a>
    </li>`).join('') : '<li class="p-gutter-md font-body text-body-sm text-light-on-surface-variant">No people listed on this filing.</li>';
  // Stage and visa notes: say plainly what is estimated or matched, and what a missing record means
  $('drawer-stage').textContent = fund ? '' : r.established ? `${r.established}: probably not a startup round.` : stageOf(r).why;
  $('drawer-visa').innerHTML = fund ? '' : r.h1b
    ? `<span class="font-title text-title-md text-light-on-surface">Filed ${esc(count(r.h1b.lcas))} certified H-1B ${r.h1b.lcas === 1 ? 'application' : 'applications'} in ${esc(h1bYears)}</span>
       <span class="font-mono text-mono-sm tabular-nums text-light-on-surface-variant">${r.h1b.years.map(([y, n]) => `FY${y}: ${count(n)}`).join(' · ')}</span>
       <span class="font-body text-body-sm text-light-on-surface">${{ frequent: 'A regular sponsor: 10 or more filings in three years.', some: 'Has sponsored several people (3 to 9 filings in three years).',
         few: 'Only 1 or 2 filings in three years. That can be a single hire, often a founder or early executive, so it isn\'t proof of a sponsorship program.' }[h1bTier(r.h1b.lcas)]}</span>
       ${r.h1b.level1 != null ? `<span class="font-body text-body-sm text-light-on-surface">${r.h1b.junior > 0
         ? `<b>Sponsored junior hires:</b> ${esc(count(r.h1b.level1))} of ${esc(count(r.h1b.lcas))} at wage Level I, the Labor Dept's entry level` + (r.h1b.level2 ? `, and ${esc(count(r.h1b.level2))} at Level II (some experience, which often includes new grads with a master's).` : '.')
         : `No filings at wage Level I (entry level)` + (r.h1b.level2 ? `; ${esc(count(r.h1b.level2))} at Level II (some experience, which often includes new grads with a master's).` : '.')}</span>` : ''}
       ${r.h1b.titles.length ? `<span class="font-label text-label-sm text-light-on-surface-variant">Most common job titles (average offered salary)</span>
       <ul class="list-disc pl-5 font-body text-body-sm text-light-on-surface">${r.h1b.titles.map((t) => `<li>${esc(t.title)} · ${esc(count(t.n))}${t.wage ? ` · ${esc(money0(t.wage))}` : ''}</li>`).join('')}</ul>` : ''}
       <span class="font-body text-body-sm text-light-on-surface-variant">US Dept of Labor records for “${esc(r.h1b.employer)}”, matched by ${esc(r.h1b.match)}. These are labor condition applications, the step before an H-1B petition, so they show the company has sponsored, not how many visas were granted.</span>`
    : `<span class="font-title text-title-md text-light-on-surface">No H-1B record found</span>
       <span class="font-body text-body-sm text-light-on-surface-variant">No certified H-1B applications in ${esc(h1bYears)} under this exact name and state. That is not the same as “doesn’t sponsor”: new companies often have no history yet, and some file under a different legal name.</span>`;
  $('drawer-visa-wrap').hidden = fund;
  $('drawer-jobs-wrap').hidden = fund;
  $('drawer-jobs').innerHTML = fund ? '' : jobsHtml(r);
  $('drawer-flag').classList.toggle('hidden', !r.flag && !r.check);
  $('drawer-flag').textContent = r.flag ? 'Likely noise: ' + r.flag
    : r.check ? 'Check this one: it is the company\'s first Form D since 2019 and it reports $100M+ sold. Big first rounds happen, but so do typos (an extra zero). The SEC form shows what was filed.' : '';

  const b = $('drawer-badge');
  b.className = 'inline-flex items-center px-gutter-sm py-0.5 rounded-sm font-label text-label-sm ' +
    (fund ? 'bg-light-secondary text-light-on-secondary' : r.past_raises > 0 ? 'bg-success text-on-success' : 'bg-light-surface-container text-light-on-surface-variant');
  b.textContent = fund ? (r.fund_no != null ? 'Fund #' + r.fund_no : 'New fund') + (r.vehicles > 1 ? ` · ${r.vehicles} vehicles merged` : '')
    : r.past_raises > 0 ? `${r.past_raises} prior ${r.past_raises === 1 ? 'raise' : 'raises'}` : 'First Form D since 2019';

  // Earlier Form Ds from the same company (same CIK), newest first: "date|amount|accession;..."
  const items = (r.history ? r.history.split(';').map((h) => h.split('|')) : []).filter(([, , acc]) => !(r.same_day || []).includes(acc));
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
  if ($('drawer').classList.contains('hidden')) return;
  $('drawer').classList.add('hidden'); $('drawer').classList.remove('flex');
  $('drawer-backdrop').classList.add('hidden');
  if (drawerOpener && document.contains(drawerOpener)) drawerOpener.focus();
  drawerOpener = null;
}
// Keep Tab inside an open dialog (the detail drawer, or the phone filter sheet)
function trapFocus(e) {
  if (e.key !== 'Tab') return;
  const box = !$('drawer').classList.contains('hidden') ? $('drawer') : document.body.classList.contains('filters-open') ? $('filters') : null;
  if (!box) return;
  const els = [...box.querySelectorAll('a[href], button, input, select, [tabindex="0"]')].filter((el) => el.offsetParent !== null && !el.disabled);
  if (!els.length) return;
  const first = els[0], last = els[els.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

let lastView = '';
function render() {
  const view = state.view, funds = view === 'funds', people = view === 'people', browse = view === 'browse', savedV = view === 'saved';
  // Sync the controls with the state
  document.querySelectorAll('[role=tab]').forEach((b) => {
    const on = b.dataset.view === view;
    b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    // Phones scroll the tab row sideways: bring a newly picked tab (such as Saved, at the end) into sight
    if (on && view !== lastView) $('tabs').scrollLeft = Math.max(0, b.offsetLeft - $('tabs').offsetLeft - 16);
  });
  lastView = view;
  $('view-hint').textContent = (view === 'companies' ? (state.startup ? 'Startups only: public companies and corporate deals hidden. ' : 'Public companies and corporate deals included. ') : '') + HINTS[view]
    + (view !== 'funds' && view !== 'saved' && companyOnly() ? ' * The New VC & PE funds count skips the sector, hiring, H-1B, stage and "raised before" filters.' : '');
  $('panel').setAttribute('aria-labelledby', 'tab-' + view);
  // Saved ignores the filters (only the search applies), so hide them there
  $('wrap-sector').hidden = funds || savedV; $('wrap-fund').hidden = !funds; $('wrap-state').hidden = savedV;
  $('wrap-noise').hidden = view === 'all' || people || browse; $('wrap-again').hidden = funds;
  $('download').hidden = browse;
  $('tablewrap').hidden = people; $('phonewrap').hidden = people;
  $('ptablewrap').hidden = !people; $('pcards').hidden = !people;
  if (document.activeElement !== $('f-q')) $('f-q').value = state.q;
  const ranged = !!(state.from || state.to);
  $('opt-range').hidden = !ranged; $('opt-range').textContent = ranged ? rangeLabel() : 'Custom';
  $('f-days').value = ranged ? 'range' : state.days;
  $('wrap-days').hidden = savedV; $('wrap-min').hidden = browse || savedV; $('f-sector').value = state.sector;
  $('f-fund').value = state.fund; $('f-state').value = state.state;
  $('f-min').value = state.min != null ? state.min : (view === 'companies' ? '1000000' : '0');
  $('min-label').textContent = funds ? 'Target fund size' : 'Amount raised';
  $('th-amount').textContent = funds ? 'Fund size' : 'Raised so far';
  $('th-amount').title = funds
    ? 'Target fund size from the Form D. "Size not disclosed" means the fund gave no target; the smaller line is what it reports raising so far.'
    : 'Amount sold on this Form D so far, not the round\'s target. The smaller line is every new Form D since 2019 added up.';
  $('tab-funds').firstElementChild.textContent = fundsTabName();
  $('f-sort').value = sortKey();
  $('f-sort').querySelector('[value=fundno]').hidden = !funds;
  $('f-noise').checked = state.noise; $('f-again').checked = state.again;
  $('wrap-visa').hidden = $('wrap-junior').hidden = $('wrap-hiring').hidden = $('wrap-entry').hidden = $('wrap-intern').hidden = $('wrap-stage').hidden = funds;
  $('wrap-startup').hidden = view !== 'companies';
  $('checks').hidden = savedV;
  $('f-visa').value = state.visa; $('f-junior').checked = state.junior; $('f-hiring').checked = state.hiring; $('f-entry').checked = state.entry; $('f-intern').checked = state.intern; $('f-startup').checked = state.startup; $('f-stage').value = state.stage;
  document.querySelectorAll('.fd-sort').forEach((b) => {
    const on = b.dataset.sort === sortKey();
    b.classList.toggle('text-light-primary', on); b.classList.toggle('text-light-on-surface-variant', !on);
    b.querySelector('.material-symbols-outlined').textContent = on ? 'arrow_downward' : '';
    b.closest('th').setAttribute('aria-sort', on ? 'descending' : 'none');
  });

  const DAYS = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last 12 months' };
  $('badge-range').textContent = savedV ? 'Saved, any date' : ranged ? rangeLabel() : DAYS[state.days] || 'Last 30 days';
  drawFilterCount();
  if (partial && needsYear()) {
    // Only the last month is loaded so far: wait for the rest instead of showing short counts
    for (const id of ['tablewrap', 'phonewrap', 'ptablewrap', 'pcards', 'map-teaser']) $(id).hidden = true;
    $('bwrap').classList.add('hidden'); $('bwrap').classList.remove('flex');
    drawEmpty(false, {}); $('more').hidden = true; $('reset-btn').classList.add('hidden');
    $('results-summary').textContent = '';
    $('load-progress').hidden = false;
    $('load-progress').textContent ||= 'Loading the rest of the year…';
    saveUrl();
    return;
  }
  $('load-progress').hidden = true;
  drawTeaser();
  if (browse) {
    $('results-summary').textContent = '';
    for (const id of ['tablewrap', 'phonewrap', 'ptablewrap', 'pcards']) $(id).hidden = true;
    $('bwrap').classList.remove('hidden'); $('bwrap').classList.add('flex');
    drawEmpty(false, {}); $('more').hidden = true;
    drawCounts({ companies: filterRows('companies'), funds: filterRows('funds'), all: filterRows('all'), people: peopleRows() });
    $('new-note').hidden = true;
    drawReset();
    drawBrowse();
    drawMap().catch((e) => console.error(e));
    saveUrl();
    return;
  }
  $('bwrap').classList.add('hidden'); $('bwrap').classList.remove('flex');
  const lists = { companies: filterRows('companies'), funds: filterRows('funds'), all: filterRows('all'), people: peopleRows(), saved: savedRows() };
  drawCounts(lists);
  const rows = people ? lists.people : sorted(lists[view]);
  shownRows = rows;
  drawReset();
  const days = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last 12 months' }[state.days];
  drawNewNote(rows, people || savedV);
  const savedAll = savedV ? savedRows(false).length : 0;
  $('results-summary').textContent = savedV ? (state.q.trim() && rows.length !== savedAll ? `${count(rows.length)} of ${count(savedAll)} saved match “${state.q.trim()}”` : `${count(savedAll)} saved`) : `${count(rows.length)} ${ranged ? (state.to ? 'filed ' : '') + rangeLabel().replace(/^Since/, 'since') : 'in the ' + days}${state.metro ? ' in ' + state.metro : state.state ? ' in ' + placeName(state.state) : ''}` +
    (funds && companyOnly() ? '. Sector, hiring, H-1B, stage and "raised before" filters don\'t apply to funds' : '');
  $('sheet-done').textContent = `Show ${count(rows.length)} ${people ? 'people' : rows.length === 1 ? 'result' : 'results'}`;
  drawEmpty(!rows.length, lists);
  if (people) { $('tablewrap').hidden = $('phonewrap').hidden = true; $('ptablewrap').hidden = $('pcards').hidden = !rows.length; drawPeople(rows); }
  else { $('tablewrap').hidden = $('phonewrap').hidden = !rows.length; drawList(rows); }
  saveUrl();
}

// Tab counts: each one is what clicking that tab shows with the filters on screen.
// Funds and Saved skip some filters, so their badges say so instead of looking like they follow them.
function drawCounts(lists) {
  for (const v in lists) $('count-' + v).textContent = count(lists[v].length);
  const skip = companyOnly();
  $('count-funds').classList.toggle('fd-count-skip', skip);
  $('count-funds').title = skip ? 'Funds have no sector, hiring, H-1B, stage or "raised before" data, so those filters don\'t apply to this count' : '';
  $('count-saved').textContent = count(savedRows(false).length);
  $('count-saved').title = 'Everything you saved, any date. Filters don\'t apply to Saved; the search does.';
}

// The filters that matter for Reset: everything a reader or a shared link can set, except which tab is open and the sort
const FILTER_KEYS = ['q', 'days', 'from', 'to', 'sector', 'fund', 'state', 'metro', 'min', 'noise', 'again', 'visa', 'junior', 'hiring', 'entry', 'intern', 'newonly', 'startup', 'stage'];
const sameFilters = (a, b) => FILTER_KEYS.every((k) => String(a[k] ?? '') === String(b[k] ?? ''));
let linkState = null;   // the filters a shared link opened the page with, so Reset doesn't lose them for good
function drawReset() {
  const active = !sameFilters(state, defaults());
  $('reset-btn').classList.toggle('hidden', !active);
  const back = !!linkState && !sameFilters(state, linkState);
  $('link-btn').classList.toggle('hidden', !back); $('sheet-link').hidden = !back;
}

// ---------- browse ----------
const ymd = (d) => d.toISOString().slice(0, 10);
const monthEnd = (ym) => ymd(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)));
function rangeLabel() {
  const { from, to } = state;
  if (from && to && from === to) return fmtDate(from);
  if (from && to && from.slice(8) === '01' && to === monthEnd(from.slice(0, 7))) return d3.utcFormat('%B %Y')(new Date(from + 'T00:00:00Z'));
  if (from && !to) return 'Since ' + fmtDate(from);
  if (!from) return 'Through ' + fmtDate(to);
  return fmtDate(from) + ' – ' + fmtDate(to);
}
// A link to a list: every filter now on (search, location, sector, date, hiring, H-1B, stage...) plus the group's own
function listLink(view, extra) {
  const p = new URLSearchParams();
  if (view !== 'companies') p.set('view', view);
  if (state.q) p.set('q', state.q);
  if (state.state) p.set('state', state.state);
  if (state.sector && view !== 'funds') p.set('sector', state.sector);
  if (view !== 'funds') {
    for (const k of ['junior', 'hiring', 'entry', 'intern', 'again']) if (state[k]) p.set(k, '1');
    if (state.visa) p.set('visa', state.visa);
    if (state.stage) p.set('stage', state.stage);
  }
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  // No date in the group's own filters: keep the page's date filter
  if (!p.has('from') && !p.has('to') && !p.has('days')) {
    if (state.from || state.to) { if (state.from) p.set('from', state.from); if (state.to) p.set('to', state.to); }
    else if (state.days !== defaults().days) p.set('days', state.days);
  }
  return '?' + p;
}
const US = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'Washington, DC', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', GU: 'Guam', VI: 'US Virgin Islands' };
const BY = {
  month: { label: 'Month', key: (r) => r.filed.slice(0, 7), name: (k) => d3.utcFormat('%B %Y')(new Date(k + '-01T00:00:00Z')),
    filter: (k) => ({ from: k + '-01', to: monthEnd(k) }), order: (a, b) => d3.descending(a.key, b.key) },
  day: { label: 'Day', key: (r) => r.filed, name: (k) => d3.utcFormat('%a, %b %-d, %Y')(new Date(k + 'T00:00:00Z')),
    filter: (k) => ({ from: k, to: k }), order: (a, b) => d3.descending(a.key, b.key) },
  industry: { label: 'Industry', key: (r) => r.kind === 'Company' ? r.sector : null, name: (k) => k,
    filter: (k) => ({ sector: k }), order: (a, b) => b.companies - a.companies },
  state: { label: 'Location', key: (r) => r.state, name: (k) => US[k] || placeName(k),
    filter: (k) => ({ state: k }), order: (a, b) => (b.companies - a.companies) || (b.funds - a.funds) }
};
function drawBrowse() {
  const by = BY[state.by] ? state.by : 'month', g = BY[by];
  // Browse covers the last 12 months: swap in that date range and drop the amount filter while counting
  const keep = state;
  state = { ...state, days: '365', from: '', to: '', min: null };
  const raises = filterRows('companies', false), funds = filterRows('funds', false);
  state = keep;
  const groups = new Map();
  const grp = (k) => groups.get(k) || groups.set(k, { key: k, ciks: new Set(), raised: 0, top: null, companies: 0, funds: 0 }).get(k);
  for (const r of raises) {
    const k = g.key(r); if (!k) continue;
    const x = grp(k); x.ciks.add(r.cik); x.raised += r.amount || 0;
    if (!x.top || r.amount > x.top.amount) x.top = r;
  }
  // Funds: count fund families (parallel vehicles together), as the funds tab does
  if (by !== 'industry') for (const r of funds) { const k = g.key(r); if (k) (grp(k).fundKeys ||= new Set()).add(r.fund_key || r.accession); }
  let rows = [...groups.values()].map((x) => ({ ...x, companies: x.ciks.size, funds: x.fundKeys ? x.fundKeys.size : 0 }));
  rows.sort(g.order);
  if (by === 'day') rows = rows.slice(0, 60);
  $('bth-group').textContent = g.label;
  $('bth-funds').hidden = by === 'industry';   // funds have no sector
  $('bth-funds').textContent = 'New VC & PE funds' + (companyOnly() ? ' *' : '');
  $('bth-funds').title = companyOnly() ? 'Funds have no sector, hiring, H-1B, stage or "raised before" data, so those filters don\'t apply to this column' : '';
  document.querySelectorAll('[data-by]').forEach((b) => {
    const on = b.dataset.by === by;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('!bg-light-primary', on); b.classList.toggle('!text-light-on-primary', on);
  });
  const year = latest.slice(0, 4);
  // Largest rounds: startups only, so public companies and corporate carve-outs don't crowd the list
  $('largest-link').href = listLink('companies', { from: year + '-01-01', sort: 'amount', startup: '1' });
  $('largest-text').textContent = `Largest rounds of ${year}`;
  const num = 'px-gutter-md py-gutter-md align-top text-right font-mono text-mono-md tabular-nums text-light-on-surface whitespace-nowrap';
  $('btbody').innerHTML = rows.map((x) => {
    // The trends table covers the last 12 months, so a sector or location row opens 12 months of that group
    const f = { days: '365', ...g.filter(x.key) };
    if (f.from) delete f.days;
    const cl = listLink('companies', f), fl = listLink('funds', f);
    return `<tr data-href="${esc(cl)}" tabindex="0" class="hover:bg-light-surface-container-low focus:bg-light-surface-container-low cursor-pointer">
      <td class="px-gutter-md py-gutter-md align-top"><a href="${esc(cl)}" data-link class="font-title text-title-md text-light-on-surface hover:underline">${esc(g.name(x.key))}</a></td>
      <td class="${num}"><a href="${esc(cl)}" data-link class="hover:underline">${esc(count(x.companies))}</a></td>
      <td class="${num}">${esc(money(x.raised))}</td>
      <td class="hidden md:table-cell px-gutter-md py-gutter-md align-top font-body text-body-sm text-light-on-surface">${x.top ? `${esc(x.top.company)} <span class="text-light-on-surface-variant">· ${esc(money(x.top.amount))}</span>` : '—'}</td>
      <td class="${num}"${by === 'industry' ? ' hidden' : ''}>${by === 'industry' ? '' : `<a href="${esc(fl)}" data-link class="text-light-primary hover:underline">${esc(count(x.funds))}</a>`}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="px-gutter-md py-gutter-lg text-center font-body text-body-sm text-light-on-surface-variant">Nothing matches the search or location.</td></tr>`;
}
// ---------- funding map ----------
// Where startups are raising: bubbles per job market (pipeline/geo.py groups suburbs with their hub), or shaded states.
// Counts companies raising $1M+ with likely noise, public companies and corporate deals left out, like the Companies tab.
// The date window in words, as the Date filed filter has it: "last 30 days", "since Jan 1, 2026"
const windowText = () => {
  if (!state.from && !state.to) return 'in the ' + ({ 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last 12 months' }[state.days] || 'last 30 days');
  const l = rangeLabel();
  return /^(Since|Through)/.test(l) ? l[0].toLowerCase() + l.slice(1) : 'in ' + l;
};
// The company-only filters that are on, in words, so the map says what it is counting
const onlyText = () => [state.hiring && 'hiring now', state.entry && 'with new-grad roles', state.intern && 'with internships',
  state.visa && (state.visa === '1' ? 'with H-1B history' : `with ${state.visa}+ H-1B filings`), state.junior && 'sponsoring junior hires', state.again && 'raised before', state.stage && state.stage.toLowerCase() + ' stage'].filter(Boolean).join(', ');
const BLUE = '#00288e';
// Same projection the us-atlas "albers" shapes were drawn with, so bubbles land on the right spot
const projection = d3.geoAlbersUsa().scale(1300).translate([487.5, 305]);

function mapRows() {
  const keep = state;
  // Same filters as the Companies tab (date included), at $1M+ and startups only
  state = { ...state, min: null, startup: true, metro: '' };
  const rows = filterRows('companies', false);
  state = keep;
  return rows;
}
// Add up raises per place: distinct companies, dollars, companies per sector, biggest raise
function mapGroups(rows, key) {
  const groups = new Map();
  for (const r of rows) {
    const k = key(r); if (!k) continue;
    const g = groups.get(k) || groups.set(k, { key: k, ciks: new Set(), raised: 0, top: null, sectors: new Map() }).get(k);
    if (!g.ciks.has(r.cik)) { g.ciks.add(r.cik); g.sectors.set(r.sector, (g.sectors.get(r.sector) || 0) + 1); }
    g.raised += r.amount || 0;
    if (!g.top || r.amount > g.top.amount) g.top = r;
  }
  return [...groups.values()].map((g) => ({ ...g, companies: g.ciks.size }));
}
// Companies tab: one line pointing at the map, with the top job markets under the current search, location and sector
function drawTeaser() {
  const el = $('map-teaser');
  if (state.view !== 'companies' || !markets.size || partial) { el.hidden = true; return; }
  const top = mapGroups(mapRows(), (r) => r.metro).sort((a, b) => b.companies - a.companies).slice(0, 3);
  el.hidden = !top.length;
  if (!top.length) return;
  el.innerHTML = `<span class="material-symbols-outlined text-[16px]" aria-hidden="true">map</span>` +
    `<span>Most startups raising, ${esc(windowText().replace(/^in (the )?/, ''))}:</span> ` +
    top.map((g) => `<a href="${esc(listLink('companies', { metro: g.key, startup: '1' }))}" data-link class="font-label text-label-lg text-light-primary hover:underline">${esc(g.key)}</a> <span class="font-mono tabular-nums">${count(g.companies)}</span>`).join(' · ') +
    ` <button type="button" data-goto="browse" class="fd-btn-sm ml-auto">See the map</button>`;
}
const topSectors = (g, n = 3) => [...g.sectors].sort((a, b) => b[1] - a[1]).slice(0, n);

async function drawMap() {
  usMap ||= d3.json('data/us-states.json').catch(() => null);
  const geo = await usMap;
  if (!geo || !markets.size) { $('mapcard').hidden = true; return; }
  if (state.view !== 'browse') return;
  const metros = state.mapview !== 'state', byDollars = state.mapby === 'raised';
  const val = (g) => byDollars ? g.raised : g.companies;
  const rows = mapRows();
  const groups = mapGroups(rows, metros ? (r) => r.metro : (r) => (US[r.state] && !r.agent ? r.state : '')).filter((g) => val(g) > 0);
  groups.sort((a, b) => val(b) - val(a));
  const nameOf = (k) => metros ? k : US[k];
  const link = (k) => listLink('companies', { [metros ? 'metro' : 'state']: k, startup: '1' });

  // Controls
  document.querySelectorAll('[data-mapview]').forEach((b) => press(b, b.dataset.mapview === (metros ? 'metro' : 'state')));
  document.querySelectorAll('[data-mapby]').forEach((b) => press(b, b.dataset.mapby === (byDollars ? 'raised' : 'companies')));

  const all = new Set(rows.map((r) => r.cik));
  const placed = new Set(groups.flatMap((g) => [...g.ciks]));
  $('map-summary').textContent = `${count(all.size)} ${state.sector ? state.sector.toLowerCase() + ' ' : ''}${all.size === 1 ? 'startup' : 'startups'}${state.state ? ' in ' + (US[state.state] || placeName(state.state)) : ''} raised ${money(d3.sum(rows, (r) => r.amount || 0))} ${windowText()}` +
    (state.q ? ` matching “${state.q}”` : '') + (onlyText() ? ` (${onlyText()})` : '') + '.';
  const off = all.size - placed.size;
  $('map-note').textContent = 'Companies raising $1M+; likely noise, public companies and corporate deals left out. Location is the address on the Form D. ' +
    (off ? `${count(off)} ${off === 1 ? 'company is' : 'companies are'} not on the map: outside the US, at a registered agent’s address (like Sheridan, WY or Delaware)${metros ? ', or in a city we couldn’t place' : ''}.` : '');

  const svg = d3.select('#map-svg');
  svg.selectAll('*').remove();
  const layer = svg.append('g').attr('class', 'zoom-layer');   // everything zooms together; see zoomMap()
  const max = d3.max(groups, val) || 1;
  if (metros) {
    layer.append('path').attr('class', 'land').attr('d', geo.nation);
    layer.append('path').attr('class', 'borders').attr('d', geo.borders);
    const r = d3.scaleSqrt().domain([0, max]).range([0, 34]);
    const pts = groups.map((g) => ({ g, xy: projection(markets.get(g.key)) })).filter((d) => d.xy);
    layer.append('g').selectAll('circle').data(pts.slice().reverse()).join('circle')   // biggest drawn first, small ones on top
      .attr('class', 'bubble').attr('cx', (d) => d.xy[0]).attr('cy', (d) => d.xy[1]).attr('r', (d) => Math.max(3, r(val(d.g)))).attr('data-r', (d) => Math.max(3, r(val(d.g))))
      .attr('tabindex', 0).attr('role', 'link').attr('aria-label', (d) => tipText(d.g, metros));
    // Name the biggest few, above the bubble or else below it, unless the label would run into another label or bubble
    const radius = (d) => Math.max(3, r(val(d.g)));
    const top10 = pts.slice(0, 10);
    const boxes = top10.map((d) => [d.xy[0] - radius(d), d.xy[1] - radius(d), d.xy[0] + radius(d), d.xy[1] + radius(d)]);
    const hits = (box) => boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
    for (const d of top10) {
      const rad = radius(d), w = d.g.key.length * 7;
      // Keep labels inside the map near its left and right edges
      const anchor = d.xy[0] - w / 2 < 4 ? 'start' : d.xy[0] + w / 2 > 971 ? 'end' : 'middle';
      const x = anchor === 'start' ? Math.max(4, d.xy[0] - rad) : anchor === 'end' ? Math.min(971, d.xy[0] + rad) : d.xy[0];
      const x0 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
      // Try above, below, then to the left and right of the bubble
      const spots = [[x, d.xy[1] - rad - 5, anchor, x0], [x, d.xy[1] + rad + 15, anchor, x0],
        [d.xy[0] - rad - 4, d.xy[1] + 5, 'end', d.xy[0] - rad - 4 - w], [d.xy[0] + rad + 4, d.xy[1] + 5, 'start', d.xy[0] + rad + 4]]
        .filter((sp) => sp[3] >= 2 && sp[3] + w <= 973);
      const i = spots.findIndex(([, y, , bx]) => !hits([bx, y - 13, bx + w, y + 2]));
      if (i < 0) continue;
      const [lx, ly, la, bx] = spots[i];
      boxes.push([bx, ly - 13, bx + w, ly + 2]);
      // Remember where the label sits relative to its bubble, so applyZoom() can keep it next to the bubble
      layer.append('text').attr('class', 'label').attr('x', lx).attr('y', ly).attr('text-anchor', la).text(d.g.key)
        .datum({ cx: d.xy[0], cy: d.xy[1], rad, side: ['above', 'below', 'left', 'right'][i], anchor: la });
    }
    const sizes = [max, max / 4].map((v) => byDollars ? v : Math.max(1, Math.round(v)));
    // The legend is drawn at the map's on-screen scale, so its circles match the bubbles on a phone too
    const k = ($('map-svg').clientWidth || 975) / 975, lr = (v) => r(v) * k;
    // One sample circle per size, each with its own label
    $('map-legend').innerHTML = '<span>Bubble size:</span>' + sizes.map((v, i) => {
      const rr = Math.max(2, lr(v));
      return `<span class="inline-flex items-center gap-gutter-xs"><svg width="${2 * rr + 2}" height="${2 * rr + 2}" aria-hidden="true"><circle cx="${rr + 1}" cy="${rr + 1}" r="${rr}" fill="#00288e" fill-opacity="0.5" stroke="#fff"/></svg>` +
        `${byDollars ? money(v) : count(v) + (i === 0 || v !== 1 ? ' companies' : ' company')}${i === 0 ? ' (largest)' : ''}</span>`;
    }).join('');
  } else {
    const color = d3.scaleSequentialSqrt([0, max], d3.interpolateRgb('#e3e6f4', BLUE));
    const byKey = new Map(groups.map((g) => [g.key, g]));
    layer.append('g').selectAll('path').data(geo.states).join('path')
      .attr('class', (d) => 'state' + (byKey.has(d.id) ? '' : ' empty')).attr('d', (d) => d.d)
      .attr('fill', (d) => byKey.has(d.id) ? color(val(byKey.get(d.id))) : '#f4f2fc')
      .attr('tabindex', (d) => byKey.has(d.id) ? 0 : null).attr('role', (d) => byKey.has(d.id) ? 'link' : null)
      .attr('aria-label', (d) => byKey.has(d.id) ? tipText(byKey.get(d.id), metros) : null);
    svg.selectAll('.state').each(function (d) { this.__group = byKey.get(d.id); });
    $('map-legend').innerHTML = `<span>${byDollars ? '$0' : '0'}</span><span class="ramp" style="background:linear-gradient(90deg,${color(0)},${color(max / 4)},${color(max)})"></span>` +
      `<span>${byDollars ? money(max) : count(max) + ' companies'}</span>`;
  }
  svg.selectAll('circle').each(function (d) { this.__group = d.g; });
  zoomToFilter(geo);
  applyZoom();

  // Top list: the same places as text, so the map is never the only way in
  $('map-top-title').textContent = metros ? 'Top job markets' : 'Top states';
  $('map-top').innerHTML = groups.slice(0, 10).map((g) => {
    const sub = state.sector ? (g.top ? `Biggest: ${esc(g.top.company)} · ${esc(money(g.top.amount))}` : '')
      : topSectors(g, 2).map(([s, n]) => `${esc(s)} ${count(n)}`).join(' · ');
    return `<li><a href="${esc(link(g.key))}" data-link>
      <span class="name">${esc(nameOf(g.key))}</span><span class="val">${esc(byDollars ? money(g.raised) : count(g.companies))}</span>
      <span class="bar" style="width:${Math.max(2, 100 * val(g) / max)}%"></span><span class="sub">${sub}</span></a></li>`;
  }).join('') || '<li class="font-body text-body-sm text-light-on-surface-variant">Nothing matches.</li>';
  mapLink = link;
}
// ---------- map zoom ----------
// Pinch, Ctrl/Cmd + scroll (a trackpad pinch), drag when zoomed in, or the + / − buttons.
// Labels keep their on-screen size and bubbles grow only a little (by the square root of the zoom),
// so zooming in pulls crowded markets (NYC, Boston, DC) apart without small dots vanishing on a phone.
let mapT = d3.zoomIdentity, zoomedFor = null;
const mapZoom = d3.zoom().scaleExtent([1, 12])
  .wheelDelta((e) => -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002) * (e.ctrlKey && Math.abs(e.deltaY) < 20 ? 5 : 1)).translateExtent([[0, 0], [975, 610]])
  .filter((e) => {
    if (e.type === 'wheel') return e.ctrlKey || e.metaKey;           // a plain scroll still scrolls the page
    if (e.type === 'dblclick') return false;                          // a click opens a list
    if (e.type.startsWith('touch')) return e.touches.length > 1 || mapT.k > 1;   // one finger scrolls the page until zoomed in
    return mapT.k > 1 && !e.button;                                   // drag to pan once zoomed in
  })
  .on('zoom', (e) => { mapT = e.transform; applyZoom(); $('map-tip').hidden = true; });
function applyZoom() {
  const k = mapT.k, svg = d3.select('#map-svg');
  svg.select('.zoom-layer').attr('transform', mapT);
  svg.selectAll('.bubble').attr('r', function () { return this.dataset.r / Math.sqrt(k); }).style('stroke-width', 2 / k);
  svg.selectAll('.label').style('font-size', 13 / k + 'px').style('stroke-width', 3 / k + 'px').each(function (d) {
    if (!d || d.cx == null) return;
    const rr = d.rad / Math.sqrt(k);
    const x = d.side === 'left' ? d.cx - rr - 4 / k : d.side === 'right' ? d.cx + rr + 4 / k
      : d.anchor === 'start' ? d.cx - rr : d.anchor === 'end' ? d.cx + rr : d.cx;
    const y = d.side === 'above' ? d.cy - rr - 5 / k : d.side === 'below' ? d.cy + rr + 15 / k : d.cy + 5 / k;
    d3.select(this).attr('x', x).attr('y', y);
  });
  svg.selectAll('.borders, .state').style('stroke-width', 0.75 / k);
  svg.style('touch-action', k > 1 ? 'none' : 'pan-y').classed('zoomed', k > 1);
  $('map-zoom-reset').hidden = k <= 1.01;
}
function zoomBy(f) { d3.select('#map-svg').transition().duration(250).call(mapZoom.scaleBy, f); }
function zoomReset() { d3.select('#map-svg').transition().duration(250).call(mapZoom.transform, d3.zoomIdentity); }
// With a US state picked in Location, the map zooms to that state; clearing it zooms back out
function zoomToFilter(geo) {
  const want = US[state.state] ? state.state : '';
  if (want === zoomedFor) return;
  zoomedFor = want;
  const shape = want && geo.states.find((d) => d.id === want);
  if (!shape) { zoomReset(); return; }
  const tmp = d3.select('#map-svg').append('path').attr('d', shape.d).attr('fill', 'none');
  const b = tmp.node().getBBox(); tmp.remove();
  const k = Math.max(1, Math.min(8, 0.85 / Math.max(b.width / 975, b.height / 610)));
  const t = d3.zoomIdentity.translate(975 / 2, 610 / 2).scale(k).translate(-(b.x + b.width / 2), -(b.y + b.height / 2));
  d3.select('#map-svg').transition().duration(400).call(mapZoom.transform, t);
}

let mapLink = () => '';
function press(b, on) {
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('!bg-light-primary', on); b.classList.toggle('!text-light-on-primary', on);
}
function tipText(g, metros) {
  return `${metros ? g.key : US[g.key]}: ${count(g.companies)} ${g.companies === 1 ? 'company' : 'companies'} raised ${money(g.raised)}`;
}
function tipHtml(g, touchTip = false) {
  const metros = state.mapview !== 'state';
  const sectors = state.sector ? '' : `<div class="muted">${topSectors(g).map(([s, n]) => `${esc(s)} <span class="num">${count(n)}</span>`).join(' · ')}</div>`;
  return `<b>${esc(metros ? g.key : US[g.key])}</b><br><span class="num">${count(g.companies)}</span> ${g.companies === 1 ? 'company' : 'companies'} · <span class="num">${esc(money(g.raised))}</span> raised` +
    sectors + (g.top ? `<div>Biggest: ${esc(g.top.company)} · <span class="num">${esc(money(g.top.amount))}</span></div>` : '') +
    `<div class="muted">${touchTip ? 'Tap again to see the list' : 'Click to see the list'}</div>`;
}
function showTip(el, x, y, touchTip = false) {
  const tip = $('map-tip'), box = $('map-svg').parentNode.getBoundingClientRect();
  tip.innerHTML = tipHtml(el.__group, touchTip); tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x - box.left + 14, top = y - box.top + 14;
  if (left + w > box.width) left = x - box.left - w - 14;
  if (top + h > box.height) top = Math.max(0, y - box.top - h - 14);
  tip.style.left = Math.max(0, left) + 'px'; tip.style.top = top + 'px';
}
function wireMap() {
  d3.select('#map-svg').call(mapZoom);
  // Keyboard: + and - zoom, 0 shows the whole map, while focus is on the map
  $('map-svg').addEventListener('keydown', (e) => {
    const f = { '+': 2, '=': 2, '-': 0.5, '_': 0.5 }[e.key];
    if (f) { e.preventDefault(); zoomBy(f); } else if (e.key === '0') { e.preventDefault(); zoomReset(); }
  });
  $('map-zoom-in').addEventListener('click', () => zoomBy(2));
  $('map-zoom-out').addEventListener('click', () => zoomBy(0.5));
  $('map-zoom-reset').addEventListener('click', zoomReset);
  const svg = $('map-svg'), mark = (e) => e.target.closest('.bubble, .state:not(.empty)');
  svg.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse') return; const el = mark(e); if (el && el.__group) showTip(el, e.clientX, e.clientY); else $('map-tip').hidden = true; });
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') $('map-tip').hidden = true; });
  svg.addEventListener('focusin', (e) => { const el = mark(e); if (el && el.__group) { const r = el.getBoundingClientRect(); showTip(el, r.right, r.top + r.height / 2); } });
  svg.addEventListener('focusout', () => { $('map-tip').hidden = true; });
  // Touch has no hover: the first tap shows the tooltip, a second tap on the same place opens its list.
  // A tap within 22px of a small bubble counts as a tap on it.
  let touch = false, armed = null;
  svg.addEventListener('pointerdown', (e) => { touch = e.pointerType !== 'mouse'; });
  const nearest = (e) => {
    let best = null, bd = 22;
    for (const c of svg.querySelectorAll('.bubble')) {
      const b = c.getBoundingClientRect(), d = Math.hypot(b.left + b.width / 2 - e.clientX, b.top + b.height / 2 - e.clientY) - b.width / 2;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  };
  const go = (e) => {
    if (e.type === 'keydown' && e.key !== 'Enter') return;
    const el = mark(e) || (e.type === 'click' && touch ? nearest(e) : null);
    if (!el || !el.__group) { armed = null; $('map-tip').hidden = true; return; }
    if (e.type === 'click' && touch && armed !== el) {
      armed = el;
      showTip(el, e.clientX, e.clientY, true);
      return;
    }
    armed = null;
    $('map-tip').hidden = true;
    followLink(mapLink(el.__group.key));
  };
  svg.addEventListener('click', go); svg.addEventListener('keydown', go);
  $('map-top').addEventListener('click', (e) => {
    const a = e.target.closest('[data-link]');
    if (a && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); followLink(a.getAttribute('href')); }
  });
  document.querySelectorAll('[data-mapview]').forEach((b) => b.addEventListener('click', () => set('mapview', b.dataset.mapview)));
  document.querySelectorAll('[data-mapby]').forEach((b) => b.addEventListener('click', () => set('mapby', b.dataset.mapby)));
}

// Open a browse link in place (no page reload, so the data isn't downloaded again)
function followLink(href) {
  state = { ...defaults() };
  loadUrl(href.slice(href.indexOf('?')));
  render();
  window.scrollTo({ top: $('panel').offsetTop - 120, behavior: 'smooth' });
}

// The stat strip describes the last 30 days as a whole, not the current filters
function drawStats() {
  const corp = (r) => r.kind === 'Company' && !r.flag && !r.established && r.entity === 'Corp' && r.amount >= 1e6;
  const cutoff = (n) => new Date(Date.parse(latest + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
  const c30 = cutoff(30), c7 = cutoff(7);
  const companies = new Set(filings.filter((r) => corp(r) && r.filed > c30).map((r) => r.cik));
  const week = new Set(filings.filter((r) => corp(r) && r.filed > c7).map((r) => r.cik));
  const funds = new Set(filings.filter((r) => r.kind === 'Fund' && VC_PE.includes(r.fund_type) && r.filed > c30 && (!r.flag || r.flag === 'Parallel vehicle')).map((r) => r.fund_key || r.accession));
  $('stat-companies').textContent = count(companies.size);
  $('stat-companies-week').textContent = `+${count(week.size)} this week`;
  $('stat-funds').textContent = count(funds.size);
  $('stat-noise').textContent = count(filings.filter((r) => r.flag && r.filed > c30).length);
}

// Phone filter sheet: the Filters button shows how many filters are on (search not counted, it stays on screen)
function drawFilterCount() {
  const d = defaults(), v = state.view;
  const n = [state.state, state.metro, v !== 'funds' && state.sector, v === 'funds' && state.fund, state.days !== d.days || state.from || state.to,
    state.min != null, state.again, state.noise, state.visa, state.junior, state.hiring, state.entry, state.intern, v === 'companies' && state.startup !== d.startup, state.stage].filter(Boolean).length;
  $('filters-n').textContent = n; $('filters-n').hidden = !n;
  $('filters-btn').setAttribute('aria-label', n ? `Filters, ${n} on` : 'Filters');
}
function openSheet(open) {
  document.body.classList.toggle('filters-open', open);
  if (open) { $('filters').setAttribute('role', 'dialog'); $('filters').setAttribute('aria-modal', 'true'); }
  else { $('filters').removeAttribute('role'); $('filters').removeAttribute('aria-modal'); }
  $('filters-backdrop').hidden = !open;
  $('filters-btn').setAttribute('aria-expanded', String(open));
  if (open) $('filters-close').focus(); else $('filters-btn').focus();
}

function set(key, value) { state = { ...state, [key]: value, limit: PAGE }; render(); }

// Filters live in the URL (?view=funds&state=TX...) so a search can be bookmarked or shared
const URL_KEYS = ['view', 'q', 'days', 'sector', 'fund', 'state', 'metro', 'min', 'sort', 'noise', 'again', 'visa', 'junior', 'hiring', 'entry', 'intern', 'startup', 'stage', 'by', 'from', 'to',
  'mapview', 'mapby'];
const BOOL_KEYS = ['noise', 'again', 'junior', 'hiring', 'entry', 'intern', 'startup'];
function saveUrl() {
  const d = defaults(), p = new URLSearchParams();
  for (const k of URL_KEYS) if (state[k] != null && state[k] !== d[k] && state[k] !== '') p.set(k, state[k] === true ? '1' : state[k]);
  try { history.replaceState(null, '', p.toString() ? '?' + p : location.pathname); } catch (e) { /* some embedded viewers block this */ }
}
// startup=1, =true, =yes and =on all mean on; anything else (0, false, no) means off
const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());
const DAY_OPTIONS = ['7', '30', '90', '365'];
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z'));
function loadUrl(search = location.search) {
  const p = new URLSearchParams(search);
  for (const k of URL_KEYS) if (p.has(k)) state[k] = BOOL_KEYS.includes(k) ? truthy(p.get(k)) : p.get(k);
  if (['map', 'trends'].includes(state.view)) state.view = 'browse';   // short links: ?view=map
  if (state.sector === 'Energy') state.sector = 'Energy & climate';  // links made before Energy was split in two
  if (!['companies', 'funds', 'all', 'people', 'saved', 'browse'].includes(state.view)) state.view = 'companies';
  // A hand-edited or old link (?days=custom, ?min=abc, ?from=yesterday) falls back to the default for that filter
  // rather than leaving the page blank
  const d = defaults();
  if (!DAY_OPTIONS.includes(String(state.days))) state.days = d.days;
  if (state.from && !isDate(state.from)) state.from = '';
  if (state.to && !isDate(state.to)) state.to = '';
  if (state.from && state.to && state.from > state.to) [state.from, state.to] = [state.to, state.from];
  if (state.min != null && !(Number(state.min) >= 0)) state.min = null;
  if (state.sector && !SECTORS.includes(state.sector)) state.sector = '';
  if (state.stage && !STAGES.some((x) => x.name === state.stage)) state.stage = '';
  if (state.fund && !FUND_TYPES.includes(state.fund)) state.fund = '';
  // H-1B: a minimum number of filings (1, 3 or 10). Old links said visa=1 or visa=true for "any"
  if (state.visa === true || truthy(state.visa)) state.visa = state.visa === '3' || state.visa === '10' ? state.visa : '1';
  if (!['', '1', '3', '10'].includes(String(state.visa))) state.visa = '';
  state.visa = String(state.visa || '');
  if (state.sort && !['date', 'amount', 'fundno'].includes(state.sort)) state.sort = null;
}

// Everything in the current view (not just the rows on screen) as a CSV file
function download() {
  const people = state.view === 'people';
  const out = people
    ? shownRows.map((p) => ({ person: p.name, role: p.role, linkedin_search: linkedinUrl(p.name, p.org.company), company: p.org.company,
        kind: p.org.kind, location: p.org.place, filed: p.org.filed, amount: p.org.amount ?? '', sec_filing: secUrl(p.org.cik, p.org.accession),
        also_on: p.orgs.slice(1).map((o) => o.company).join('; ') }))
    : shownRows.map((r) => ({ filed: r.filed, company: r.company, kind: r.kind, location: r.place,
        sector: r.kind === 'Fund' ? '' : r.sector, industry: r.kind === 'Fund' ? r.fund_type : r.industry, amount: r.amount ?? '', amount_is: r.kind === 'Fund' ? (r.amount == null ? 'size not disclosed' : 'target size') : 'sold',
        fund_raised_so_far: r.kind === 'Fund' ? r.sold : '',
        total_raised_since_2019: r.total_raised ?? '', investors: r.investors ?? '', first_sale: r.first_sale || '', past_raises: r.past_raises,
        stage_estimate: r.kind === 'Company' ? (r.established || stageOf(r).name) : '',
        open_roles: r.jobs ? r.jobs.roles : '', entry_level_roles: r.jobs ? r.jobs.entry : '',
        us_open_roles: r.jobs ? r.jobs.us : '', us_entry_level_roles: r.jobs ? r.jobs.usEntry : '',
        us_new_grad_roles: r.jobs ? r.jobs.usNewgrad : '', us_internships: r.jobs ? r.jobs.usIntern : '', job_board: r.jobs ? r.jobs.url : '',
        h1b_lcas: r.h1b ? r.h1b.lcas : '', h1b_years: r.h1b ? h1bYears : '',
        h1b_level1_entry: r.h1b ? r.h1b.level1 ?? '' : '', h1b_level2_early_career: r.h1b ? r.h1b.level2 ?? '' : '',
        h1b_top_titles: r.h1b ? r.h1b.titles.map((t) => t.title).join('; ') : '',
        fund_number: r.fund_no ?? '', people: r.people.map((p) => `${p.name} (${p.role})`).join('; '), noise_flag: r.flag || '',
        sec_filing: secUrl(r.cik, r.accession), website_search: r.website_url }));
  const blob = new Blob([d3.csvFormat(out)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `form-d-${state.view}-${latest}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------- controls ----------
function wire() {
  document.querySelectorAll('[role=tab]').forEach((b) => b.addEventListener('click', () => {
    // Only the sort resets: filters (Amount included) stay as the reader set them, so each tab's count is what clicking it shows
    state = { ...state, view: b.dataset.view, sort: null, limit: PAGE }; render();
  }));
  // Arrow keys, Home and End move between tabs (the usual tab-list keys)
  $('tabs').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('[role=tab]')], i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (j == null) return;
    e.preventDefault();
    const t = tabs[(j + tabs.length) % tabs.length];
    t.focus(); t.click();
  });
  document.addEventListener('keydown', trapFocus);
  let timer;
  $('search-form').addEventListener('submit', (e) => { e.preventDefault(); set('q', $('f-q').value); });
  $('f-q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => set('q', e.target.value), 250); });
  $('f-days').addEventListener('change', (e) => { if (e.target.value !== 'range') { state = { ...state, days: e.target.value, from: '', to: '', limit: PAGE }; render(); } });
  for (const [id, key] of [ ['f-sector', 'sector'], ['f-fund', 'fund'], ['f-state', 'state'], ['f-min', 'min'], ['f-sort', 'sort']]) {
    $(id).addEventListener('change', (e) => set(key, e.target.value));
  }
  document.querySelectorAll('.fd-sort').forEach((b) => b.addEventListener('click', () => set('sort', b.dataset.sort)));
  $('f-noise').addEventListener('change', (e) => set('noise', e.target.checked));
  $('f-again').addEventListener('change', (e) => set('again', e.target.checked));
  $('f-visa').addEventListener('change', (e) => set('visa', e.target.value));
  $('f-junior').addEventListener('change', (e) => set('junior', e.target.checked));
  $('f-intern').addEventListener('change', (e) => set('intern', e.target.checked));
  $('f-hiring').addEventListener('change', (e) => set('hiring', e.target.checked));
  $('f-entry').addEventListener('change', (e) => set('entry', e.target.checked));
  $('f-startup').addEventListener('change', (e) => set('startup', e.target.checked));
  $('f-stage').addEventListener('change', (e) => set('stage', e.target.value));
  // Reset goes to the site's defaults; "Back to link filters" returns to what a shared link opened with
  const reset = () => { state = { ...defaults(), view: state.view, sort: state.sort, by: state.by, mapview: state.mapview, mapby: state.mapby }; render(); };
  const backToLink = () => { const keep = Object.fromEntries(FILTER_KEYS.map((k) => [k, linkState[k]])); state = { ...state, ...keep, limit: PAGE }; render(); };
  $('link-btn').addEventListener('click', backToLink);
  $('sheet-link').addEventListener('click', backToLink);
  $('reset-btn').addEventListener('click', reset);
  $('sheet-reset').addEventListener('click', reset);
  $('filters-btn').addEventListener('click', () => openSheet(true));
  for (const id of ['filters-close', 'sheet-done', 'filters-backdrop']) $(id).addEventListener('click', () => openSheet(false));
  $('empty-reset-btn').addEventListener('click', reset);
  $('empty-year-btn').addEventListener('click', () => { state = { ...state, days: '365', from: '', to: '', limit: PAGE }; render(); });
  $('empty-clear-btn').addEventListener('click', () => { $('f-q').value = ''; set('q', ''); $('f-q').focus(); });
  $('more').addEventListener('click', () => { state.limit += PAGE; render(); });
  // Scrolling loads more up to 500 rows; after that it takes a click, so the footer stays reachable
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !$('more').hidden && state.limit < 500) $('more').click(); }, { rootMargin: '300px' }).observe($('more'));

  // Click or Enter on a row/card opens the drawer; the link buttons inside don't
  const open = (e) => {
    if (e.target.closest('[data-stop]')) return;
    const el = e.target.closest('[data-i]');
    if (!el || (e.type !== 'click' && e.key !== 'Enter')) return;
    // Without preventDefault, the same Enter press lands on the drawer's Close button and shuts it straight away
    if (e.type === 'keydown') e.preventDefault();
    openDrawer(current[Number(el.dataset.i)]);
  };
  $('map-teaser').addEventListener('click', (e) => {
    const a = e.target.closest('[data-link]'), b = e.target.closest('[data-goto]');
    if (a && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); followLink(a.getAttribute('href')); }
    if (b) { state = { ...state, view: 'browse', sort: null, limit: PAGE }; render(); }
  });
  $('empty-other').addEventListener('click', (e) => { const b = e.target.closest('[data-goto]'); if (b) { state = { ...state, view: b.dataset.goto, sort: null, limit: PAGE }; render(); } });
  $('download').addEventListener('click', download);
  document.querySelectorAll('[data-by]').forEach((b) => b.addEventListener('click', () => set('by', b.dataset.by)));
  $('largest-link').addEventListener('click', (e) => { e.preventDefault(); followLink($('largest-link').getAttribute('href')); });
  const browseClick = (e) => {
    const a = e.target.closest('[data-link]'), tr = e.target.closest('[data-href]');
    if (e.type === 'keydown' && e.key !== 'Enter') return;
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;   // let people open a link in a new tab
    if (a || tr) { e.preventDefault(); followLink(a ? a.getAttribute('href') : tr.dataset.href); }
  };
  $('btbody').addEventListener('click', browseClick); $('btbody').addEventListener('keydown', browseClick);
  for (const id of ['tbody', 'cards', 'ptbody', 'pcards']) { $(id).addEventListener('click', open); $(id).addEventListener('keydown', open); }
  // Save buttons on rows and cards: redraw, then put focus back on the same button
  for (const id of ['tbody', 'cards']) $(id).addEventListener('click', (e) => {
    const b = e.target.closest('[data-save]'); if (!b) return;
    const r = current[Number(b.closest('[data-i]').dataset.i)];
    toggleSave(r); render();
    const i = current.indexOf(current.find((x) => x.cik === r.cik));
    if (i >= 0) $(id).querySelector(`[data-i="${i}"] [data-save]`)?.focus();
  });
  $('drawer-save').addEventListener('click', () => { toggleSave(drawerRow); drawSaveBtn(); render(); });
  $('new-note').addEventListener('click', (e) => { if (e.target.closest('[data-newonly]')) set('newonly', !state.newonly); });
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.body.classList.contains('filters-open')) openSheet(false); else closeDrawer();
  });
}

// ---------- load ----------
// The filings file is several MB: read it in chunks so the page can say how far along it is
async function loadFilings() {
  const res = await fetch('data/filings.csv');
  if (!res.ok) throw new Error(`data/filings.csv: HTTP ${res.status}`);
  if (!res.body || !res.body.getReader) return d3.csvParse(await res.text());
  const reader = res.body.getReader(), chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    $('load-progress').textContent = `Loading the last 12 months of Form D filings… ${(got / 1e6).toFixed(1)} MB`;
  }
  $('load-progress').textContent = 'Sorting filings…';
  const all = new Uint8Array(got); let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return d3.csvParse(new TextDecoder().decode(all));
}

// Before the data arrives, show the tab and controls a shared link asks for, so nothing jumps when it loads
function preload() {
  loadUrl();
  if (!sameFilters(state, defaults())) linkState = { ...state };
  document.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === state.view)));
  $('view-hint').textContent = HINTS[state.view];
  $('f-q').value = state.q;
  if (!state.from && !state.to) $('f-days').value = state.days;
  if (state.min != null) $('f-min').value = state.min; else if (state.view !== 'companies') $('f-min').value = '0';
  $('f-startup').checked = state.startup;
  $('badge-range').textContent = { 7: 'Last 7 days', 90: 'Last 90 days', 365: 'Last 12 months' }[state.days] || 'Last 30 days';
}

// Turn the CSV rows into the records the page uses; runs again when the full year replaces the recent file
function ingest(rows, meta, extra, places) {
  const byCik = new Map(extra.map((x) => [x.cik, x]));
  const byCity = new Map(places.map((p) => [p.city + '|' + p.state, p]));
  h1bYears = meta.h1b_from ? `${meta.h1b_from.slice(0, 6)}–${meta.h1b_through.slice(4, 6)}` : '';
  filings = rows.map((r) => {
    const fund = r.kind === 'Fund';
    const company = readable(r.company);
    const people = r.people ? r.people.split(';').map((x) => { const [n, role] = x.split('|'); return { name: personName(readable(n)), role: role || '' }; }) : [];
    if (!people.length && r.contact) { const [n, role] = contactParts(r.contact); people.push({ name: personName(readable(n)), role }); }
    const contact = people.length ? `${people[0].name} (${people[0].role.slice(0, 40)})` : '';
    const industry = r.industry.replace(/^Other (?=\S)/, '');   // "Other Technology" reads better as "Technology"
    const place = titleCase(r.city) + (r.state ? ', ' + placeName(r.state) : '');
    const x = (!fund && byCik.get(r.cik)) || {};
    const amount = fund ? (r.offering_amt === '' ? null : Number(r.offering_amt)) : (Number(r.amount_sold) || 0);
    const investors = r.investors === '' ? null : Number(r.investors);
    const sold = fund ? (Number(r.amount_sold) || 0) : null;   // funds: what they report raising so far
    const pastRaises = Number(r.past_raises) || 0;
    // Not a startup round: a listed company, or a big first-time raise spread over hundreds of holders
    // (typical of a carve-out, recapitalization or employee equity plan)
    const established = fund ? '' : x.ticker ? `Public company (${x.ticker})`
      : amount >= 1e8 && pastRaises === 0 && investors >= 250 ? 'Likely corporate deal' : '';
    // $100M+ with a single person named is almost always a placeholder or junk filing
    // so is one person holding both the CEO and CFO jobs on a $100M+ raise
    const flag = r.flag || (fund || amount < 1e8 ? ''
      : people.length <= 1 ? 'One person on a $100M+ filing'
      : people.some((p) => /\b(ceo|chief executive)/i.test(p.role) && /\b(cfo|chief financial)/i.test(p.role)) ? 'Same person is CEO and CFO on a $100M+ filing' : '');
    // Job market for the map: '' when the city isn't known or the address is a registered agent's
    const geo = byCity.get(r.city + '|' + r.state);
    if (geo && geo.agent !== '1' && !markets.has(geo.place)) markets.set(geo.place, [+geo.lon, +geo.lat]);
    // A startup's first Form D on record at $100M+ is real sometimes (a big seed round) and a typo sometimes: say so
    const check = !fund && !flag && !established && amount >= 1e8 && pastRaises === 0;
    return {
      ...r, company, contact, industry, place, people, flag, established, check,
      metro: geo && geo.agent !== '1' ? geo.place : '', agent: !!geo && geo.agent === '1',
      // us / usEntry: roles in the US (older data files without the US columns count every role)
      jobs: (() => { const j = !fund && jobsByCik.get(r.cik); return j ? { ats: j.ats, url: j.url, roles: Number(j.roles) || 0, entry: Number(j.entry_roles) || 0,
        us: Number(j.us_roles ?? j.roles) || 0, usEntry: Number(j.us_entry_roles ?? j.entry_roles) || 0,
        // Older files have no intern / new-grad split: count every entry-level role as new-grad there
        usIntern: Number(j.us_intern_roles) || 0,
        usNewgrad: j.us_newgrad_roles != null && j.us_newgrad_roles !== '' ? Number(j.us_newgrad_roles) : Number(j.us_entry_roles ?? j.entry_roles) || 0,
        titles: j.titles ? j.titles.split(' | ') : [], how: j.how, checked: j.checked } : null; })(),
      h1b: x.h1b_lcas ? { lcas: Number(x.h1b_lcas), employer: x.h1b_employer, match: x.h1b_match,
        level1: x.h1b_level1 == null || x.h1b_level1 === '' ? null : Number(x.h1b_level1),
        level2: x.h1b_level2 == null || x.h1b_level2 === '' ? null : Number(x.h1b_level2),
        // Junior = wage Level I, the DOL's entry level. Level II ("qualified") covers ~40% of all LCAs, too broad to mean junior
        junior: Number(x.h1b_level1) || 0,
        titles: x.h1b_titles ? x.h1b_titles.split(';').map((t) => { const [title, n, w] = t.split('~'); return { title, n: Number(n), wage: w ? Number(w) : null }; }) : [],
        years: x.h1b_by_year.split(';').map((y) => y.split(':').map(Number)) } : null,
      investors,
      total_raised: r.total_raised === '' ? null : Number(r.total_raised),
      // Companies: amount sold. Funds: target size, since new funds usually report $0 sold.
      amount, sold,
      past_raises: pastRaises,
      fund_no: r.fund_no === '' ? null : Number(r.fund_no),
      search: [company, r.city, industry, ...people.map((p) => p.name)].join(' ').toLowerCase(),
      // DuckDuckGo's "\" prefix jumps straight to the top result, usually the company's homepage
      website_url: 'https://duckduckgo.com/?q=' + encodeURIComponent('\\' + company + ' ' + titleCase(r.city) + ' official site')
    };
  });
  latest = meta.latest_filed;
  noteVisit();
  // "Updated Dec 11, 2:57 PM"; name the last filing date only when it lags the refresh
  const built = new Date(meta.built_at);
  $('updated').textContent = 'Updated ' + d3.timeFormat('%b %-d, %-I:%M %p')(built) +
    (d3.timeFormat('%Y-%m-%d')(built) > latest ? ' · filings through ' + d3.utcFormat('%b %-d')(new Date(latest + 'T00:00:00Z')) : '');
  if ($('f-sector').options.length === 1) for (const s of SECTORS) $('f-sector').add(new Option(s, s));
  $('f-state').length = 1; $('f-state').querySelectorAll('optgroup').forEach((g) => g.remove());
  // US states first by count, then other countries
  const byState = d3.rollups(filings, (v) => v.length, (r) => r.state).filter((d) => d[0]).sort((a, b) => b[1] - a[1]);
  // Ordered by how many filings each place has; no counts, since they couldn't match every tab and date range
  for (const [s] of byState.filter(([s]) => !PLACES[s])) $('f-state').add(new Option(US[s] ? `${US[s]} (${s})` : s, s));
  const abroad = byState.filter(([s]) => PLACES[s]).sort((a, b) => d3.ascending(PLACES[a[0]], PLACES[b[0]]));
  if (abroad.length) {
    const g = document.createElement('optgroup'); g.label = 'Outside the US';
    for (const [s] of abroad) g.appendChild(new Option(PLACES[s], s));
    $('f-state').appendChild(g);
  }
  $('f-state').value = state.state;
}

// The page first loads data/recent.csv (the last month, a small file) and shows it, then the full year in the background.
// A view that needs more than the last 30 days waits for the full year.
let partial = false;
const needsYear = () => state.view === 'browse' || state.view === 'saved' || !!(state.from || state.to) || Number(state.days) > 30;

async function main() {
  preload();
  const [meta, extra, places, jobs] = await Promise.all([d3.json('data/meta.json'),
    d3.csv('data/companies.csv').catch(() => []),    // optional: tickers and H-1B history (pipeline/enrich.py)
    d3.csv('data/places.csv').catch(() => []),       // optional: city -> job market and map position (pipeline/geo.py)
    d3.csv('data/jobs.csv').catch(() => [])]);       // optional: open roles on public job boards (pipeline/fetch_jobs.py)
  jobsByCik = new Map(jobs.map((j) => [j.cik, j]));
  let full = null;
  if (!needsYear()) {
    const recent = await d3.csv('data/recent.csv').catch(() => null);
    if (recent && recent.length) {
      ingest(recent, meta, extra, places); partial = true;
      full = loadFilings();   // start the big file now; the page is usable meanwhile
      $('load-progress').hidden = true;
      wire(); wireMap(); drawStats(); render();
      ingest(await full, meta, extra, places); partial = false;
      drawStats(); render();
      return;
    }
  }
  ingest(await loadFilings(), meta, extra, places);
  $('load-progress').hidden = true;
  wire(); wireMap(); drawStats(); render();
}

main().catch((e) => {
  $('load-progress').textContent = 'Couldn’t load the data (' + e.message + '). Refresh the page to try again.';
  document.querySelectorAll('.fd-skel-row, .fd-skel-card').forEach((el) => el.remove());
});
